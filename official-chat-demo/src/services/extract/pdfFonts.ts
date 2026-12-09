import { decodeStream, indirect, latin1, nameValue, type PdfObject } from './pdf.js'

/**
 * PDF 的**字体层 + 文本算子层**（对象层在 pdf.ts，整条流水线在 pdfText.ts）。
 *
 * 字体可信度是整个「尽力而为」里最重要的一条判定：
 * 同一个 Tj，字体能不能解出人类文字，决定我们是**给出正文**还是**判「没抽到」**。
 * 把字形号当文字交给模型 = 交一堆乱码，比不交更糟（模型会当正文去总结它）。
 */

export type PdfFont = {
  /** 一个字符占几字节：Identity / UCS2 = 2，简单字体 = 1，CJK 预定义 CMap = 变长 */
  codeBytes: 1 | 2 | 'var'
  /** false = 解出来的不是人类文字（字形号 / 未知编码）→ 整段丢掉并计入 droppedBytes */
  trusted: boolean
  toUnicode?: Map<number, string>
  decoder?: TextDecoder
  single?: string[]
  /** UCS2 编码：码位本身就是 Unicode */
  ucs2?: boolean
  base: string
  reason: string
}

const WIN_ANSI: Record<number, string> = {
  0x80: '\u20ac', 0x82: '\u201a', 0x83: '\u0192', 0x84: '\u201e', 0x85: '\u2026',
  0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02c6', 0x89: '\u2030', 0x8a: '\u0160',
  0x8b: '\u2039', 0x8c: '\u0152', 0x8e: '\u017d', 0x91: '\u2018', 0x92: '\u2019',
  0x93: '\u201c', 0x94: '\u201d', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
  0x98: '\u02dc', 0x99: '\u2122', 0x9a: '\u0161', 0x9b: '\u203a', 0x9c: '\u0153',
  0x9e: '\u017e', 0x9f: '\u0178',
}

const simpleFontTable = (): string[] => {
  const table: string[] = []
  for (let code = 0; code < 256; code += 1) {
    table.push(WIN_ANSI[code] ?? String.fromCharCode(code))
  }
  return table
}

const TRUSTED_SIMPLE_ENCODINGS = new Set([
  'WinAnsiEncoding',
  'PDFDocEncoding',
  'StandardEncoding',
  'MacRomanEncoding',
])

/** GBK / Big5 预定义 CMap：字符串字节本身就是 GBK / Big5，可以整段解回汉字 */
const cjkDecoder = (encoding: string): TextDecoder | undefined => {
  const value = encoding.toUpperCase()
  const label = /^CNS|^BIG5/.test(value) ? 'big5' : /^GB|^EUC_CN|^GBK/.test(value) ? 'gbk' : ''
  if (!label) {
    return undefined
  }
  try {
    return new TextDecoder(label)
  } catch {
    // ICU 里没有这个标签（精简 ICU 的 Node）：当作解不出，不硬猜
    return undefined
  }
}

/** ToUnicode CMap：bfchar 一对一、bfrange 区间（含数组目标形态） */
export const parseToUnicode = (source: string): Map<number, string> => {
  const map = new Map<number, string>()
  const hexToText = (hex: string): string => {
    let text = ''
    for (let index = 0; index + 4 <= hex.length; index += 4) {
      const code = Number.parseInt(hex.slice(index, index + 4), 16)
      if (Number.isFinite(code) && code > 0) {
        text += String.fromCharCode(code)
      }
    }
    return text
  }
  for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const code = Number.parseInt(pair[1], 16)
      if (Number.isFinite(code)) {
        map.set(code, hexToText(pair[2]))
      }
    }
  }
  for (const block of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of block[1].split('\n')) {
      const arrayForm = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[(.*?)]/.exec(line)
      if (arrayForm) {
        const low = Number.parseInt(arrayForm[1], 16)
        const items = [...arrayForm[3].matchAll(/<([0-9A-Fa-f]+)>/g)]
        items.forEach((item, offset) => {
          if (Number.isFinite(low)) {
            map.set(low + offset, hexToText(item[1]))
          }
        })
        continue
      }
      const rangeForm = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/.exec(line)
      if (!rangeForm) {
        continue
      }
      const low = Number.parseInt(rangeForm[1], 16)
      const high = Number.parseInt(rangeForm[2], 16)
      const dst = Number.parseInt(rangeForm[3], 16)
      if (![low, high, dst].every((value) => Number.isFinite(value)) || high < low) {
        continue
      }
      // 目标可能是多个 UTF-16 单元：按目标长度步进，区间长度有硬上限（防畸形 CMap 卡住）
      const step = Math.max(1, Math.ceil(rangeForm[3].length / 4))
      for (let code = low; code <= high && code - low < 65536; code += 1) {
        map.set(code, String.fromCharCode(dst + (code - low) * step))
      }
    }
  }
  return map
}

