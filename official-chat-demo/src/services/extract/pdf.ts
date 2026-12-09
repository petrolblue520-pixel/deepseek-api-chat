import type { ExtractDeps } from './types.js'
import { defaultInflateZlib } from './zipReader.js'
import { maybeYield } from './plainText.js'

/**
 * PDF：**没有 pdf.js，也不许联网装包**，所以只做「尽力而为」的一档，而且抽不出可靠文字就说没抽到。
 *
 * 本文件是其中的**对象层**（扫对象、解流、读字典）；字体与文本算子在 pdfFonts.ts，
 * 整条流水线与「抽不出就判没抽到」的判定在 pdfText.ts。
 *
 * 走得到的路（PDF 规范里公开、可以自己实现的部分）：
 * 1. 全文扫 `N G obj … endobj` 收对象；对象流（`/Type /ObjStm`，PDF 1.5+ 把对象塞进压缩流）
 *    先 FlateDecode 再按下标表切出来 —— **只补顶层没出现过的对象号**（顶层定义优先，
 *    增量更新留下的旧副本不该覆盖新内容）；
 * 2. 内容流：`/Contents` 指向的流，FlateDecode 之后读文本算子 `(…) Tj`、`[…] TJ` 与换行算子；
 * 3. 字体：`/ToUnicode` 的 CMap（bfchar / bfrange）把字形码映回 Unicode；
 *    Identity-H 子集字体没有 ToUnicode 时抽到的是**字形号**（不是文字）→ 判不可信、整段丢掉；
 *    GBK / Big5 预定义 CMap 的中文 PDF（早年 Word 的 STSong / SimSun 很常见）→ 用 TextDecoder 解回汉字；
 *    WinAnsi / PDFDoc / MacRoman / Standard 简单字体 → 单字节映射。
 *
 * 明确做不到、也绝不假装做到的：
 * - **扫描件**（零文本层）→ 一个字都抽不到 → 判 empty，走「可操作说明 + 显式开关」那条路；
 * - 自定义编码 / 没有 ToUnicode 的子集字体 → 判 unreliable-text，**绝不把乱码当正文交给模型**；
 * - 版面顺序、分栏、页眉页脚去重、表单域、注释文字、Type3 字体的绘图字形：都不做。
 */

/** 只处理这个体积以内的 PDF：再大就是拿 worker 换一次全文件扫描，不值 */
export const MAX_PDF_BYTES = 24 * 1024 * 1024

/** 单条流解压后的上限：挡 zip-bomb 式的 PDF */
const MAX_STREAM_BYTES = 32 * 1024 * 1024

export type PdfStream = { dict: string; bytes: Uint8Array }

export type PdfObject = { dict: string; stream?: PdfStream }

