import assert from 'node:assert/strict'
import { compileLayout, compileBlocks } from '../src/services/markdown/layoutEngine.js'
import { parseLayout, rangeSize } from '../src/services/markdown/layout.js'
import { visualPromptFor } from '../src/services/markdown/visualization.js'
import { toOpenAiMessages } from '../src/services/api/openai.js'
import { parseChart, canShowPie, VISUAL_PROMPT } from '../src/services/markdown/visualization.js'

const bar = { type: 'bar', title: '温度', unit: '°C', labels: ['昨天', '今天'], values: [-2, 3] }
const parse = (overrides = {}) => parseChart(JSON.stringify({ ...bar, ...overrides }))
assert.deepEqual(parse(), bar)
assert.equal(parse({ type: 'line' })?.type, 'line')
assert.equal(parse({ type: 'pie', values: [0, 1] })?.type, 'pie')
assert.equal(canShowPie([0, 0]), false)
assert.equal(canShowPie(Array(11).fill(1)), false)
for (const invalid of [
  { type: 'pie' },
  { type: 'html' },
  { labels: ['a'] },
  { labels: ['', 'b'] },
  { values: ['1', 2] },
  { values: [1, null] },
  { values: [1, 2, 3] },
  { title: {} },
  { unit: [] },
  { labels: Array(31).fill('x'), values: Array(31).fill(1) },
])
  assert.equal(parse(invalid), null)
