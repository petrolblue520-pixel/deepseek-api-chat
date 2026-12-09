import { failText, okText, type ExtractDeps, type ExtractOutcome } from './types.js'
import {
  expandObjectStreams,
  decodeStream,
  indirect,
  indirectArray,
  inlineDict,
  latin1,
  MAX_PDF_BYTES,
  nameReferences,
  scanObjects,
  type PdfObject,
} from './pdf.js'
import { buildFont, textFromContent, type PdfFont } from './pdfFonts.js'
import { defaultInflateRaw } from './zipReader.js'
import { maybeYield } from './plainText.js'

/**
 * PDF 流水线：对象层（pdf.ts）+ 字体与文本算子（pdfFonts.ts）→ 正文，或者「明确没抽到」。
 *
 * 判定顺序（**这一步决定用户看到正文还是看到可操作说明**）：
 * 1. 没有 %PDF 头 / 体积超上限 → unsupported-format（不硬试）；
 * 2. 一个对象都扫不出来 → broken-archive；
 * 3. 没有文本算子（扫描件典型）→ empty；
 * 4. 有文本算子但全被丢（字体不可信）或解出来是乱码 → unreliable-text；
 * 5. 解出可靠文字 → 正文（有丢段时带一句「可能不完整」的 note）。
 */

/** 只处理这个体积以内的 PDF（在 pdf.ts 里导出，界面上也要用它解释原因） */
export { MAX_PDF_BYTES } from './pdf.js'

export type TextQuality = {
  /** 汉字 / 假名 / 谚文 / 拉丁字母 / 数字 */
  letters: number
  /** 控制符、替换符、私用区这类「一看就不是正文」的字符 */
  junk: number
  /** junk / (letters + junk) */
  ratio: number
  /** 出现最多的那个字符占 letters 的比例：CID 当单字节解时会一个字符刷屏 */
  repeatRatio: number
}

/** 文本质量评估：用于「抽出来的到底是不是人话」，而不是只看有没有字节 */
export const assessText = (text: string): TextQuality => {
  let letters = 0
  let junk = 0
  const counts = new Map<number, number>()
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code === 0xfffd) {
      junk += 1
      continue
    }
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff)
    const isSyllabic = (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)
    const isLatin = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    const isDigit = code >= 0x30 && code <= 0x39
    if (isCjk || isSyllabic || isLatin || isDigit) {
      letters += 1
      counts.set(code, (counts.get(code) ?? 0) + 1)
      continue
    }
    if (
      code <= 0x08 ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0xe000 && code <= 0xf8ff)
    ) {
      junk += 1
    }
  }
  let top = 0
  for (const value of counts.values()) {
    if (value > top) {
      top = value
    }
  }
  const total = letters + junk
  return {
    letters,
    junk,
    ratio: total === 0 ? 0 : junk / total,
    repeatRatio: letters === 0 ? 0 : top / letters,
  }
}

/** 乱码阈值： junk 占比、以及「同一个字符刷屏」的比例 */
const JUNK_RATIO_LIMIT = 0.3
const REPEAT_RATIO_LIMIT = 0.62

/** 页序：从 /Count 最大的 /Type/Pages 当根，按 /Kids 递归；解析不出来时退回文件顺序 */
const pageOrder = (objects: Map<number, PdfObject>): number[] => {
  const pageNumbers: number[] = []
  const pagesTree: { number: number; count: number; kids: number[] }[] = []
  for (const [number, object] of objects) {
    if (/\/Type\s*\/Pages\b/.test(object.dict)) {
      const count = Number.parseInt(/\/Count\s+(\d+)/.exec(object.dict)?.[1] ?? '0', 10)
      pagesTree.push({ number, count: Number.isFinite(count) ? count : 0, kids: indirectArray(object.dict, 'Kids') })
      continue
    }
    if (/\/Type\s*\/Page[^sA-Za-z]/.test(object.dict) || /\/Type\s*\/Page$/.test(object.dict)) {
      pageNumbers.push(number)
    }
  }
  if (pagesTree.length > 0 && pageNumbers.length > 0) {
    pagesTree.sort((left, right) => right.count - left.count || left.number - right.number)
    const ordered: number[] = []
    const seen = new Set<number>()
    const walk = (number: number, depth: number) => {
      if (seen.has(number) || depth > 32) {
        return
      }
      const node = pagesTree.find((item) => item.number === number)
      if (node) {
        seen.add(number)
        for (const kid of node.kids) {
          walk(kid, depth + 1)
        }
        return
      }
      if (pageNumbers.includes(number)) {
        seen.add(number)
        ordered.push(number)
      }
    }
    walk(pagesTree[0].number, 0)
    // 树里没走到的页（结构不完整的文件）仍然按文件顺序补在后面，别直接丢内容
    for (const number of pageNumbers) {
      if (!seen.has(number)) {
        ordered.push(number)
      }
    }
    if (ordered.length > 0) {
      return ordered
    }
  }
  return pageNumbers
}

/** 这一页的「资源名 → 字体」：/Resources 可能是内联字典、间接引用，或从 /Parent 继承 */
const pageFontReferences = (
  page: PdfObject,
  objects: Map<number, PdfObject>
): Map<string, number> => {
  const out = new Map<string, number>()
  let current: PdfObject | undefined = page
  let depth = 0
  while (current && depth < 8) {
    let resources = inlineDict(current.dict, 'Resources')
    if (!resources) {
      const number = indirect(current.dict, 'Resources')
      const referenced = number === undefined ? undefined : objects.get(number)
      resources = referenced ? referenced.dict : undefined
    }
    if (resources) {
      const fontsSource = inlineDict(resources, 'Font') ?? resources
      for (const [name, number] of nameReferences(fontsSource)) {
        if (!out.has(name)) {
          out.set(name, number)
        }
      }
      if (out.size > 0) {
        return out
      }
    }
    const parent = indirect(current.dict, 'Parent')
    current = parent === undefined ? undefined : objects.get(parent)
    depth += 1
  }
  return out
}

