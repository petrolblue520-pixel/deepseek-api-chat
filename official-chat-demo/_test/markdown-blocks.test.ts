/**
 * Markdown 块级增量解析的离线断言（第 34 节 P2）。
 *
 * 只测纯函数：哪里能切、增量结果与整篇解析是否等价、未变化的块是否真的复用同一个 node、
 * 选项变了缓存会不会失效。再加几条源码守卫：渲染层必须让每个块过 memo、
 * 消息行只许 layout + style 不许 paint。
 * 浏览器里的表现（katex / Prism 是否真的一次没跑）由 lead 的 CDP 探针复测。
 */
import { existsSync, readFileSync } from 'node:fs'
import type { RootContent } from 'mdast'
import type { Source } from '../src/services/chat/view.js'
import {
  commonBlockPrefixLength,
  emptyBlockCache,
  parseMarkdownIncremental,
  splitMarkdownBlocks,
  type BlockCache,
} from '../src/services/markdown/blocks.js'
import { toMdAst } from '../src/services/markdown/parse.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}

const tick = String.fromCharCode(96)
const fence = tick.repeat(3)
const blank = String.fromCharCode(10)

/** 抹掉 position 再比：分块解析里每个 offset 都是块内坐标，天然与整篇不同，形状才是可比的部分 */
const strip = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(strip)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'position') continue
      out[key] = strip(item)
    }
    return out
  }
  return value
}

const shape = (nodes: RootContent[]) => JSON.stringify(strip(nodes))

const options = { sources: undefined, disableLink: false }

const source = (index: number, title: string): Source => ({
  url: 'https://example.test/' + index,
  title,
  siteName: 'example.test',
  publishedAt: null,
  snippet: null,
  siteIcon: null,
  index,
})

const fixtures: { name: string; text: string }[] = [
  { name: '两段话', text: '第一段。\n\n第二段。' },
  { name: '标题 + 列表 + 话', text: '# 标题\n\n- 一\n- 二\n\n收尾的话。' },
  // 松散列表：空行 + 又一个列表项必须还是同一个列表，切开会变成两个紧列表
  { name: '松散列表', text: '开头\n\n- 一\n\n- 二\n\n结尾' },
  // 列表项后面接缩进内容 = 松散列表的延续内容，也不能切
  { name: '列表项里的延续段', text: '- 一\n\n  这行缩进两项，属于同一个列表项\n\n后面另起一段' },
  { name: '列表后接零缩进段落', text: '- 一\n  - 嵌套\n\n不在列表里的段落' },
  { name: '有序列表后跟段落', text: '1. 一\n2. 二\n\n段落' },
  {
    name: '代码围栏里空行与假块',
    text: '前面\n\n' + fence + 'ts\nconst a = 1\n\n# 这行在代码里\n\nconst b = 2\n' + fence + '\n\n后面',
  },
  { name: '波浪线围栏', text: 'a\n\n~~~\nx\n\ny\n~~~\n\nb' },
  { name: '围栏没关到文末', text: 'a\n\n' + fence + 'py\nprint(1)\n\n还在代码里' },
  { name: '展示公式跨空行', text: '前面\n\n$$\n\\frac{1}{2}\n\n继续\n$$\n\n后面' },
  { name: '行内公式与代码 span', text: '设 $x^2$ 与 ' + tick + 'x + y' + tick + ' 共存。\n\n下一段。' },
  { name: '表格后接段落', text: '| a | b |\n| - | - |\n| 1 | 2 |\n\n表格之后' },
  { name: '引用块之间', text: '> 一\n\n> 二\n\n段落' },
  { name: 'setext 标题', text: '标题\n===\n\n段落' },
  { name: '四格缩进行（缩进代码被关掉了）', text: '段落\n\n    缩进四行的内容\n\n下一段' },
  { name: '脚注引用与定义', text: '这里有个脚注 [^1]。\n\n[^1]: 定义内容\n    第二行还缩进着\n\n后面' },
  { name: '引用式链接与定义', text: '看 [官网][home] 吧。\n\n[home]: https://example.test "标题"\n\n后面' },
  { name: 'pre 里的空行', text: '前\n\n<pre>\n{x}\n\n{y}\n</pre>\n\n后' },
  { name: '分隔线', text: '上\n\n---\n\n下' },
  { name: 'CRLF 换行', text: '第一段。\r\n\r\n- 一\r\n- 二\r\n\r\n第二段。' },
  {
    // 这一条专门盯 indentOf：懒续行整块解析是一个段落，
    // 谁要是把「缩进四行」误判成可以切边界（比如缩进只数到一格），这里就会裂成两段而变红
    name: '缩进四格的懒续行',
    text:
      '段落一' + blank + blank + '    缩进四格的一行' + blank + '下一段零缩进' + blank + blank + '收尾段落。',
  },
  {
    name: '接近真实的一整篇回答',
    text:
      '先说结论：**可以用**。\n\n## 步骤\n\n1. 第一步\n2. 第二步\n   - 细则甲\n   - 细则乙\n\n' +
      '示例代码：\n\n' + fence + 'js\nconst list = [1, 2, 3]\n\nlist.map((x) => x * 2)\n' + fence +
      '\n\n其中 $f(x)$ 是线性函数，展开：\n\n$$\nf(x) = 2x + 1\n$$\n\n| 方案 | 代价 |\n| --- | --- |\n| A | 低 |\n| B | 高 |\n' +
      '\n> 注意：上表的代价只算服务端。\n\n参考 [官网](https://example.test) 与 [^1]。\n\n[^1]: 官方文档链接。',
  },
]

