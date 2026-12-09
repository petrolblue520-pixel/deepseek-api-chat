import {
  isProviderReady,
  resolveDelegate,
  supportsCapability,
  useProviders,
  type Provider,
} from '../providers.js'
import type { TranslationMessage } from '../../i18n/index.js'
import { planReplyRoute } from './routing.js'

/**
 * 「这条带图片的消息到底怎么走」的唯一判定处。
 *
 * 用户口径（2026-11-28，项目状态存档 §28 第 1 条）：
 * > 上传图片的时候，先查我们设置里当前这个 API 是否支持。……支持就上传图片。
 * > **如果发现其实不支持就返回报错停止思考。**
 *
 * 所以 §27 那条「开关关着 → 自动让 DeepSeek 官方把图转写成文字」的兜底**降级成显式选项**
 * （服务商新字段 `visionDelegate`，默认关闭）：不打开就一律不发请求，
 * 不再出现「看起来能用、其实偷偷调了官方并计费」。老路径代码一行没删，只是默认不走。
 *
 * 判定是纯函数：输入只有四个布尔值，输出 inline / officialDigest / block(reason)，
 * 组件与 store 里都不许再散这套 if。真值表在 _test/image-policy.test.ts 里穷举 16 种组合。
 *
 * 三条边界：
 * 1. `vision: true`（内置学校集群的默认）→ 图片内联直发，代看开关与已存转写都不参与判定，
 *    §27 的「只有 1 个请求、零官方调用」成果不变；
 * 2. **已存转写继续复用**（`hasStoredDigest`）→ 走 officialDigest 且零官方调用：
 *    新策略不得把老会话堵住，复用不再产生官方调用，与「不许偷偷花钱」不冲突；
 *    只有**新图**（没有可用转写）才落到第 3 条；
 * 3. 拦住时调用方必须**在发出任何请求之前**停住（发送链第一道闸，见 store.ts 与 ChatInput.tsx），
 *    而不是等 fetch 失败再补救。
 */

/** 拦住的原因枚举：决定给哪一条可操作文案 */
export type ImageBlockReason =
  /** 当前服务商在设置里关着「图片输入」，而且没打开「让 DeepSeek 官方代看一眼」（默认状态） */
  | 'providerVisionOff'
  /** 代看打开了，但补位服务商地址 / API Key / 模型没配齐，或它自己也看不了图 */
  | 'visionDelegateIncomplete'

export type ImagePlan =
  /** 图片按 data URL 内联直发当前服务商：零补位调用、零额外费用 */
  | { mode: 'inline' }
  /**
   * 走「图片先转写成文字」这条路。
   * - `stored`：复用这条提问上已存的转写，**不产生任何官方调用**；
   * - `delegate`：要新调一次补位服务商（通常是 DeepSeek 官方），**会按官方价计费**。
   */
  | { mode: 'officialDigest'; source: 'stored' | 'delegate' }
  /** 拦住：一条请求都不发、不进流式、不进「正在识别图片」、零 token 消耗，只给可操作报错 */
  | { mode: 'block'; reason: ImageBlockReason }

/** 判定的全部输入：不多不少，真值表才能穷举 */
export type ImagePlanInput = {
  /** 实际回答这一轮的服务商在设置里的「图片输入」开关 */
  vision: boolean
  /** 服务商的「让 DeepSeek 官方代看一眼」开关（默认关闭） */
  visionDelegate: boolean
  /** 补位服务商是否地址 + API Key + 模型齐全，并且它自己能看图 */
  delegateReady: boolean
  /** 本条消息是否已经有可用的已存转写（`UserMessage.imageDigest`） */
  hasStoredDigest: boolean
}

export const planImage = (input: ImagePlanInput): ImagePlan => {
  // 1. 服务商自己看得懂图：内联直发，其余三个输入一律不参与判定
  if (input.vision) {
    return { mode: 'inline' }
  }
  // 2. 这条消息已经有转写：直接复用，不再花钱（老会话不许被新策略堵住）
  if (input.hasStoredDigest) {
    return { mode: 'officialDigest', source: 'stored' }
  }
  // 3. 新图 + 服务商看不懂图：只有用户显式打开代看才允许花钱，否则报错停止
  if (!input.visionDelegate) {
    return { mode: 'block', reason: 'providerVisionOff' }
  }
  if (!input.delegateReady) {
    return { mode: 'block', reason: 'visionDelegateIncomplete' }
  }
  return { mode: 'officialDigest', source: 'delegate' }
}

