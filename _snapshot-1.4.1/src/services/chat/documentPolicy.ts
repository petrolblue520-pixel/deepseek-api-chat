import {
  isProviderReady,
  resolveDelegate,
  supportsCapability,
  useProviders,
  type Provider,
} from '../providers.js'
import type { TranslationMessage } from '../../i18n/index.js'

/**
 * 「这条带文档的消息到底怎么走」的唯一判定处（图片那套见 imagePolicy.ts，同一套哲学）。
 *
 * 用户口径（2026-11-28，项目状态存档 §28 第 2 条）：
 * > 文档解析，实际上这个 api 是用于 agent 的，似乎不支持读取复杂文件格式……
 * > 所以我们似乎也需要写一个自己提取信息的工具，在用户上传时自动调用，将分析好的内容给到模型。
 *
 * 所以口径变成：
 * 1. **本地抽到文本 = 本轮已解决**：正文当普通文本交给当前选中的服务商（学校也能答），
 *    零官方调用、零费用，用户不需要点任何东西 —— 代看开关在这一路完全不参与判定；
 * 2. **本地抽不到文本**（扫描件 PDF、.doc 老格式、损坏文件…）：**不许静默整轮交给官方**。
 *    关着代看开关就在**发送前**报错停止；只有用户显式打开 `documentDelegate`
 *    「让 DeepSeek 官方代读文档」才走原来的官方 Files 老路（整轮补位 + 按官方价计费）；
 * 3. 服务商**自己就有文档能力**（官方协议）时不算「偷偷花钱」：用户选的就是它，
 *    能力也是它自己的，抽不到文本时仍按它自己的 Files 解析（`source: 'native'`）。
 *
 * 联网搜索（search）那条路一行没动，仍在 routing.ts 里按原样整轮补位。
 */

/** 一个文档附件在本机的抽取状态；pending = 还在抽（发送时会等它，不当作失败） */
export type DocumentState = 'text' | 'unresolved' | 'pending'

/** 拦住的原因枚举：决定给哪一条可操作文案 */
export type DocumentBlockReason =
  /** 本地没抽到文本，当前服务商自己也不会解析文档，而且没打开「让 DeepSeek 官方代读文档」（默认状态） */
  | 'providerDocumentOff'
  /** 代读开关打开了，但补位服务商「地址 + API Key + 模型」没配齐，或它自己也解析不了文档 */
  | 'documentDelegateIncomplete'

export type DocumentPlan =
  /** 本轮没有文档附件：一切照旧，不做任何判定 */
  | { mode: 'none' }
  /** 本地全部抽到文本：正文进上下文，当前服务商自己答，零官方调用 */
  | { mode: 'local' }
  /**
   * 要走官方 Files 老路（整轮补位，**会计费**）：
   * - `native`：回答这一轮的服务商自己就有文档能力（官方协议）；
   * - `delegate`：用户显式打开代读，交给补位服务商。
   */
  | { mode: 'officialFiles'; source: 'native' | 'delegate' }
  /** 拦住：一条请求都不发、不上传任何附件，只给可操作报错 */
  | { mode: 'block'; reason: DocumentBlockReason }

/** 判定的全部输入：不多不少，真值表才能穷举 */
export type DocumentPlanInput = {
  /** 本轮有文档（非图片）附件吗 */
  hasDocuments: boolean
  /** 回答这一轮的服务商自己有没有文档能力（官方协议） */
  providerHasDocument: boolean
  /** 本轮所有文档都本地抽到了可用文本 */
  allTextsResolved: boolean
  /** 「让 DeepSeek 官方代读文档」开关 */
  documentDelegate: boolean
  /** 补位服务商是否地址 + API Key + 模型齐全，并且它有文档能力 */
  delegateReady: boolean
}

export const planDocument = (input: DocumentPlanInput): DocumentPlan => {
  if (!input.hasDocuments) {
    return { mode: 'none' }
  }
  // 1. 本地抽到文本：当前服务商自己答，代看开关与补位配不配齐都不参与判定
  if (input.allTextsResolved) {
    return { mode: 'local' }
  }
  // 2. 抽不到 + 服务商自己会解析：走它自己的 Files（用户选的就是这家，不是偷偷补位）
  if (input.providerHasDocument) {
    return { mode: 'officialFiles', source: 'native' }
  }
  // 3. 抽不到 + 没开代读：发送前拦住，一条请求都不发
  if (!input.documentDelegate) {
    return { mode: 'block', reason: 'providerDocumentOff' }
  }
  // 4. 代读开着但补位没配齐：同样拦住，并说清缺什么
  if (!input.delegateReady) {
    return { mode: 'block', reason: 'documentDelegateIncomplete' }
  }
  return { mode: 'officialFiles', source: 'delegate' }
}

/** 能替这个服务商读文档、并且地址 + API Key + 模型都配齐的补位服务商（自己不算） */
export const documentDelegateProvider = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): Provider | undefined => {
  const delegate = resolveDelegate(provider, providers)
  return delegate && isProviderReady(delegate) && supportsCapability(delegate, 'document')
    ? delegate
    : undefined
}

/** 代读开关允许被打开吗：补位必须配齐（不让人打开一条走不通的路） */
export const canEnableDocumentDelegate = (
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): boolean => documentDelegateProvider(provider, providers) !== undefined

/** 服务商是否打开了代读（老配置没这个字段按关闭处理） */
export const isDocumentDelegateOn = (provider: Provider): boolean =>
  provider.documentDelegate === true

/** 按状态数组算判定输入：pending 按「乐观当作抽得到」处理，发送前会 await 再判一次 */
export const planDocuments = (
  documents: { state: DocumentState }[],
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): { plan: DocumentPlan; pending: boolean } => ({
  plan: planDocument({
    hasDocuments: documents.length > 0,
    providerHasDocument: supportsCapability(provider, 'document'),
    allTextsResolved: documents.length > 0 && documents.every((item) => item.state !== 'unresolved'),
    documentDelegate: isDocumentDelegateOn(provider),
    delegateReady: documentDelegateProvider(provider, providers) !== undefined,
  }),
  pending: documents.some((item) => item.state === 'pending'),
})

/**
 * 选附件 / 发送按钮用的判定：这批文档**是否必须由官方 Files 解析**。
 * 只有 officialFiles 这一路才允许提前上传官方（选图阶段不许偷偷传官方，与 §30 同一条红线）。
 */
export const documentsNeedOfficialFiles = (
  documents: { state: DocumentState }[],
  provider: Provider,
  providers: Provider[] = useProviders.getState().providers
): boolean => planDocuments(documents, provider, providers).plan.mode === 'officialFiles'

/** 拦住时给用户的可操作文案：点名回答这一轮的服务商，并说清去哪儿开 */
export const documentBlockMessage = (
  plan: Extract<DocumentPlan, { mode: 'block' }>,
  provider: Provider
): TranslationMessage => ({
  key: plan.reason === 'providerDocumentOff' ? 'documentSendBlocked' : 'documentSendBlockedDelegate',
  params: { provider: provider.name },
})
