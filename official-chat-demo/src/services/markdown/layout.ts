export type MemoryEntry = { address: string; label: string; target?: string }
export type Layout =
  | { kind: 'blocks'; rows: string[][] }
  | { kind: 'memory'; entries: Array<MemoryEntry | null>; pages: boolean }
  | { kind: 'cache'; source: string; cache: string; unit: string; description: string }

const range = /^(0x[\da-f]+)\s*(?:-|~|–|—|至|到)\s*(0x[\da-f]+)$/i
const page = /^(?:第\s*[\dA-Za-z]+\s*页|(?:page|页)\s*[\dA-Za-z]+)$/i

// Derive byte counts only for explicit, inclusive hex ranges. Never turn an ellipsis into a page.
export function rangeSize(address: string) {
  const match = range.exec(address)
  if (!match || address.length > 64) {
    return ''
  }
  const n = BigInt(match[2]) - BigInt(match[1]) + 1n
  if (n <= 0n) {
    return ''
  }
  let size = n
  let index = 0
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  while (size % 1024n === 0n && index < units.length - 1) {
    size /= 1024n
    index++
  }
  return String(size) + ' ' + units[index]
}

function parseEntry(line: string, explicit: boolean): MemoryEntry | undefined {
  if (explicit && line.includes('|')) {
    const parts = line.split('|').map((s) => s.trim())
    const [address, label, target] = parts
    if (address && label && parts.length <= 3) {
      return { address, label, target }
    }
    return
  }
  const match =
    /^(0x[\da-f]+\s*(?:-|~|–|—|至|到)\s*0x[\da-f]+|第\s*[\dA-Za-z]+\s*页|(?:page|页)\s*[\dA-Za-z]+)(?:\s*[:：]\s*|\s+)(.+)$/i.exec(
      line
    )
  if (match) {
    return { address: match[1], label: match[2] }
  }
  return undefined
}

function parseBoxes(lines: string[], explicit: boolean): Layout | null {
  const rows: string[][] = []
  const separator = /^[+┌┬┐├┼┤└┴┘][-─+┌┬┐├┼┤└┴┘]+[+┌┬┐├┼┤└┴┘]$/
  const ascii = separator.test(lines[0]) && separator.test(lines[lines.length - 1])
  if (!explicit && !ascii) {
    return null
  }
  for (const line of lines) {
    if (ascii && separator.test(line)) {
      continue
    }
    if (ascii && !/^[|│].+[|│]$/.test(line)) {
      return null
    }
    const cells = line
      .replace(/^[|│]|[|│]$/g, '')
      .split(/[|│]/)
      .map((s) => s.trim())
    if (cells.length > 24 || !cells.every((s) => s && s.length <= 80)) {
      return null
    }
    rows.push(cells)
  }
  if (!rows.length || rows.length > 48 || rows.reduce((n, row) => n + row.length, 0) > 192) {
    return null
  }
  return { kind: 'blocks', rows }
}

/** Auto-detection is all-or-nothing for plain text, never a rewrite of the saved message. */
export function parseLayout(language: string, code: string): Layout | null {
  if (
    !['memory', 'blocks', 'text', 'plaintext', 'txt', ''].includes(language) ||
    code.length > 12288
  ) {
    return null
  }
  const lines = code
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!lines.length || lines.length > 100 || lines.some((s) => s.length > 200)) {
    return null
  }
  if (language === 'blocks') {
    return parseBoxes(lines, true)
  }
  const explicit = language === 'memory'
  if (!explicit) {
    const boxes = parseBoxes(lines, false)
    if (boxes) {
      return boxes
    }
    if (lines.length === 2) {
      const relation = /^(.{1,32}?)\s*是\s*(.{1,32}?)\s*的\s*(?:cache|缓存)[。.]?$/i.exec(lines[0])
      const unit = /^(.{1,24}?)\s*是\s*(?:cache|缓存)\s*中(?:的)?\s*(.{1,32})$/i.exec(lines[1])
      if (relation && unit) {
        return {
          kind: 'cache',
          cache: relation[1],
          source: relation[2],
          unit: unit[1],
          description: unit[2],
        }
      }
    }
  }
  const entries: Array<MemoryEntry | null> = []
  let count = 0
  for (const line of lines) {
    if (/^(?:\.{3,}|…+|⋮+)$/.test(line)) {
      entries.push(null)
      continue
    }
    const entry = parseEntry(line, explicit)
    if (!entry) {
      return null
    }
    entries.push(entry)
    count++
  }
  if (count < (explicit ? 1 : 2) || entries.length > 64) {
    return null
  }
  const pages = entries.every((e) => !e || (page.test(e.address) && !e.target))
  if (!explicit && !pages && !entries.every((e) => !e || range.test(e.address))) {
    return null
  }
  return { kind: 'memory', entries, pages }
}
