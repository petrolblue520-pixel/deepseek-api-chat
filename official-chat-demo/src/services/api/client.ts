import { translate, type TranslationMessage } from '../../i18n/index.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import { OpenAiStreamNormalizer, toOpenAiMessages } from './openai.js'
import type { Provider, Protocol } from '../providers.js'
import { stripTrailingSlash } from '../providers.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；仅在未配置服务商时作为兜底 */
export const API_ORIGIN = __API_ORIGIN__
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

/** 去掉末尾斜杠后的根地址 */
const root = (baseUrl: string) => stripTrailingSlash(baseUrl || API_ORIGIN)

/**
 * Messages API 的基地址。
 * - 官方域名（api.deepseek.com）走 `/anthropic/v1`；
 * - 自建网关通常已以 `/anthropic` 或 `/anthropic/v1` 结尾，此时按需补 `/v1`，
 *   避免拼出 `/anthropic/v1/v1` 这种地址。
 */
export const anthropicBase = (baseUrl: string): string => {
  const base = root(baseUrl)
  if (/\/anthropic\/v\d+$/.test(base)) {
    return base
  }
  if (/\/anthropic$/.test(base)) {
    return `${base}/v1`
  }
  return `${base}/anthropic/v1`
}

/** Chat Completions 的完整地址；服务商填的地址没带版本号时补 `/v1` */
export const chatCompletionsUrl = (baseUrl: string): string => {
  const base = root(baseUrl)
  if (/\/chat\/completions$/.test(base)) {
    return base
  }
  return /\/v\d+$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`
}

/** 拉取模型清单的地址；只有官方域名特殊（/models 不带 v1），其余按 OpenAI 习惯补 /v1 */
export const modelsUrl = (baseUrl: string, protocol: Protocol): string => {
  const base = root(baseUrl)
  if (protocol === 'anthropic') {
    return `${base}/models`
  }
  return /\/v\d+$/.test(base) ? `${base}/models` : `${base}/v1/models`
}

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

/** Anthropic 兼容接口的鉴权头；部分自建网关只认 Authorization，所以两个都带 */
const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  'x-api-key': apiKey,
  Authorization: `Bearer ${apiKey}`,
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** OpenAI 兼容接口的鉴权头 */
const openAiHeaders = (apiKey: string): Record<string, string> => ({
  Authorization: `Bearer ${apiKey}`,
})

/**
 * GET /models 校验 API Key 并拿到可用模型（不产生费用）。
 * 部分自建网关没实现 /models，调用方需要能容忍失败。
 */
export const fetchModels = async (
  provider: Pick<Provider, 'baseUrl' | 'protocol' | 'apiKey'>,
  signal?: AbortSignal
): Promise<string[]> => {
  const response = await request(modelsUrl(provider.baseUrl, provider.protocol), {
    method: 'GET',
    headers:
      provider.protocol === 'anthropic' ? anthropicHeaders(provider.apiKey, false) : openAiHeaders(provider.apiKey),
    signal,
  })
  const body: unknown = await response.json().catch(() => null)
  if (typeof body !== 'object' || body === null) {
    throw new ApiError('protocol', 'invalid /models response')
  }
  const data = (body as { data?: unknown }).data
  const list = Array.isArray(data) ? data : Array.isArray(body) ? (body as unknown[]) : []
  const models = list.flatMap((item) => {
    if (typeof item === 'string') {
      return [item]
    }
    if (typeof item === 'object' && item !== null) {
      const id = (item as { id?: unknown }).id
      return typeof id === 'string' && id ? [id] : []
    }
    return []
  })
  return [...new Set(models)]
}

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (
  provider: Pick<Provider, 'baseUrl' | 'protocol' | 'apiKey'>,
  signal?: AbortSignal
): Promise<string[]> => fetchModels(provider, signal)

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  baseUrl: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(`${anthropicBase(baseUrl)}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (
  apiKey: string,
  baseUrl: string,
  fileId: string
): Promise<void> => {
  await request(`${anthropicBase(baseUrl)}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  baseUrl: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${anthropicBase(baseUrl)}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}

/**
 * POST {base}/chat/completions（stream: true），
 * 把 OpenAI 的分片归一化成 Messages 事件后逐个产出，界面层不区分协议。
 */
export async function* streamChatCompletions(
  apiKey: string,
  baseUrl: string,
  body: import('./openai.js').OpenAiRequestBody,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(chatCompletionsUrl(baseUrl), {
    method: 'POST',
    headers: {
      ...openAiHeaders(apiKey),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  const normalizer = new OpenAiStreamNormalizer(body.model)
  let sawStop = false
  for await (const { data } of readServerSentEvents(response.body, signal)) {
    const trimmed = data.trim()
    if (!trimmed || trimmed === '[DONE]') {
      continue
    }
    let payload: unknown
    try {
      payload = JSON.parse(trimmed)
    } catch {
      // 无法解析的分片直接跳过，不影响后续内容
      continue
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    let events: MessageStreamEvent[]
    try {
      events = normalizer.push(payload as import('./openai.js').OpenAiChunk)
    } catch (error) {
      throw new ApiError(
        'stream',
        error instanceof Error ? error.message : String(error)
      )
    }
    for (const event of events) {
      yield event
      if (event.type === 'message_stop') {
        sawStop = true
      }
    }
  }
  if (sawStop) {
    return
  }
  // 服务端没送结束原因（部分网关直接断流）时补齐，让上层按「已完成」收尾
  try {
    for (const event of normalizer.end()) {
      yield event
    }
  } catch {
    throw new ApiError('interrupted', '')
  }
}

/**
 * 按服务商协议发起流式对话，产出统一的 Messages 事件。
 * 图片附件在 OpenAI 协议下需要先转成 data URL，由调用方在构造 messages 时完成。
 */
export async function* streamChat(
  provider: Provider,
  body: CreateMessageRequest,
  openAiBody: import('./openai.js').OpenAiRequestBody,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  if (provider.protocol === 'openai') {
    yield* streamChatCompletions(provider.apiKey, provider.baseUrl, openAiBody, signal)
    return
  }
  yield* streamMessage(provider.apiKey, provider.baseUrl, body, signal)
}

/** 供调用方复用的消息转换（OpenAI 协议） */
export { toOpenAiMessages }
