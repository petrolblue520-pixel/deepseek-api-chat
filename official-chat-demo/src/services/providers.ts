import { create } from 'zustand'
import { createId } from '../utils/id.js'

/**
 * 服务商配置：一个服务商 = 一套 base_url + API Key + 模型列表。
 * 支持两类协议：
 * - `anthropic`：DeepSeek 官方 Messages API（`/anthropic/v1/messages`），联网搜索、文件解析、
 *   会话标题等能力都挂在这条协议上；
 * - `openai`：OpenAI 兼容的 `/chat/completions`，学校自建、one-api / new-api、vLLM、
 *   Ollama、LM Studio、以及 OpenAI、Kimi、通义、智谱等第三方都走这条。
 */
export type Protocol = 'anthropic' | 'openai'

/**
 * 服务商能力。联网搜索和文档解析只挂在 DeepSeek 官方协议上；
 * 图片输入看每个服务商自己的开关：**开关打开时图片原样内联直发这个服务商**，一次额外请求都不产生；
 * 开关关掉时**不再自动找补位服务商偷偷花钱**：带图片的消息在发送前被拦下并报可操作错误，
 * 一条请求都不发（用户口径见存档 §28）。要恢复「先转写成文字、再回来回答」这条老路径，
 * 得由用户主动打开 `visionDelegate`「让 DeepSeek 官方代看一眼」，并配齐补位服务商。
 * 联网 / 文档仍由补位服务商整轮回答。
 */
export type Capability = 'search' | 'vision' | 'document'

/** 拟人化的可调参数；未设置时不发送该字段，交给服务端默认值。 */
export type ProviderParams = {
  temperature?: number
  topP?: number
  maxTokens?: number
}

export type Provider = {
  id: string
  /** 展示名，如「DeepSeek 官方」「学校集群」 */
  name: string
  protocol: Protocol
  /** 不带末尾斜杠；anthropic 协议填站点根地址，openai 协议填含 /v1 的地址 */
  baseUrl: string
  apiKey: string
  /** 手动维护的模型清单；点「拉取模型」会把 /models 的结果并进来 */
  models: string[]
  /** 当前选中的模型 */
  model: string
  /** 是否允许发送联网搜索工具（仅 anthropic 协议 + 官方模型有效） */
  search: boolean
  /** 该服务商是否支持图片输入 */
  vision: boolean
  /**
   * 「服务商看不懂图时，让 DeepSeek 官方代看一眼」：用户主动打开才生效的兜底，**默认关闭**。
   *
   * 关着时（默认）带图片的消息会在发送前被拦下并报可操作错误 —— 学校不发、官方也不发，
   * 零 token 消耗；打开后才允许先把图片交给补位服务商（必须地址 + API Key + 模型齐全）
   * 转写成文字，再回来由本服务商回答 —— **这一步按 DeepSeek 官方单价计费**。
   * 判定见 services/chat/imagePolicy.ts；老配置没有这个字段，按关闭处理。
   */
  visionDelegate?: boolean
  /**
   * 「这份文档我们本地抽不出文本时，让 DeepSeek 官方代读」：用户主动打开才生效，**默认关闭**。
   *
   * 关着时（默认）带「本地抽不出文本的文档」的消息会在发送前被拦下并报可操作错误 ——
   * 学校不发、官方 Files 也不调、零 token 消耗；打开后才走原来的官方 Files 老路
   * （整轮交给补位服务商，**按官方价计费**，官方还要按次收文件解析费）。
   * 判定见 services/chat/documentPolicy.ts；本地抽得出文本时这个开关完全不参与（零官方调用）。
   */
  documentDelegate?: boolean
  /**
   * 「PDF 整页转成图片交给模型」：这个服务商收到 PDF 时，**不抽文字层**，
   * 而是在本机把每一页等比栅格化成一张 JPEG 原样发出去（2026-11-29 用户拍板的主路）。
   *
   * **默认打开**（老配置没有这个字段 = 打开）。判定见 services/chat/pdfPagesPolicy.ts：
   * - 只有服务商「能看图」（vision 能力开着的同一把开关）时才走图片；
   * - 看不了图 / 本机内核跑不了 pdf.js 时**自动退回原来的文字层抽取**，并在界面说明原因，
   *   文字层代码一条都没删，只是降级使用；
   * - 在设置里关掉它，这一路的代码路径与 1.4.1 **完全一致**（一个字节都不多发）。
   *
   * 与 `vision` 同为「缺省即打开」的字段，所以不进配置结构升级链（见上面版本注释）。
   */
  pdfPages?: boolean
  /** 深度思考默认开关；优先读每个服务商自己的设置 */
  thinking: boolean
  /**
   * 服务端不认「关闭思考」的扩展字段（发出去就 400「未知字段」）时为 true：
   * 之后不再发这些字段，设置界面也会说明该服务商关不掉思考。老配置没有这个字段，按未标记处理。
   */
  thinkingOffUnsupported?: boolean
  params: ProviderParams
  /**
   * 补位服务商 id：本服务商做不到的能力（联网搜索、图片输入、文档解析）
   * 自动交给它回答，普通对话仍走本服务商。用来在保留全部功能的同时节省额度。
   */
  delegateId?: string
  /** 内置服务商只读名称与协议，但仍可改地址和 Key */
  builtin?: boolean
}