/** 读一个字体对象 → 解码能力 + 可信度 + 判定依据（detail 里会带上，方便查「为什么没抽到」） */
export const buildFont = async (
  object: PdfObject,
  objects: Map<number, PdfObject>,
  inflateRaw: (bytes: Uint8Array) => Promise<Uint8Array>
): Promise<PdfFont> => {
  const dict = object.dict
  const base = /\/BaseFont\s*\/([A-Za-z0-9._+-]+)/.exec(dict)?.[1] ?? ''
  const subtype = nameValue(dict, 'Subtype') ?? ''
  const encoding = nameValue(dict, 'Encoding') ?? ''
  const toUnicodeNumber = indirect(dict, 'ToUnicode')
  const toUnicodeObject = toUnicodeNumber === undefined ? undefined : objects.get(toUnicodeNumber)
  let toUnicode: Map<number, string> | undefined
  if (toUnicodeObject?.stream) {
    const decoded = await decodeStream(toUnicodeObject.stream, inflateRaw)
    if (decoded) {
      const parsed = parseToUnicode(latin1(decoded))
      toUnicode = parsed.size > 0 ? parsed : undefined
    }
  }
  // Type0（CID 字体）：Identity 的码位是字形号，只有 ToUnicode / UCS2 才映得回文字
  if (subtype === 'Type0' || /CIDFont/.test(dict)) {
    if (toUnicode) {
      return { codeBytes: 2, trusted: true, toUnicode, base, reason: 'Type0+ToUnicode' }
    }
    if (/UCS2/.test(encoding)) {
      return { codeBytes: 2, trusted: true, ucs2: true, base, reason: 'Type0 ' + encoding }
    }
    // 预定义中文 CMap（GBK-EUC-H / EUC-CN / BIG5-EUC-H / CNS-EUC-H…）：字符串字节本身就是
    // GBK / Big5 编码的汉字，整段交给 TextDecoder 就能解回去 —— 早年 Word 用
    // STSong-Light / SimSun 导出的中文 PDF 全是这个形态，之前在这里一律判「不可信」是错的。
    const cjk = cjkDecoder(encoding)
    if (cjk) {
      return { codeBytes: 'var', trusted: true, decoder: cjk, base, reason: 'Type0 预定义 CJK CMap ' + encoding }
    }
    return {
      codeBytes: 2,
      trusted: false,
      base,
      reason: 'Type0 ' + (encoding || '未知编码') + ' 无 ToUnicode',
    }
  }
  if (toUnicode) {
    return { codeBytes: 1, trusted: true, toUnicode, base, reason: '简单字体+ToUnicode' }
  }
  const decoder = cjkDecoder(encoding)
  if (decoder) {
    return { codeBytes: 'var', trusted: true, decoder, base, reason: 'CJK 预定义 CMap ' + encoding }
  }
  if (!encoding || TRUSTED_SIMPLE_ENCODINGS.has(encoding)) {
    return {
      codeBytes: 1,
      trusted: true,
      single: simpleFontTable(),
      base,
      reason: encoding || '默认单字节编码',
    }
  }
  return { codeBytes: 1, trusted: false, base, reason: '不认识的编码 ' + encoding }
}

/** 字体码 → 文字：不可信的字体由调用方提前丢掉，这里只管解 */
export const decodeFontBytes = (font: PdfFont, bytes: number[]): string => {
  if (font.codeBytes === 'var') {
    if (!font.decoder) {
      return ''
    }
    try {
      return font.decoder.decode(Uint8Array.from(bytes))
    } catch {
      return ''
    }
  }
  if (font.codeBytes === 2) {
    let text = ''
    for (let index = 0; index + 1 < bytes.length; index += 2) {
      const code = (bytes[index] << 8) | bytes[index + 1]
      if (font.ucs2) {
        if (code !== 0) {
          text += String.fromCharCode(code)
        }
        continue
      }
      const mapped = font.toUnicode?.get(code)
      if (mapped) {
        text += mapped
      }
    }
    return text
  }
  let text = ''
  for (const byte of bytes) {
    if (font.toUnicode) {
      const mapped = font.toUnicode.get(byte)
      if (mapped) {
        text += mapped
      }
      continue
    }
    text += font.single?.[byte] ?? ''
  }
  return text
}