assert.equal(parseChart('{"type":'), null)
assert.equal(parseChart(' '.repeat(16400) + JSON.stringify(bar)), null)
const messages = [{ role: 'user' as const, content: 'hi' }]
assert.deepEqual(toOpenAiMessages(messages), messages)
assert.deepEqual(toOpenAiMessages(messages, VISUAL_PROMPT), [
  { role: 'system', content: VISUAL_PROMPT },
  ...messages,
])
const trailing = toOpenAiMessages([{ role: 'latest_reminder', content: 'time' }], VISUAL_PROMPT)
assert.equal(trailing.length, 1)
assert.equal(trailing[0].role, 'system')
assert.ok(String(trailing[0].content).includes('time'))
const stack = 'stack\n  square A\n  square B'
const pair = compileLayout(stack)
assert.ok(pair)
assert.deepEqual(pair, compileLayout(stack))
const [a, b] = pair.shapes
assert.equal(a.width, a.height)
assert.equal(a.x, b.x)
assert.equal(a.y + a.height, b.y)
const strip = compileLayout('strip\n  box A\n  hole B')
assert.ok(strip)
assert.equal(strip.shapes[0].x + strip.shapes[0].width, strip.shapes[1].x)
const overlap = compileLayout('overlap\n  square C\n  square D')
assert.ok(overlap)
const [c, d] = overlap.shapes
assert.ok(c.x + c.width > d.x && c.y + c.height > d.y)
assert.ok(c.textY + 10 < d.y)
const groups = compileLayout(
  'row\n  circle CPU\n  arrow 访问\n  group 内存\n    stack\n      box 数据\n      hole 空闲'
)
assert.ok(groups)
assert.equal(groups.shapes[1].horizontal, true)
assert.ok(
  groups.shapes.every(
    (s) => s.x >= 0 && s.y >= 0 && s.x + s.width <= groups.width && s.y + s.height <= groups.height
  )
)
assert.equal(compileLayout('col\n  box A\n  arrow\n  box B')?.shapes[1].horizontal, false)
for (const invalid of [
  'row',
  'square A\n  box B',
  'box A\nbox B',
  'script alert(1)',
  'row\n' + '  box a\n'.repeat(100),
]) {
  assert.equal(compileLayout(invalid), null)
}
const grid = compileBlocks([
  ['A', 'B'],
  ['0', '1', '2', '3'],
]).shapes
assert.equal(grid[1].x + grid[1].width, grid[5].x + grid[5].width)
assert.equal(grid[0].y + grid[0].height, grid[2].y)
const memory = parseLayout(
  'text',
  '0x00000000 - 0x00000FFF   代码页\n0x00002000 - 0x00002FFF   未分配空洞\n...\n0x7FFFFFF000 - 0x7FFFFFFFFF 栈页，可能按需分配'
)
assert.ok(memory?.kind === 'memory' && !memory.pages)
assert.equal(memory.entries[2], null)
assert.equal(memory.entries[3]?.label, '栈页，可能按需分配')
assert.equal(rangeSize('0xFFFFFFFFFFFFF000–0xFFFFFFFFFFFFFFFF'), '4 KiB')
assert.equal(rangeSize('0x2-0x1'), '')
const pages = parseLayout('text', '第 0 页: 有数据\n第 1 页: 空\n第 2 页: 空\n...\n第 N 页: 有数据')
assert.ok(pages?.kind === 'memory' && pages.pages)
const target = parseLayout('memory', '0x0000-0x0FFF|代码页|页框 5')
assert.ok(target?.kind === 'memory' && target.entries[0]?.target === '页框 5')
assert.equal(
  parseLayout('text', '物理内存 是 外存页 的 cache\n页 是 cache 中的块或条目')?.kind,
  'cache'
)
assert.deepEqual(parseLayout('text', '+-----+\n|  A  |\n+-----+\n|  B  |\n+-----+'), {
  kind: 'blocks',
  rows: [['A'], ['B']],
})
assert.equal(parseLayout('text', '第 0 页：空\n第 1 页：空\n其他说明'), null)
assert.equal(parseLayout('python', '第 0 页：空\n第 1 页：空'), null)
assert.ok(visualPromptFor('两个方框无缝叠在一起').includes('上下无缝用 stack'))
assert.ok(visualPromptFor('虚拟内存').includes('未驻留'))
// A model often puts a caption directly on a layout container. These used to be rejected.
const titled = [
  `col 512GB SSD 标称
  col 系统实际可分配约 476GB
    stack
      box 系统与恢复区：约 30–80GB
      box 已安装软件：约 50–150GB
      box 系统缓存/更新/临时文件：约 20–80GB
      box 用户文件：约 80–280GB
      box 建议保留空闲空间：约 50–80GB`,
  `col 空间消耗大户
  row
    col 系统相关
      box Windows/macOS
      box 更新缓存
      box 恢复分区
    col 软件相关
      box 办公软件
      box 开发工具
      box 游戏平台
      box 设计软件
    col 用户文件
      box 微信/QQ文件
      box 浏览器下载
      box 桌面文件
      box 视频工程
      box 备份镜像`,
  `row
  square 已用空间
  arrow 越满性能与寿命风险越高
  square 剩余空间`,
  `col 剩余空间公式
  stack
    box 实际可用空间：约476GB
    box 减去系统与恢复分区：30–80GB
    box 减去软件安装：50–150GB
    box 减去缓存与更新：20–80GB
    box 减去用户文件：你自己估
    box 再减去建议空闲：50–80GB
    box 等于剩余可新增文件空间`,
  `row
  col 建议上1TB
    box 玩大型游戏
    box 虚拟机/开发环境
    box 视频剪辑
    box 设计素材
    box 大量微信文件
    box 本地影音库
  col 512GB可接受
    box 办公文档
    box 浏览器
    box 轻量软件
    box 文件主要云盘
    box 游戏少
    box 能定期清理`,
]
for (const code of titled) {
  const scene = compileLayout(code)
  assert.ok(scene)
  const labels = code
    .split('\n')
    .map((s) => s.trim().replace(/^\w+\s*/, ''))
    .filter(Boolean)
  assert.deepEqual(
    scene.shapes.map((s) => s.lines.join('')),
    labels
  )
  for (const shape of scene.shapes) {
    assert.ok(
      shape.x >= 0 &&
        shape.y >= 0 &&
        shape.x + shape.width <= scene.width &&
        shape.y + shape.height <= scene.height
    )
  }
  const titles = scene.shapes.filter((s) => s.op === 'heading')
  for (const title of titles) {
    for (const other of scene.shapes) {
      if (title === other) continue
      assert.ok(
        title.x + title.width <= other.x ||
          other.x + other.width <= title.x ||
          title.y + title.height <= other.y ||
          other.y + other.height <= title.y
      )
    }
  }
}
const headers = compileLayout(titled[1])
  ?.shapes.filter((s) => s.op === 'heading')
  .slice(1)
assert.equal(headers?.length, 3)
assert.equal(new Set(headers?.map((h) => h.y)).size, 1)
assert.deepEqual(compileLayout(titled[0].replace(/^  /gm, '&#x20; ')), compileLayout(titled[0]))
for (const op of ['row', 'col', 'stack', 'strip', 'overlap']) {
  const scene = compileLayout(op + ' 标题比内容宽很多很多很多\n  box A\n  box B')
  assert.equal(scene?.shapes[0].op, 'heading')
  assert.equal(scene?.shapes[1].y, scene?.shapes[0].y + scene?.shapes[0].height)
}
console.log('Visual replies passed')
