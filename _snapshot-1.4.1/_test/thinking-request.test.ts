/**
 * 「关闭思考」请求侧开关的离线断言（1.2 学校网关永远先思考的回归测试）。
 *
 * 四段：
 * 1. thinkingRequestFields：关 = thinking + reasoning_effort 两个字段都在，开 = 一个都不加，
 *    Anthropic 协议不受影响；thinking_budget / enable_thinking 一律不发；
 * 2. isUnknownFieldError / shouldDegradeThinkingFields：各类 400「未知字段」文案命中，
 *    500、网络错误、401 与无关 400 不命中，且最多降级一次；
 * 3. 服务商的「不支持关闭思考」标记：老配置（没有该字段）读出来是未标记，
 *    标记能落进配置，换地址 / 换协议后作废，普通改动不误清；
 * 4. usage 里的 reasoning_tokens：OpenAI 与 DashScope 两种口径都能解析进 MessageUsage。
 */
import { OpenAiStreamNormalizer, type OpenAiChunk } from '../src/services/api/openai.js'
import { isUnknownFieldError } from '../src/services/api/errors.js'
import {
  shouldDegradeThinkingFields,
  thinkingRequestFields,
} from '../src/services/api/thinkingRequest.js'
import {
  readThinkingOffUnsupported,
  updateProvider,
  useProviders,
} from '../src/services/providers.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

const keysOf = (value: object) => Object.keys(value).sort().join(',')

// ---------- 1. 该发哪些思考字段 ----------
console.log('\n[thinking-request 1] thinkingRequestFields')

const off = thinkingRequestFields({ protocol: 'openai', thinking: false })
assert(keysOf(off) === 'reasoning_effort,thinking', '关思考 = thinking 与 reasoning_effort 都在')
assert(off.thinking?.type === 'disabled', '关思考的 thinking 取值为 disabled')
assert(off.reasoning_effort === 'none', '关思考的 reasoning_effort 取值为 none')
assert(
  keysOf(thinkingRequestFields({ protocol: 'openai', thinking: true })) === '',
  '开着深度思考时一个字段都不加'
)
assert(
  keysOf(thinkingRequestFields({ protocol: 'openai', thinking: false, degraded: true })) === '',
  '已降级过就不再发扩展字段'
)
assert(
  keysOf(thinkingRequestFields({ protocol: 'openai', thinking: false, unsupported: true })) === '',
  '已标记「不支持关闭思考」的服务商不再发扩展字段'
)
assert(
  keysOf(thinkingRequestFields({ protocol: 'anthropic', thinking: false })) === '',
  'Anthropic 协议不受影响：仍由调用方自己发 thinking'
)
assert(
  keysOf(thinkingRequestFields({ protocol: 'anthropic', thinking: true })) === '',
  'Anthropic 协议开着思考也不加扩展字段'
)
assert(
  !('thinking_budget' in off) && !('enable_thinking' in off),
  'thinking_budget / enable_thinking 一律不发'
)

// ---------- 2. 400 未知字段判定与降级 ----------
console.log('\n[thinking-request 2] 400 未知字段判定')

const unknownFieldMessages = [
  'Unknown field: thinking',
  'unknown field "reasoning_effort"',
  'Unrecognized request argument supplied: thinking',
  'unrecognised parameter reasoning_effort',
  'Extra inputs are not permitted',
  'Unexpected keyword argument "thinking"',
  'Invalid parameter: reasoning_effort',
  'Unsupported parameter: thinking',
  'Additional properties are not allowed',
  'unknown parameter',
]
for (const message of unknownFieldMessages) {
  assert(isUnknownFieldError(400, message), `400 命中未知字段文案：${message}`)
}
assert(!isUnknownFieldError(500, 'Unknown field: thinking'), '500 不算未知字段')
assert(!isUnknownFieldError(502, 'Extra inputs are not permitted'), '502 不算未知字段')
assert(!isUnknownFieldError(429, 'Unrecognized request argument'), '429 不算未知字段')
assert(!isUnknownFieldError(401, 'Unknown field: thinking'), '401 不算未知字段')
assert(!isUnknownFieldError(undefined, 'Unrecognized request argument'), '网络错误（无状态码）不算')
assert(
  !isUnknownFieldError(400, 'maximum context length is 32768 tokens'),
  '400 里与字段无关的文案不算（上下文超限）'
)
assert(!isUnknownFieldError(400, ''), '空文案不算')

