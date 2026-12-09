/**
 * 全库会话搜索的离线断言（不碰 IndexedDB、不碰 DOM）：
 * 1. 关键词解析：拆分、去重、元字符按字面量；
 * 2. 取哪些文本参与搜索（提问 + 附件名 + 回答正文；模板 / 思考 / 工具块不参与）；
 * 3. 命中与上下文片段（省略号、命中标记、多关键词 AND、段数上限）；
 * 4. 单个会话的产出顺序与条数上限；
 * 5. runSearch 的流式行为：**第一个会话的命中在第二个会话读出来之前就已经回调**、
 *    大内容按时间片让出、可取消、总条数上限会报告截断。
 */
import {
  DEFAULT_SEARCH_LIMITS,
  createQuery,
  findRanges,
  getSearchableText,
  iterateSessionHits,
  matchText,
  runSearch,
  type SearchHit,
  type SearchLimits,
} from '../src/services/chat/search.js'
import type {
  AssistantMessage,
  Message,
  ReplyBlock,
  Session,
  UserMessage,
} from '../src/services/chat/types.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

const user = (id: string, content: string, files: string[] = [], createdAt = 1): UserMessage => ({
  id,
  role: 'user',
  content,
  files: files.map((name) => ({
    id: `file-${name}`,
    serverId: null,
    name,
    size: 1,
    isImage: false,
    mimeType: '',
  })),
  createdAt,
})

const assistant = (id: string, blocks: ReplyBlock[], createdAt = 2): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt,
  model: null,
  prefix: false,
  status: 'done',
  blocks,
})

const session = (id: string, title: string, updatedAt: number, messages: Message[]): Session => ({
  id,
  title,
  createdAt: updatedAt,
  updatedAt,
  messages,
})

const text = (value: string): ReplyBlock => ({ type: 'text', text: value })
const template = (value: string): ReplyBlock => ({ type: 'text', text: value, isTemplate: true })
const thinking = (value: string): ReplyBlock => ({ type: 'thinking', thinking: value })

/** 把片段的命中标记去掉，拼回纯文本（省略号是界面加的，不算原文） */
const plain = (parts: { text: string; hit: boolean }[]) =>
  parts
    .filter((part) => part.text !== '…')
    .map((part) => part.text)
    .join('')