const STORAGE_KEY = 'chat-demo:providers'
const ACTIVE_KEY = 'chat-demo:active-provider'
/** 旧版本的单一 API Key，首次启动时迁移成官方服务商 */
const LEGACY_API_KEY = 'chat-demo:api-key'
/** 内置服务商 id：官方协议（联网搜索、文档解析、服务端标题都挂在这条路由上） */
export const OFFICIAL_PROVIDER_ID = 'deepseek-official'
/** 内置服务商 id：OpenAI 兼容路由，同一套 Key 拿满 1M 上下文，专供超长文本 */
export const LONG_CONTEXT_PROVIDER_ID = 'deepseek-long'
/** 内置服务商 id：学校自建集群（CSU 网关），文本对话走它自己的免费额度 */
export const SCHOOL_PROVIDER_ID = 'school'

/**
 * 配置结构版本：
 * - 2：内置学校集群把图片与缺失能力交给 DeepSeek 官方；
 * - 3：补上内置「DeepSeek 长文本」（OpenAI 兼容路由，用于超长上下文）；
 * - 4：内置学校集群（CSU 网关）的模型自带视觉，**默认打开「图片输入」**，
 *   图片内联直发学校，不再先花官方 token 转写；
 * - 5：新增「让 DeepSeek 官方代看一眼」开关 `visionDelegate`，**默认关闭**：
 *   服务商看不懂图时不再自动花官方 token 转写，而是发送前报错停止（用户口径见存档 §28）。
 *   本版本只做一件事：把仍然没有这个字段（= 旧默认「关着但没人说清」）的服务商补成显式 `false`。
 * - 6：新增「让 DeepSeek 官方代读文档」开关 `documentDelegate`，**默认关闭**：
 *   文档改成本地自动抽取（services/extract/），抽到文本就由当前服务商自己答（零官方调用）；
 *   抽不到文本时不再自动整轮交给官方，而是发送前报错停止，要官方代读必须由用户显式打开本开关。
 *   本版本同样只把仍缺该字段的服务商补成显式 `false`。
 *
 * 新增的「PDF 整页转成图片」`pdfPages`（2026-11-29 扫描件主路）**不进升级链、版本号仍是 6**：
 * 它与 `vision` 是同一类字段 —— 缺省即打开、由 normalizeProvider 一处兜底（`!== false`），
 * 升级链只用来「把仍然等于旧默认值的项换成新默认值」，这里没有旧默认值要换。
 *
 * 每次升版只做「把仍然等于旧默认值的项换成新默认值」，
 * 用户在设置里改过的值一律原样保留（见 `upgradeProviderConfigs`）。
 */