/** 能替这个服务商看图、并且地址 + API Key + 模型都配齐的补位服务商（自己不算） */
export const visionDelegateProvider = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): Provider | undefined => {
  const delegate = resolveDelegate(provider, providers)
  return delegate && isProviderReady(delegate) && supportsCapability(delegate, 'vision')
    ? delegate
    : undefined
}

/** 代看开关允许被打开吗：补位必须配齐（照现有能力补齐的判定风格，不让人打开一条走不通的路） */
export const canEnableVisionDelegate = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): boolean => visionDelegateProvider(provider, providers) !== undefined

/** 服务商是否打开了代看（老配置没这个字段按关闭处理） */
export const isVisionDelegateOn = (provider: Provider): boolean => provider.visionDelegate === true

/** 一轮请求里跟图片有关的两个事实 */
export type ImageRoundContext = {
  /** 这一轮**真的带了图片**吗？没带图片就不该做图片判定（纯文字轮次、只带文档的轮次都不许被拦住） */
  hasImages: boolean
  /** 这条提问上有没有已存转写 */
  hasStoredDigest: boolean
}

/**
 * 实际回答这一轮的服务商（整轮补位之后）图片怎么走。
 *
 * 第一道短路必须在这里：**这一轮没带图片就完全不适用图片策略**（返回 inline）。
 * 图片能力只约束「带图片的消息」，纯文字轮次、只带文档的轮次跟「图片输入」开关无关 ——
 * 少这一层会把关掉「图片输入」的服务商变成「连纯文字都发不出去」（_shots/mobile-enter-check.mjs 抓到过）。
 */
export const planRoundImages = (
  serving: Provider,
  round: ImageRoundContext,
  providers: Provider[] = useProviders.getState().providers
): ImagePlan =>
  round.hasImages
    ? planImage({
        vision: supportsCapability(serving, 'vision'),
        visionDelegate: isVisionDelegateOn(serving),
        delegateReady: visionDelegateProvider(serving, providers) !== undefined,
        hasStoredDigest: round.hasStoredDigest,
      })
    : { mode: 'inline' }

export type DraftImagePlan = {
  /** 回答这一轮实际用的服务商（整轮补位后），报错文案点名的就是它 */
  serving: Provider
  plan: ImagePlan
}

/**
 * 发送前的闸：草稿里这批附件（有图片才判定）能不能发出去。
 * 判定对象是**回答这一轮的那个服务商** —— 联网搜索 / 文档整轮补位给官方时，看的是官方。
 * 没有图片的草稿直接返回 inline：不涉及图片能力就不该拦。
 * `sendMessage` 与输入框的提示共用这一条，判定不会两处不一致。
 */
export const planDraftImages = (
  attachments: { isImage: boolean }[],
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): DraftImagePlan => {
  const serving = planReplyRoute(
    provider,
    { documents: attachments.some((attachment) => !attachment.isImage) },
    providers
  ).provider
  if (!attachments.some((attachment) => attachment.isImage)) {
    return { serving, plan: { mode: 'inline' } }
  }
  return { serving, plan: planRoundImages(serving, { hasImages: true, hasStoredDigest: false }, providers) }
}

/** 拦住时给用户的可操作文案：点名回答这一轮的服务商，并说清去哪儿开 */
export const imageBlockMessage = (
  plan: Extract<ImagePlan, { mode: 'block' }>,
  provider: Provider
): TranslationMessage => ({
  key: plan.reason === 'providerVisionOff' ? 'imageSendBlockedVision' : 'imageSendBlockedDelegate',
  params: { provider: provider.name },
})

/**
 * 图片该由谁处理（选附件时的上传目标）：
 * - inline → 它自己（OpenAI 兼容协议没有上传接口，发送时才内联）；
 * - officialDigest → 代看服务商（官方协议会提前上传，转写时直接用 file_id）；
 * - block → 谁也不给：**选图阶段就不许偷偷上传官方**，由发送前的闸拦下并报可操作错误。
 */
export const imageHandlingProvider = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): Provider | undefined => {
  const plan = planRoundImages(provider, { hasImages: true, hasStoredDigest: false }, providers)
  if (plan.mode === 'inline') {
    return supportsCapability(provider, 'vision') ? provider : undefined
  }
  if (plan.mode === 'officialDigest') {
    return visionDelegateProvider(provider, providers)
  }
  return undefined
}
