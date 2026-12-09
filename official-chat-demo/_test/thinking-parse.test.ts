/**
 * 「思考」解析与折叠入口的离线断言（1.2 学校网关 bug 的回归测试）。
 *
 * 三层各测一遍：
 * 1. 字段级：readReasoningText 对各家思考载体逐个变体；
 * 2. 标记级：splitReasoningMarkers 的内联标记切分与跨分片缓冲；
 * 3. 归一化器：思考块 / 正文块的开闭顺序（绝不允许上一个块没关就开下一个），
 *    以及第 3 层折叠入口的判定 hasThinkingArea / getAreaTitle。
 */
import {
  createReasoningSplitState,
  flushReasoningMarkers,
  readContentText,
  readReasoningText,
  splitReasoningMarkers,
  type ReasoningSegment,
  type ReasoningSplitResult,
} from '../src/services/api/reasoning.js'
import { OpenAiStreamNormalizer, type OpenAiChunk } from '../src/services/api/openai.js'
import { buildReplyView, getAreaTitle, getTotalThinkingSeconds, hasThinkingArea } from '../src/services/chat/view.js'
import type { AssistantMessage, ReplyBlock } from '../src/services/chat/types.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

const show = (segments: ReasoningSegment[]) =>
  segments.map((segment) => `${segment.kind}:${segment.text}`).join('|')

// ---------- 1. 字段级兼容 ----------
console.log('\n[thinking 1] 字段级：各家思考载体')

assert(readReasoningText({ reasoning_content: '想一下' }) === '想一下', 'reasoning_content 字符串')
assert(readReasoningText({ reasoning: '想一下' }) === '想一下', 'reasoning 字符串')
assert(readReasoningText({ reasoning_text: '想一下' }) === '想一下', 'reasoning_text 字符串')
assert(readReasoningText({ reasoning: { summary: '先看题意' } }) === '先看题意', 'reasoning.summary')
assert(readReasoningText({ reasoning: { content: '正文式思考' } }) === '正文式思考', 'reasoning.content')
assert(readReasoningText({ reasoning: { text: '带 text 的思考' } }) === '带 text 的思考', 'reasoning.text')
assert(
  readReasoningText({ reasoning_details: ['第一段', '第二段'] }) === '第一段第二段',
  'reasoning_details 字符串数组'
)
assert(
  readReasoningText({
    reasoning_details: [
      { type: 'reasoning.text', text: '块一' },
      { type: 'reasoning.text', text: '块二' },
    ],
  }) === '块一块二',
  'reasoning_details [{type,text}]'
)
assert(
  readReasoningText({ reasoning_details: { summary: '摘要', content: '内容' } }) === '摘要',
  'reasoning_details {summary,content} 取摘要'
)
assert(
  readReasoningText({ reasoning_details: { content: '内容' } }) === '内容',
  'reasoning_details 只有 content 时取 content'
)
assert(
  readReasoningText({
    thinking_blocks: [
      { thinking: '思考一', signature: 'sig' },
      { thinking: '思考二' },
    ],
  }) === '思考一思考二',
  'thinking_blocks 按块拼接，签名不混进来'
)
assert(
  readReasoningText({ reasoning_content: '优先', reasoning: '重复的一份' }) === '优先',
  '同一分片有多个载体时按优先级取一个，不把思考写两遍'
)
assert(
  readReasoningText({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'zzz' }] }) === '',
  '只有密文的思考块读成空串，不污染思考面板'
)
assert(readReasoningText({}) === '' && readReasoningText(undefined) === '', '没有思考载体时返回空串')
assert(
  readReasoningText({ role: 'assistant', reasoning: '非流式思考', content: '正文' }) === '非流式思考',
  '非流式 message.reasoning 用同一套字段名读出'
)
assert(readContentText('正文') === '正文', 'content 是字符串时原样返回')
assert(
  readContentText([
    { type: 'text', text: '正文' },
    { type: 'image_url', image_url: { url: 'x' } },
  ]) === '正文',
  'content 是块数组时只取文本块'
)

// ---------- 2. 标记级兼容 ----------
console.log('\n[thinking 2] 标记级：内联标记切分')

const splitOnce = (text: string) => splitReasoningMarkers(createReasoningSplitState(), text)

