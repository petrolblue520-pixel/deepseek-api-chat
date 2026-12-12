/**
 * OpenAI 协议适配器的离线自测：喂一段真实形状的 SSE 分片，打印归一化后的统一事件。
 * 用 rspack 打包成单文件后在 Node 里跑（源码带浏览器依赖，直接跑不方便）。
 */
// 必须是第一条 import：产物以 ESM 跑，rspack 的内置模块外部桩需要先补回全局 require
import './node-require-shim.js'
import './visualization.test.js'
import { OpenAiStreamNormalizer, toOpenAiMessages } from '../src/services/api/openai.js'
import { ServerSentEventDecoder } from '../src/services/api/sse.js'
import { toRequestMessages } from '../src/services/chat/reply.js'
import type { AssistantMessage, Message, Session, UserMessage } from '../src/services/chat/types.js'
import { planReplyRoute } from '../src/services/chat/routing.js'
import { estimateCost, formatCost, formatCostTotal } from '../src/services/pricing.js'
import {
  estimateMessageCost,
  formatTokenCount,
  sumSessionCosts,
  summarizeCostStats,
  summarizeSessionCost,
} from '../src/services/costStats.js'
import { anthropicBase, chatCompletionsUrl, modelsUrl } from '../src/services/api/client.js'
import { isContextOverflowError } from '../src/services/api/errors.js'
import {
  LONG_CONTEXT_PROVIDER_ID,
  createLongContextProvider,
  createOfficialProvider,
  withLongContextProvider,
  createSchoolProvider,
  resolveCapabilityProvider,
  resolveDelegate,
} from '../src/services/providers.js'
// 滚动对齐的离线断言（自带分组输出与 assert），在这里注册即随包一起跑
import './scroll-align.test.js'
// 思考解析三层 + 折叠入口的离线断言
import './thinking-parse.test.js'
// 关思考的请求侧开关（发哪些字段 / 400 未知字段降级）与 usage.reasoning_tokens
import './thinking-request.test.js'
// 全库会话搜索：流式产出、分块让出、取消与结果上限
import './search.test.js'
// 输入框按键口径：手机端回车只换行、桌面端回车发送、组字期间不发送
import './composer-keys.test.js'
// 移动端抽屉滑动阈值：起手左侧 1/4、松手 1/2 视口宽度、没到阈值回弹
import './gesture-drawer.test.js'
import './message-window.test.js'
// 公式排版不变式：.katex .base 必须 nowrap + min-content（窄屏「字叠字」根因）
import './markdown-math-css.test.js'
// 公式溢出出口：滑条判定的纯函数边界 + 新增规则不许打开 KaTeX 的折行（§32）
import './math-scroll.test.js'
// 内置查看器：URL 形态 / 内容类型 / 环境能力三层判定 + 「打不开」死胡同文案红线
import './viewer-targets.test.js'
// 学校（CSU）网关看图：图片内联直发学校 + 零官方调用 + schema 3 → 4 迁移
import { schoolVisionChecks } from './school-vision.test.js'
// 图片能力判定（2026-11-28 口径）：16 种组合真值表 + 发送前 0 请求 + schema 4 → 5 迁移
import { imagePolicyChecks } from './image-policy.test.js'
// PDF 上传路径：content:// 回来的无后缀文档、上传请求形状与失败文案（异步，见文件末尾）
import { pdfUploadChecks } from './pdf-upload.test.js'
// 导入进度：百分比换算、回调节流与真实 ZIP 端到端（异步，见文件末尾）
import { importProgressChecks } from './import-progress.test.js'
// 本机文档抽取 + 文档判定 + 配置结构第六版（2026-11-28 §28 第 2 条）
import { documentExtractChecks } from './document-extract.test.js'
// 草稿附件卡片四态：无任务 / 上传中 / 成功 / 失败（修「上传图像一直转圈」时补的守卫）
import { attachmentStatusChecks } from './attachment-status.test.js'
// PDF 整页转图（2026-11-29 扫描件主路）：上限判定 + 走图片还是走文字层的真值表 + 文案与缓存键
import { pdfPagesChecks } from './pdf-pages.test.js'
// 粘贴长文本转 .txt 附件：阈值口径 + 取名 / 去重 + 放回输入框的合并规则
import { pastedTextChecks } from './pasted-text.test.js'
// 粘贴落点：转附件时输入框只把选区换成空串 + 「判定只有 applyPaste 一个入口」的源码守卫
import { pasteIntoDraftChecks } from './paste-into-draft.test.js'
// Markdown 块级增量解析：切块边界、与整篇解析等价、未变化块复用同一 node、选项失效（第 34 节 P2）
import './markdown-blocks.test.js'
// 拍照裁剪编辑器的纯几何：夹取 / 8 把手 / 逆时针方向 / 显示裁剪框→源图绘制参数 / 逐像素闭环 + 接线守卫
import './photo-edit-geometry.test.js'
import './picked-image.test.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

