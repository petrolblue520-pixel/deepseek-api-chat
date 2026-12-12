import type {
  AssistantBlockParam,
  ContentBlockDelta,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
  StopReason,
  TextCitation,
} from './types.js'
import {
  createReasoningSplitState,
  flushReasoningMarkers,
  readContentText,
  readReasoningText,
  splitReasoningMarkers,
  type ReasoningSegment,
  type ReasoningSplitState,
} from './reasoning.js'

/**
 * OpenAI 兼容协议（`POST {base}/chat/completions`）的请求构造与流解析。
 *
 * 应用内部一律用 Anthropic Messages 的事件形状来驱动界面，所以这里把 OpenAI 的
 * `choices[].delta` 归一化成同样的 `MessageStreamEvent`：思考落到 thinking 块，
 * 正文落到 text 块，联网引用落到 citations。这样回复归并、渲染、存储都不用区分协议。
 *
 * 文档：https://platform.openai.com/docs/api-reference/chat
 */

// ---------- 请求 ----------

export type OpenAiTextPart = { type: 'text'; text: string }
export type OpenAiImagePart = { type: 'image_url'; image_url: { url: string; detail?: string } }

export type OpenAiContentPart = OpenAiTextPart | OpenAiImagePart

export type OpenAiMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string | OpenAiContentPart[]
}

export type OpenAiRequestBody = {
  model: string
  messages: OpenAiMessage[]
  stream: true
  stream_options: { include_usage: true }
  temperature?: number
  top_p?: number
  max_tokens?: number
  /** 部分网关用 reasoning_effort 控制思考强度（关 = 'none'） */
  reasoning_effort?: string
  /** 部分网关只认 Anthropic 风格的 thinking 开关（关 = { type: 'disabled' }） */
  thinking?: { type: 'disabled' }
}

/**
 * OpenAI 协议下图片只有「公网 URL」和「data: base64」两种投递方式，
 * Files API 的 file 块需要在调用方换成 data URL 之前完成转换，这里只负责已经可用的 URL。
 */
const toImagePart = (url: string): OpenAiImagePart => ({ type: 'image_url', image_url: { url } })

/** 历史里的 assistant 内容是给服务端看的纯文本，工具块与思考块不回传 */
const toAssistantContent = (content: AssistantBlockParam[]): string =>
  content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .trim()

/**
 * reminder 折进 user 时的包装：原文裹进 `<system-reminder>` 标签。
 * 原文里出现的闭合标签先转义成 `<\/system-reminder>`，防止它把包装顶穿。
 */
const wrapReminder = (content: string): string => {
  const safe = content.replaceAll('</system-reminder>', '<\\/system-reminder>')
  return `<system-reminder>\n${safe}\n</system-reminder>`
}

/**
 * 把内部的消息列表翻成 OpenAI 的 messages：
 * - `latest_reminder` 是 DeepSeek Chat Engine 的扩展角色，OpenAI 侧折进紧随其后的那条 user
 *   （每条裹成 system-reminder 标签），不再产生独立的 system 消息；仅在后面没有 user 可折时，
 *   才把残留合并成唯一一条 system 放到开头；
 * - 空 assistant 消息（截断后没有正文）直接丢弃，避免部分服务端 400。
 *
 * 不变式：system 只可能出现在下标 0 且最多一条，下标 ≥1 永远不会是 system ——
 * 标准 `/v1/chat/completions` 见到「system 不在开头」直接 400。
 */
