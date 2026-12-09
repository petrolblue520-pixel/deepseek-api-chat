import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import type { Capability } from '../providers.js'
import type {
  ChatModel,
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

/**
 * 消息附件。id 是本地标识（IndexedDB files 表的主键，原件按它存储，所有引用同一 id 的消息共用一份），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * serverId 是 Files API 返回的 file_id，导入的数据或尚未上传成功的文件为 null，发送前补传。
 */
export type FileAttachment = {
  id: string
  serverId: string | null
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  /**
   * 图片转写：当前服务商看不到图片时，先由补位服务商把图片转成文字再回答。
   * 文本存在这条提问上，重新生成和后续追问都复用它，避免重复花官方 token。
   */
  imageDigest?: string
  /**
   * 文档正文（本机抽取）：上传 Word / PPT / Excel / PDF 时在本机抽出的文字，存在这条提问上。
   * 有了它，这一轮就**不需要**官方 Files 解析文档（零花费），重新生成与后续追问也直接复用它，
   * 不再重复抽取。抽不出文字时不写这个字段，由 documentPolicy 决定拦住还是代读。
   */
  documentText?: string
  /**
   * PDF 整页转图（2026-11-29 用户拍板的主路）：这一条提问里被「按页裁成整页图片」的 PDF。
   * 页图本身是**普通图片附件**（id 在 files 里，也出现在下面的 files 数组里），
   * 这里只记「哪个原件 → 哪几页、有没有被上限截断」，用来：
   * - 重新生成 / 追问时复用同一批页图，一页都不重渲；
   * - 让文档判定知道这些 PDF 已经解决了（不需要文字层，也不需要官方 Files）。
   */
  pdfPages?: PdfPageSet[]
  createdAt: number
}

/** 一份 PDF 整页转图的结果（页序 = pageIds 的数组序） */
export type PdfPageSet = {
  /** 原件附件 id */
  sourceId: string
  /** 页图附件 id（files 表主键） */
  pageIds: string[]
  /** PDF 声明的总页数 */
  total: number
  /** 被哪条上限截断：pages / bytes / time；null = 一页没少 */
  cut: 'pages' | 'bytes' | 'time' | null
  /** 因上限没发出去的页码（1 起） */
  skipped: number[]
}

/** 思考块：thinking_delta 累积，签名随 signature_delta 到达；历史轮次的思考服务端会丢弃，不回传 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** content_block_start 的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** content_block_stop（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 文本块：text_delta 累积，citations_delta 追加引用 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
}

/** 服务端工具调用与结果块按协议原样保存；历史请求只回传 read_link 调用与结果 */
export type ReplyBlock = ThinkingPart | TextPart | ServerToolBlock

/**
 * pending：已发出请求，还没收到事件；streaming：正在接收；
 * done：收到 message_stop；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  /** 未记录模型时为 null，续写使用当前服务商的模型。 */
  model: ChatModel | null
  /** 发起本轮请求的服务商 id；旧数据缺省，续写时回落到当前服务商。 */
  providerId?: string
  /** 实际回答本轮的补位服务商 id；缺省表示就是 providerId 自己答的 */
  servedBy?: string
  /** 交给补位服务商的原因，界面据此显示「由 xx 代答（联网搜索）」 */
  routeReasons?: Capability[]
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否声明 deepseek_web_search；关闭时仍声明 deepseek_read_url */
  search?: boolean
  /** 正在等补位服务商把图片转写成文字（仅等待阶段为 true，不进入上下文） */
  imageDigesting?: boolean
  /** 正在本机把 PDF 逐页转成图片（仅等待阶段，不进入上下文）；界面显示「正在把第 3/5 页转成图片…」 */
  pdfPagesRendering?: { current: number; total: number }
  /**
   * 本轮 PDF 的说明（走图片被上限截断了哪几页 / 为什么退回文字层）。
   * 存的是翻译键值对不是成品句子，切语言后照样读得对；不进入上下文，只展示。
   */
  pdfPagesNotes?: TranslationMessage[]
  /** 本轮请求的系统信息快照；各回答版本独立保存，续写沿用。历史消息中缺省的快照保持为空。 */
  latestReminder?: string
  /** 是否允许作为续写前缀；仍需满足回复状态与内容限制。 */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /** 最近一次请求的用量，续写后更新 */
  usage?: MessageUsage
  /** 本地按 token 用量估算的这轮费用（元），仅展示、不参与上下文 */
  cost?: number
  error?: {
    /** upload：发送前补传附件失败，请求没有发出 */
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    /** 仅 upload：重新上传是否可能成功（网络、限流、服务端繁忙）；过大、格式不支持为 false */
    retryable?: boolean
  }
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
}

/** 会话列表元数据；消息只在打开会话时加载。 */
export type SessionSummary = Pick<Session, 'id' | 'title' | 'createdAt' | 'updatedAt'>

/** 显式提取字段，避免将完整会话的消息带进列表。 */
export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
})