console.log('\n[markdown-blocks] 切块与整篇解析等价')

for (const fixture of fixtures) {
  const whole = shape(toMdAst(fixture.text, options).children)
  const incremental = parseMarkdownIncremental(fixture.text, options, emptyBlockCache())
  if (shape(incremental.ast.children) !== whole) {
    console.log('DIFF-WHOLE ' + fixture.name + ' ' + whole)
    console.log('DIFF-INC ' + fixture.name + ' ' + shape(incremental.ast.children))
    console.log('DIFF-BLOCKS ' + fixture.name + ' ' + JSON.stringify(splitMarkdownBlocks(fixture.text)))
  }
  assert(shape(incremental.ast.children) === whole, fixture.name + '：逐块解析再拼接与整篇解析一模一样')
}

// 定义行是跨块依赖：见到定义就整篇不切，换回整篇解析的行为，绝不把引用渲染成原文
assert(splitMarkdownBlocks(fixtures[15].text).length === 1, '有脚注定义时整篇一块')
assert(splitMarkdownBlocks(fixtures[16].text).length === 1, '有引用式链接定义时整篇一块')
const noDefinition = '正文里出现 [^1] 但没有定义行。' + blank + blank + '下一段。'
assert(splitMarkdownBlocks(noDefinition).length === 2, '没有定义行时照旧切块（此时 [^1] 本来就是原文）')

console.log('\n[markdown-blocks] 一句一句喂进去也要等价')

/** 按步长把正文一点点喂进去（就是流式的形状），返回最后一轮的解析结果 */
const streamTo = (text: string, step: number) => {
  let cache: BlockCache = emptyBlockCache()
  for (let taken = 1; taken < text.length; taken += step) {
    cache = parseMarkdownIncremental(text.slice(0, taken), options, cache).cache
  }
  return parseMarkdownIncremental(text, options, cache)
}

for (const fixture of fixtures) {
  const whole = shape(toMdAst(fixture.text, options).children)
  assert(shape(streamTo(fixture.text, 7).ast.children) === whole, fixture.name + '：每次喂 7 个字符也要等价')
}
// 「流式转完成的那一次」两条路必须给出同一个形状：完成之后走整篇（或换实例重新挂载走整篇）
// 都不许比增量末轮多一个把节点，否则最后一次 chunk 会看到一次视觉跳变
for (const fixture of fixtures) {
  assert(
    shape(streamTo(fixture.text, 5).ast.children) === shape(toMdAst(fixture.text, options).children),
    fixture.name + '：完成时刻整篇重解析与增量末轮逐节点一致'
  )
}
for (const fixture of fixtures) {
  assert(
    shape(toMdAst(fixture.text, options).children) ===
      shape(toMdAst(fixture.text, { sources: options.sources, disableLink: options.disableLink }).children),
    fixture.name + '：换一个组件实例重新整篇解析结果一模一样（形状不依赖实例）'
  )
}

const last = fixtures[fixtures.length - 1]
assert(
  shape(streamTo(last.text, 1).ast.children) === shape(toMdAst(last.text, options).children),
  '真实回答逐字符喂进去（最极端的一轮一动）也要等价'
)

console.log('\n[markdown-blocks] 未变化的块复用同一个 node')

const long = Array.from(
  { length: 6 },
  (_, index) => '第 ' + (index + 1) + ' 段，内容各不相同，够长才看得出差别。'.repeat(3)
).join('\n\n')
const firstRound = parseMarkdownIncremental(long.slice(0, long.length - 30), options, emptyBlockCache())
const secondRound = parseMarkdownIncremental(long, options, firstRound.cache)
assert(splitMarkdownBlocks(long).length === 6, '六段话切成六块')
assert(
  secondRound.cache.children.filter((children, index) => children === firstRound.cache.children[index]).length ===
    secondRound.cache.children.length - 1,
  '前面所有块都是直接搬上次的解析结果，只有末尾那块重解析'
)
assert(
  secondRound.ast.children[0] === firstRound.ast.children[0],
  '未变化块的 node 是同一个对象，memo 比身份就能 bail，katex 与 Prism 不重跑'
)
const thirdRound = parseMarkdownIncremental(long, options, secondRound.cache)
assert(
  thirdRound.cache.children.every((children, index) => children === secondRound.cache.children[index]),
  '文本没再长时一块都不重解析'
)
assert(thirdRound.ast.children === secondRound.ast.children ? false : true, 'children 数组本身每轮是新的（渲染层要的是这个）')

