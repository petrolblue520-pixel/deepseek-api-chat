import { failText, okText, type ExtractDeps, type ExtractOutcome } from './types.js'
import { childrenOf, isElement, isText, parseXml, type XmlElement } from './xmlScan.js'
import { defaultInflateRaw, listEntries, readEntryText, readZip } from './zipReader.js'

/**
 * .pptx：ZIP + PresentationML。
 *
 * 每页一个 `ppt/slides/slideN.xml`（**按 N 的数字排序**，不能按字符串排，否则 slide10 排在 slide2 前）。
 * 文本在 DrawingML 的 `a:t` 里，按 `a:p` 成段；表格 `a:tbl`/`a:tr`/`a:tc` 逐行输出，
 * 与 docx 一条口径（「表格不许抽成一坨」）。页与页之间插入 `## 第 N 页`，模型才知道有分页。
 *
 * 已知边界：XML 里的形状顺序是 **z 序**（叠放次序）而不是视觉阅读顺序，
 * 同一页里两个左右并排的文本框可能与我们看到的顺序不同 —— 尽力而为，不做版面重建。
 * 演讲者备注（`ppt/notesSlides/`）本轮不并入。
 */

/** 段落内全部 a:t 文本（顺序即 XML 顺序） */
const paragraphText = (paragraph: XmlElement): string => {
  let text = ''
  const walk = (node: XmlElement) => {
    for (const child of node.children) {
      if (isText(child)) {
        continue
      }
      if (child.name === 'a:t') {
        text += child.children.map((each) => (isText(each) ? each.text : '')).join('')
        continue
      }
      if (child.name === 'a:tab') {
        text += '\t'
        continue
      }
      if (child.name === 'a:br') {
        text += ' '
        continue
      }
      walk(child)
    }
  }
  walk(paragraph)
  return text.replace(/\u00a0/g, ' ').trim()
}

/** 单元格里的段落：真实 PPT 里 a:p 挂在 a:tc/a:txBody 下面（不是 a:tc 的直接子节点） */
const cellParagraphs = (cell: XmlElement): XmlElement[] => {
  const bodies = childrenOf(cell, 'a:txBody')
    .flatMap((body) => childrenOf(body, 'a:p'))
    .concat(childrenOf(cell, 'a:p'))
  return bodies
}

/** 表格：逐行、单元格用 ` | ` 分隔 */
const tableLines = (table: XmlElement): string[] => {
  const lines: string[] = []
  for (const row of childrenOf(table, 'a:tr')) {
    const cells = childrenOf(row, 'a:tc')
      .map((cell) =>
        cellParagraphs(cell)
          .map(paragraphText)
          .filter(Boolean)
          .join(' ')
      )
      .filter((cell) => cell !== '')
    if (cells.length > 0) {
      lines.push(cells.join(' | '))
    }
  }
  return lines
}

/** 按文档顺序收集一页里的段落与表格行 */
const slideLines = (root: XmlElement): string[] => {
  const lines: string[] = []
  const walk = (node: XmlElement) => {
    for (const child of node.children) {
      if (!isElement(child)) {
        continue
      }
      if (child.name === 'a:tbl') {
        lines.push(...tableLines(child))
        continue
      }
      if (child.name === 'a:p') {
        const text = paragraphText(child)
        if (text) {
          lines.push(text)
        }
        continue
      }
      walk(child)
    }
  }
  walk(root)
  return lines
}

/** slide12 → 12；取不到数字的排在最后 */
const slideNumber = (name: string): number => {
  const matched = /(\d+)\.xml$/.exec(name)
  return matched ? Number.parseInt(matched[1], 10) : Number.MAX_SAFE_INTEGER
}

export const extractPptx = async (
  bytes: Uint8Array,
  deps: ExtractDeps = {}
): Promise<ExtractOutcome> => {
  const archive = readZip(bytes)
  if (!archive.ok) {
    return failText('pptx', 'broken-archive', archive.detail)
  }
  const inflate = deps.inflateRaw ?? defaultInflateRaw
  const names = listEntries(archive.zip, 'ppt/slides/slide')
    .slice()
    .sort((left, right) => slideNumber(left) - slideNumber(right) || left.localeCompare(right))
  if (names.length === 0) {
    return failText('pptx', 'missing-part', 'ppt/slides/slideN.xml')
  }
  const blocks: string[] = []
  for (const [index, name] of names.entries()) {
    await deps.yield?.()
    let source: string | undefined
    try {
      source = await readEntryText(bytes, archive.zip, name, inflate)
    } catch {
      source = undefined
    }
    if (source === undefined) {
      continue
    }
    const lines: string[] = []
    for (const root of parseXml(source)) {
      lines.push(...slideLines(root))
    }
    if (lines.length === 0) {
      continue
    }
    blocks.push([`## 第 ${index + 1} 页（${name.replace('ppt/slides/', '')}）`, ...lines].join('\n'))
  }
  const text = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) {
    return failText('pptx', 'empty')
  }
  return okText('pptx', text)
}