// ---------- 1. 消息转换 ----------
console.log('\n[1] toOpenAiMessages')
const converted = toOpenAiMessages([
  { role: 'latest_reminder', content: '当前时间 2026-11-17' },
  {
    role: 'user',
    content: [
      { type: 'image', source: { type: 'url', url: 'data:image/png;base64,AAA' } },
      { type: 'text', text: '这张图里是什么？' },
    ],
  },
  { role: 'assistant', content: [{ type: 'text', text: '是一张图。' }] },
  {
    role: 'user',
    content: [
      // 文档块与 file_id 图片在 OpenAI 协议下必须被丢掉
      { type: 'document', source: { type: 'file', file_id: 'file-api-x' } },
      { type: 'image', source: { type: 'file', file_id: 'file-api-y' } },
      { type: 'text', text: '看看' },
    ],
  },
])
console.log(JSON.stringify(converted, null, 2))
/** 不变式：OpenAI 的 messages 里 system 只可能在开头，且最多一条（每个产出都要过一遍） */
const assertSystemHead = (out: { role: string }[]) => {
  const roles = out.map((m) => m.role)
  const firstSys = roles.indexOf('system')
  assert(firstSys <= 0 && !roles.slice(1).includes('system'), 'system 只可能在开头且最多一条')
}
/** 取一条消息的文本形态（块数组就把文本块拼起来），用来判断 reminder 的折叠落点 */
const textOf = (message: { content: string | { type: string; text?: string }[] }): string =>
  typeof message.content === 'string'
    ? message.content
    : message.content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')
// reminder 折进紧随其后的那条 user：输出比输入少一条，下标整体前移
assert(converted.length === 3, 'reminder 不再单独成一条消息（输出比输入少 1）')
assert(converted[0].role === 'user' && Array.isArray(converted[0].content), '带图提问用内容块数组')
const foldedParts = converted[0].content as { type: string; text?: string }[]
assert(
  foldedParts[0].type === 'text' &&
    (foldedParts[0].text ?? '').includes('<system-reminder>') &&
    (foldedParts[0].text ?? '').includes('当前时间 2026-11-17'),
  'reminder 作为第一个 text part 折进紧随其后的那条 user'
)
assert(foldedParts.at(-1)?.text === '这张图里是什么？', '用户原文排在折叠文本之后')
assert(converted[1].role === 'assistant', 'assistant 随之下移到下标 1')
assert(
  converted[2].content === '看看',
  '只剩文本时用字符串形式、没有 pending 就不加前缀，且丢弃无法投递的附件'
)
assertSystemHead(converted)

// ---------- 1b. 多轮：每条 reminder 只落在紧随其后的那条 user ----------
console.log('\n[1b] 多轮 reminder 的折叠落点')
const multi = toOpenAiMessages([
  { role: 'latest_reminder', content: '提醒A：当前时间 2026-11-17' },
  { role: 'user', content: '第一问' },
  { role: 'assistant', content: [{ type: 'text', text: '第一答' }] },
  { role: 'latest_reminder', content: '提醒B：当前时间 2026-11-18' },
  { role: 'user', content: '第二问' },
])
console.log(JSON.stringify(multi, null, 2))
assert(multi.map((m) => m.role).join() === 'user,assistant,user', '多轮的 roles 里完全没有 system')
assert(
  textOf(multi[0]).includes('提醒A') && !textOf(multi[0]).includes('提醒B'),
  '提醒A 只出现在紧随其后的第一轮 user 里'
)
assert(
  textOf(multi[2]).includes('提醒B') && !textOf(multi[2]).includes('提醒A'),
  '提醒B 只出现在它自己那一轮，不并集、不串轮'
)
assert(
  !multi.some((m) => m.role !== 'user' && textOf(m).includes('提醒')),
  'reminder 不会漏进 assistant 或 system'
)
assertSystemHead(multi)

