import type { Protocol } from '../providers.js'
import { isUnknownFieldError } from './errors.js'

/**
 * 「关闭思考」的请求侧开关（只作用于 OpenAI 兼容协议）。
 *
 * 背景：三家官方默认都是「思考开」，我们过去一个字段都不发，等于永远开 —— 学校网关
 * 「永远先思考、关不掉」的主因就在这里。用户关掉「深度思考」时必须真的把关闭字段发出去。
 *
 * 各家口径不同，先发一组最常见的组合（调研结论见项目根「1.2 待办与验证清单.md」第 7 节）：
 * - `thinking: { type: 'disabled' }`：Anthropic 风格的写法，部分 OpenAI 兼容网关照抄认它；
 * - `reasoning_effort: 'none'`：OpenAI reasoning 家族与多数网关的强度口径，none = 关。
 * `thinking_budget` 一律不发：收益低、400 风险高。
 *
 * 开着深度思考或跟随默认时**什么都不发**：保持原有请求形状，不给本来正常的网关引入未知字段。
 * Anthropic 协议分支自己发 `thinking`，不经过这里。
 */

/** 关思考时要并进请求体的扩展字段；一个都发不出去时是空对象 */
export type OpenAiThinkingFields = {
  thinking?: { type: 'disabled' }
  reasoning_effort?: string
}

export type ThinkingFieldOptions = {
  /** 该服务商的协议；只有 openai 才发扩展字段 */
  protocol: Protocol
  /** 用户这一轮是否开着深度思考（true = 什么都不发） */
  thinking: boolean
  /** 已经因为 400 未知字段降级过：不再发任何扩展字段 */
  degraded?: boolean
  /** 服务商已被标记「不支持关闭思考」：不再发任何扩展字段 */
  unsupported?: boolean
}

/** 这一轮该发哪些思考字段；纯函数，便于离线断言「关 = 两个字段都在、开 = 一个都不加」 */
export const thinkingRequestFields = (options: ThinkingFieldOptions): OpenAiThinkingFields => {
  if (options.protocol !== 'openai' || options.thinking || options.degraded || options.unsupported) {
    return {}
  }
  return { thinking: { type: 'disabled' }, reasoning_effort: 'none' }
}

export type ThinkingDegradeInput = {
  /** 本次请求是否真的带上了关思考的扩展字段（没带就无从降级） */
  fieldsSent: boolean
  /** 是否已经降级重试过一次（只允许一次） */
  alreadyDegraded: boolean
  status: number | undefined
  message: string
}

/**
 * 400 且文案像「不认识这些未知字段」时，去掉扩展字段重试恰好一次。
 * 500、网络错误、鉴权错误都与字段无关，去掉字段也没用，不在这里重试。
 */
export const shouldDegradeThinkingFields = (input: ThinkingDegradeInput): boolean =>
  input.fieldsSent && !input.alreadyDegraded && isUnknownFieldError(input.status, input.message)