const waitFor = async (predicate: () => boolean, message: string, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`FAIL: 等待超时：${message}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

// ---------- 1. 关键词解析 ----------
console.log('\n[search 1] createQuery')
assert(createQuery('') === null && createQuery('   ') === null, '空关键词不产生查询')
assert(createQuery('  DeepSeek  ')?.terms.join('|') === 'deepseek', '去掉首尾空白并转小写')
assert(createQuery('思维  链')?.terms.join('|') === '思维|链', '按空白拆成多个关键词')
assert(createQuery('a a A')?.terms.length === 1, '重复关键词只留一个')
const dotted = createQuery('a.b*')
assert(
  dotted !== null && dotted.patterns[0].test('x a.b* y') && !dotted.patterns[0].test('x axb y'),
  '正则元字符按字面量处理（a.b* 不会当成模式）'
)

// ---------- 2. 参与搜索的文本 ----------
console.log('\n[search 2] getSearchableText')
assert(
  getSearchableText(user('u1', '看看这份报告', ['季度报告.pdf'])) === '看看这份报告\n季度报告.pdf',
  '提问正文与附件名都参与搜索'
)
assert(getSearchableText(user('u2', '   ')) === null, '空提问没有可搜文本')
assert(
  getSearchableText(
    assistant('a1', [thinking('这里不该被搜到'), template('模板文案也不搜'), text('真正的回答')])
  ) === '真正的回答',
  '回答只取正文块，思考块、工具块与模板文案都不参与'
)
assert(
  getSearchableText(assistant('a2', [template('只有模板')])) === null,
  '模板回复没有可搜文本'
)

// ---------- 3. 命中与上下文片段 ----------
console.log('\n[search 3] matchText')
const query = createQuery('报告')
assert(query !== null, '查询构造成功')
assert(matchText('这里没有关键词', query!) === null, '没有命中时返回 null')
assert(matchText('DeepSeek 是深度求索', createQuery('DEEPSEEK')!) !== null, '英文大小写不敏感')

const and = createQuery('思维 链')
assert(
  matchText('思维链是一种提示方法', and!) !== null && matchText('只有思维', and!) === null,
  '多个关键词必须全部命中（AND）'
)

const long = `${'前'.repeat(200)}目标关键词${'后'.repeat(200)}`
const snippets = matchText(long, createQuery('目标关键词')!)
assert(snippets !== null && snippets.length === 1, '一段上下文')
const parts = snippets![0]
assert(parts[0].text === '…' && parts.at(-1)?.text === '…', '前后都还有内容时两端加省略号')
assert(plain(parts) === long.slice(200 - 16, 205 + 54), '片段是命中处前后固定窗口的原文')
assert(
  parts.filter((part) => part.hit).map((part) => part.text).join('') === '目标关键词',
  '只有关键词本身被标成命中'
)

const twoWindows = matchText(`甲${'x'.repeat(80)}甲`, createQuery('甲')!)
assert(
  twoWindows !== null && twoWindows.length === 2,
  '同一段文本里相隔较远的两处命中各出一段上下文'
)
assert(
  matchText('甲甲甲甲', createQuery('甲')!)?.length === 1,
  '相邻命中落在同一段上下文里时只出一段'
)

const capped = matchText(`${'甲'.repeat(4)}${'y'.repeat(100)}${'甲'.repeat(4)}`, createQuery('甲')!, 1)
assert(capped !== null && capped.length === 1, '段数受 snippetsPerMessage / 参数上限约束')

// 相邻 / 重叠的命中会合并成一个标记：界面只画一处高亮，不为相邻命中切出两个 <mark>
assert(
  JSON.stringify(findRanges('abABab', createQuery('ab')!)) === JSON.stringify([{ start: 0, end: 6 }]),
  '大小写不敏感，相邻命中合并成一段'
)
assert(
  JSON.stringify(findRanges('aaaa', createQuery('aa')!)) === JSON.stringify([{ start: 0, end: 4 }]),
  '重叠命中按非重叠方式推进并合并'
)
assert(findRanges('xaxbxc', createQuery('a')!).length === 1, '互不相邻的命中各占一段')

// ---------- 4. 单个会话的产出 ----------
console.log('\n[search 4] iterateSessionHits')
const limits: SearchLimits = { ...DEFAULT_SEARCH_LIMITS, hitsPerSession: 2 }
const mixed = session('s1', '关于报表的对话', 100, [
  user('m1', '第一轮：提到报表', [], 10),
  assistant('m2', [text('回答里也有报表')], 20),
  user('m3', '第三轮：还是报表', [], 30),
  user('m4', '第四轮：报表', [], 40),
])
const hits: SearchHit[] = [...iterateSessionHits(mixed, createQuery('报表')!, limits)]
assert(hits.length === 3, '标题命中 + 消息命中（受 hitsPerSession 限制）')
assert(hits[0].role === 'title' && hits[0].messageId === null, '先产出标题命中')
assert(
  hits.slice(1).map((hit) => hit.messageId).join('|') === 'm4|m3',
  '消息按时间倒序产出，最多 hitsPerSession 条'
)
assert(
  hits.every((hit) => hit.sessionId === 's1' && hit.sessionTitle === '关于报表的对话'),
  '每条命中都带上会话信息，界面不必再查一次库'
)
assert([...iterateSessionHits(mixed, createQuery('不存在的词')!)].length === 0, '没有命中时不产出')
assert(
  [...iterateSessionHits(session('s2', '空会话', 1, []), createQuery('报表')!)].length === 0,
  '空会话不产出'
)

// ---------- 5. runSearch：流式、让出、取消、截断 ----------
console.log('\n[search 5] runSearch')
const streamed: string[] = []
const progress: string[] = []
let secondStarted = false
let releaseSecond = () => {}
const gate = new Promise<void>((resolve) => {
  releaseSecond = resolve
})
const source: AsyncIterable<Session> = {
  async *[Symbol.asyncIterator]() {
    yield mixed
    secondStarted = true
    // 第二个会话迟迟不就绪：此时第一个会话的命中必须已经回调过了
    await gate
    yield session('s3', '另一个报表', 50, [user('m5', '报表', [], 60)])
  },
}
const streaming = runSearch({
  query: createQuery('报表')!,
  sessions: source,
  totalSessions: 2,
  limits,
  now: () => 0,
  onHit: (hit) => streamed.push(hit.messageId ?? 'title'),
  onProgress: ({ scanned, total }) => progress.push(`${scanned}/${total}`),
  yieldToUi: async () => {},
})
await waitFor(() => secondStarted, '第二个会话开始读取')
assert(
  streamed.join('|') === 'title|m4|m3',
  '第一个会话的命中在第二个会话读出来之前就已经回调（搜到一个出来一个）'
)
assert(progress.join('|') === '1/2', '第一个会话扫完就先上报一次进度，不等第二个会话')
releaseSecond()
const outcome = await streaming
assert(outcome.hits === 5 && outcome.scanned === 2 && outcome.total === 2, '统计口径正确')
assert(streamed.join('|') === 'title|m4|m3|title|m5', '第二个会话的命中随后追加')
assert(progress.join('|') === '1/2|2/2', '每个会话扫完上报一次进度')
assert(outcome.truncated === false && outcome.cancelled === false, '正常结束不算截断 / 取消')
assert(outcome.elapsedMs === 0, '用时按注入的时钟统计')

// 单个超大会话内部按时间片让出：假时钟每次读表前进 100ms
let clock = 0
const yieldedAt: number[] = []
const chunked = await runSearch({
  query: createQuery('报表')!,
  sessions: (async function* () {
    yield mixed
  })(),
  totalSessions: 1,
  limits,
  onHit: () => {},
  now: () => (clock += 100),
  yieldToUi: async () => {
    yieldedAt.push(clock)
  },
})
assert(
  yieldedAt.slice(0, 3).join('|') === '300|500|700',
  '大内容边扫边让出：命中之后按时间片把结果交给界面渲染'
)
assert(chunked.hits === 3 && yieldedAt.length === 4, '会话收尾还会再让出一次')

// 取消：新查询 / 关面板都会 abort
const controller = new AbortController()
const aborted: string[] = []
const cancelled = await runSearch({
  query: createQuery('报表')!,
  sessions: (async function* () {
    yield mixed
    yield session('s3', '另一个报表', 50, [user('m5', '报表', [], 60)])
  })(),
  totalSessions: 2,
  limits,
  signal: controller.signal,
  onHit: (hit) => {
    aborted.push(hit.messageId ?? 'title')
    controller.abort()
  },
  yieldToUi: async () => {},
})
assert(
  cancelled.cancelled === true && aborted.length === 1,
  'abort 后立刻停止，不再回调后面的命中'
)

// 总条数上限：到顶就报告截断，且不会多出一条
const cappedOutcome = await runSearch({
  query: createQuery('报表')!,
  sessions: (async function* () {
    yield mixed
    yield session('s3', '另一个报表', 50, [user('m5', '报表', [], 60)])
  })(),
  totalSessions: 2,
  limits: { ...limits, hitsTotal: 3 },
  onHit: () => {},
  yieldToUi: async () => {},
})
assert(
  cappedOutcome.hits === 3 && cappedOutcome.truncated === true && cappedOutcome.scanned === 1,
  '命中数到上限即停止扫描并报告截断'
)
const exact = await runSearch({
  query: createQuery('报表')!,
  sessions: (async function* () {
    yield mixed
  })(),
  totalSessions: 1,
  limits: { ...limits, hitsTotal: 3 },
  onHit: () => {},
  yieldToUi: async () => {},
})
assert(exact.truncated === false, '刚好等于上限且确实没有更多命中时不算截断')

console.log('\n[search] 全部通过\n')