// ---------- 1c. 收尾兜底 + 空正文 user 不消耗 pending ----------
console.log('\n[1c] reminder 收尾兜底')
const tail = toOpenAiMessages([
  { role: 'user', content: '第一问' },
  { role: 'assistant', content: [{ type: 'text', text: '第一答' }] },
  { role: 'latest_reminder', content: '最后一轮的提醒' },
])
console.log(JSON.stringify(tail, null, 2))
const tailSystem = tail.filter((m) => m.role === 'system')
assert(tailSystem.length === 1, '以 reminder 结尾时恰好兜底一条 system')
assert(tail[0].role === 'system', '兜底的 system 落在下标 0')
assertSystemHead(tail)

// 正文为空的 user 不入库、也不吃 pending：能折就给下一条 user，实在没有就走兜底
const skipEmpty = toOpenAiMessages([
  { role: 'latest_reminder', content: '提醒：空正文不吃 pending' },
  { role: 'user', content: '' },
  { role: 'user', content: '真正的问题' },
])
assert(
  skipEmpty.length === 1 &&
    skipEmpty[0].role === 'user' &&
    textOf(skipEmpty[0]).includes('提醒：空正文不吃 pending') &&
    textOf(skipEmpty[0]).endsWith('真正的问题'),
  '空正文 user 被跳过，pending 留给下一条 user'
)
assertSystemHead(skipEmpty)
const orphan = toOpenAiMessages([
  { role: 'latest_reminder', content: '只有提醒，提问被空正文判掉' },
  { role: 'user', content: '' },
])
assert(orphan.length === 1 && orphan[0].role === 'system', '提问被判掉时残留 reminder 兜底成开头 system')
assertSystemHead(orphan)

/** 把若干 JSON 分片拼成合法的 SSE 流（每个事件之间必须有空行） */
const toSse = (payloads: string[]) =>
  `${payloads.map((payload) => `data: ${payload}\n\n`).join('')}data: [DONE]\n\n`

/** 解析 SSE 流并取出其中的 JSON 分片 */
const parseSse = (text: string) => {
  const decoder = new ServerSentEventDecoder()
  return decoder
    .push(text)
    .flatMap(({ data }) =>
      data
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && line !== '[DONE]')
        .map((line) => JSON.parse(line))
    )
}

