/**
 * 「学校（CSU）网关自己能看图」的离线断言。
 *
 * 修的问题：内置学校集群过去被标成「图片输入=关闭 + 补位 DeepSeek 官方」，
 * 于是拍照给学校时会先花官方 token 把图片转写成文字（还只有 2048 token，会丢布局 / 颜色 / 多步视觉推理），
 * 再让学校作答。学校提供的模型本身支持视觉，这趟转写是白花钱 + 丢细节。
 *
 * 六段：
 * 1. 默认能力：学校默认 vision=on，且**只有**图片能力变了 —— 联网搜索、文档解析仍整轮交给官方；
 * 2. 图片直发学校：用真实的 streamChat + 桩 fetch 抓**实际发出的请求**：
 *    URL 指向学校、body 里是内联 image_url、对 api.deepseek.com 的请求数 = 0；
 * 3. vision=off 的退回路径没坏：由用户**显式打开**「让 DeepSeek 官方代看一眼」后才由官方转写
 *    （Anthropic 协议走 file_id），学校请求里只有转写文本；代看关着（新默认）时是「拦住并报可操作错误」，
 *    不再自动花官方的钱（判定见 _test/image-policy.test.ts 的真值表）；
 * 4. schema 3 → 4 迁移：不覆盖用户改过的值、幂等、2 → 3 → 4 链路连续、已是当前版本不再跑；
 * 5. 存储层（假 localStorage）：版本号落盘为 4、只写一次、用户后来关掉的图片输入不会再被打开；
 * 6. 费用口径：学校轮次（哪怕模型名叫 deepseek-flash）依旧不估价，转写那次官方调用才计价。
 */
import { toOpenAiMessages } from '../src/services/api/openai.js'
import { chatCompletionsUrl, streamChat } from '../src/services/api/client.js'
import type { CreateMessageRequest, MessageUsage } from '../src/services/api/types.js'
import { toRequestMessages } from '../src/services/chat/reply.js'
import { planReplyRoute } from '../src/services/chat/routing.js'
import { createImageDigest } from '../src/services/chat/imageDigest.js'
import { planRoundImages } from '../src/services/chat/imagePolicy.js'
import type { FileAttachment, UserMessage } from '../src/services/chat/types.js'
import {
  LONG_CONTEXT_PROVIDER_ID,
  OFFICIAL_PROVIDER_ID,
  PROVIDERS_SCHEMA_VERSION,
  SCHOOL_PROVIDER_ID,
  createLongContextProvider,
  createOfficialProvider,
  createSchoolProvider,
  migrateProviders,
  readProvidersSchemaVersion,
  resolveCapabilityProvider,
  supportsCapability,
  upgradeProviderConfigs,
  upgradeSchoolVision,
  type Provider,
} from '../src/services/providers.js'
import { estimateCost, isOfficialBaseUrl } from '../src/services/pricing.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '）')

/** 抓请求用的桩 fetch：记录 URL / 鉴权头 / 请求体，返回一段可用的 SSE */
type SpiedCall = { url: string; headers: Record<string, string>; body: string }
const withStubbedFetch = async (
  sse: string,
  run: (calls: SpiedCall[]) => void | Promise<void>
): Promise<void> => {
  const calls: SpiedCall[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({
      url: String(input),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === 'string' ? init.body : '',
    })
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

/** OpenAI 兼容网关的最小 SSE：一句正文 + 结束原因 + usage */
const OPENAI_SSE = [
  'data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","content":"图里写着 HELLO"}}]}',
  '',
  'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
  '',
  'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":300,"completion_tokens":8}}',
  '',
  'data: [DONE]',
  '',
  '',
].join('\n')

/** Anthropic 兼容网关的最小 SSE：一段转写文字 */
const ANTHROPIC_SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"m1","model":"deepseek-flash","usage":{"input_tokens":500,"output_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}',
  '',
  'event: content_block_start',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"图 1：白底黑字写着 HELLO。"}}',
  '',
  'event: content_block_stop',
  'data: {"type":"content_block_stop","index":0}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":500,"output_tokens":40,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}',
  '',
  'event: message_stop',
  'data: {"type":"message_stop"}',
  '',
  '',
].join('\n')

const imageFile = (serverId: string | null): FileAttachment => ({
  id: 'f1',
  serverId,
  name: 'photo.png',
  size: 3,
  isImage: true,
  mimeType: 'image/png',
})
const IMAGE_URL = 'data:image/png;base64,iVBORw0KGgo='
const questionOf = (files: FileAttachment[], imageDigest?: string): UserMessage => ({
  id: 'u1',
  role: 'user',
  content: '这张图里是什么？',
  files,
  createdAt: 1,
  ...(imageDigest ? { imageDigest } : {}),
})
const usageOf = (input: number, output: number): MessageUsage => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
})