assert(
  show(splitOnce('<thinking>先算一下</thinking>答案是 42').segments) === 'thinking:先算一下|text:答案是 42',
  '单分片里的  thinking 标签切成思考段 + 正文段'
)
assert(
  show(splitOnce('思考：先想想\n\n答案是 42').segments) === 'thinking:先想想|text:答案是 42',
  '开头「思考：」按空行边界切成思考段 + 正文段'
)
assert(
  show(splitOnce('Thinking: let me think\n\nAnswer is 42').segments) ===
    'thinking:let me think|text:Answer is 42',
  '开头 Thinking: 同样按空行边界切分'
)
assert(show(splitOnce('就是一段正文，没有标记').segments) === 'text:就是一段正文，没有标记', '没有标记时整段都是正文')
assert(
  show(splitOnce('先说明<thinking>再想</thinking>最后答').segments) ===
    'text:先说明|thinking:再想|text:最后答',
  '正文 → 思考 → 正文保持原本顺序，不把思考提到最前'
)
// 模型只是在正文里提了一句标签、并没有闭合：绝不能被判成思考把回答折叠掉
const unclosed = splitOnce('正文里提到 <thinking> 这个词')
assert(
  show(unclosed.segments) === 'text:正文里提到 ',
  '没有闭合标记的 thinking 不立刻算思考，也不做「猜前 N 段」的启发式'
)
assert(
  show(flushReasoningMarkers(unclosed.state).segments) === 'text: 这个词',
  '闭合标记一直不出现时整段按正文交出，绝不吞掉正文'
)

// 前缀形态找不到边界：先攒着，流结束按正文交出，绝不把真正的回答吞进思考
const held = splitOnce('思考：这其实是一段正文，中间没有空行')
assert(held.segments.length === 0, '前缀形态找不到边界时先攒着，不急着判成思考')
const heldFlush = flushReasoningMarkers(held.state)
assert(
  show(heldFlush.segments) === 'text:这其实是一段正文，中间没有空行',
  '流结束时仍找不到边界的前缀按正文交出，宁可不折叠也不能吞掉回答'
)
// 边界一直不来、攒过上限：同样退回正文
const overflow = splitOnce(`思考：${'很'.repeat(1300)}`)
assert(
  overflow.segments.length === 1 &&
    overflow.segments[0].kind === 'text' &&
    overflow.segments[0].text.length === 1300,
  '前缀候选攒过上限后退回正文，不长时间卡住显示'
)

// ---------- 3. 跨分片缓冲 ----------
console.log('\n[thinking 3] 跨分片缓冲')

let state = createReasoningSplitState()
const feed = (chunk: string): ReasoningSplitResult => {
  const result = splitReasoningMarkers(state, chunk)
  state = result.state
  return result
}

assert(feed('<thi').segments.length === 0, '被截断的思考标记不提前当正文吐出去')
assert(
  show(feed('nking>先想').segments) === '' && state.pending === '先想',
  '思考标记刚拼出来、闭合标记还没到时先把内容攒着'
)
assert(feed('一下</thi').segments.length === 0, '闭合标记被截断时继续攒着，不提前定性')
assert(
  show(feed('nking>答').segments) === 'thinking:先想一下|text:答',
  '跨分片拼出闭合标记后一次性判定为思考，并接着输出正文'
)
assert(show(feed('案是 42').segments) === 'text:案是 42', '后续正文照常输出')
assert(flushReasoningMarkers(state).segments.length === 0, '流结束时没有残留缓冲')

// 普通正文不能被缓冲拖住：除了可能的标记前缀，其余立刻输出
let plainState = createReasoningSplitState()
const plain1 = splitReasoningMarkers(plainState, '普通正文没有标记')
plainState = plain1.state
assert(show(plain1.segments) === 'text:普通正文没有标记', '普通正文立刻输出，不因缓冲而延迟')
const plain2 = splitReasoningMarkers(plainState, '结束<')
assert(show(plain2.segments) === 'text:结束' && plain2.state.pending === '<', '只有疑似标记的尾巴留在缓冲里')

// 「思考：」前缀同样要跨分片缓冲
let prefixState = createReasoningSplitState()
const feedPrefix = (chunk: string): ReasoningSplitResult => {
  const result = splitReasoningMarkers(prefixState, chunk)
  prefixState = result.state
  return result
}
assert(feedPrefix('思').segments.length === 0, '前缀标记被截断时先攒着，不急着当正文')
assert(feedPrefix('考：先想想').segments.length === 0, '跨分片拼出「思考：」后进入待定态')
assert(
  show(feedPrefix('\n\n答案是 42').segments) === 'thinking:先想想|text:答案是 42',
  '空行边界到了才判定为思考，并接着输出正文'
)
assert(
  show(splitOnce('前面一句\n思考：正文中间不认这个标记\n\n后面').segments) ===
    'text:前面一句\n思考：正文中间不认这个标记\n\n后面',
  '「思考：」只在整条流的最开头才算标记，正文中间不认'
)

// ---------- 4. 归一化器：块的开闭顺序 ----------
console.log('\n[thinking 4] 归一化器：思考块 / 正文块顺序')

type Folded = {
  blocks: { kind: 'thinking' | 'text'; index: number; text: string }[]
  violations: string[]
}