export const toOpenAiMessages = (messages: MessageParam[], system = ''): OpenAiMessage[] => {
  const result: OpenAiMessage[] = []
  /** 尚未落地的 reminder：等紧随其后的 user 折进来；正文为空的 user 不消耗它 */
  const pending: string[] = []
  /** 取走并清空 pending，拼成折叠前缀；没有残留时返回空串 */
  const takePending = (): string => {
    if (pending.length === 0) {
      return ''
    }
    const head = pending.map((reminder) => wrapReminder(reminder)).join('\n\n')
    pending.length = 0
    return head
  }
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      // 绝不单独成一条消息：标准端点不接受非开头的 system，先攒着，折进下一条 user
      if (message.content.trim()) {
        pending.push(message.content)
      }
      continue
    }
    if (message.role === 'assistant') {
      const content = toAssistantContent(message.content)
      if (content) {
        result.push({ role: 'assistant', content })
      }
      continue
    }
    if (typeof message.content === 'string') {
      // 正文为空的 user 整条不入库，pending 也不消耗，留给下一条 user
      if (message.content) {
        const head = takePending()
        result.push({
          role: 'user',
          content: head ? `${head}\n\n${message.content}` : message.content,
        })
      }
      continue
    }
    const parts: OpenAiContentPart[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        if (block.text) {
          parts.push({ type: 'text', text: block.text })
        }
        continue
      }
      // 只有已经拿到可访问 URL 的图片能进入 OpenAI 请求；file_id 由调用方转换
      const source = block.source as { type?: string; url?: string; file_id?: string }
      if (block.type === 'image' && source.type === 'url' && source.url) {
        parts.push(toImagePart(source.url))
      }
    }
    if (parts.length === 0) {
      // 附件都投不出去时整条不入库，pending 同样不消耗
      continue
    }
    // 只有文本时用字符串形式，兼容不支持内容块数组的老网关
    if (parts.every((part) => part.type === 'text')) {
      const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
      const head = takePending()
      result.push({ role: 'user', content: head ? `${head}\n\n${text}` : text })
    } else {
      // 带图片时必然是块数组：折叠前缀作为第一个 text part 插在图片之前
      const head = takePending()
      const headPart: OpenAiTextPart = { type: 'text', text: head }
      result.push({ role: 'user', content: head ? [headPart, ...parts] : parts })
    }
  }
  // 收尾兜底：本轮提问被空内容判掉时没有 user 可折，合并成唯一一条 system 放到开头
  if (system || pending.length > 0) {
    result.unshift({
      role: 'system',
      content: [system, ...pending.map(wrapReminder)].filter(Boolean).join('\n\n'),
    })
  }
  return result
}

// ---------- 流解析 ----------

type OpenAiAnnotation = {
  type?: string
  url_citation?: { url?: string; title?: string; content?: string }
  url?: string
  title?: string
}

type OpenAiDelta = {
  role?: string
  /** 正文；个别网关在非流式回包里给块数组 */
  content?: string | { type?: string; text?: string }[] | null
  /** DeepSeek / 部分网关的思考字段 */
  reasoning_content?: string | null
  /** 有的网关给字符串，有的给 { summary, content } / { text }；解析见 services/api/reasoning.ts */
  reasoning?: unknown
  reasoning_text?: string | null
  /** 字符串数组 / [{ type, text }] / { summary, content } */
  reasoning_details?: unknown
  /** 兼容 Anthropic 风格的思考块 */
  thinking_blocks?: { thinking?: string; signature?: string }[] | null
  annotations?: OpenAiAnnotation[] | null
}

type OpenAiChoice = {
  index?: number
  delta?: OpenAiDelta
  /** 非流式回包（或个别网关在流里直接给完整消息）把内容放在 message 里 */
  message?: OpenAiDelta
  finish_reason?: string | null
}

type OpenAiUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_cache_hit_tokens?: number
  prompt_cache_miss_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
  /** OpenAI / DeepSeek 口径的思考 token 明细 */
  completion_tokens_details?: { reasoning_tokens?: number }
  /** DashScope（阿里云百炼）口径的思考 token 明细 */
  output_tokens_details?: { reasoning_tokens?: number }
}

export type OpenAiChunk = {
  id?: string
  model?: string
  choices?: OpenAiChoice[]
  usage?: OpenAiUsage | null
  error?: { message?: string }
}

