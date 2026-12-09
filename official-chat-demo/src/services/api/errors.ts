import { ApiError } from './client.js'

/**
 * 接口失败的统一分类。各调用方按自己的场景给同一种情况配不同文案，
 * 例如余额不足在回答、上传里措辞不同，所以这里只归类，不生成文案。
 */
export type ApiErrorCondition =
  | 'unauthorized'
  | 'insufficientBalance'
  | 'tooLarge'
  | 'rateLimited'
  | 'serverBusy'
  | 'network'
  | 'other'

/** 按 HTTP 状态码归类；没有状态码（请求没到达服务端）时按网络问题处理 */
export const classifyStatus = (status: number | undefined): ApiErrorCondition => {
  if (status === 401) {
    return 'unauthorized'
  }
  if (status === 402) {
    return 'insufficientBalance'
  }
  if (status === 413) {
    return 'tooLarge'
  }
  if (status === 429) {
    return 'rateLimited'
  }
  if ((status ?? 0) >= 500) {
    return 'serverBusy'
  }
  return 'other'
}

export const classifyApiError = (error: unknown): ApiErrorCondition => {
  if (!(error instanceof ApiError)) {
    return 'other'
  }
  if (error.status === undefined) {
    return error.kind === 'network' ? 'network' : 'other'
  }
  return classifyStatus(error.status)
}

/** 重试可能成功的情况：网络、限流、服务端繁忙；参数或鉴权类错误重试无用 */
export const isRetryableApiError = (error: unknown): boolean => {
  const condition = classifyApiError(error)
  return (
    !(error instanceof ApiError) ||
    condition === 'network' ||
    condition === 'rateLimited' ||
    condition === 'serverBusy'
  )
}

/**
 * 上下文超出服务端的单轮输入上限。
 *
 * 背景：DeepSeek 官方的两条路由上限不同 —— Anthropic Messages（界面里叫「DeepSeek 官方协议」）
 * 实测单轮输入到 32768 tokens 就被拒（报 「max 32768 tokens」），同地址的 OpenAI 兼容路由
 * 才是 1M 上下文。命中这一类错误时给一个可操作的出口：切到内置「DeepSeek 长文本」重发这一轮，
 * 比让用户自己删历史有用得多。
 *
 * 只在 400（或压根没有状态码但文案很明确）时判定，避免把 401/429 之类的文案误读成超限。
 */
const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /maximum context length/i,
  /context[_ ]length[_ ]exceeded/i,
  /context window/i,
  /prompt is too long/i,
  /input is too long/i,
  /too many tokens/i,
  /reduce (?:the )?(?:length of the )?(?:messages?|prompt|input)/i,
  /exceeds? (?:the )?(?:model )?max(?:imum)?(?: context| input| tokens)?/i,
]

export const isContextOverflowError = (status: number | undefined, message: string): boolean => {
  if (status !== undefined && status !== 400) {
    return false
  }
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))
}

/**
 * 服务端不认识请求里的扩展字段。关闭深度思考时要发 `thinking` / `reasoning_effort`
 * 这类各家自定义字段，严格校验的老网关会直接 400；命中后由调用方去掉这些字段重试一次。
 *
 * 只在 400 上判定：500、网络错误与字段无关，去掉字段也解决不了。
 */
const UNKNOWN_FIELD_PATTERNS: readonly RegExp[] = [
  /unknown field/i,
  /unknown (?:parameter|argument|property|key|option)/i,
  /unrecognized/i,
  /unrecognised/i,
  /extra inputs are not permitted/i,
  /unexpected keyword/i,
  /invalid parameter/i,
  /unsupported (?:parameter|field|argument|property)/i,
  /additional properties/i,
]

export const isUnknownFieldError = (status: number | undefined, message: string): boolean =>
  status === 400 && UNKNOWN_FIELD_PATTERNS.some((pattern) => pattern.test(message))

/** 服务端判定附件失效的情况：本地有原件时重新上传即可自愈 */
export type FileErrorCode = 'fileIdMissing' | 'fileDataMissing' | 'invalidFileId'