export const schoolVisionChecks = (async () => {
  const official = { ...createOfficialProvider('sk-official'), model: 'deepseek-flash' }
  const long = createLongContextProvider(official.apiKey)
  const school = {
    ...createSchoolProvider(),
    apiKey: 'sk-school',
    baseUrl: 'https://csu-gateway.example.edu/v1',
  }
  const providers = [official, long, school]

  // ---------- 1. 默认能力：只有图片能力变了 ----------
  console.log('\n[school-vision 1] 内置学校集群的默认能力')
  eq(createSchoolProvider().vision, true, '学校集群默认打开「图片输入」')
  eq(school.id, SCHOOL_PROVIDER_ID, '内置学校服务商 id 常量为 school')
  eq(createSchoolProvider().builtin, true, '学校集群仍是内置项（名称与协议只读的约定没破）')
  eq(createSchoolProvider().protocol, 'openai', '学校集群仍是 OpenAI 兼容协议')
  eq(supportsCapability(school, 'vision'), true, 'supportsCapability 认为学校自己能看图')
  eq(
    resolveCapabilityProvider(school, 'vision', providers)?.id,
    SCHOOL_PROVIDER_ID,
    '图片能力由学校自己承担，不再找官方'
  )
  eq(school.delegateId, OFFICIAL_PROVIDER_ID, '补位服务商仍配着 DeepSeek 官方')
  eq(supportsCapability(school, 'search'), false, '联网搜索能力没被顺手打开')
  eq(supportsCapability(school, 'document'), false, '文档解析能力没被顺手打开')
  eq(planReplyRoute(school, {}, providers).provider.id, SCHOOL_PROVIDER_ID, '纯文字轮次留在学校')
  eq(
    planReplyRoute(school, { search: true }, providers).provider.id,
    OFFICIAL_PROVIDER_ID,
    '打开联网搜索仍整轮交给官方'
  )
  eq(
    planReplyRoute(school, { search: true }, providers).reasons.join(),
    'search',
    '联网搜索的补位原因照旧记录'
  )
  eq(
    planReplyRoute(school, { documents: true }, providers).reasons.join(),
    'document',
    '上下文有 PDF 时仍整轮交给官方'
  )
  eq(
    planReplyRoute(school, { search: true, documents: true }, providers).reasons.join(),
    'search,document',
    '联网 + 文档两个缺口仍一次补位给官方'
  )
  eq(
    resolveCapabilityProvider(school, 'document', providers)?.id,
    OFFICIAL_PROVIDER_ID,
    '文档解析仍由官方处理'
  )
  eq(
    planReplyRoute(school, { search: true }, [{ ...official, apiKey: '' }, long, school]).provider.id,
    SCHOOL_PROVIDER_ID,
    '官方没填 Key 时联网搜索不改路由（原有保护没退化）'
  )

  // ---------- 2. 图片直发学校：抓真实请求 ----------
  console.log('\n[school-vision 2] 图片内联直发学校，官方请求数 = 0')
  const inline = new Map([['f1', IMAGE_URL]])
  const question = questionOf([imageFile(null)])
  // 学校自己能看图 → store.ts 里 imageDigests = false，图片按 data URL 内联
  const imageDigests = !supportsCapability(school, 'vision')
  eq(imageDigests, false, '学校默认不会走图片转写分支')
  const messages = toRequestMessages([], question, undefined, false, undefined, inline, imageDigests)
  const openAiBody = {
    model: school.model,
    messages: toOpenAiMessages(messages),
    stream: true as const,
    stream_options: { include_usage: true },
  }
  const anthropicBody: CreateMessageRequest = {
    model: school.model,
    messages,
    max_tokens: 1024,
  }
  await withStubbedFetch(OPENAI_SSE, async (calls) => {
    let text = ''
    for await (const event of streamChat(
      school,
      anthropicBody,
      openAiBody,
      new AbortController().signal
    )) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        text += event.delta.text
      }
    }
    eq(text, '图里写着 HELLO', '流式回复正常收完（桩请求真的发出去了）')
    eq(calls.length, 1, '这一轮只发出 1 个请求')
    eq(calls[0].url, chatCompletionsUrl(school.baseUrl), '请求地址是学校的 /v1/chat/completions')
    eq(
      calls[0].url,
      'https://csu-gateway.example.edu/v1/chat/completions',
      'URL 指向学校网关，不是 api.deepseek.com'
    )
    eq(calls[0].url.includes('api.deepseek.com'), false, 'URL 里不含官方域名')
    eq(calls[0].headers.Authorization, 'Bearer sk-school', '带的是学校的 Key')
    const sent = JSON.parse(calls[0].body)
    const content = sent.messages.at(-1).content
    eq(Array.isArray(content), true, '图片轮次的提问用内容块数组')
    eq(content[0].type, 'image_url', '第一个块就是图片（内联，不是转写文本）')
    eq(content[0].image_url.url, IMAGE_URL, '图片 data URL 原样内联发给学校')
    eq(calls[0].body.includes('【图片转写】'), false, '请求体里没有图片转写文本')
    eq(calls[0].body.includes('视觉信息转写器'), false, '没有触发转写系统提示词')
    eq(
      calls.filter((call) => call.url.includes('api.deepseek.com')).length,
      0,
      '对 api.deepseek.com 的请求数 = 0（零官方调用）'
    )
  })

  // 追问：历史轮次的图片同样内联直发，不需要转写
  const historyQuestion = questionOf([imageFile(null)])
  const historyReply = {
    id: 'a1',
    role: 'assistant' as const,
    status: 'done' as const,
    blocks: [{ type: 'text' as const, text: '看到 HELLO。', citations: [] }],
    createdAt: 2,
  }
  const followMessages = toRequestMessages(
    [historyQuestion, historyReply],
    questionOf([]),
    undefined,
    false,
    undefined,
    inline,
    false
  )
  const followBody = JSON.stringify(toOpenAiMessages(followMessages))
  // 一个图片块在 OpenAI 形态里是 {type:'image_url', image_url:{url}}，所以按 data URL 计数
  eq(followBody.split(IMAGE_URL).length - 1, 1, '追问时历史图片只带一份原图')
  eq(followBody.includes('"type":"image_url"'), true, '追问请求里是 image_url 内容块')
  eq(followBody.includes('【图片转写】'), false, '追问也不带转写文本')

  // ---------- 3. 关掉「图片输入」：默认拦住，显式开代看才退回官方转写 ----------
  console.log('\n[school-vision 3] vision=off：默认拦住，开了代看才退回官方转写')
  const schoolOff = { ...school, vision: false }
  eq(supportsCapability(schoolOff, 'vision'), false, '关掉开关后学校看不懂图')
  eq(
    resolveCapabilityProvider(schoolOff, 'vision', providers)?.id,
    OFFICIAL_PROVIDER_ID,
    '图片转写交回官方（原有路径没删）'
  )
  // 2026-11-28 口径改了这条期望：关掉「图片输入」**不再**自动进转写分支，
  // 默认是发送前拦住（0 请求）；老路径改由下面「显式打开代看」那一条覆盖，代码一行没删。
  eq(
    planRoundImages(schoolOff, { hasImages: true, hasStoredDigest: false }, providers).mode,
    'block',
    '关掉开关且没开代看（新默认）→ 拦住报错，不进转写分支'
  )
  eq(
    planRoundImages({ ...schoolOff, visionDelegate: true }, { hasImages: true, hasStoredDigest: false }, providers).mode,
    'officialDigest',
    '老路径仍可达：显式打开「让 DeepSeek 官方代看一眼」才进 store 的转写分支'
  )
  const digestMessages = toRequestMessages(
    [],
    questionOf([imageFile('file-1')], '图 1：白底黑字写着 HELLO。'),
    undefined,
    false,
    undefined,
    new Map(),
    true
  )
  const digestBody = JSON.stringify(toOpenAiMessages(digestMessages))
  eq(digestBody.includes('【图片转写】'), true, '转写文本进入学校请求')
  eq(digestBody.includes('image_url'), false, '转写模式下不再向学校投图片块')
  await withStubbedFetch(ANTHROPIC_SSE, async (calls) => {
    const digest = await createImageDigest(
      official,
      [imageFile('file-1')],
      '这张图里是什么？',
      new AbortController().signal
    )
    eq(digest.text, '图 1：白底黑字写着 HELLO。', '官方转写结果可读')
    eq(calls.length, 1, '转写只调官方一次')
    eq(calls[0].url, 'https://api.deepseek.com/anthropic/v1/messages', '转写请求打到官方 Messages API')
    const sent = JSON.parse(calls[0].body)
    eq(String(sent.system).includes('视觉信息转写器'), true, '转写用转写系统提示词')
    eq(sent.max_tokens, 2048, '转写输出上限仍是 2048 token')
    eq(sent.messages[0].content[0].source.type, 'file', '官方协议按 file_id 引用图片')
    eq(digest.usage?.input_tokens, 500, '转写的 usage 回传，用于把官方费用算进本轮')
  })
  eq(
    resolveCapabilityProvider(
      schoolOff,
      'vision',
      [{ ...official, apiKey: '' }, long, schoolOff]
    ),
    undefined,
    '官方没填 Key 时不安排转写，交给上层明确报错（不静默丢图）'
  )

  // ---------- 4. schema 3 → 4 迁移 ----------
  console.log('\n[school-vision 4] 配置结构 3 → 4 迁移')
  eq(PROVIDERS_SCHEMA_VERSION, 6, '当前配置结构版本为 6（第五版补 visionDelegate=false，第六版补 documentDelegate=false）')
  const untouchedSchool = { ...school, vision: false } // 第三版默认形态：图片交给官方转写
  const v3 = [{ ...official }, { ...long }, untouchedSchool]
  const upgraded = upgradeProviderConfigs(v3, 3)
  eq(upgraded[2].vision, true, '第三版默认配置升到 4：学校图片输入打开')
  eq(upgraded[1].id, LONG_CONTEXT_PROVIDER_ID, '升级不影响第三版补上的长文本服务商')
  const { vision: _before, ...beforeRest } = untouchedSchool
  const { vision: _after, ...afterRest } = upgraded[2]
  eq(JSON.stringify(afterRest), JSON.stringify(beforeRest), '除 vision 外所有字段原样保留')
  eq(upgraded[0] === v3[0], true, '官方服务商对象原样带走（没被重建）')
  eq(
    JSON.stringify(upgradeProviderConfigs(v3, 3)),
    JSON.stringify(upgraded),
    '同一输入升级两次结果一致（纯函数幂等）'
  )
  eq(
    upgradeProviderConfigs(upgraded, PROVIDERS_SCHEMA_VERSION) === upgraded,
    true,
    '已是当前版本时原样返回，不再跑升级'
  )
  eq(upgradeSchoolVision(upgraded)[2] === upgraded[2], true, '图片输入已经是 true 时服务商对象原样带走')

  // 用户自己在设置里改过的值：一条都不被覆盖
  const editedSchool: Provider = {
    ...school,
    name: 'CSU 网关',
    baseUrl: 'https://gate.csu.edu.cn/api/v1',
    apiKey: 'sk-csu-user-filled',
    models: ['qwen2.5-vl-72b-instruct', 'DeepSeek-V4.1-Flash-1017'],
    model: 'qwen2.5-vl-72b-instruct',
    vision: false,
    thinking: true,
    thinkingOffUnsupported: true,
    params: { temperature: 0.3, topP: 0.9, maxTokens: 999 },
  }
  const edited = [{ ...official }, { ...long }, editedSchool]
  const editedAfter = upgradeProviderConfigs(edited, 3)
  const { vision: _editedBefore, ...editedBeforeRest } = editedSchool
  const { vision: _editedAfter, ...editedAfterRest } = editedAfter[2]
  eq(
    JSON.stringify(editedAfterRest),
    JSON.stringify(editedBeforeRest),
    '用户改过的名字 / 地址 / Key / 模型 / 参数 / 补位 / 思考标记一条都没被覆盖'
  )
  eq(editedAfter[2].vision, true, '唯一的变化是图片输入按新默认打开')
  eq(editedAfter[2].delegateId, OFFICIAL_PROVIDER_ID, '用户保留的补位服务商不变')
  const alreadyOn = [{ ...official }, { ...long }, { ...school, vision: true }]
  eq(
    upgradeProviderConfigs(alreadyOn, 3)[2] === alreadyOn[2],
    true,
    '自己开过图片输入的学校配置原样不动'
  )
  const customSameId: Provider = { ...school, builtin: undefined, vision: false }
  eq(
    upgradeProviderConfigs([{ ...official }, customSameId], 3)[1].vision,
    false,
    '非内置的同 id 服务商不被升级（只动内置项）'
  )
  const noSchool = [{ ...official }, { ...long }]
  const kept = upgradeProviderConfigs(noSchool, 3)
  eq(JSON.stringify(kept), JSON.stringify(noSchool), '删掉的学校集群不会被重新塞回来')
  eq(kept[0] === noSchool[0] && kept[1] === noSchool[1], true, '没有学校项时服务商对象逐个原样带走')
  eq(upgradeProviderConfigs(noSchool, PROVIDERS_SCHEMA_VERSION) === noSchool, true, '已是当前版本时连数组都不重建')

  // 2 → 3 → 4 连续升级链：老配置一步到位
  const v2School: Provider = { ...school, vision: true, delegateId: undefined }
  const v2 = [{ ...official }, { ...v2School }]
  const from2 = upgradeProviderConfigs(v2, 2)
  eq(from2.length, 3, '第二版配置补上内置长文本')
  eq(from2[1].id, LONG_CONTEXT_PROVIDER_ID, '长文本插在官方后面')
  eq(from2[1].apiKey, official.apiKey, '长文本沿用官方 Key')
  eq(from2[2].delegateId, OFFICIAL_PROVIDER_ID, '第二版起缺失能力补位给官方（联网 / 文档）')
  eq(from2[2].vision, true, '第二版一路升到第四版：图片输入最终是打开的')
  const from0 = upgradeProviderConfigs([{ ...official }, { ...v2School }], 0)
  eq(from0.length, 3, '没存过版本标记的老配置跑完整条升级链')
  eq(from0[2].vision, true, '没存过版本标记的老配置也拿到新默认')

  // ---------- 5. 存储层：版本号落盘 + 只迁移一次 ----------
  console.log('\n[school-vision 5] 存储层迁移只跑一次')
  const store = new Map<string, string>([
    ['chat-demo:providers', JSON.stringify(v3)],
    ['chat-demo:providers-schema', '3'],
  ])
  const fakeStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
  const globalScope = globalThis as { localStorage?: unknown }
  const hadLocalStorage = 'localStorage' in globalScope
  const originalLocalStorage = globalScope.localStorage
  globalScope.localStorage = fakeStorage
  try {
    eq(readProvidersSchemaVersion(), 3, '读到已存的版本 3')
    const stored: Provider[] = JSON.parse(store.get('chat-demo:providers') as string)
    const migrated = migrateProviders(stored, true)
    eq(migrated[2].vision, true, '已存配置里的学校集群也拿到图片输入新默认')
    eq(readProvidersSchemaVersion(), PROVIDERS_SCHEMA_VERSION, '迁移后版本号落盘为 5')
    eq(
      JSON.parse(store.get('chat-demo:providers') as string)[2].vision,
      true,
      '新默认已写回 localStorage'
    )
    eq(
      JSON.parse(store.get('chat-demo:providers') as string)[0].apiKey,
      official.apiKey,
      '官方 Key 原样落盘，没被迁移改动'
    )
    // 用户之后自己把图片输入关掉（换成不支持视觉的网关，走设置里的正常保存落盘），
    // 下次进应用不能被迁移重新打开 —— 版本号已是 4，升级链根本不再跑
    const turnedOff = migrated.map((item) =>
      item.id === SCHOOL_PROVIDER_ID ? { ...item, vision: false } : item
    )
    store.set('chat-demo:providers', JSON.stringify(turnedOff))
    const reread: Provider[] = JSON.parse(store.get('chat-demo:providers') as string)
    const again = migrateProviders(reread, true)
    eq(again === reread, true, '版本已到 4 时直接原样返回，不再跑升级')
    const persisted = JSON.parse(store.get('chat-demo:providers') as string) as Provider[]
    eq(persisted[2].vision, false, '用户后来手动关掉的图片输入不会被再次打开（只迁移一次）')
    eq(store.get('chat-demo:providers'), JSON.stringify(reread), '第二次进入不重写存储')
    eq(store.get('chat-demo:providers-schema'), '6', '版本号不会退回 3（一次跑完 3 → 4 → 5 → 6）')
    store.set('chat-demo:providers-schema', 'abc')
    eq(readProvidersSchemaVersion(), 0, '版本标记存坏了按 0 处理（链路不断）')
  } finally {
    if (hadLocalStorage) {
      globalScope.localStorage = originalLocalStorage
    } else {
      delete globalScope.localStorage
    }
  }

  // ---------- 6. 费用口径 ----------
  console.log('\n[school-vision 6] 学校轮次仍不计价')
  eq(isOfficialBaseUrl(school.baseUrl), false, '学校地址不算官方地址')
  eq(
    estimateCost(school, 'deepseek-flash', usageOf(300, 8), Date.now()),
    undefined,
    '学校轮次（模型名叫 deepseek-flash）也不估价'
  )
  eq(
    estimateCost(school, 'qwen2.5-vl-72b-instruct', usageOf(300, 8), Date.now()),
    undefined,
    '千问系模型名同样不估价'
  )
  eq(
    typeof estimateCost(official, 'deepseek-flash', usageOf(500, 40), Date.now()),
    'number',
    '官方转写那次调用仍按官方单价估价（口径没回退）'
  )
})()