const SCHEMA_KEY = 'chat-demo:providers-schema'
/** 当前配置结构版本；导出给离线断言与文档用 */
export const PROVIDERS_SCHEMA_VERSION = 6

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** DeepSeek 官方：Anthropic 兼容协议，联网搜索与文件解析都在服务端完成 */
export const createOfficialProvider = (apiKey = ''): Provider => ({
  id: OFFICIAL_PROVIDER_ID,
  name: 'DeepSeek 官方',
  protocol: 'anthropic',
  baseUrl: 'https://api.deepseek.com',
  apiKey,
  models: ['deepseek-flash', 'deepseek-v4-pro'],
  model: 'deepseek-flash',
  search: true,
  vision: true,
  // 官方自己就能看图，代看开关对它没有意义，仍写成显式 false 保持配置形态一致
  visionDelegate: false,
  documentDelegate: false,
  // PDF 整页转图：官方能看图，默认走图片（要退回文字层在设置里关）
  pdfPages: true,
  thinking: false,
  params: {},
  builtin: true,
})

/**
 * DeepSeek 长文本：同一个官方 Key、同一批模型，但走 OpenAI 兼容的 /v1/chat/completions。
 *
 * 为什么要单独一个服务商：官方协议（界面里的「DeepSeek 官方协议」，即 Anthropic Messages 路由）
 * 对单轮输入的实测上限只有 32768 tokens，长文档、长会话会被服务端直接拒掉
 * （报错文案里的 max 32768 tokens 就是它，跟我们设不设温度、最大输出无关）；
 * 同地址的 OpenAI 兼容路由才拿得到官方标称的 1M 上下文。
 * 代价是这条路由没有联网搜索、文档解析、服务端标题 —— 这些都补位给「DeepSeek 官方」。
 */
export const createLongContextProvider = (apiKey = ''): Provider => ({
  id: LONG_CONTEXT_PROVIDER_ID,
  name: 'DeepSeek 长文本',
  protocol: 'openai',
  baseUrl: 'https://api.deepseek.com',
  apiKey,
  models: ['deepseek-flash', 'deepseek-v4-pro'],
  model: 'deepseek-flash',
  search: false,
  vision: true,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: true,
  thinking: false,
  params: {},
  delegateId: OFFICIAL_PROVIDER_ID,
  builtin: true,
})

/**
 * 学校自建集群（厂商 = 学校自己，例如 CSU 网关），走 OpenAI 兼容协议。
 * 接口地址与模型名都要按学校实际网关填写：学校部署的是**千问（Qwen）系带视觉的模型**，
 * 具体 id 由校方命名（常见带 `-vl` 后缀），所以这里不预置猜的 id ——
 * 保留「拉取模型」和手填，让校方给什么名字就填什么名字。
 *
 * 「图片输入」**默认打开**：这类模型本身就能看图，图片直接内联发给学校，
 * 既不走官方转写也不产生官方费用。哪天换成不支持视觉的网关，
 * 在 设置 → 服务商与模型 里关掉「图片输入」即可：关掉之后带图片的消息会被**发送前拦下并报可操作错误**
 * （学校不发、官方也不发，零消耗），不会因为「看起来能用」偷偷花官方 token；
 * 确实要让官方代看一眼，就再手动打开下面的「让 DeepSeek 官方代看一眼」（会按官方价计费）。
 * 联网搜索与文档解析学校网关确实没有，仍补位给 DeepSeek 官方：
 * 文本与图片问答用便宜/免费的学校额度，只有联网搜索、文档才发给官方。
 */
export const createSchoolProvider = (): Provider => ({
  id: SCHOOL_PROVIDER_ID,
  name: '学校集群',
  protocol: 'openai',
  baseUrl: 'https://your-school-gateway.example.com/v1',
  apiKey: '',
  models: ['deepseek-flash', 'DeepSeek-V4.1-Flash-1017'],
  model: 'deepseek-flash',
  search: false,
  // CSU 网关的千问系模型自带视觉：图片内联直发学校，不走官方转写
  vision: true,
  visionDelegate: false,
  documentDelegate: false,
  // PDF 整页转图：学校网关的模型能看图，默认把 PDF 切成整页图片直发学校（零官方调用）
  pdfPages: true,
  thinking: false,
  params: {},
  delegateId: OFFICIAL_PROVIDER_ID,
  builtin: true,
})