/** PDF 词法里字符串 / 名字的定界符 */
const isDelimiter = (char: string): boolean =>
  char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' ||
  char === '\0' || char === '(' || char === ')' || char === '<' || char === '>' ||
  char === '[' || char === ']' || char === '{' || char === '}' || char === '/' || char === '%'

type Token =
  | { kind: 'string'; bytes: number[] }
  | { kind: 'name'; value: string }
  | { kind: 'array'; items: (number[] | number)[] }
  | { kind: 'op'; value: string }
  | { kind: 'skip' }

/** 读一个 () 字面串（转义、嵌套括号、八进制），返回字节与结束位置 */
const readLiteralString = (source: string, from: number): { bytes: number[]; next: number } => {
  const bytes: number[] = []
  let index = from + 1
  let depth = 1
  while (index < source.length) {
    const char = source[index]
    if (char === '\\') {
      const next = source[index + 1]
      if (next >= '0' && next <= '7') {
        let octal = ''
        let cursor = index + 1
        while (cursor < source.length && octal.length < 3 && source[cursor] >= '0' && source[cursor] <= '7') {
          octal += source[cursor]
          cursor += 1
        }
        bytes.push(Number.parseInt(octal, 8) & 0xff)
        index = cursor
        continue
      }
      if (next === 'n') {
        bytes.push(0x0a)
      } else if (next === 'r') {
        bytes.push(0x0d)
      } else if (next === 't') {
        bytes.push(0x09)
      } else if (next === 'b') {
        bytes.push(0x08)
      } else if (next === 'f') {
        bytes.push(0x0c)
      } else if (next === '\n' || next === '\r') {
        // 行继续符：不产生字符
      } else {
        bytes.push((next ?? '').charCodeAt(0) & 0xff)
      }
      index += 2
      continue
    }
    if (char === '(') {
      depth += 1
      bytes.push(0x28)
      index += 1
      continue
    }
    if (char === ')') {
      depth -= 1
      index += 1
      if (depth === 0) {
        break
      }
      bytes.push(0x29)
      continue
    }
    bytes.push(char.charCodeAt(0) & 0xff)
    index += 1
  }
  return { bytes, next: index }
}

const hexToBytes = (hex: string): number[] => {
  const bytes: number[] = []
  const clean = hex.length % 2 === 0 ? hex : hex + '0'
  for (let index = 0; index + 1 < clean.length; index += 2) {
    const byte = Number.parseInt(clean.slice(index, index + 2), 16)
    if (Number.isFinite(byte)) {
      bytes.push(byte)
    }
  }
  return bytes
}

/** 内容流词法分析：只区分「字符串 / 名字 / 数组 / 操作符 / 跳过」 */
const tokenizeContent = (source: string): Token[] => {
  const tokens: Token[] = []
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === '%') {
      while (index < source.length && source[index] !== '\n') {
        index += 1
      }
      continue
    }
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n' || char === '\f' || char === '\0') {
      index += 1
      continue
    }
    if (char === '(') {
      const read = readLiteralString(source, index)
      tokens.push({ kind: 'string', bytes: read.bytes })
      index = read.next
      continue
    }
    if (char === '<' && source[index + 1] === '<') {
      // 内联字典（BDC 标记）：整段跳过，里面可能带 () 字符串
      let depth = 1
      index += 2
      while (index < source.length && depth > 0) {
        if (source.startsWith('<<', index)) {
          depth += 1
          index += 2
          continue
        }
        if (source.startsWith('>>', index)) {
          depth -= 1
          index += 2
          if (depth === 0) {
            break
          }
          continue
        }
        if (source[index] === '(') {
          index = readLiteralString(source, index).next
          continue
        }
        index += 1
      }
      tokens.push({ kind: 'skip' })
      continue
    }
    if (char === '<') {
      const end = source.indexOf('>', index + 1)
      const stop = end < 0 ? source.length : end
      tokens.push({ kind: 'string', bytes: hexToBytes(source.slice(index + 1, stop)) })
      index = end < 0 ? source.length : end + 1
      continue
    }
    if (char === '[') {
      const items: (number[] | number)[] = []
      index += 1
      while (index < source.length && source[index] !== ']') {
        const current = source[index]
        if (current === '(') {
          const read = readLiteralString(source, index)
          items.push(read.bytes)
          index = read.next
          continue
        }
        if (current === '<' && source[index + 1] !== '<') {
          const end = source.indexOf('>', index + 1)
          const stop = end < 0 ? source.length : end
          items.push(hexToBytes(source.slice(index + 1, stop)))
          index = end < 0 ? source.length : end + 1
          continue
        }
        if (/[-+.0-9]/.test(current)) {
          const start = index
          index += 1
          while (index < source.length && /[-+.0-9eE]/.test(source[index])) {
            index += 1
          }
          const value = Number.parseFloat(source.slice(start, index))
          if (Number.isFinite(value)) {
            items.push(value)
          }
          continue
        }
        index += 1
      }
      index += 1
      tokens.push({ kind: 'array', items })
      continue
    }
    if (char === '/') {
      const start = index + 1
      index += 1
      while (index < source.length && !isDelimiter(source[index])) {
        index += 1
      }
      tokens.push({ kind: 'name', value: source.slice(start, index) })
      continue
    }
    if (/[0-9.+-]/.test(char)) {
      index += 1
      while (index < source.length && /[0-9.+-]/.test(source[index])) {
        index += 1
      }
      tokens.push({ kind: 'skip' })
      continue
    }
    const start = index
    while (index < source.length && !isDelimiter(source[index])) {
      index += 1
    }
    if (index === start) {
      index += 1
      continue
    }
    tokens.push({ kind: 'op', value: source.slice(start, index) })
  }
  return tokens
}