// ---------- 2. 流归一化 ----------
console.log('\n[2] OpenAiStreamNormalizer')
const chunks = parseSse(
  toSse([
    `{"id":"chatcmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先想"}}]}`,
    `{"id":"chatcmpl-1","choices":[{"index":0,"delta":{"reasoning_content":"一下"}}]}`,
    `{"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"答案是"}}]}`,
    `{"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":" 42"}}]}`,
    `{"id":"chatcmpl-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
    `{"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":7,"prompt_cache_hit_tokens":40}}`,
  ])
)

const normalizer = new OpenAiStreamNormalizer('deepseek-flash')
const events = chunks.flatMap((chunk) => normalizer.push(chunk))
events.push(...normalizer.end())

/** 把事件折叠成「块」视图，方便断言 */
type Block = { kind: 'thinking' | 'text'; index: number; text: string }
const blocks: Block[] = []
let stopReason: string | undefined
let usage: unknown
for (const event of events) {
  if (event.type === 'content_block_start') {
    blocks.push({
      kind: event.content_block.type === 'thinking' ? 'thinking' : 'text',
      index: event.index,
      text: '',
    })
  } else if (event.type === 'content_block_delta') {
    const block = blocks.at(-1)
    if (!block) continue
    if (event.delta.type === 'thinking_delta') block.text += event.delta.thinking
    if (event.delta.type === 'text_delta') block.text += event.delta.text
  } else if (event.type === 'message_delta') {
    stopReason = event.delta.stop_reason ?? stopReason
    usage = event.usage ?? usage
  }
}
console.log(JSON.stringify({ blocks, stopReason, usage }, null, 2))

assert(blocks.length === 2, '思考块与正文块各一个')
assert(blocks[0].kind === 'thinking' && blocks[0].text === '先想一下', '思考增量正确归并')
assert(blocks[1].kind === 'text' && blocks[1].text === '答案是 42', '正文增量正确归并')
assert(blocks[0].index === 0 && blocks[1].index === 1, '块索引递增')
assert(stopReason === 'end_turn', 'finish_reason=stop 映射为 end_turn')
assert(
  JSON.stringify(usage) ===
    JSON.stringify({
      input_tokens: 60,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 40,
      output_tokens: 7,
    }),
  '用量换算（命中缓存的输入单独计数）'
)
assert(
  events.filter((event) => event.type === 'message_stop').length === 1,
  'message_stop 只发一次'
)

// ---------- 3. 逐字流式（增量不合并） ----------
console.log('\n[3] 逐字流式')
// 每个汉字一个分片，最后一片带结束原因；中间插入保活注释验证会被忽略
const charChunks = [...'你好世界'].map((char, index) =>
  index === 3
    ? `{"id":"c2","choices":[{"index":0,"delta":{"content":"${char}"},"finish_reason":"stop"}]}`
    : `{"id":"c2","choices":[{"index":0,"delta":{"content":"${char}"}}]}`
)
const parsed2 = parseSse(`: keep-alive\n\n${toSse(charChunks)}`)
const normalizer2 = new OpenAiStreamNormalizer('m')
const events2 = [...parsed2.flatMap((chunk) => normalizer2.push(chunk)), ...normalizer2.end()]
const text2 = events2
  .flatMap((event) =>
    event.type === 'content_block_delta' && event.delta.type === 'text_delta' ? [event.delta.text] : []
  )
  .join('')
console.log(`  收到 ${text2.length} 个增量：${JSON.stringify(text2)}`)
assert(text2 === '你好世界', '保活注释被忽略，逐字增量完整保留')

// ---------- 4. 没有 finish_reason 就断流 ----------
console.log('\n[4] 网关不发 finish_reason')
const normalizer3 = new OpenAiStreamNormalizer('m')
const events3 = [
  ...normalizer3.push({ id: 'c3', choices: [{ delta: { content: '半句话' } }] }),
  ...normalizer3.end(),
]
const stopped = events3.some(
  (event) => event.type === 'message_delta' && event.delta.stop_reason === 'end_turn'
)
assert(stopped, '断流时补上结束原因，上层会按已完成收尾')

// ---------- 5. 流中错误帧 ----------
console.log('\n[5] 流中错误帧')
const normalizer4 = new OpenAiStreamNormalizer('m')
let threw = false
try {
  normalizer4.push({ error: { message: 'rate limit exceeded' } })
} catch (error) {
  threw = error instanceof Error && error.message === 'rate limit exceeded'
}
assert(threw, '错误帧抛出可读错误')

// ---------- 6. 能力补位路由（学校 + 官方并行） ----------
console.log('\n[6] planReplyRoute')
const official = { ...createOfficialProvider('sk-official'), model: 'deepseek-flash' }
// 第四版起内置学校集群默认 vision=true（CSU 网关的千问系模型自己能看图）
const school = {
  ...createSchoolProvider(),
  apiKey: 'sk-school',
  baseUrl: 'https://school.example/v1',
}
// 关掉「图片输入」的形态：换成不支持视觉的网关时就是这样
const schoolBlind = { ...school, vision: false }
const providers = [official, school]
const unreadyOfficial = { ...official, apiKey: '' }

const routeOf = (needs: Parameters<typeof planReplyRoute>[1], primary = school) =>
  planReplyRoute(primary, needs, providers)

assert(routeOf({}).provider.id === 'school', '普通文本走学校集群，不浪费官方额度')
assert(
  routeOf({ search: true }).provider.id === 'deepseek-official' &&
    routeOf({ search: true }).reasons.join() === 'search',
  '打开联网搜索时整轮交给官方，并记录原因'
)
assert(
  routeOf({ documents: true }).provider.id === 'deepseek-official',
  '文档解析交给官方'
)
assert(
  routeOf({ search: true, documents: true }).reasons.join() === 'search,document',
  '多个缺口一次补位，原因按固定顺序'
)
assert(
  planReplyRoute(official, { search: true, documents: true }, providers).provider.id ===
    'deepseek-official',
  '官方自己具备全部能力时不动'
)
assert(
  resolveCapabilityProvider(schoolBlind, 'vision', providers)?.id === 'deepseek-official',
  '学校关掉「图片输入」时，图片转写交给官方'
)
const visionSchool = { ...school, vision: true }
assert(
  resolveCapabilityProvider(visionSchool, 'vision', providers)?.id === 'school',
  '自己能看图时图片转写用自己'
)
assert(
  resolveCapabilityProvider(schoolBlind, 'vision', [unreadyOfficial, schoolBlind]) === undefined,
  '补位服务商没配好时不安排图片转写'
)
const noDelegate = { ...school, delegateId: undefined }
assert(
  planReplyRoute(noDelegate, { search: true }, providers).provider.id === 'school' &&
    planReplyRoute(noDelegate, { search: true }, providers).reasons.length === 0,
  '没有补位服务商时保持主服务商，交给上层提示'
)
assert(
  planReplyRoute(school, { search: true }, [unreadyOfficial, school]).provider.id === 'school',
  '补位服务商没配好 Key 时不改路由'
)

// ---------- 7. 内联图片按附件 id 匹配 ----------
console.log('\n[7] toRequestMessages 内联图片')
const inlineImage = 'data:image/png;base64,AAA'
const inlineMap = new Map([['f1', inlineImage]])
const imageFile = {
  id: 'f1',
  serverId: null,
  name: 'a.png',
  size: 1,
  isImage: true,
  mimeType: 'image/png',
}
const documentFile = {
  id: 'f2',
  serverId: null,
  name: 'b.pdf',
  size: 2,
  isImage: false,
  mimeType: 'application/pdf',
}
const question: UserMessage = {
  id: 'u1',
  role: 'user',
  content: '看图',
  files: [imageFile, documentFile],
  createdAt: 1,
}
const built = toRequestMessages([], question, undefined, false, undefined, inlineMap)
const inlineBlocks = built[0].content as {
  type: string
  source?: { type: string; url?: string }
}[]
assert(Array.isArray(built[0].content), '有附件时用内容块数组')
assert(
  inlineBlocks[0].type === 'image' && inlineBlocks[0].source?.url === inlineImage,
  '图片按附件 id 换成 data URL'
)
assert(
  !inlineBlocks.some((block) => block.type === 'document'),
  '没有 file_id 的文档不进入请求'
)
assert(
  JSON.stringify(toOpenAiMessages(built)[0].content).includes('data:image/png;base64,AAA'),
  'OpenAI 协议拿到可投递的 image_url'
)

// 图片转写模式：学校看不到图，请求里用转写文本代替图片块
const digestedQuestion: UserMessage = {
  ...question,
  imageDigest: '图 1：白底黑字，写着「你好」。',
}
const digested = toRequestMessages([], digestedQuestion, undefined, false, undefined, new Map(), true)
const digestedContent = digested[0].content
assert(
  typeof digestedContent === 'string' &&
    digestedContent.includes('【图片转写】') &&
    digestedContent.includes('白底黑字') &&
    digestedContent.includes('看图'),
  '图片转写进入学校请求，并保留用户问题'
)
assert(
  !JSON.stringify(digested).includes('image_url'),
  '转写模式下不再投递图片块'
)

// ---------- 长文本服务商：地址规则、能力补位与计费 ----------
console.log('\n[长文本] DeepSeek 长文本（OpenAI 兼容路由）')
const long = { ...createLongContextProvider(official.apiKey) }
const withLong = [official, long, school]
assert(
  long.protocol === 'openai' && long.baseUrl === 'https://api.deepseek.com',
  '长文本服务商走 OpenAI 兼容协议，地址就是 api.deepseek.com'
)
assert(
  chatCompletionsUrl(long.baseUrl) === 'https://api.deepseek.com/v1/chat/completions',
  '地址不带版本号时补 /v1/chat/completions（这才是 1M 上下文那条路由）'
)
assert(
  anthropicBase(official.baseUrl) === 'https://api.deepseek.com/anthropic/v1',
  '官方协议补 /anthropic/v1，两条路由互不串'
)
assert(
  modelsUrl(long.baseUrl, 'openai') === 'https://api.deepseek.com/v1/models',
  '长文本拉模型用 /v1/models'
)
assert(long.apiKey === official.apiKey, '长文本复用官方 Key，不用用户再填一遍')
assert(
  resolveDelegate(long, withLong)?.id === official.id,
  '长文本缺的联网搜索 / 文档解析补位给 DeepSeek 官方'
)
assert(
  planReplyRoute(long, {}, withLong).provider.id === LONG_CONTEXT_PROVIDER_ID,
  '普通长文本对话就留在长文本，不去花官方的搜索钱'
)
assert(
  planReplyRoute(long, { search: true }, withLong).provider.id === official.id &&
    planReplyRoute(long, { search: true }, withLong).reasons.join() === 'search',
  '打开联网搜索时整轮交给官方'
)
assert(
  resolveCapabilityProvider(long, 'vision', withLong)?.id === LONG_CONTEXT_PROVIDER_ID,
  '长文本自己能看图，不必再让官方转写'
)
// 老配置（第二版）升级到第三版：自动补上长文本，Key 跟着官方走
const legacyList = [{ ...official }, { ...school }]
const upgraded = withLongContextProvider(legacyList)
assert(
  upgraded.map((item) => item.id).join() === [official.id, LONG_CONTEXT_PROVIDER_ID, school.id].join(),
  '旧配置升级后长文本排在官方后面'
)
assert(
  upgraded[1].apiKey === official.apiKey,
  '升级时把官方 Key 复制给长文本，老用户不用重新填'
)
assert(withLongContextProvider(withLong) === withLong, '已经有长文本时不重复插入')
assert(
  withLongContextProvider([{ ...school }])[0].id === LONG_CONTEXT_PROVIDER_ID,
  '配置里没有官方服务商时也不会越界'
)
const longUnready = { ...long, apiKey: '' }
assert(
  planReplyRoute(longUnready, { search: true }, [{ ...official, apiKey: '' }, longUnready, school])
    .provider.id === LONG_CONTEXT_PROVIDER_ID,
  '官方没配 Key 时不强塞给官方，保持长文本'
)
assert(
  isContextOverflowError(400, "This model's maximum context length is 32768 tokens"),
  '识别「最大上下文 32768」这类超限报错'
)
assert(
  isContextOverflowError(400, 'prompt is too long: 105000 tokens > 32000 maximum'),
  '识别 Anthropic 风格的 prompt is too long'
)
assert(
  !isContextOverflowError(401, 'maximum context length is 32768 tokens'),
  '非 400 不判超限，避免把鉴权错误说成上下文问题'
)
assert(!isContextOverflowError(429, 'Too Many Requests'), '限流不算上下文超限')

// ---------- 8. 本地费用估算 ----------
console.log('\n[8] estimateCost')
const oneMTokens = {
  input_tokens: 1_000_000,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 1_000_000,
}
// 2026-11-17 是周二；02:00 UTC = 北京时间 10:00（高峰）
const peakAt = Date.UTC(2026, 10, 17, 2, 0, 0)
// 12:00 UTC = 北京时间 20:00（空闲，半价）
const idleAt = Date.UTC(2026, 10, 17, 12, 0, 0)
assert(estimateCost(official, 'deepseek-flash', oneMTokens, peakAt) === 10, 'flash 高峰价：2 + 8 = 10 元/百万')
assert(estimateCost(official, 'deepseek-flash', oneMTokens, idleAt) === 5, 'flash 空闲半价：5 元/百万')
assert(
  estimateCost(official, 'deepseek-v4-pro', oneMTokens, peakAt) === 36,
  'v4-pro 高峰价：9 + 27 = 36 元/百万'
)
assert(
  estimateCost(school, 'deepseek-flash', oneMTokens, peakAt) === undefined,
  '学校集群免费：不估价（连 0 都不算进费用，免得和官方混在一起）'
)
assert(
  estimateCost(long, 'deepseek-flash', oneMTokens, peakAt) === 10,
  '长文本路由按官方同一套单价计费，别把这一路的 token 漏算'
)
assert(
  estimateCost(
    { ...long, baseUrl: 'https://proxy.example.com/v1' },
    'deepseek-flash',
    oneMTokens,
    peakAt
  ) === undefined,
  '长文本被改成代理地址后不猜价格'
)
assert(
  estimateCost(
    { ...school, id: 'my-official-copy', baseUrl: 'https://api.deepseek.com/v1' },
    'deepseek-flash',
    oneMTokens,
    peakAt
  ) === 10,
  '判断只看地址：自己添加的服务商只要指向官方域名就按官方价计价'
)
assert(
  estimateCost(official, 'unknown-model', oneMTokens, peakAt) === undefined,
  '未知模型不估算'
)
assert(estimateCost(official, 'deepseek-flash', undefined, peakAt) === undefined, '没有用量不估算')
assert(formatCost(0.02) === '￥0.02', '费用显示为 ￥0.02')

// ---------- 9. 费用总和（按 token 重算，不是把显示值相加） ----------
console.log('\n[9] 累计费用总和')
/** 只填费用统计要用到的字段，造一条回答；时间默认空闲时段 */
const replyOf = (id: string, patch: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt: idleAt,
  model: 'deepseek-flash',
  providerId: 'deepseek-official',
  prefix: true,
  status: 'done',
  blocks: [],
  ...patch,
})
const chatOf = (id: string, messages: Message[]): Session => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  messages,
})

// 空闲时段 flash 输出 1000 token = 0.004 元：单独看每一轮都显示 ￥0.00
const cheapUsage = {
  input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 1000,
}
const tinyChat = chatOf(
  'tiny',
  [0, 1, 2, 3, 4].map((index) => replyOf('t' + index, { usage: cheapUsage }))
)
const tinyStats = summarizeSessionCost(tinyChat, withLong)
const tinyShown = tinyChat.messages.map((message) =>
  formatCost(estimateMessageCost(message as AssistantMessage, withLong) ?? 0)
)
const tinyShownTotal = tinyShown.reduce((sum, text) => sum + Number(text.slice(1)), 0)
assert(
  tinyShown.every((text) => text === '￥0.00') && tinyShownTotal === 0,
  '5 轮每轮都显示 ￥0.00，把显示值相加得到 ￥0.00'
)
assert(tinyStats.totalCost === 0.02, '按原始 token 重算的总和是 0.02 元（未取整相加）')
assert(
  formatCostTotal(tinyStats.totalCost) === '￥0.02',
  '5 轮 0.004 的总和显示 ￥0.02，不是显示值相加的 ￥0.00'
)

// 有 usage 无 cost 要现算；已存 cost 优先；两者都没有不计入
const mixedChat = chatOf('mixed', [
  replyOf('a', { usage: { ...cheapUsage, input_tokens: 1000 } }),
  replyOf('b', { cost: 0.5 }),
  replyOf('c'),
  replyOf('d', { cost: 0.25, usage: cheapUsage, model: 'deepseek-v4-pro' }),
])
const mixedStats = summarizeSessionCost(mixedChat, withLong)
const [firstMixed, , , lastMixed] = mixedChat.messages as AssistantMessage[]
assert(
  estimateMessageCost(firstMixed, withLong) === 0.005,
  '有 usage 无 cost 的消息（含导入历史）按 usage 现算后计入'
)
assert(estimateMessageCost(lastMixed, withLong) === 0.25, '已存的未取整 cost 优先于 usage 现算')
assert(mixedStats.rounds === 3, '既没有 usage 也没有 cost 的轮次不计入总和')
assert(
  mixedStats.inputTokens === 1000 && mixedStats.outputTokens === 2000,
  '输入 / 输出 token 合计按原始 usage 累计'
)
assert(mixedStats.totalCost === 0.755, '会话小计 = usage 现算 + 已存 cost，全程不取整')

// 免费 / 非官方服务商：完全不进费用统计（既不算钱，也不算 token，更不算轮次）
const freeChat = chatOf('free', [
  replyOf('s1', { providerId: 'school', usage: oneMTokens }),
  replyOf('s2', { providerId: 'custom-x', model: 'gpt-4o-mini', usage: oneMTokens }),
])
const freeStats = summarizeSessionCost(freeChat, withLong)
assert(freeStats.totalCost === 0, '学校集群 / 自建网关不估价，一分钱都不加')
assert(freeStats.rounds === 0, '不估价的轮次不算进官方请求轮次')
assert(
  freeStats.inputTokens === 0 && freeStats.outputTokens === 0,
  '免费服务商的 token 也不计入，避免和官方的量混在一个合计里',
)

// 长文本那一轮的 token 也要计入总和；服务商被删掉后按内置模板兜底
const longChat = chatOf('long', [
  replyOf('L1', { providerId: LONG_CONTEXT_PROVIDER_ID, usage: oneMTokens, createdAt: peakAt }),
])
assert(summarizeSessionCost(longChat, withLong).totalCost === 10, '长文本轮的 token 按官方价计入总和')
assert(
  estimateMessageCost(replyOf('x', { usage: oneMTokens, createdAt: peakAt }), []) === 10,
  '官方服务商已被删除时，历史消息按内置官方模板估价'
)
assert(
  estimateMessageCost(
    replyOf('y', { providerId: LONG_CONTEXT_PROVIDER_ID, usage: oneMTokens, createdAt: peakAt }),
    []
  ) === 10,
  '长文本服务商已被删除时按内置官方价估价，不漏算'
)

// 跨会话总计，以及由每会话小计累计成总额（缺项不猜）
const allStats = summarizeCostStats([tinyChat, mixedChat, freeChat, longChat], withLong)
assert(allStats.sessions === 4 && allStats.rounds === 9, '总计含会话数与官方请求轮次（免费轮次不算）')
assert(allStats.totalCost === 10.775, '总计 = 各会话未取整小计相加')
assert(formatCostTotal(allStats.totalCost) === '￥10.78', '总计显示 ￥10.78')
assert(
  allStats.inputTokens === 1_001_000 && allStats.outputTokens === 1_007_000,
  '总计的输入 / 输出 token 合计只含官方 API 的部分'
)
const partStats = sumSessionCosts([tinyStats, undefined, mixedStats])
assert(
  partStats.sessions === 2 && partStats.totalCost === 0.775,
  '由小计累计总额时忽略还没统计过的会话'
)

// 展示兜底：实际有费用绝不能显示 0 元
assert(formatCostTotal(0.004) === '<￥0.01', '总额不足一分钱时兜底显示 <￥0.01')
assert(formatCostTotal(0) === '￥0.00', '确实没花钱才显示 ￥0.00')
assert(formatCostTotal(1.234) === '￥1.23', '总额四舍五入到分')
assert(formatCost(0.004) === '￥0.00', '每轮显示口径没改，仍按原样显示 ￥0.00')
assert(formatTokenCount(1234567) === '1,234,567', 'token 数加千分位')

// PDF 上传 / 导入进度那几个用例是异步的，跑完再收尾，失败时以非零码退出
pdfUploadChecks
  .then(() => importProgressChecks)
  .then(() => schoolVisionChecks)
  .then(() => imagePolicyChecks())
  .then(() => documentExtractChecks)
  .then(() => attachmentStatusChecks())
  .then(() => pdfPagesChecks())
  // ↑ PDF 整页转图的断言里有异步的内容键计算；粘贴转附件还要 await 回读附件正文，两条都排在末尾
  .then(() => pastedTextChecks())
  .then(() => pasteIntoDraftChecks())
  .then(() => console.log('\n全部通过\n'))
  .catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