assert(
  shouldDegradeThinkingFields({
    fieldsSent: true,
    alreadyDegraded: false,
    status: 400,
    message: 'Extra inputs are not permitted',
  }),
  '发了关闭字段且吃到 400 未知字段时才降级'
)
assert(
  !shouldDegradeThinkingFields({
    fieldsSent: false,
    alreadyDegraded: false,
    status: 400,
    message: 'Unknown field: thinking',
  }),
  '本来就没发关闭字段，不降级'
)
assert(
  !shouldDegradeThinkingFields({
    fieldsSent: true,
    alreadyDegraded: true,
    status: 400,
    message: 'Unknown field: thinking',
  }),
  '只降级重试一次，第二次失败按正常报错上报'
)
assert(
  !shouldDegradeThinkingFields({
    fieldsSent: true,
    alreadyDegraded: false,
    status: 500,
    message: 'Unknown field: thinking',
  }),
  '500 不触发降级'
)
assert(
  !shouldDegradeThinkingFields({
    fieldsSent: true,
    alreadyDegraded: false,
    status: undefined,
    message: 'fetch failed',
  }),
  '网络错误不触发降级'
)

// ---------- 3. 服务商标记 ----------
console.log('\n[thinking-request 3] 不支持关闭思考的服务商标记')

assert(readThinkingOffUnsupported({}) === false, '老配置没有该字段 = 未标记（向后兼容）')
assert(readThinkingOffUnsupported(null) === false, '空配置 = 未标记')
assert(readThinkingOffUnsupported({ thinkingOffUnsupported: false }) === false, '显式 false = 未标记')
assert(
  readThinkingOffUnsupported({ thinkingOffUnsupported: true }) === true,
  '显式 true = 已标记'
)

const schoolOf = () => useProviders.getState().providers.find((item) => item.id === 'school')
updateProvider('school', { thinkingOffUnsupported: true })
assert(schoolOf()?.thinkingOffUnsupported === true, '标记写进了服务商配置（跟着服务商走）')

updateProvider('school', { model: 'DeepSeek-V4.1-Flash-1017' })
assert(schoolOf()?.thinkingOffUnsupported === true, '只换模型不会清掉标记')

updateProvider('school', { baseUrl: 'https://another-gateway.example.com/v1' })
assert(schoolOf()?.thinkingOffUnsupported === undefined, '换地址后旧结论作废，允许重新探测')

updateProvider('school', { thinkingOffUnsupported: true })
updateProvider('school', { protocol: 'anthropic' })
assert(schoolOf()?.thinkingOffUnsupported === undefined, '换协议后旧结论作废')

// ---------- 4. usage.reasoning_tokens ----------
console.log('\n[thinking-request 4] usage 里的思考 token')

const usageOf = (usage: OpenAiChunk['usage']) => {
  const normalizer = new OpenAiStreamNormalizer('m')
  const events = normalizer.push({ id: 'x', model: 'm', usage })
  const delta = events.find((event) => event.type === 'message_delta')
  return delta && delta.type === 'message_delta' ? delta.usage : undefined
}

const openAiUsage = usageOf({
  prompt_tokens: 10,
  completion_tokens: 20,
  completion_tokens_details: { reasoning_tokens: 0 },
})
assert(openAiUsage?.reasoning_tokens === 0, 'completion_tokens_details 的 0 也保留（思考确实关了）')
assert(openAiUsage?.output_tokens === 20, '解析思考 token 不影响原来的输出 token')

const dashScopeUsage = usageOf({
  prompt_tokens: 10,
  completion_tokens: 30,
  output_tokens_details: { reasoning_tokens: 12 },
})
assert(dashScopeUsage?.reasoning_tokens === 12, 'output_tokens_details（DashScope 口径）也能解析')

const plainUsage = usageOf({ prompt_tokens: 10, completion_tokens: 5 })
assert(
  plainUsage !== undefined && !('reasoning_tokens' in plainUsage),
  '服务端没给明细时不写该字段'
)

console.log('\n[thinking-request] 全部通过\n')