/** 回放事件，同时检查「上一个块没关就开下一个块」这类顺序错误 */
const replay = (events: ReturnType<OpenAiStreamNormalizer['push']>): Folded => {
  const blocks: Folded['blocks'] = []
  const violations: string[] = []
  let openIndex: number | null = null
  for (const event of events) {
    if (event.type === 'content_block_start') {
      if (openIndex !== null) {
        violations.push(`块 ${openIndex} 没关就开了块 ${event.index}`)
      }
      openIndex = event.index
      blocks.push({
        kind: event.content_block.type === 'thinking' ? 'thinking' : 'text',
        index: event.index,
        text: '',
      })
      continue
    }
    if (event.type === 'content_block_stop') {
      if (openIndex !== event.index) {
        violations.push(`块 ${event.index} 停止时当前块是 ${String(openIndex)}`)
      }
      openIndex = null
      continue
    }
    if (event.type !== 'content_block_delta') {
      continue
    }
    const block = blocks.find((item) => item.index === event.index)
    if (!block) {
      violations.push(`块 ${event.index} 在开始前就有增量`)
      continue
    }
    if (event.delta.type === 'thinking_delta') {
      block.text += event.delta.thinking
    }
    if (event.delta.type === 'text_delta') {
      block.text += event.delta.text
    }
  }
  if (openIndex !== null) {
    violations.push(`块 ${openIndex} 直到流结束都没关`)
  }
  return { blocks, violations }
}

const run = (chunks: unknown[]) => {
  const normalizer = new OpenAiStreamNormalizer('m')
  const events = chunks.flatMap((chunk) => normalizer.push(chunk as OpenAiChunk))
  events.push(...normalizer.end())
  return replay(events)
}

const VARIANTS: [string, Record<string, unknown>, string][] = [
  ['reasoning_content', { reasoning_content: '想好了' }, '想好了'],
  ['reasoning 字符串', { reasoning: '想好了' }, '想好了'],
  ['reasoning 对象', { reasoning: { summary: '想好了' } }, '想好了'],
  ['reasoning_text', { reasoning_text: '想好了' }, '想好了'],
  ['reasoning_details 数组', { reasoning_details: ['想好了'] }, '想好了'],
  ['reasoning_details 对象数组', { reasoning_details: [{ type: 't', text: '想好了' }] }, '想好了'],
  ['thinking_blocks', { thinking_blocks: [{ thinking: '想好了' }] }, '想好了'],
]

for (const [name, delta, thinking] of VARIANTS) {
  const folded = run([{ id: 'v', choices: [{ delta: { ...delta, content: '答案是 42' } }] }])
  assert(
    folded.violations.length === 0 &&
      folded.blocks.length === 2 &&
      folded.blocks[0].kind === 'thinking' &&
      folded.blocks[0].text === thinking &&
      folded.blocks[1].kind === 'text' &&
      folded.blocks[1].text === '答案是 42',
    `${name}：思考块先关再开正文块`
  )
}

// 思考块之后才来正文：块必须按「关思考 → 开正文」的顺序收尾
const lateText = run([
  { id: 'l', choices: [{ delta: { reasoning_content: '先想' } }] },
  { id: 'l', choices: [{ delta: { content: '后答' } }] },
])
assert(
  lateText.violations.length === 0 &&
    lateText.blocks.map((block) => block.kind).join() === 'thinking,text',
  '思考块之后才来正文：思考块先闭合，正文块再开始'
)

// 正文先来、思考后到：同样不能出现块交叠
const lateThinking = run([
  { id: 'l2', choices: [{ delta: { content: '先答' } }] },
  { id: 'l2', choices: [{ delta: { reasoning_content: '后想的' } }] },
])
assert(
  lateThinking.violations.length === 0 &&
    lateThinking.blocks.map((block) => block.kind).join() === 'text,thinking',
  '正文先来、思考后到也不出现块交叠'
)

// 内联标记跨分片
const inline = run([
  { id: 'i', choices: [{ delta: { content: '<thin' } }] },
  { id: 'i', choices: [{ delta: { content: 'king>先想一下</thinking>答' } }] },
  { id: 'i', choices: [{ delta: { content: '案是 42' } }] },
])
assert(
  inline.violations.length === 0 &&
    inline.blocks.map((block) => block.kind).join() === 'thinking,text' &&
    inline.blocks[0].text === '先想一下' &&
    inline.blocks[1].text === '答案是 42',
  '内联标记跨分片：思考块 + 正文块顺序与内容都对'
)

// 流结束时缓冲里的残缺标记交回正文，不丢字
const tail = run([{ id: 't', choices: [{ delta: { content: '答案<' } }] }])
assert(
  tail.violations.length === 0 && tail.blocks.length === 1 && tail.blocks[0].text === '答案<',
  '流结束时把缓冲里的残缺标记交回正文，一个字都不丢'
)