/** 通用 OpenAI 兼容服务商模板，用于添加任意第三方 */
export const createCustomProvider = (): Provider => ({
  id: createId(),
  name: '新服务商',
  protocol: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  models: ['gpt-4o-mini'],
  model: 'gpt-4o-mini',
  search: false,
  vision: true,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: true,
  thinking: false,
  params: {},
})

const defaultProviders = (): Provider[] => {
  const legacy = read(LEGACY_API_KEY)
  const official = createOfficialProvider(legacy ?? '')
  // 长文本服务商与官方是同一个账号同一把 Key，直接复用，不用用户填两遍
  const providers = [official, createLongContextProvider(official.apiKey), createSchoolProvider()]
  // 迁移完成，避免旧 Key 在设置里被重复读取
  if (legacy) {
    write(LEGACY_API_KEY, null)
  }
  return providers
}

/**
 * 给已有配置补上内置「DeepSeek 长文本」：插在官方后面，Key 直接沿用官方的（同一账号同一把 Key）。
 * 已经存在就原样返回；配置里没有官方服务商时插在最前面。抽成纯函数是为了能离线断言迁移结果。
 */
export const withLongContextProvider = (providers: Provider[]): Provider[] => {
  if (providers.some((provider) => provider.id === LONG_CONTEXT_PROVIDER_ID)) {
    return providers
  }
  const officialIndex = providers.findIndex((provider) => provider.id === OFFICIAL_PROVIDER_ID)
  const officialKey = officialIndex >= 0 ? providers[officialIndex].apiKey : ''
  return [
    ...providers.slice(0, officialIndex + 1),
    createLongContextProvider(officialKey),
    ...providers.slice(officialIndex + 1),
  ]
}

const normalizeParams = (value: unknown): ProviderParams => {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  const source = value as Record<string, unknown>
  const params: ProviderParams = {}
  const numberField = (key: keyof ProviderParams) => {
    const raw = source[key]
    const parsed = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? ''))
    if (Number.isFinite(parsed)) {
      params[key] = parsed
    }
  }
  numberField('temperature')
  numberField('topP')
  numberField('maxTokens')
  return params
}

/**
 * 「不支持关闭思考」标记的读取：只有明确存过 true 才算数。
 * 老配置（升级前写下的服务商）没有这个字段，读出来就是未标记，不会崩也不会误报。
 */
export const readThinkingOffUnsupported = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (value as { thinkingOffUnsupported?: unknown }).thinkingOffUnsupported === true

const normalizeProvider = (value: unknown): Provider | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const source = value as Record<string, unknown>
  const baseUrl = typeof source.baseUrl === 'string' ? source.baseUrl.trim() : ''
  if (!baseUrl) {
    return null
  }
  const models = Array.isArray(source.models)
    ? [...new Set(source.models.filter((item): item is string => typeof item === 'string' && !!item))]
    : []
  const model = typeof source.model === 'string' && source.model ? source.model : (models[0] ?? '')
  if (model && !models.includes(model)) {
    models.unshift(model)
  }
  return {
    id: typeof source.id === 'string' && source.id ? source.id : createId(),
    name: typeof source.name === 'string' && source.name ? source.name : '未命名服务商',
    protocol: source.protocol === 'openai' ? 'openai' : 'anthropic',
    baseUrl: stripTrailingSlash(baseUrl),
    apiKey: typeof source.apiKey === 'string' ? source.apiKey : '',
    models,
    model,
    search: source.search === true,
    vision: source.vision !== false,
    // 第五版新增：没存过这个字段的老配置按「关闭」处理，不会因为字段缺失而自动花钱
    visionDelegate: source.visionDelegate === true,
    documentDelegate: source.documentDelegate === true,
    // 第七版新增：没存过这个字段的老配置按「打开」处理（这一路不花钱，只是本机换种喂法）
    pdfPages: source.pdfPages !== false,
    thinking: source.thinking === true,
    params: normalizeParams(source.params),
    ...(readThinkingOffUnsupported(source) ? { thinkingOffUnsupported: true } : {}),
    ...(typeof source.delegateId === 'string' &&
    source.delegateId &&
    source.delegateId !== source.id
      ? { delegateId: source.delegateId }
      : {}),
    ...(source.builtin === true ? { builtin: true } : {}),
  }
}

