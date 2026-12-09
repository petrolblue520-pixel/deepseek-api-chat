import { estimateCost } from './pricing.js'
import {
  createLongContextProvider,
  createOfficialProvider,
  LONG_CONTEXT_PROVIDER_ID,
  OFFICIAL_PROVIDER_ID,
  type Provider,
} from './providers.js'
import type { AssistantMessage, Session } from './chat/types.js'

/**
 * **官方 API** 的 token 费用汇总（学校集群、自建网关等免费服务商完全不进这里）。
 *
 * 口径与每轮显示完全一致，但**金额一律不取整**：
 * - 界面上显示 ￥0.00 的轮次（不足一分钱）实际是有费用的，把显示值相加一定会算少；
 * - 所以汇总时对每条消息优先取它存的未取整 `cost`；没有 `cost` 的（含导入的历史）用原始
 *   `usage`（input_tokens / cache_creation_input_tokens / cache_read_input_tokens /
 *   output_tokens）+ 该轮服务商 + 模型 + 请求时间，走 pricing.ts 的 estimateCost 现算；
 * - **不估价的轮次（免费 / 非官方地址）连 token 都不计入** —— 用户要的是「只有官方才计价」，
 *   把免费的量混进 token 合计会让这两个数对不上；
 * - 两者都没有的消息不计入；格式化只在展示时做（见 pricing.ts 的 formatCostTotal）。
 */

/** 一组会话的费用统计，金额单位元且未取整 */
export type CostStats = {
  /** 会话数 */
  sessions: number
  /** 有 token 用量或已存费用的请求轮次 */
  rounds: number
  /** 输入 token 合计：未命中缓存 + 缓存写入 + 命中缓存 */
  inputTokens: number
  /** 输出 token 合计 */
  outputTokens: number
  /** 估算费用合计（元，未取整） */
  totalCost: number
}

/** 内置服务商被删除后仍要能给历史消息估价，按内置模板回落（官方 / 长文本都在官方域名下） */
const builtinProvider = (id: string): Provider | undefined => {
  if (id === OFFICIAL_PROVIDER_ID) {
    return createOfficialProvider()
  }
  return id === LONG_CONTEXT_PROVIDER_ID ? createLongContextProvider() : undefined
}

/**
 * 这一轮实际是谁答的：补位服务商优先，其次发起请求的服务商。
 * 服务商已被删除时按内置模板兜底；自定义服务商查不到就不估价。
 */
const resolveProvider = (providers: Provider[], id: string | undefined): Provider | undefined => {
  if (!id) {
    return undefined
  }
  return providers.find((provider) => provider.id === id) ?? builtinProvider(id)
}

/**
 * 一条回答的费用（元，未取整）。
 * 已存的 `cost` 优先（它含图片转写那次官方调用的费用，主请求的 usage 里没有这部分）；
 * 没有 `cost` 才按原始 usage 现算；两者都没有、或这一轮不是官方 API，返回 undefined 不计入。
 */
export const estimateMessageCost = (
  message: AssistantMessage,
  providers: Provider[]
): number | undefined => {
  if (message.cost !== undefined) {
    return message.cost
  }
  const usage = message.usage
  if (!usage) {
    return undefined
  }
  const provider = resolveProvider(providers, message.servedBy ?? message.providerId)
  if (!provider) {
    return undefined
  }
  return estimateCost(provider, message.model || provider.model, usage, message.createdAt)
}

/** 空统计 */
export const emptyCostStats = (): CostStats => ({
  sessions: 0,
  rounds: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalCost: 0,
})

/** 合并两组统计（金额直接相加，不做任何取整） */
export const mergeCostStats = (a: CostStats, b: CostStats): CostStats => ({
  sessions: a.sessions + b.sessions,
  rounds: a.rounds + b.rounds,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  totalCost: a.totalCost + b.totalCost,
})

/**
 * 一个会话的小计；只算**官方 API** 的轮次，所有分支都算，每个分支都是真实发出过的一次请求。
 * 免费服务商（学校集群、自建网关）的轮次直接跳过：既不进费用，也不进 token 合计。
 */
export const summarizeSessionCost = (session: Session, providers: Provider[]): CostStats => {
  const stats = { ...emptyCostStats(), sessions: 1 }
  for (const message of session.messages) {
    if (message.role !== 'assistant') {
      continue
    }
    const cost = estimateMessageCost(message, providers)
    if (cost === undefined) {
      continue
    }
    stats.rounds += 1
    const usage = message.usage
    if (usage) {
      stats.inputTokens +=
        usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
      stats.outputTokens += usage.output_tokens
    }
    stats.totalCost += cost
  }
  return stats
}

/** 本机全部会话的总计 */
export const summarizeCostStats = (sessions: Session[], providers: Provider[]): CostStats =>
  sessions.reduce(
    (total, session) => mergeCostStats(total, summarizeSessionCost(session, providers)),
    emptyCostStats()
  )

/**
 * 由每个会话的小计合成总计：只有已经统计过的会话参与，缺项不猜测。
 * 侧边栏与设置弹窗用它把「每会话小计」累计成总额，避免每次改动都全库重算。
 */
export const sumSessionCosts = (stats: Iterable<CostStats | undefined>): CostStats => {
  let total = emptyCostStats()
  for (const item of stats) {
    if (item) {
      total = mergeCostStats(total, item)
    }
  }
  return total
}

/** token 数量加千分位，避免长数字看不出量级 */
export const formatTokenCount = (count: number): string =>
  String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
