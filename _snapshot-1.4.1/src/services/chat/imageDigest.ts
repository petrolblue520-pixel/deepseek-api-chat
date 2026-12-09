import { ApiError, streamChat } from '../api/client.js'
import { toOpenAiMessages, type OpenAiRequestBody } from '../api/openai.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageParam,
  MessageUsage,
  TextBlockParam,
} from '../api/types.js'
import { uploadAttachment, useUploads } from '../attachments.js'
import type { Provider } from '../providers.js'
import * as db from './db.js'
import type { FileAttachment } from './types.js'

/**
 * 图片转写（**兜底路径**）：本服务商看不懂图时才走 —— 即用户在设置里关掉了它的「图片输入」，
 * 或换成一个没有视觉能力的网关。这时先把图片交给能看图的补位服务商（DeepSeek 官方），
 * 换成一段文字，再把文字带回当前服务商的对话里回答。
 * 这样官方只花「识别图片」的 token，回答仍由免费/便宜的主服务商完成。
 * 服务商自己支持图片输入时（内置学校集群的默认）**不会走到这里**：图片直接内联直发它，零官方调用。
 *
 * 转写结果会存进提问（`UserMessage.imageDigest`），重新生成和后续追问直接复用，
 * 不会重复调用官方。
 */

/** 转写输出的上限：够写清文字、表格与界面，又不会把官方 token 花在长篇回答上 */
const DIGEST_MAX_TOKENS = 2048

/** 转写不是回答：明确要求只做转写，不要解题 */
const DIGEST_SYSTEM_PROMPT = [
  '你是视觉信息转写器。用户上传了图片，但接下来回答问题的模型看不到图片。',
  '请把图片内容完整转写成文字：',
  '1. 逐字转写所有可读文字，保留标题、列表、表格、代码块等结构；',
  '2. 客观描述画面主体、布局、颜色、图表与表格数据、界面元素等与理解相关的信息；',
  '3. 结合用户的问题，优先保留回答问题所需的细节；',
  '4. 不要回答问题本身，不要寒暄，不要输出与图片无关的内容；',
  '5. 多张图片按顺序标注「图 1：」「图 2：」；用与用户问题相同的语言输出。',
].join('\n')

const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })

/**
 * 图片的服务端 file_id：已有就用；输入框里的上传任务正在跑就等同一个任务；
 * 都没有时读取本地原件补传。本地也没有原件（导入的图片）时返回 null。
 */
const ensureServerId = async (
  provider: Provider,
  file: FileAttachment
): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(provider.apiKey, provider.baseUrl, file.id, blob, file.name, file.isImage)
}

export type ImageDigest = {
  text: string
  /** 转写时补传到服务端的 file_id，写回会话，之后切换到官方可以复用 */
  serverIds: Map<string, string>
  /** 转写调用的 token 用量，用来把这部分官方费用算进本轮 */
  usage?: MessageUsage
}

/**
 * 让补位服务商看图并输出文字转写。只发本轮提问的图片与问题，不带整段历史，
 * 省官方 token；signal 中止时按用户停止处理。
 */
export const createImageDigest = async (
  provider: Provider,
  files: FileAttachment[],
  question: string,
  signal: AbortSignal
): Promise<ImageDigest> => {
  const parts: (FileBlockParam | TextBlockParam)[] = []
  const serverIds = new Map<string, string>()
  for (const file of files) {
    signal.throwIfAborted()
    if (provider.protocol === 'anthropic') {
      // 官方协议走 Files API，只传 file_id，请求体小
      const serverId = await ensureServerId(provider, file)
      if (!serverId) {
        continue
      }
      serverIds.set(file.id, serverId)
      parts.push({ type: 'image', source: { type: 'file', file_id: serverId } })
      continue
    }
    // OpenAI 兼容协议只能内联 data URL
    const blob = await db.loadFile(file.id)
    if (!blob) {
      continue
    }
    try {
      parts.push({ type: 'image', source: { type: 'url', url: await toDataUrl(blob) } })
    } catch {
      // 读取失败就跳过这一张，不影响其余图片
    }
  }
  if (parts.length === 0) {
    throw new ApiError('protocol', { key: 'imageDigestEmpty' })
  }
  const ask = question.trim()
    ? `用户的问题：${question.trim()}\n\n请按系统要求转写图片内容。`
    : '用户没有输入文字，请完整转写图片内容。'
  parts.push({ type: 'text', text: ask })
  const messages: MessageParam[] = [{ role: 'user', content: parts }]
  const anthropicBody: CreateMessageRequest = {
    model: provider.model,
    system: DIGEST_SYSTEM_PROMPT,
    messages,
    thinking: { type: 'disabled' },
    safety_check: { level: 'high' },
    max_tokens: DIGEST_MAX_TOKENS,
  }
  const openAiBody: OpenAiRequestBody = {
    model: provider.model,
    messages: toOpenAiMessages(messages),
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: DIGEST_MAX_TOKENS,
  }
  let text = ''
  let usage: MessageUsage | undefined
  for await (const event of streamChat(provider, anthropicBody, openAiBody, signal)) {
    if (event.type === 'message_start') {
      usage = event.message.usage ?? usage
    } else if (event.type === 'message_delta' && event.usage) {
      usage = event.usage
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text += event.delta.text
    }
  }
  const trimmed = text.trim()
  if (!trimmed) {
    throw new ApiError('protocol', { key: 'imageDigestEmpty' })
  }
  return { text: trimmed, serverIds, usage }
}