export const stripTrailingSlash = (url: string) => url.trim().replace(/\/+$/, '')

/**
 * 第三版及更早的升级：内置学校集群曾经自己声明支持图片，但当时的网关不一定认，
 * 于是统一改成「图片与缺失能力交给 DeepSeek 官方」，再补上内置「DeepSeek 长文本」。
 * 第四版又把图片交回学校自己（见 `upgradeSchoolVision`），联网搜索与文档仍留在官方。
 */
const upgradeToVersion3 = (providers: Provider[]): Provider[] => {
  const next = providers.map((provider) =>
    provider.id === SCHOOL_PROVIDER_ID
      ? {
          ...provider,
          vision: false,
          delegateId: provider.delegateId ?? OFFICIAL_PROVIDER_ID,
        }
      : provider
  )
  // 第三版：老配置补上内置「DeepSeek 长文本」（用户自己删过的不会再来一次，版本号已落盘）
  return withLongContextProvider(next)
}

/**
 * 第四版：内置学校集群（CSU 网关的千问系模型自带视觉）打开「图片输入」，
 * 图片内联直发学校，不再花官方 token 先转写一遍。
 *
 * **只改仍然等于第三版默认值的那一项**：内置学校服务商 + `vision === false`（第三版的默认值）
 * 才升成 `true`；用户自己在设置里改过的地址、Key、模型清单、当前模型、参数、补位服务商、
 * 深度思考等一律原样带走，已经手动打开过图片输入的学校配置也不动。
 * 唯一区分不出来的情况：老版本里用户**手动关掉**过图片输入 —— 存储里与「从没改过」完全同值，
 * 只能按新默认打开；之后再关掉就不会被动（版本号已落盘，这条升级只跑一次）。
 */
export const upgradeSchoolVision = (providers: Provider[]): Provider[] =>
  providers.map((provider) =>
    provider.id === SCHOOL_PROVIDER_ID && provider.builtin && provider.vision === false
      ? { ...provider, vision: true }
      : provider
  )

/**
 * 第五版：把「让 DeepSeek 官方代看一眼」补成显式的 `false`。
 *
 * 旧默认 = 存储里根本没有这个字段（读出来按关闭处理），所以「仍然等于旧默认的那一项」
 * 就是**字段缺失**的服务商，只有它们会被写成 `false`；用户在设置里打开过（`true`）的一条都不动。
 * 已经有布尔值的一律原样带走（对象都不重建）→ 幂等，跑几遍结果一样。
 * 这一版不改任何既有值：地址、Key、模型、能力开关、补位、参数全部原样带走。
 */
export const upgradeVisionDelegate = (providers: Provider[]): Provider[] =>
  providers.map((provider) =>
    typeof provider.visionDelegate === 'boolean'
      ? provider
      : { ...provider, visionDelegate: false }
  )

/**
 * 第六版：把「让 DeepSeek 官方代读文档」补成显式的 `false`。
 *
 * 旧默认 = 存储里根本没有这个字段（读出来按关闭处理），所以「仍然等于旧默认的那一项」
 * 就是**字段缺失**的服务商，只有它们会被写成 `false`；用户在设置里打开过（`true`）的一条都不动。
 * 已经有布尔值的一律原样带走（对象都不重建）→ 幂等，跑几遍结果一样。
 * 默认关闭是刻意的：本机抽正文一分钱不花，官方 Files 代读要按页计费，
 * 所以这条只能由用户在设置里显式打开，绝不能由升级链替用户打开。
 * 这一版不改任何既有值：地址、Key、模型、能力开关、补位、参数、第五版的代看开关全部原样带走。
 */
export const upgradeDocumentDelegate = (providers: Provider[]): Provider[] =>
  providers.map((provider) =>
    typeof provider.documentDelegate === 'boolean'
      ? provider
      : { ...provider, documentDelegate: false }
  )

