/**
 * 公式排版不变式的离线断言（Node 里跑，不碰 DOM）。
 *
 * 守住「KaTeX 的 .base 必须是 nowrap + min-content 的原子盒」这条前提：它是窄屏 LaTeX
 * 「字叠字」的根因 —— .base 一旦能在内部折行，分数 / 上下限 / 根号那些 height:0 +
 * top:-Xem 的零件就会和折下去的字形叠在一起。这里只按文本查 CSS（改坏就红），
 * 「两两 0 相交」由 _shots/katex-overlap-check.mjs 在真浏览器里量。
 */
import { readFileSync } from 'node:fs'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}

/** 从离线断言的运行目录（official-chat-demo）读源文件；读不到直接红——静默跳过等于没守卫 */
const readSource = (relative: string): string => {
  const candidates = [relative, '../' + relative, 'official-chat-demo/' + relative]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}

/** 取某条规则从选择器起、到第一个右花括号为止的那一段 */
const ruleOf = (css: string, needle: string): string => {
  const start = css.indexOf(needle)
  if (start < 0) {
    return ''
  }
  const end = css.indexOf('}', start)
  return css.slice(start, end < 0 ? css.length : end + 1)
}

console.log('\n[markdown-math-css] 公式内部禁止折行 / 禁止断字')

const markdown = readSource('src/components/markdown/markdown.css')
const messageList = readSource('src/components/messages/MessageList.module.css')
const replyArea = readSource('src/components/messages/ReplyArea.module.css')
const katexCss = readSource('node_modules/katex/dist/katex.min.css')

assert(markdown.length > 4000, '读到了 markdown.css')
assert(!/\.katex\s+\.base[^{}]*\{[^}]*white-space\s*:\s*normal/.test(markdown),
  '没有任何 .katex .base 被改成 white-space: normal（叠字根因）')
assert(!/\.katex\s+\.base[^{}]*\{[^}]*width\s*:\s*auto/.test(markdown),
  '没有任何 .katex .base 被改成 width: auto（原子盒会被压窄）')
assert(!/@media[^{]*\{[\s\S]*?\.katex\s+\.base[\s\S]*?\n\s*\}/.test(markdown),
  '不再在任何 @media 里按视口宽度改 .base 的排版')
assert((markdown.match(/\.ds-markdown \.katex \.base \{/g) || []).length === 1,
  'markdown.css 里 .ds-markdown .katex .base 规则只有那一条')
assert(/\.ds-markdown \.katex \.base \{\s*white-space: nowrap/.test(markdown),
  '规则里显式 white-space: nowrap')
assert(/\.ds-markdown \.katex,\s*\.ds-markdown \.katex \.base \{[^}]*overflow-wrap: normal/.test(markdown),
  '同一条规则里显式 overflow-wrap: normal（抵消 .ds-markdown 的 anywhere）')
assert(/\.ds-markdown \.katex,\s*\.ds-markdown \.katex \.base \{[^}]*word-break: normal/.test(markdown),
  '同一条规则里显式 word-break: normal（抵消 body 的 break-word）')
assert(/\.ds-markdown \.katex,\n\.ds-markdown \.katex \.base/.test(markdown),
  '.katex 本体与 .base 一起锁住（不只 .base，挡住从上层继承的折行）')
assert(
  ruleOf(markdown, '.ds-markdown-math.katex-display').includes('overflow-x: auto') &&
    ruleOf(markdown, '.ds-markdown-math.katex-display').includes('max-width: 100%'),
  '行间公式的块内横滚出口还在（§7.2 的修法没被顺手删）'
)
assert(/\.ds-markdown \{[\s\S]{0,400}overflow-wrap: anywhere/.test(markdown),
  '长 URL 兜底的 .ds-markdown{overflow-wrap:anywhere} 还在（只是不再渗进公式内部）'
)
assert((messageList.match(/overflow-x: hidden/g) || []).length >= 2,
  '消息列 .container 与移动端 .scroll 仍各写 overflow-x: hidden（列表不能左右滑，§10 第 10 条）')
assert(/\.content \{[\s\S]*?overflow-x: clip;\s*overflow-y: visible/.test(replyArea),
  '思考块仍是 overflow-x: clip + overflow-y: visible（没退回 hidden）')
assert(/\.katex \.base\{position:relative;white-space:nowrap;width:-webkit-min-content/.test(katexCss),
  'katex.min.css 里 .base 的 nowrap + min-content 不变式没变（升级 KaTeX 要回来重看这条）')