console.log('\n[markdown-blocks] 选项变了必须作废')

const linkText = '看 [官网](https://example.test/a) 吧。'
const linksOn = parseMarkdownIncremental(linkText, options, emptyBlockCache())
const linksOff = parseMarkdownIncremental(linkText, { sources: undefined, disableLink: true }, linksOn.cache)
assert(
  shape(linksOff.ast.children) === shape(toMdAst(linkText, { sources: undefined, disableLink: true }).children),
  '切到 disableLink 之后的结果与整篇解析一致'
)
assert(linksOff.ast.children[0] !== linksOn.ast.children[0], '选项变了就不许拿旧缓存的 node 交差')

const citationText = '答案是 [citation:1]。'
const withA = parseMarkdownIncremental(
  citationText,
  { sources: [source(1, '来源甲')], disableLink: false },
  emptyBlockCache()
)
assert(JSON.stringify(withA.ast.children).includes('来源甲'), '带来源时角标节点里是甲')
const withB = parseMarkdownIncremental(
  citationText,
  { sources: [source(1, '来源乙')], disableLink: false },
  withA.cache
)
assert(
  JSON.stringify(withB.ast.children).includes('来源乙') && !JSON.stringify(withB.ast.children).includes('来源甲'),
  '换了来源绝不命中旧缓存'
)
const noSources = parseMarkdownIncremental(citationText, { sources: undefined, disableLink: false }, withB.cache)
assert(JSON.stringify(noSources.ast.children).includes('[citation:1]'), '不传 sources 时引用标记原样保留')
const emptySources = parseMarkdownIncremental(citationText, { sources: [], disableLink: false }, withB.cache)
assert(
  !JSON.stringify(emptySources.ast.children).includes('[citation:1]'),
  '传空数组时引用标记被删掉：与不传是两回事，各自独立缓存'
)

console.log('\n[markdown-blocks] 前缀对齐与退化输入')

assert(commonBlockPrefixLength(['a', 'b', 'c'], ['a', 'b', 'd']) === 2, '公共前缀只算到不一样的那块')
assert(commonBlockPrefixLength([], ['a']) === 0, '空数组不越界')
assert(splitMarkdownBlocks('').length === 0, '空正文切出零块')
assert(splitMarkdownBlocks('\n\n  \n').length === 0, '全是空行也不出块')
assert(splitMarkdownBlocks('只有一段').length === 1, '单段一块')
assert(parseMarkdownIncremental('', options, emptyBlockCache()).ast.children.length === 0, '空正文解析出空 children')

console.log('\n[markdown-blocks] 源码守卫')

const readSource = (relative: string) => {
  const found = ['src/' + relative, '../official-chat-demo/src/' + relative].find((candidate) =>
    existsSync(candidate)
  )
  if (!found) {
    throw new Error('FAIL: 找不到源文件 ' + relative)
  }
  return readFileSync(found, 'utf8')
}