/**
 * 从任意旧版本一路升到当前版本：纯函数、不碰存储，便于离线断言「不覆盖用户值 / 幂等 / 链路连续」。
 * `fromVersion` 传 0 表示没存过版本标记的老配置（也包括全新安装），会跑完整条升级链 2 → 3 → 4 → 5 → 6。
 */
export const upgradeProviderConfigs = (
  providers: Provider[],
  fromVersion: number
): Provider[] => {
  let next = providers
  if (fromVersion < 3) {
    next = upgradeToVersion3(next)
  }
  if (fromVersion < 4) {
    next = upgradeSchoolVision(next)
  }
  // 第五版补代看、第六版补代读：每条升级都带自己的版本上界，
  // 将来出第七版时在下面再加一条 `if (fromVersion < 6)`，上面的界不要动。
  if (fromVersion < 5) {
    next = upgradeVisionDelegate(next)
  }
  if (fromVersion < PROVIDERS_SCHEMA_VERSION) {
    next = upgradeDocumentDelegate(next)
  }
  return next
}

/** 已落盘的配置结构版本；没存过或存坏了都按 0 处理（跑完整条升级链） */
export const readProvidersSchemaVersion = (): number => {
  const raw = read(SCHEMA_KEY)
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 旧配置升级（只在版本落后时跑一次）：跑完立刻把新版本号和结果一起落盘，
 * 所以同一条升级链不会跑第二次，用户之后在设置里改的值不会再被覆盖。
 * 导出只为让离线断言能直接驱动存储层。
 */
export const migrateProviders = (providers: Provider[], stored: boolean): Provider[] => {
  const version = readProvidersSchemaVersion()
  if (version >= PROVIDERS_SCHEMA_VERSION) {
    return providers
  }
  const next = upgradeProviderConfigs(providers, version)
  write(SCHEMA_KEY, String(PROVIDERS_SCHEMA_VERSION))
  if (stored) {
    write(STORAGE_KEY, JSON.stringify(next))
  }
  return next
}

const loadProviders = (): Provider[] => {
  const raw = read(STORAGE_KEY)
  if (!raw) {
    return migrateProviders(defaultProviders(), false)
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return migrateProviders(defaultProviders(), false)
    }
    const providers = parsed
      .map(normalizeProvider)
      .filter((item): item is Provider => item !== null)
    return providers.length > 0
      ? migrateProviders(providers, true)
      : migrateProviders(defaultProviders(), false)
  } catch {
    return migrateProviders(defaultProviders(), false)
  }
}

const loadActiveId = (providers: Provider[]): string => {
  const saved = read(ACTIVE_KEY)
  const found = providers.find((provider) => provider.id === saved)
  if (found) {
    return found.id
  }
  // 优先挑一个已经填好 Key 的，省得用户每次都要先选
  const ready = providers.find((provider) => provider.apiKey)
  return (ready ?? providers[0]).id
}

type ProviderState = {
  providers: Provider[]
  activeId: string
}

const initialProviders = loadProviders()

export const useProviders = create<ProviderState>(() => ({
  providers: initialProviders,
  activeId: loadActiveId(initialProviders),
}))

const persist = (providers: Provider[], activeId: string) => {
  write(STORAGE_KEY, JSON.stringify(providers))
  write(ACTIVE_KEY, activeId)
}

const commit = (providers: Provider[], activeId: string) => {
  useProviders.setState({ providers, activeId })
  persist(providers, activeId)
}

/** 当前服务商；列表被清空时兜底成官方配置，保证调用方总能拿到一个可用对象 */
export const getActiveProvider = (): Provider => {
  const { providers, activeId } = useProviders.getState()
  return providers.find((provider) => provider.id === activeId) ?? providers[0] ?? createOfficialProvider()
}

export const setActiveProvider = (id: string) => {
  const { providers } = useProviders.getState()
  if (providers.some((provider) => provider.id === id)) {
    commit(providers, id)
  }
}