export const extractPdf = async (
  bytes: Uint8Array,
  deps: ExtractDeps = {}
): Promise<ExtractOutcome> => {
  // 两道分开的闸：**没有 %PDF 头**是「不是 PDF」；**小到装不下一个对象**才是「空文件」。
  // 门槛取 64 字节而不是 1KB：真实世界里一页英文 PDF 常常只有 600~800 字节
  // （本仓库 _test/fixtures/latin.pdf 实测 786 字节），按 1KB 拦会把真文件判成空。
  const isPdfMagic = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
  if (!isPdfMagic) {
    return failText('pdf', 'unsupported-format', 'not-a-pdf')
  }
  if (bytes.length < 64) {
    return failText('pdf', 'empty', 'too-small')
  }
  if (bytes.length > MAX_PDF_BYTES) {
    return failText('pdf', 'unsupported-format', 'too-large')
  }
  const inflateRaw = deps.inflateRaw ?? defaultInflateRaw
  const objects = scanObjects(bytes)
  if (objects.size === 0) {
    return failText('pdf', 'broken-archive', 'no-object')
  }
  await expandObjectStreams(objects, inflateRaw, deps)
  // 字体表：全文档的字体对象，按对象号缓存解码结果（同一份字体被多页复用很常见）
  const fontObjects = new Map<number, PdfObject>()
  for (const [number, object] of objects) {
    if (/\/Type\s*\/Font\b/.test(object.dict) || /\/BaseFont\s*\//.test(object.dict)) {
      fontObjects.set(number, object)
    }
  }
  const fontCache = new Map<number, PdfFont>()
  const fontFor = async (number: number): Promise<PdfFont | undefined> => {
    const cached = fontCache.get(number)
    if (cached) {
      return cached
    }
    const object = fontObjects.get(number) ?? objects.get(number)
    if (!object) {
      return undefined
    }
    const font = await buildFont(object, objects, inflateRaw)
    fontCache.set(number, font)
    return font
  }
  const pages = pageOrder(objects)
  const blocks: string[] = []
  let droppedBytes = 0
  let sawTextOperator = false
  let pageindex = 0
  const untrustedFonts = new Set<string>()
  for (const pageNumber of pages) {
    await maybeYield(deps, pageindex)
    pageindex += 1
    const page = objects.get(pageNumber)
    if (!page) {
      continue
    }
    const references = pageFontReferences(page, objects)
    // 资源名 → 已解析字体（同步表：内容流解释是同步的，所以先备好）
    const resolved = new Map<string, PdfFont>()
    for (const [name, number] of references) {
      const font = await fontFor(number)
      if (font) {
        resolved.set(name, font)
        if (!font.trusted) {
          untrustedFonts.add(font.base || name + ':' + font.reason)
        }
      }
    }
    const fallbackFonts = [...resolved.values()]
    const onlyFont = fallbackFonts.length === 1 ? fallbackFonts[0] : undefined
    const resolveFont = (name: string): PdfFont | undefined => {
      const direct = resolved.get(name)
      if (direct) {
        return direct
      }
      // 资源名对不上（继承链没解析到）且整页只有一个字体：用它
      return onlyFont
    }
    const contentNumbers = indirectArray(page.dict, 'Contents')
    if (contentNumbers.length === 0) {
      const direct = indirect(page.dict, 'Contents')
      if (direct !== undefined) {
        contentNumbers.push(direct)
      }
    }
    const lines: string[] = []
    for (const number of contentNumbers) {
      const stream = objects.get(number)?.stream
      if (!stream) {
        continue
      }
      const decoded = await decodeStream(stream, inflateRaw)
      if (!decoded) {
        continue
      }
      const result = textFromContent(latin1(decoded), resolveFont)
      lines.push(...result.lines)
      droppedBytes += result.droppedBytes
      sawTextOperator ||= result.sawTextOperator
    }
    if (lines.length === 0) {
      continue
    }
    const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    if (!body) {
      continue
    }
    blocks.push(pages.length > 1 ? `【第 ${pageindex} 页】\n${body}` : body)
  }
  const text = blocks.join('\n\n').trim()
  const fontDetail = [...untrustedFonts].slice(0, 4).join('、')
  if (!text) {
    // 有文本算子却一个字都没留下 = 字体解不出（典型：Identity-H 子集字体没有 ToUnicode）
    return sawTextOperator
      ? failText('pdf', 'unreliable-text', fontDetail || 'no-trusted-font')
      : failText('pdf', 'empty', 'no-text-layer')
  }
  const quality = assessText(text)
  if (quality.letters === 0 || quality.ratio > JUNK_RATIO_LIMIT) {
    return failText('pdf', 'unreliable-text', 'junk-ratio-' + quality.ratio.toFixed(2))
  }
  // 同一个字符刷屏：CID 码被当单字节解码的典型形态 → 判不可信
  if (quality.letters > 40 && quality.repeatRatio > REPEAT_RATIO_LIMIT) {
    return failText('pdf', 'unreliable-text', 'repeat-ratio-' + quality.repeatRatio.toFixed(2))
  }
  return okText(
    'pdf',
    text,
    droppedBytes > 0
      ? '这份 PDF 里有字体无法解码（' + (fontDetail || '未知字体') + '），正文可能不完整'
      : '尽力抽取：只解析文字层，不含版面与图片'
  )
}