const renderer = readSource('components/markdown/MarkdownAstRenderer.tsx')
assert(renderer.includes('const MarkdownBlock = memo('), '渲染层每个块都过 memo：node 身份复用才有意义')
assert(renderer.includes('<MarkdownBlock key={index} node={node}'), '块按下标给 key，node 是唯一判定入参')
const markdownSource = readSource('components/markdown/Markdown.tsx')
assert(markdownSource.includes('parseMarkdownIncremental'), '正在输出的那条走增量入口')
assert(
  markdownSource.includes('toMdAst('),
  '非流式必须走整篇 toMdAst：首屏与历史只解析一次，不该多付切块与逐块比对（实测拖慢首屏 10~24%）'
)
assert(
  /^\s*if \(!loading\) \{/m.test(markdownSource),
  '非流式是提前 return，那条路径上根本不分配块数组'
)
assert(
  markdownSource.indexOf('toMdAst(') < markdownSource.indexOf('parseMarkdownIncremental('),
  '整篇那条排在增量之前返回：loading 为假时走不到增量'
)
assert(
  markdownSource.includes('[throttledMarkdown, sources, disableLink, loading]'),
  'loading 必须在依赖里：流式转完成的那一次要重新走整篇'
)
const assistantSource = readSource('components/messages/AssistantMessage.tsx')
assert(
  assistantSource.includes('sources={view.sources.length > 0 ? view.sources : undefined}'),
  '没有来源时不传 sources：空数组也会照旧跑一遍全文引用扫描'
)
for (const css of ['components/messages/AssistantMessage.module.css', 'components/messages/UserMessage.module.css']) {
  const text = readSource(css)
  const name = css.split('/').pop()
  assert(text.includes('contain: layout style'), name + '：消息行各自独立布局')
  assert(!/contain:[^;]*\bpaint\b/.test(text), name + '：绝不上 paint 隔离，会裁掉阴影、浮层与公式横滚')
  // 注释里写了「为什么不上」，所以只拦真正的声明行
  assert(
    !/^\s*content-visibility\s*:/m.test(text),
    name + '：没在浏览器里量过就不上 content-visibility（只拦声明，注释里解释原因不算）'
  )
}

console.log('\n[markdown-blocks] 思考标题钉顶的样式守卫（ReplyArea.module.css）')

const replyCss = readSource('components/messages/ReplyArea.module.css')
/** 注释里全是「为什么不那么写」的句子，守卫只看真声明：先把块注释整段抹掉 */
const replyCode = replyCss.replace(/\/\*[\s\S]*?\*\//g, '')
/** 取某条规则：从行首的 .name { 到最后一条 }（嵌套的 & 块缩进着，收不到）；lastIndexOf 避开 .withLine,.content 那种共享块 */
const ruleOf = (name: string) => {
  const needle = '.' + name + ' {'
  let start = -1
  let at = replyCode.lastIndexOf(needle)
  while (at >= 0) {
    // 只认行首的那条：第一条规则前面根本没有换行符，别拿 indexOf 找不到当「没有这条规则」
    if (at === 0 || replyCode[at - 1] === blank) {
      start = at
      break
    }
    at = replyCode.lastIndexOf(needle, at - 1)
  }
  assert(start >= 0, 'ReplyArea.module.css 里有 .' + name + ' 规则')
  const end = replyCode.indexOf(blank + '}', start)
  assert(end > start, '.' + name + ' 规则收得到尾')
  return replyCode.slice(start, end)
}
const titleRule = ruleOf('title')
assert(/position:\s*sticky/.test(titleRule), '.title 钉在滚动层上沿：position: sticky，一行监听滚动的 JS 都不写')
assert(/top:\s*0\s*;/.test(titleRule), '.title 的 top 就是 0：会话顶栏 .header 在滚动层之外，没有吸顶件挡在上面要补偏移')
assert(/z-index:\s*[1-9]/.test(titleRule), '.title 给了 z-index：钉住时压过下面的思考步骤（在本行层叠上下文里比它高就够）')
assert(
  /background-color:\s*var\(--dsw-alias-bg-base\)/.test(titleRule),
  '.title 背景是现成的不透明主题 token var(--dsw-alias-bg-base)：钉住时正文不透出来，深浅色各跟着主题'
)
assert(!/background-clip/.test(titleRule), '背景色只打在 .title 上、不碰 background-clip：流光是子元素 .titleText 的 background-clip: text，抢不得')
assert(/&:hover\s*\{[^}]*--dsw-alias-label-primary/.test(titleRule), '.title 的 hover 变色没被钉顶弄丢')
const shimmerRule = ruleOf('shimmer')
assert(
  /background-clip:\s*text/.test(shimmerRule) && /animation:\s*shimmer/.test(shimmerRule),
  '.shimmer 的 background-clip: text 与 shimmer 动画原样还在'
)
assert(
  !/overflow/.test(ruleOf('area')),
  '.area 上不许出现 overflow：它是 .title 最近的祖先，hidden/auto/scroll 会把 sticky 关在 34px 的盒子里'
)
const contentRule = ruleOf('content')
assert(
  /overflow-x:\s*clip/.test(contentRule) && /overflow-y:\s*visible/.test(contentRule),
  '.content 仍是 overflow-x: clip + overflow-y: visible：clip 不建滚动容器，换成 hidden 就把思考块变成自己的滚动层'
)
assert(!/contain:/.test(replyCode), 'ReplyArea.module.css 里不许出现 contain：钉住靠 z-index，不许拿上轮的性能隔离换 sticky')
const replyDts = readSource('components/messages/ReplyArea.module.css.d.ts')
const cssNames = new Set<string>()
const namePattern = /\.([A-Za-z][A-Za-z0-9_]*)/g
let nameHit = namePattern.exec(replyCode)
while (nameHit) {
  cssNames.add(nameHit[1])
  nameHit = namePattern.exec(replyCode)
}
for (const name of cssNames) {
  assert(replyDts.includes('"' + name + '"'), '样式改了要同步 d.ts：.' + name + ' 在 ReplyArea.module.css.d.ts 里有键')
}