export const addProvider = (provider: Provider = createCustomProvider()): Provider => {
  const { providers, activeId } = useProviders.getState()
  commit([...providers, provider], activeId)
  return provider
}

export const removeProvider = (id: string) => {
  const { providers, activeId } = useProviders.getState()
  // 至少保留一个服务商，否则聊天无处可发
  if (providers.length <= 1) {
    return
  }
  const next = providers.filter((provider) => provider.id !== id)
  commit(next, activeId === id ? next[0].id : activeId)
}

/** 局部更新一个服务商；改动 activeId 之外的项不影响当前选中 */
export const updateProvider = (id: string, patch: Partial<Provider>) => {
  const { providers, activeId } = useProviders.getState()
  const next = providers.map((provider) =>
    provider.id === id
      ? (() => {
          const merged: Provider = { ...provider, ...patch }
          merged.baseUrl = stripTrailingSlash(merged.baseUrl)
          // 换了地址或协议就是换了一套网关，「不支持关闭思考」的旧结论作废，允许重新探测
          if (
            (patch.baseUrl !== undefined && merged.baseUrl !== provider.baseUrl) ||
            (patch.protocol !== undefined && patch.protocol !== provider.protocol)
          ) {
            delete merged.thinkingOffUnsupported
          }
          // 模型清单去重，且保证当前模型一定在清单里
          merged.models = [...new Set(merged.models.filter((item) => !!item))]
          if (merged.model && !merged.models.includes(merged.model)) {
            merged.models = [merged.model, ...merged.models]
          }
          return merged
        })()
      : provider
  )
  commit(next, activeId)
}

/** 切换当前模型；同一个服务商内的模型切换不需要改其他配置 */
export const selectModel = (providerId: string, model: string) => {
  updateProvider(providerId, { model })
}

/** 合并远端 /models 的结果，保留用户手动加的条目 */
export const mergeModels = (providerId: string, models: string[]) => {
  const provider = useProviders.getState().providers.find((item) => item.id === providerId)
  if (!provider) {
    return
  }
  updateProvider(providerId, {
    models: [...new Set([...provider.models, ...models])],
    model: provider.model || models[0] || '',
  })
}

/** 当前服务商是否可用（地址与 Key 都填了） */
export const isProviderReady = (provider: Provider) =>
  !!provider.baseUrl && !!provider.apiKey && !!provider.model

/** 该服务商自身是否具备某项能力（不考虑补位） */
export const supportsCapability = (provider: Provider, capability: Capability): boolean => {
  switch (capability) {
    // 联网搜索、文档解析都依赖 DeepSeek 官方协议上的服务端工具 / Files API
    case 'search':
    case 'document':
      return provider.protocol === 'anthropic'
    case 'vision':
      return provider.vision
  }
}

/** 补位服务商：配置了、存在、且不是自己 */
export const resolveDelegate = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): Provider | undefined => {
  if (!provider.delegateId) {
    return undefined
  }
  const delegate = providers.find((item) => item.id === provider.delegateId)
  return delegate && delegate.id !== provider.id ? delegate : undefined
}

/**
 * 某项能力交给谁：自身具备就用自身，否则用已经配置好的补位服务商。
 * 补位服务商没填好地址 / Key 时返回 undefined，界面据此把入口置灰，不发出必然失败的请求。
 */
export const resolveCapabilityProvider = (
  provider: Provider,
  capability: Capability,
  providers: Provider[] = useProviders.getState().providers
): Provider | undefined => {
  if (supportsCapability(provider, capability)) {
    return provider
  }
  const delegate = resolveDelegate(provider, providers)
  return delegate && isProviderReady(delegate) && supportsCapability(delegate, capability)
    ? delegate
    : undefined
}

/**
 * 拉取服务商的模型清单并并入配置。
 * 自建网关可能没实现 /models，失败时抛错由调用方提示，不影响手动添加模型。
 */
export const fetchProviderModels = async (provider: Provider): Promise<string[]> => {
  const { fetchModels } = await import('./api/client.js')
  const models = await fetchModels(provider)
  if (models.length > 0) {
    mergeModels(provider.id, models)
  }
  return models
}