/**
 * 思考 token 数：OpenAI / DeepSeek 放 `completion_tokens_details`，DashScope 放
 * `output_tokens_details`，两种口径都认。0 是有意义的取值（说明思考确实被关了），
 * 所以只把「取不到」当作省略。
 */
const readReasoningTokens = (usage: OpenAiUsage | null | undefined): number | undefined => {
  const value =
    usage?.completion_tokens_details?.reasoning_tokens ??
    usage?.output_tokens_details?.reasoning_tokens
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const readUsage = (usage: OpenAiUsage | null | undefined): MessageUsage | undefined => {
  if (!usage) {
    return undefined
  }
  const cached =
    usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
  const input = usage.prompt_tokens ?? 0
  const reasoning = readReasoningTokens(usage)
  return {
    // Anthropic 把命中缓存的输入单独计数，这里换算成同一套口径
    input_tokens: Math.max(0, input - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: usage.completion_tokens ?? 0,
    // 用户自查「思考到底关掉没」的唯一硬指标，取不到就不写这个字段
    ...(reasoning === undefined ? {} : { reasoning_tokens: reasoning }),
  }
}

const STOP_REASONS: Record<string, StopReason> = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  content_filter: 'refusal',
}

const toCitations = (annotations: OpenAiAnnotation[] | null | undefined): TextCitation[] =>
  (annotations ?? []).flatMap((annotation) => {
    const citation = annotation.url_citation
    const url = citation?.url ?? annotation.url
    if (!url) {
      return []
    }
    return [
      {
        type: 'web_search_result_location' as const,
        url,
        title: citation?.title ?? annotation.title ?? null,
        // OpenAI 的 annotation 不带「截至引用处」的正文，留空即可
        cited_text: citation?.content ?? '',
        encrypted_index: '',
      },
    ]
  })

/** 当前打开的块；同一时刻只允许一个块在写，切块时先关再开 */
type OpenBlock = { index: number; kind: 'thinking' | 'text' }

/**
 * 把 OpenAI 的流分片归一化成 MessageStreamEvent。
 * 一个实例对应一次请求，按分片顺序调用 push；流结束后调用 end 收尾。
 * 思考载体的字段级 / 标记级兼容在 services/api/reasoning.ts，这里只负责块的开闭顺序。
 */
export class OpenAiStreamNormalizer {
  /** 已分配的块索引，thinking 固定先于 text */
  private nextIndex = 0
  private open: OpenBlock | null = null
  private started = false
  private finished = false
  private sawUsage = false
  private model = ''
  /** 正文里内联思考标记的跨分片解析状态 */
  private splitter: ReasoningSplitState = createReasoningSplitState()

  constructor(private readonly fallbackModel: string) {}

  /** 处理一个分片，返回应下发的事件序列 */
  push(chunk: OpenAiChunk): MessageStreamEvent[] {
    if (chunk.error?.message) {
      throw new Error(chunk.error.message)
    }
    const events: MessageStreamEvent[] = []
    if (!this.started) {
      this.started = true
      this.model = chunk.model ?? this.fallbackModel
      events.push({
        type: 'message_start',
        message: { id: chunk.id ?? '', model: this.model },
      })
    }
    if (chunk.usage) {
      this.sawUsage = true
      // 用量分片通常没有 choices，也没有结束原因，只更新用量
      events.push({ type: 'message_delta', delta: {}, usage: readUsage(chunk.usage) })
    }
    const choice = chunk.choices?.[0]
    // 少数网关在流里直接给完整 message（非流式形状），与 delta 走同一条解析路径
    const payload = choice?.delta ?? choice?.message
    if (payload) {
      events.push(...this.pushDelta(payload))
    }
    if (choice?.finish_reason) {
      // 收尾前先把跨分片缓冲交出去，否则最后几个字符会停在缓冲里丢掉
      events.push(
        ...this.flushSplitter(),
        ...this.closeOpenBlock(),
        ...this.finish(choice.finish_reason)
      )
    }
    return events
  }

  private pushDelta(delta: OpenAiDelta): MessageStreamEvent[] {
    const events: MessageStreamEvent[] = []
    const reasoning = readReasoningText(delta)
    if (reasoning) {
      events.push(...this.pushThinking(reasoning))
    }
    // 正文里可能内联思考标记，按标记切成有序的思考段与正文段（跨分片缓冲见 reasoning.ts）
    const split = splitReasoningMarkers(this.splitter, readContentText(delta.content))
    this.splitter = split.state
    events.push(...this.emitSegments(split.segments))
    for (const citation of toCitations(delta.annotations)) {
      events.push(...this.ensureBlock('text'))
      events.push(this.delta({ type: 'citations_delta', citation }))
    }
    return events
  }

  /** 把解析出的段落按顺序落成事件；切块一律走 ensureBlock，保证思考块先关再开正文块 */
  private emitSegments(segments: ReasoningSegment[]): MessageStreamEvent[] {
    const events: MessageStreamEvent[] = []
    for (const segment of segments) {
      if (segment.kind === 'thinking') {
        events.push(...this.pushThinking(segment.text))
        continue
      }
      // 有正文就说明思考结束，补一个签名增量让界面收尾思考面板
      if (this.open?.kind === 'thinking') {
        events.push(this.delta({ type: 'signature_delta', signature: '' }))
      }
      events.push(...this.ensureBlock('text'))
      events.push(this.delta({ type: 'text_delta', text: segment.text }))
    }
    return events
  }

  private pushThinking(text: string): MessageStreamEvent[] {
    return [...this.ensureBlock('thinking'), this.delta({ type: 'thinking_delta', thinking: text })]
  }

  /** 流结束时交出内联标记缓冲里的残留，避免末尾内容被吞 */
  private flushSplitter(): MessageStreamEvent[] {
    const split = flushReasoningMarkers(this.splitter)
    this.splitter = split.state
    return this.emitSegments(split.segments)
  }

  private delta(delta: ContentBlockDelta): MessageStreamEvent {
    return { type: 'content_block_delta', index: this.open?.index ?? 0, delta }
  }

  /** 切换到目标块：切块前先关掉上一个，保证同一时刻只有一个块在写 */
  private ensureBlock(kind: 'thinking' | 'text'): MessageStreamEvent[] {
    if (this.open?.kind === kind) {
      return []
    }
    const events = this.closeOpenBlock()
    const index = this.nextIndex++
    this.open = { index, kind }
    events.push({
      type: 'content_block_start',
      index,
      content_block:
        kind === 'thinking'
          ? { type: 'thinking', thinking: '', signature: '' }
          : { type: 'text', text: '' },
    })
    return events
  }

  private closeOpenBlock(): MessageStreamEvent[] {
    if (!this.open) {
      return []
    }
    const event: MessageStreamEvent = { type: 'content_block_stop', index: this.open.index }
    this.open = null
    return [event]
  }

  private finish(reason: string): MessageStreamEvent[] {
    if (this.finished) {
      return []
    }
    this.finished = true
    const stopReason = STOP_REASONS[reason] ?? 'end_turn'
    const events: MessageStreamEvent[] = [
      { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null } },
      { type: 'message_stop' },
    ]
    return events
  }

  /**
   * 流结束时的收尾：部分网关在最后一个分片之后就不再发送任何内容，
   * 这里补上缺失的结束事件，让上层正常按「已完成」落库。
   */
  end(): MessageStreamEvent[] {
    if (this.finished) {
      return []
    }
    if (!this.started) {
      // 一个分片都没收到：按协议错误处理，交由上层报错
      throw new Error('empty stream')
    }
    const events = [
      ...this.flushSplitter(),
      ...this.closeOpenBlock(),
      ...this.finish('stop'),
      // finish() 已经补齐结束原因与 message_stop
    ]
    return events
  }

  /** 是否收到过服务端用量；没有时上层可以跳过用量展示 */
  get hasUsage() {
    return this.sawUsage
  }
}