/** 400 只带 message 文本，按文案前缀区分；顺序无关，互不重叠 */
const FILE_ERROR_PATTERNS: ReadonlyArray<readonly [FileErrorCode, RegExp]> = [
  ['fileIdMissing', /file_ids do not exist or are not created under your account/i],
  ['fileDataMissing', /file data not found for file_id/i],
  ['invalidFileId', /\.source\.file_id: invalid file_id/i],
]

/**
 * 只识别「附件 file_id 失效」这一类 400：服务端查不到文件、文件数据丢失、file_id 格式非法。
 * 其余错误（限流、余额、purpose 不合规等）不在这里处理，保持原有失败提示。
 */
export const getFileErrorCode = (error: unknown): FileErrorCode | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  return FILE_ERROR_PATTERNS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? null
}

/** 服务端原文给用户看时的上限：够看清原话，又不会把卡片撑爆（超出截断并加省略号） */
export const MAX_DETAIL_CHARS = 400

/** 上传失败的「原始细节」：手机上展开能看到的东西，不参与友好文案的生成 */
export type UploadErrorDetail = {
  /** HTTP 状态码；请求根本没到服务端（断网）时为 undefined */
  status?: number
  /** 服务端原文（响应体里的 error.message 或非 JSON 响应体原文）；空响应体时为空串 */
  message: string
}

/**
 * 把服务端原文压成「一行纯文本」：不可打印字符与换行折成空格并截断。
 * 只做纯文本化，不做 HTML 转义 —— 渲染方按文本节点展示，永远不当 HTML 用。
 */
const toPlainText = (text: string, limit = MAX_DETAIL_CHARS) => {
  const flat = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/**
 * 上传失败时给用户看的原始细节：HTTP 状态 + 服务端原文。
 * - ApiError（服务端回了非 2xx）：带状态码，原文就是 error.message；
 * - 网络中断 / 其它异常：没有状态码，只带原文；
 * - 空响应体：message 为空串，界面上退化成只显示状态码。
 */
export const getUploadErrorDetail = (error: unknown): UploadErrorDetail | undefined => {
  if (error instanceof ApiError) {
    return { status: error.status, message: toPlainText(error.message) }
  }
  if (error instanceof Error) {
    const message = toPlainText(error.message)
    return message ? { message } : undefined
  }
  return undefined
}

/** 从报错文案里取出服务端 file_id，用于只重置真正失效的附件 */
export const extractFileIds = (message: string): string[] => [
  ...new Set(message.match(/file-api-[\w-]+/g) ?? []),
]

/** 上传失败里能识别出具体原因的情况；其余统一按「上传失败」处理 */
export type UploadErrorCode = 'fileCountLimit' | 'storageLimit' | 'parseFailed'

export type UploadErrorInfo = { code: UploadErrorCode; limit?: string }

/** 服务端无法解析文件内容：图片损坏或尺寸过大、格式不受支持、加密、文档解析失败 */
const PARSE_FAILED_PATTERNS = [
  /You have uploaded an (unsupported|invalid) (file|image)/i,
  /The image is too large to process/i,
  /password-protected/i,
  /Failed to recognize the file/i,
]

/**
 * 识别 Files API 上传的 400。配额类文案带上限数值，单个 Key 与账号合计（across all sub keys）共用同一提示。
 */
export const getUploadErrorInfo = (error: unknown): UploadErrorInfo | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  const { message } = error
  const count = /User file count limit exceeded.*?limit (\d+)/i.exec(message)
  if (count) {
    return { code: 'fileCountLimit', limit: count[1] }
  }
  const storage = /User storage quota exceeded.*?limit ([\d.]+) GB/i.exec(message)
  if (storage) {
    return { code: 'storageLimit', limit: storage[1] }
  }
  if (PARSE_FAILED_PATTERNS.some((pattern) => pattern.test(message))) {
    return { code: 'parseFailed' }
  }
  return null
}
