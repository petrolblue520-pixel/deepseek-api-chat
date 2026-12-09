import { failText, okText, type ExtractDeps, type ExtractOutcome } from './types.js'
import {
  attrOf,
  childrenOf,
  descendantOf,
  isElement,
  isText,
  parseXml,
  type XmlElement,
} from './xmlScan.js'
import { defaultInflateRaw, readEntryText, readZip, type ZipArchive } from './zipReader.js'

/**
 * .docx：ZIP + WordprocessingML。
 *
 * 读法（都是 Word 真实写出来的结构，不是我们假定的）：
 * - 正文在 `word/document.xml` 的 `w:body` 下，段落 `w:p`、表格 `w:tbl`/`w:tr`/`w:tc`；
 * - 标题不是标签而是样式：`w:pPr/w:pStyle`（`Heading1`、`标题 1`）或 `w:pPr/w:outlineLvl` → 转成 `#` 前缀，
 *   模型才分得出层级；
 * - 列表也是样式：`w:pPr/w:numPr` → 转成 `- ` 并按 `w:ilvl` 缩进；
 * - 表格**逐行成行、单元格用 ` | ` 分隔**，绝不抽成一坨；
 * - 图片（`w:drawing`/`w:pict`）里没有 `w:t`，天然跳过且不报错 —— 「有图的 docx 要能抽文字」；
 * - 域代码（`w:instrText`）与删除痕迹（`w:delText`）不是正文，跳过。
 *
 * 页眉页脚 / 脚注尾注本轮不并进来（它们会打乱正文顺序，且绝大多数提问不需要）。
 */

/** 段落里的文字：w:t 正文、w:tab 制表符、w:br 换行；图片与域代码跳过 */
const runText = (node: XmlElement): string => {
  let text = ''
  for (const child of node.children) {
    if (isText(child)) {
      continue
    }
    switch (child.name) {
      case 'w:t':
      case 'a:t':
      case 't':
        text += children0Text(child)
        break
      case 'w:tab':
        text += '\t'
        break
      case 'w:br':
      case 'w:cr':
        text += '\n'
        break
      case 'w:noBreakHyphen':
        text += '-'
        break
      case 'w:instrText':
      case 'w:delText':
      case 'w:drawing':
      case 'w:pict':
      case 'mc:AlternateContent':
        break
      default:
        text += runText(child)
        break
    }
  }
  return text
}

/** 文本节点的直接内容（`<w:t>字</w:t>` 只有一层文本） */
const children0Text = (node: XmlElement): string =>
  node.children.map((child) => (isText(child) ? child.text : '')).join('')

/** 标题层级：优先 outlineLvl，其次样式名（英文 Heading1 / 中文「标题 1」） */
const headingLevel = (paragraph: XmlElement): number => {
  const properties = paragraph.children.find(
    (child): child is XmlElement => isElement(child) && child.name === 'w:pPr'
  )
  if (!properties) {
    return 0
  }
  const outline = descendantOf(properties, 'w:outlineLvl')
  if (outline) {
    const level = Number.parseInt(attrOf(outline, 'w:val'), 10)
    if (Number.isFinite(level) && level >= 0 && level < 9) {
      return level + 1
    }
  }
  const style = attrOf(descendantOf(properties, 'w:pStyle') ?? properties, 'w:val')
  const matched = /^(?:heading|标题|标题\s)(\d)/i.exec(style.replace(/\s+$/g, ''))
  if (matched) {
    return Number.parseInt(matched[1], 10)
  }
  return /标题|title|heading/i.test(style) ? 1 : 0
}

/** 列表层级：有 numPr 才算列表项，ilvl 决定缩进 */
const listIndent = (paragraph: XmlElement): number | undefined => {
  const numbering = descendantOf(paragraph, 'w:numPr')
  if (!numbering) {
    return undefined
  }
  const level = Number.parseInt(attrOf(descendantOf(numbering, 'w:ilvl') ?? numbering, 'w:val'), 10)
  return Number.isFinite(level) && level > 0 ? level : 0
}

const paragraphLine = (paragraph: XmlElement): string => {
  const body = runText(paragraph).replace(/\u00a0/g, ' ').trim()
  if (!body) {
    return ''
  }
  const level = headingLevel(paragraph)
  if (level > 0) {
    return `${'#'.repeat(level)} ${body}`
  }
  const indent = listIndent(paragraph)
  if (indent !== undefined) {
    return `${'  '.repeat(indent)}- ${body}`
  }
  return body
}

/** 表格：逐行输出，单元格用 ` | ` 分隔（一行一行，绝不并成一坨） */
const tableLines = (table: XmlElement): string[] => {
  const lines: string[] = []
  for (const row of childrenOf(table, 'w:tr')) {
    const cells = childrenOf(row, 'w:tc').map((cell) =>
      childrenOf(cell, 'w:p')
        .map((paragraph) => paragraphLine(paragraph))
        .filter(Boolean)
        .join(' ')
    )
    if (cells.length > 0) {
      lines.push(cells.join(' | '))
    }
  }
  return lines
}

/** 正文块的顺序遍历：段落、表格、内容控件（w:sdt 里包着真正的段落） */
const walkBlocks = (node: XmlElement, out: string[]) => {
  for (const child of node.children) {
    if (!isElement(child)) {
      continue
    }
    if (child.name === 'w:p') {
      const line = paragraphLine(child)
      if (line) {
        out.push(line)
      }
      continue
    }
    if (child.name === 'w:tbl') {
      const lines = tableLines(child)
      if (lines.length > 0) {
        out.push(...lines)
      }
      continue
    }
    // w:sdt（内容控件）、w:body 之外的容器：继续往里找，顺序不变
    walkBlocks(child, out)
  }
}

/** 必需部件缺失（真 zip 但没有 word/document.xml）→ 明确「没抽到」，不抛栈 */
const readPart = async (
  bytes: Uint8Array,
  zip: ZipArchive,
  name: string,
  inflate: (bytes: Uint8Array) => Promise<Uint8Array>
): Promise<string | undefined> => {
  try {
    return await readEntryText(bytes, zip, name, inflate)
  } catch {
    return undefined
  }
}

export const extractDocx = async (
  bytes: Uint8Array,
  deps: ExtractDeps = {}
): Promise<ExtractOutcome> => {
  const archive = readZip(bytes)
  if (!archive.ok) {
    return failText('docx', 'broken-archive', archive.detail)
  }
  const inflate = deps.inflateRaw ?? defaultInflateRaw
  const source = await readPart(bytes, archive.zip, 'word/document.xml', inflate)
  if (source === undefined) {
    return failText('docx', 'missing-part', 'word/document.xml')
  }
  const lines: string[] = []
  for (const root of parseXml(source)) {
    const body = root.name === 'w:body' ? root : descendantOf(root, 'w:body')
    walkBlocks(body ?? root, lines)
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) {
    return failText('docx', 'empty')
  }
  return okText('docx', text)
}