export type ContentText = {
  /** 按行拼好的正文（已经丢掉不可信字体的段） */
  lines: string[]
  /** 被丢掉的字节数（不可信字体 / 认不出的字体）：> 0 时要告诉用户「可能缺内容」 */
  droppedBytes: number
  /** 内容里出现过文本算子：有它但没有行 = 全被丢掉 → 判不可信而不是判空 */
  sawTextOperator: boolean
}

/**
 * 解释文本算子：Tj、TJ、单引号与双引号（换行 + 输出），以及换行定位 Td / TD / T* / BT / ET。
 * 版式（字距、分栏、旋转）一概不管：只保证「同一行内的字按内容流顺序拼在一起」。
 */
export const textFromContent = (
  content: string,
  resolveFont: (name: string) => PdfFont | undefined
): ContentText => {
  const tokens = tokenizeContent(content)
  const lines: string[] = []
  let line = ''
  let font: PdfFont | undefined
  let droppedBytes = 0
  let sawTextOperator = false
  let operands: Token[] = []
  const flush = () => {
    const text = line.replace(/\s+$/g, '')
    if (text) {
      lines.push(text)
    }
    line = ''
  }
  const emit = (bytes: number[]) => {
    if (bytes.length === 0) {
      return
    }
    if (!font || !font.trusted) {
      droppedBytes += bytes.length
      return
    }
    line += decodeFontBytes(font, bytes)
  }
  const lastString = (): number[] | undefined => {
    for (let index = operands.length - 1; index >= 0; index -= 1) {
      const token = operands[index]
      if (token.kind === 'string') {
        return token.bytes
      }
    }
    return undefined
  }
  for (const token of tokens) {
    if (token.kind !== 'op') {
      if (token.kind !== 'skip') {
        operands.push(token)
      }
      continue
    }
    const operator = token.value
    switch (operator) {
      case 'Tf': {
        const name = operands.find(
          (item): item is { kind: 'name'; value: string } => item.kind === 'name'
        )
        // 解析不到字体就把后面的文字当作不可信（宁缺毋乱）
        font = name ? resolveFont(name.value) : undefined
        break
      }
      case 'Tj':
        sawTextOperator = true
        emit(lastString() ?? [])
        break
      case 'TJ': {
        sawTextOperator = true
        const array = operands.find(
          (item): item is { kind: 'array'; items: (number[] | number)[] } => item.kind === 'array'
        )
        if (array) {
          for (const item of array.items) {
            if (Array.isArray(item)) {
              emit(item)
            } else if (item < -180) {
              // 大幅负字距当作空格（TJ 用它模拟词间空白）
              line += ' '
            }
          }
        }
        break
      }
      case "'":
      case '"':
        sawTextOperator = true
        flush()
        emit(lastString() ?? [])
        break
      case 'Td':
      case 'TD':
      case 'T*':
      case 'BT':
      case 'ET':
        flush()
        break
      default:
        break
    }
    operands = []
  }
  flush()
  return { lines, droppedBytes, sawTextOperator }
}