export const latin1 = (bytes: Uint8Array): string => {
  let text = ''
  const chunk = 8192
  for (let index = 0; index < bytes.length; index += chunk) {
    text += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return text
}

const asciiAt = (bytes: Uint8Array, start: number, ascii: string): boolean => {
  for (let index = 0; index < ascii.length; index += 1) {
    if (bytes[start + index] !== ascii.charCodeAt(index)) {
      return false
    }
  }
  return true
}

export const indexOfAscii = (bytes: Uint8Array, ascii: string, from: number): number => {
  if (ascii.length === 0 || bytes.length < ascii.length) {
    return -1
  }
  const first = ascii.charCodeAt(0)
  const limit = bytes.length - ascii.length
  for (let index = Math.max(0, from); index <= limit; index += 1) {
    if (bytes[index] === first && asciiAt(bytes, index, ascii)) {
      return index
    }
  }
  return -1
}

const isDigitByte = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x30 && byte <= 0x39

const isSpaceByte = (byte: number | undefined): boolean =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c || byte === 0x00

/**
 * 全文扫顶层对象：`N G obj … endobj`。
 * 故意不读 xref：增量更新、xref 表损坏的文件照样读得出文字（我们只要文字）。
 * 同一对象号出现多次时「先出现的赢」= 顶层第一个定义；对象流里的副本排在最后。
 */
export const scanObjects = (bytes: Uint8Array): Map<number, PdfObject> => {
  const objects = new Map<number, PdfObject>()
  let cursor = 0
  for (;;) {
    const keyword = indexOfAscii(bytes, 'obj', cursor)
    if (keyword < 0) {
      break
    }
    cursor = keyword + 3
    // 必须是「数字 空白 数字 空白 obj」，否则是 /XObject 这类名字里带 obj 的东西
    let walk = keyword - 1
    while (walk >= 0 && isSpaceByte(bytes[walk])) {
      walk -= 1
    }
    const genEnd = walk + 1
    while (walk >= 0 && isDigitByte(bytes[walk])) {
      walk -= 1
    }
    const genStart = walk + 1
    while (walk >= 0 && isSpaceByte(bytes[walk])) {
      walk -= 1
    }
    const numEnd = walk + 1
    while (walk >= 0 && isDigitByte(bytes[walk])) {
      walk -= 1
    }
    const numStart = walk + 1
    const after = bytes[keyword + 3]
    if (numStart >= numEnd || genStart >= genEnd || !(isSpaceByte(after) || after === undefined)) {
      continue
    }
    const number = Number.parseInt(latin1(bytes.subarray(numStart, numEnd)), 10)
    if (!Number.isFinite(number) || objects.has(number)) {
      continue
    }
    const end = Math.max(cursor, indexOfAscii(bytes, 'endobj', cursor))
    const streamKeyword = indexOfAscii(bytes, 'stream', cursor)
    const hasStream = streamKeyword >= 0 && streamKeyword < end
    const dict = latin1(
      bytes.subarray(cursor, hasStream ? streamKeyword : Math.min(end, cursor + 262144))
    ).trim()
    if (!hasStream) {
      objects.set(number, { dict })
      continue
    }
    // stream 关键字后面跟一个 EOL，数据从下一字节起
    let dataStart = streamKeyword + 6
    if (bytes[dataStart] === 0x0d) {
      dataStart += bytes[dataStart + 1] === 0x0a ? 2 : 1
    } else if (bytes[dataStart] === 0x0a) {
      dataStart += 1
    }
    let endStream = indexOfAscii(bytes, 'endstream', dataStart)
    if (endStream < 0 || endStream > end) {
      endStream = end
    }
    let dataEnd = endStream
    while (dataEnd > dataStart && isSpaceByte(bytes[dataEnd - 1])) {
      dataEnd -= 1
    }
    // /Length 给了准确长度就以它为准（流内容里出现 endstream 字符串也不影响）
    const declared = /\/Length\s+(\d+)/.exec(dict)
    if (declared) {
      const declaredEnd = dataStart + Number.parseInt(declared[1], 10)
      if (declaredEnd >= dataStart && declaredEnd <= bytes.length) {
        dataEnd = declaredEnd
      }
    }
    objects.set(number, { dict, stream: { dict, bytes: bytes.subarray(dataStart, dataEnd) } })
  }
  return objects
}

/** zlib(RFC1950) 的头：CMF 低 4 位 = 8（deflate），且 (CMF<<8 | FLG) % 31 === 0 */
const isZlibStream = (bytes: Uint8Array): boolean =>
  bytes.length > 2 && (bytes[0] & 0x0f) === 8 && (((bytes[0] << 8) | bytes[1]) % 31 === 0)

/** FlateDecode（以及无过滤器的裸流）；其它过滤器解不出返回 undefined */
export const decodeStream = async (
  stream: PdfStream,
  inflateRaw: (bytes: Uint8Array) => Promise<Uint8Array>,
  inflateZlib: (bytes: Uint8Array) => Promise<Uint8Array> = defaultInflateZlib
): Promise<Uint8Array | undefined> => {
  const filters = /\/Filter\s*(\[[^\]]*]|\/[A-Za-z0-9._+-]+)/.exec(stream.dict)?.[1] ?? ''
  if (!filters) {
    return stream.bytes
  }
  if (!/FlateDecode/.test(filters)) {
    return undefined
  }
  if (stream.bytes.length > MAX_STREAM_BYTES) {
    return undefined
  }
  // 规范说 FlateDecode 是 zlib 包装，现实里也有导出器写裸 deflate（和 ZIP 同一种）。
  // 先按头判一次挑对的那个，再兜底试另一个：两种都能解，不再因为包装格式整份 PDF 判「没抽到」。
  const attempts = isZlibStream(stream.bytes) ? [inflateZlib, inflateRaw] : [inflateRaw, inflateZlib]
  for (const attempt of attempts) {
    try {
      return await attempt(stream.bytes)
    } catch {
      // 换下一种包装格式再试；两种都失败才放弃
    }
  }
  return undefined
}

