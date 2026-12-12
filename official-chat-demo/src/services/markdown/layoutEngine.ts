// Layout language. Indentation describes containment; the model never supplies CSS or JS.
// Measure children bottom-up, then place them top-down in the available cross-axis space.
const containers = ['row', 'col', 'group', 'stack', 'strip', 'overlap']
const leaves = ['box', 'square', 'hole', 'circle', 'arrow', 'label']
type Tree = {
  op: string
  label: string
  children: Tree[]
}
type Size = { width: number; height: number }
type Measured = Size &
  Omit<Tree, 'children'> & {
    children: Measured[]
    lines: string[]
    gap: number
    horizontal: boolean
    contentWidth: number
    titleHeight: number
  }
export type Shape = Size & {
  op: string
  x: number
  y: number
  lines: string[]
  horizontal: boolean
  tone: number
  textY: number
}
export type Scene = Size & { shapes: Shape[] }

function readTree(code: string): Tree | null {
  if (!code.trim() || code.length > 8192) {
    return null
  }
  const ancestors: { indent: number; node: Tree }[] = []
  let root: Tree | null = null
  let count = 0
  for (const line of code.replaceAll('\t', '  ').trimEnd().split(/\r?\n/)) {
    // Some Markdown exporters escape leading spaces. Leave label text untouched.
    const raw = line.replace(/^(?:\s|&(?:#x20|#32|nbsp);)+/i, (indent) =>
      indent.replace(/&(?:#x20|#32|nbsp);/gi, ' ')
    )
    if (!raw.trim()) {
      continue
    }
    const indent = raw.length - raw.trimStart().length
    const [name, ...words] = raw.trim().split(/\s+/)
    const op = name.toLowerCase()
    const label = words.join(' ')
    if (++count > 96 || label.length > 64 || (!containers.includes(op) && !leaves.includes(op))) {
      return null
    }
    const node: Tree = { op, label, children: [] }
    while (ancestors.length && ancestors[ancestors.length - 1].indent >= indent) {
      ancestors.pop()
    }
    const parent = ancestors.at(-1)?.node
    if (parent) {
      if (!containers.includes(parent.op) || ancestors.length > 10) {
        return null
      }
      parent.children.push(node)
    } else if (root) {
      return null
    } else {
      root = node
    }
    ancestors.push({ indent, node })
  }
  return root
}

// Fixed font metrics keep the same coordinates for the same code on every device.
function wrap(text: string) {
  const lines: string[] = []
  let line = ''
  let width = 0
  let longest = 0
  // Keep short ranges and units such as 30–80GB together.
  for (const c of text.match(/[A-Za-z0-9.%–—-]{1,24}|./gu) ?? []) {
    const n = /^[ -~–—]+$/.test(c) ? c.length * 10 : 16
    if (width + n > 296) {
      lines.push(line.trimEnd())
      width = 0
      line = ''
    }
    if (!line && c === ' ') {
      continue
    }
    line += c
    width += n
    longest = Math.max(width, longest)
  }
  if (line) {
    lines.push(line)
  }
  return { lines, longest }
}

// Leave room above the next overlapping shape for the previous label.
function overlapStep(node: Measured) {
  return Math.max(36, node.lines.length * 21 + 10)
}

function measure(node: Tree, parentHorizontal = false): Measured {
  const { op, label } = node
  const horizontal =
    op === 'row' || op === 'strip' || op === 'cells' || (op === 'arrow' && parentHorizontal)
  const children = node.children.map((child) => measure(child, horizontal))
  const { lines, longest } = wrap(label)
  const gap = op === 'stack' || op === 'strip' || op === 'cells' ? 0 : op === 'col' ? 10 : 16
  const textHeight = lines.length * 21
  let width = Math.max(100, longest + 32)
  let height = Math.max(54, textHeight + 24)
  if (op === 'circle' || op === 'square') {
    width = height = Math.max(
      width,
      height,
      op === 'circle' ? Math.hypot(longest, textHeight) + 24 : 0
    )
  } else if (op === 'arrow') {
    width = Math.max(horizontal ? 60 : 28, longest + 20)
    height = horizontal ? 28 + textHeight : 44 + textHeight
  } else if (op === 'label') {
    height = textHeight + 6
  } else if (children.length) {
    const total = (key: keyof Size) =>
      children.reduce((n, c) => n + c[key], 0) + (children.length - 1) * gap
    const max = (key: keyof Size) => Math.max(...children.map((c) => c[key]))
    width = horizontal ? total('width') : max('width')
    height = horizontal ? max('height') : total('height')
    if (op === 'cells') {
      if (children.length > 1) {
        children.forEach((child) => {
          child.width = Math.max(38, wrap(child.label).longest + 20)
        })
      }
      width = max('width') * children.length
    }
    if (op === 'group') {
      width = Math.max(width, longest) + 36
      height += 36 + textHeight + (lines.length ? 12 : 0)
    }
    if (op === 'overlap') {
      width = max('width') + 40 * (children.length - 1)
      height = max('height') + children.slice(0, -1).reduce((sum, c) => sum + overlapStep(c), 0)
    }
  }
  // A caption sits above the entire container, outside its row/stack geometry.
  // Groups already account for their title inside the dashed frame.
  const contentWidth = width
  const titleHeight = children.length && op !== 'group' && label ? textHeight + 12 : 0
  if (titleHeight) {
    width = Math.max(width, longest + 12)
    height += titleHeight
  }
  return { op, label, children, width, height, lines, horizontal, gap, contentWidth, titleHeight }
}

function solve(root: Tree): Scene {
  const tree = measure(root)
  const shapes: Shape[] = []
  const place = (
    node: Measured,
    x: number,
    y: number,
    w = node.width,
    h = node.height,
    covered = false,
    columnTone?: number
  ) => {
    const { op, children, lines, horizontal, gap, titleHeight } = node
    if (titleHeight) {
      shapes.push({
        op: 'heading',
        x,
        y,
        width: w,
        height: titleHeight,
        lines,
        horizontal: false,
        textY: y + 11,
        tone: columnTone ?? 0,
      })
      y += titleHeight
      h -= titleHeight
      if (horizontal || op === 'overlap') {
        x += (w - node.contentWidth) / 2
        w = node.contentWidth
      }
    }
    if (!children.length || op === 'group') {
      const textY =
        y +
        (op === 'group'
          ? 28
          : op === 'arrow'
            ? 11
            : (covered ? overlapStep(node) : h) / 2 - (lines.length - 1) * 10.5)
      shapes.push({
        op,
        x,
        y,
        width: w,
        height: h,
        lines,
        horizontal,
        textY,
        tone: columnTone ?? shapes.length % 5,
      })
    }
    const padding = op === 'group' ? 18 : 0
    const columns = op === 'row' && children.every((child) => child.op === 'col')
    let cursor = op === 'group' && lines.length ? lines.length * 21 + 12 : 0
    children.forEach((child, i) => {
      const stretch = child.op === 'box' || child.op === 'hole'
      const cw =
        op === 'cells'
          ? w / children.length
          : (op === 'stack' || op === 'col') && (stretch || child.op === 'cells')
            ? w
            : child.width
      const ch = (op === 'strip' || op === 'cells') && stretch ? h : child.height
      if (op === 'overlap') {
        place(child, x + i * 40, y + cursor, cw, ch, i < children.length - 1)
        cursor += overlapStep(child)
        return
      } else if (columns) {
        place(child, x + cursor, y, cw, ch, false, i % 5)
      } else if (horizontal) {
        place(child, x + cursor, y + (h - ch) / 2, cw, ch)
      } else {
        place(
          child,
          x + (w - cw) / 2,
          y + padding + cursor,
          cw,
          ch,
          false,
          stretch ? columnTone : undefined
        )
      }
      cursor += (horizontal ? cw : ch) + gap
    })
  }
  place(tree, 12, 12)
  return { shapes, width: tree.width + 24, height: tree.height + 24 }
}

export function compileLayout(code: string) {
  const root = readTree(code)
  const valid = (node: Tree): boolean =>
    (!containers.includes(node.op) || node.children.length > 0) && node.children.every(valid)
  return root && valid(root) ? solve(root) : null
}

export function compileBlocks(rows: string[][]) {
  const children: Tree[] = rows.map((row) => ({
    op: 'cells',
    label: '',
    children: row.map((label) => ({ op: 'box', label, children: [] })),
  }))
  return solve({ op: 'stack', label: '', children })
}