// 前缀形态：有边界就切，没边界就走正文
const prefixStream = run([
  { id: 'p', choices: [{ delta: { content: '思考：先想想\n\n答案' } }] },
  { id: 'p', choices: [{ delta: { content: '是 42' }, finish_reason: 'stop' }] },
])
assert(
  prefixStream.violations.length === 0 &&
    prefixStream.blocks.map((block) => block.kind).join() === 'thinking,text' &&
    prefixStream.blocks[1].text === '答案是 42',
  '开头「思考：」形态在流里也切成思考块 + 正文块'
)

// 非流式回包（message 形状）走同一条归一化
const nonStream = run([
  {
    id: 'n',
    model: 'school',
    choices: [
      {
        message: { role: 'assistant', reasoning: '非流式思考', content: '非流式正文' },
        finish_reason: 'stop',
      },
    ],
  },
])
assert(
  nonStream.violations.length === 0 &&
    nonStream.blocks.length === 2 &&
    nonStream.blocks[0].kind === 'thinking' &&
    nonStream.blocks[0].text === '非流式思考' &&
    nonStream.blocks[1].text === '非流式正文',
  '非流式 message.reasoning / message.content 也归一化成思考块 + 正文块'
)

// 旧的默认形状不许坏：只有正文
const textOnly = run([
  { id: 'o', choices: [{ delta: { content: '你好' } }] },
  { id: 'o', choices: [{ delta: { content: '世界' }, finish_reason: 'stop' }] },
])
assert(
  textOnly.violations.length === 0 &&
    textOnly.blocks.length === 1 &&
    textOnly.blocks[0].text === '你好世界',
  '没有思考载体的普通流照旧只有一个正文块'
)

// ---------- 5. 第 3 层：折叠入口始终存在 ----------
console.log('\n[thinking 5] 折叠入口与标题兜底')

const reply = (patch: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'r1',
  role: 'assistant',
  createdAt: 0,
  model: 'school-model',
  prefix: true,
  status: 'done',
  blocks: [],
  ...patch,
})

const thinkingBlock: ReplyBlock = { type: 'thinking', thinking: '网关自己想了一段' }
const textBlock: ReplyBlock = { type: 'text', text: '答案是 42' }

// 学校网关场景：请求开关是 false（没开深度思考），但回包里就是有思考
const school = reply({ thinking: false, blocks: [thinkingBlock, textBlock] })
const schoolView = buildReplyView(school, false)
assert(
  hasThinkingArea(school, schoolView),
  '请求开关为 false、回复里仍有思考块时照样给折叠入口（学校网关的 bug 根因）'
)
assert(
  schoolView.steps.some((step) => step.type === 'thinking'),
  '思考块进入步骤时间线，不会被当正文'
)
assert(
  getAreaTitle(schoolView, false, 1000, true) === '已思考',
  '历史 / 导入消息没有事件时间时标题退化成「已思考」，而不是不显示'
)
assert(
  getTotalThinkingSeconds(schoolView.steps, 1000) === null,
  '没有事件时间的思考块算不出用时，所以才需要退化标题'
)

// 有事件时间的历史消息：显示用时
const timed = reply({
  thinking: false,
  blocks: [
    { type: 'thinking', thinking: '想', startedAt: 1000, endedAt: 4000 },
    { type: 'text', text: '答案' },
  ],
})
const timedView = buildReplyView(timed, false)
assert(
  getAreaTitle(timedView, false, 9000, true) === '已思考（用时 3 秒）',
  '有事件时间的思考仍显示「已思考（用时 N 秒）」'
)

// 导入的历史消息连 thinking 开关都没有
const imported = reply({ blocks: [thinkingBlock, textBlock] })
assert(
  hasThinkingArea(imported, buildReplyView(imported, false)),
  '导入消息缺 thinking 开关、缺时间戳时仍然有折叠入口'
)

// 流式还没产出任何内容时，深度思考的「正在思考」标题不能被吞掉
const streamingEmpty = reply({ status: 'streaming', thinking: true, blocks: [] })
const streamingView = buildReplyView(streamingEmpty, true)
assert(
  hasThinkingArea(streamingEmpty, streamingView) &&
    getAreaTitle(streamingView, true, 1000, false) === '正在思考',
  '流式还没产出内容时仍显示「正在思考」，折叠入口与原有行为一致'
)

// 完全没有思考的普通回复不需要折叠标题
const plainReply = reply({ blocks: [textBlock] })
assert(
  !hasThinkingArea(plainReply, buildReplyView(plainReply, false)),
  '没有思考的回复不显示折叠标题'
)