/** 对象流 /Type /ObjStm：/N 条数、/First 起始偏移，前面是「对象号 偏移」交替表 */
export const expandObjectStreams = async (
  objects: Map<number, PdfObject>,
  inflateRaw: (bytes: Uint8Array) => Promise<Uint8Array>,
  deps: ExtractDeps
): Promise<void> => {
  const containers = [...objects].filter(([, object]) => /\/Type\s*\/ObjStm/.test(object.dict))
  let handled = 0
  for (const [, object] of containers) {
    await maybeYield(deps, handled)
    handled += 1
    if (!object.stream) {
      continue
    }
    const decoded = await decodeStream(object.stream, inflateRaw)
    if (!decoded) {
      continue
    }
    const count = Number.parseInt(/\/N\s+(\d+)/.exec(object.dict)?.[1] ?? '', 10)
    const first = Number.parseInt(/\/First\s+(\d+)/.exec(object.dict)?.[1] ?? '', 10)
    if (!Number.isFinite(count) || !Number.isFinite(first) || count <= 0 || first <= 0) {
      continue
    }
    const head = latin1(decoded.subarray(0, Math.min(first, decoded.length)))
    const table = head.trim().split(/\s+/).map((item) => Number.parseInt(item, 10))
    for (let index = 0; index + 1 < count * 2; index += 2) {
      const number = table[index]
      const offset = table[index + 1]
      const next = table[index + 3]
      if (!Number.isFinite(number) || !Number.isFinite(offset)) {
        continue
      }
      const start = first + offset
      const stop = Number.isFinite(next) ? first + next : decoded.length
      if (start <= 0 || start >= decoded.length || stop <= start || objects.has(number)) {
        continue
      }
      const body = latin1(decoded.subarray(start, Math.min(stop, decoded.length)))
      const streamAt = body.indexOf('stream')
      objects.set(number, { dict: (streamAt >= 0 ? body.slice(0, streamAt) : body).trim() })
    }
  }
}

/** 字典里的间接引用：/Key 12 0 R */
export const indirect = (dict: string, key: string): number | undefined => {
  const matched = new RegExp('/' + key + '\\s+(\\d+)\\s+\\d+\\s+R').exec(dict)
  return matched ? Number.parseInt(matched[1], 10) : undefined
}

/** 数组里的间接引用：/Contents [ 3 0 R 4 0 R ] */
export const indirectArray = (dict: string, key: string): number[] => {
  const matched = new RegExp('/' + key + '\\s*\\[[^\\]]*]').exec(dict)
  if (!matched) {
    return []
  }
  return [...matched[0].matchAll(/(\d+)\s+\d+\s+R/g)].map((item) => Number.parseInt(item[1], 10))
}

export const nameValue = (dict: string, key: string): string | undefined => {
  const matched = new RegExp('/' + key + '\\s+/([A-Za-z0-9._+-]+)').exec(dict)
  return matched?.[1]
}

/** 取某个键后面的内联字典文本：/Resources << … >>（按尖括号配对） */
export const inlineDict = (source: string, key: string): string | undefined => {
  const at = source.indexOf('/' + key)
  if (at < 0) {
    return undefined
  }
  const open = source.indexOf('<<', at)
  if (open < 0) {
    return undefined
  }
  let depth = 0
  let index = open
  while (index < source.length) {
    if (source.startsWith('<<', index)) {
      depth += 1
      index += 2
      continue
    }
    if (source.startsWith('>>', index)) {
      depth -= 1
      index += 2
      if (depth === 0) {
        return source.slice(open, index)
      }
      continue
    }
    index += 1
  }
  return source.slice(open, source.length)
}

/** 名 → 对象号：<< /F1 12 0 R /F2 13 0 R >> */
export const nameReferences = (source: string): Map<string, number> => {
  const out = new Map<string, number>()
  for (const matched of source.matchAll(/\/([A-Za-z0-9._+-]+)\s+(\d+)\s+\d+\s+R/g)) {
    out.set(matched[1], Number.parseInt(matched[2], 10))
  }
  return out
}
