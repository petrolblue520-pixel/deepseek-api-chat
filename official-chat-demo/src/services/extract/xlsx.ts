import { failText, okText, type ExtractDeps, type ExtractOutcome } from './types.js'
import { attrOf, childrenOf, descendantOf, descendantsOf, parseXml, textOf, type XmlElement } from './xmlScan.js'
import { defaultInflateRaw, listEntries, readEntryText, readZip, type ZipArchive } from './zipReader.js'

/**
 * .xlsx：ZIP + SpreadsheetML。
 *
 * 单元格文本有三种存法，都支持：
 * - `t="s"` → 共享字符串表 `xl/sharedStrings.xml` 的第 N 条（Office 最常见）；
 * - `t="inlineStr"` → 值直接写在 `<is><t>…</t></is>`；
 * - 其余（数字 / 公式缓存值 `t="str"` / 布尔）→ 直接取 `<v>`。
 * 工作表**按 workbook.xml 里的顺序**输出，并用 rels 把 `r:id` 解析到真正的 `xl/worksheets/sheetN.xml`
 * （顺序与文件名不一致的表很常见，按文件名下标会串表）。
 * 每行一行、单元格用 ` | ` 分隔；每个工作表前面给一行 `## 工作表：表名`。
 */

const readPart = async (
  bytes: Uint8Array,
  zip: ZipArchive,
  name: string,
  inflate: (bytes: Uint8Array) => Promise<Uint8Array>
): Promise<string | undefined> => {
  if (!zip.byName.has(name)) {
    return undefined
  }
  try {
    return await readEntryText(bytes, zip, name, inflate)
  } catch {
    // 单个部件解不出来不该让整份表格失败：当作没有这一部分
    return undefined
  }
}

/** 共享字符串表：每个 <si> 一条，内部可能有多个 <t>（富文本分段） */
const sharedStrings = (source: string): string[] => {
  const out: string[] = []
  for (const root of parseXml(source)) {
    for (const item of childrenOf(root, 'si')) {
      out.push(
        descendants(item, 't')
          .map((node) => textOf(node))
          .join('')
          .trim()
      )
    }
  }
  return out
}

const descendants = (element: XmlElement, name: string): XmlElement[] => descendantsOf(element, name)

/** workbook.xml + rels → 「表名 → 部件路径」，顺序即工作表标签顺序 */
const sheetTargets = (
  workbookSource: string,
  relsSource: string | undefined
): { name: string; path: string }[] => {
  const roots = parseXml(workbookSource)
  const sheetRoot = roots
    .map((root) => (root.name === 'workbook' ? root : descendantOf(root, 'workbook')))
    .find((root): root is XmlElement => root !== undefined)
  if (!sheetRoot) {
    return []
  }
  const sheets = childrenOf(descendantOf(sheetRoot, 'sheets') ?? sheetRoot, 'sheet')
  const rels = new Map<string, string>()
  if (relsSource) {
    for (const root of parseXml(relsSource)) {
      for (const rel of childrenOf(root, 'Relationship')) {
        const id = attrOf(rel, 'Id')
        const target = attrOf(rel, 'Target')
        if (id && target) {
          rels.set(id, target)
        }
      }
    }
  }
  return sheets.map((sheet) => {
    const name = attrOf(sheet, 'name') || '工作表'
    const reference = attrOf(sheet, 'r:id') || attrOf(sheet, 'id')
    const target = rels.get(reference)
    // rels 里的 Target 可能写成 `worksheets/sheet1.xml` 或 `/xl/worksheets/sheet1.xml`
    const path = target === undefined ? '' : target.startsWith('/') ? target.slice(1) : `xl/${target}`
    return { name, path }
  })
}

/** 一个工作表 → 逐行的文本 */
const sheetLines = (source: string, shared: string[]): string[] => {
  const lines: string[] = []
  const roots = parseXml(source)
  const root = roots[0]
  if (!root) {
    return lines
  }
  const data = descendantOf(root, 'sheetData') ?? root
  for (const row of childrenOf(data, 'row')) {
    const cells: string[] = []
    for (const cell of childrenOf(row, 'c')) {
      const type = attrOf(cell, 't')
      let value = ''
      if (type === 'inlineStr') {
        const inline = descendantOf(cell, 'is')
        value = inline
          ? descendants(inline, 't')
              .map((node) => textOf(node))
              .join('')
          : ''
      } else if (type === 's') {
        const index = Number.parseInt(textOf(descendantOf(cell, 'v') ?? cell).trim(), 10)
        value = Number.isFinite(index) && index >= 0 && index < shared.length ? shared[index] : ''
      } else {
        value = textOf(descendantOf(cell, 'v') ?? cell)
      }
      cells.push(value.trim())
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') {
      cells.pop()
    }
    if (cells.length > 0 && cells.some((cell) => cell !== '')) {
      lines.push(cells.join(' | '))
    }
  }
  return lines
}

const sheetNumber = (name: string): number => {
  const matched = /(\d+)\.xml$/.exec(name)
  return matched ? Number.parseInt(matched[1], 10) : Number.MAX_SAFE_INTEGER
}

export const extractXlsx = async (
  bytes: Uint8Array,
  deps: ExtractDeps = {}
): Promise<ExtractOutcome> => {
  const archive = readZip(bytes)
  if (!archive.ok) {
    return failText('xlsx', 'broken-archive', archive.detail)
  }
  const inflate = deps.inflateRaw ?? defaultInflateRaw
  const zip = archive.zip
  const sharedSource = await readPart(bytes, zip, 'xl/sharedStrings.xml', inflate)
  const shared = sharedSource === undefined ? [] : sharedStrings(sharedSource)
  const workbookSource = await readPart(bytes, zip, 'xl/workbook.xml', inflate)
  const relsSource = await readPart(bytes, zip, 'xl/_rels/workbook.xml.rels', inflate)
  const sheets =
    workbookSource === undefined
      ? []
      : sheetTargets(workbookSource, relsSource).filter((sheet) => sheet.path && zip.byName.has(sheet.path))
  // 退路：workbook.xml 读不出来或 rels 对不上时，直接按 worksheets/sheetN.xml 的数字顺序读
  const fallback = sheets.length > 0 ? [] : listEntries(zip, 'xl/worksheets/sheet').slice().sort((left, right) => sheetNumber(left) - sheetNumber(right)).map((path) => ({ name: path.replace(/^.*\//, '').replace(/\.xml$/, ''), path }))
  const targets = sheets.length > 0 ? sheets : fallback
  if (targets.length === 0) {
    return failText('xlsx', 'missing-part', 'xl/worksheets/sheetN.xml')
  }
  const blocks: string[] = []
  for (const sheet of targets) {
    await deps.yield?.()
    const source = await readPart(bytes, zip, sheet.path, inflate)
    if (source === undefined) {
      continue
    }
    const lines = sheetLines(source, shared)
    if (lines.length === 0) {
      continue
    }
    blocks.push([`## 工作表：${sheet.name}`, ...lines].join('\n'))
  }
  const text = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) {
    return failText('xlsx', 'empty')
  }
  return okText('xlsx', text)
}
