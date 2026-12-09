import type { MessageUsage } from './api/types.js'
import type { Provider } from './providers.js'

/**
 * 本地费用估算：只根据接口返回的 token 用量和本机价格表计算，仅供参考。
 *
 * **只给 DeepSeek 官方 API 计价**：地址指向 `api.deepseek.com` 的调用才按官方价目表估算；
 * 学校集群、自建网关、代理地址一律**不估价**（返回 undefined）—— 免费的不算 0 元、也不算钱，
 * 因此也不会出现在费用统计与每轮费用里，免得把「不花钱的量」和「要花钱的量」混成一个数。
 *
 * 价格取自 DeepSeek 官方「模型 & 价格」页（人民币 / 百万 token）：
 * - deepseek-flash：缓存命中 0.04、缓存未命中 2、输出 8（高峰价；空闲半价）
 * - deepseek-v4-pro：缓存命中 0.30、缓存未命中 9、输出 27（高峰价；空闲半价）
 *
 * 高峰时段：北京时间周一至周五 9:00-12:00、14:00-18:00；其余时间（含周末）为半价。
 * 法定节假日没有日历，未扣除；搜索 / 网页抓取 / 文件解析的按次费用也未计入。
 */

type TokenPrice = {
  /** 元 / 百万 token，缓存命中输入 */
  cacheHit: number
  /** 元 / 百万 token，缓存未命中输入 */
  cacheMiss: number
  /** 元 / 百万 token，输出 */
  output: number
}

/** DeepSeek 官方高峰价；空闲时段统一乘 0.5 */
const MODEL_PRICES: Record<string, TokenPrice> = {
  'deepseek-flash': { cacheHit: 0.04, cacheMiss: 2, output: 8 },
  'deepseek-v4-pro': { cacheHit: 0.3, cacheMiss: 9, output: 27 },
}

const BEIJING_OFFSET = 8 * 60 * 60 * 1000

/** 北京时间高峰：周一至周五 9-12、14-18（未扣法定节假日） */
const isPeakTime = (at: number): boolean => {
  const beijing = new Date(at + BEIJING_OFFSET)
  const day = beijing.getUTCDay()
  if (day === 0 || day === 6) {
    return false
  }
  const minutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
}

/** 官方 API 域名：只有它名下的调用才按官方价目表计价 */
const OFFICIAL_HOST = 'api.deepseek.com'

/** 地址是否指向 DeepSeek 官方（大小写与末尾斜杠都不影响判断） */
export const isOfficialBaseUrl = (baseUrl: string): boolean =>
  baseUrl.toLowerCase().includes(OFFICIAL_HOST)

/**
 * 估算一轮请求的费用（元）。没有用量、或**不是官方 API** 时返回 undefined。
 *
 * 判断只看地址：官方与长文本两条内置路由都是 `api.deepseek.com`，所以同一套单价照旧适用；
 * 学校集群（免费）与自建网关、代理地址一律不估价 —— 不返回 0，避免「免费」混进费用合计。
 * 图片转写等额外官方调用由调用方把各自费用相加。
 */
export const estimateCost = (
  provider: Provider,
  model: string,
  usage: MessageUsage | undefined,
  at: number
): number | undefined => {
  if (!usage) {
    return undefined
  }
  if (!isOfficialBaseUrl(provider.baseUrl)) {
    return undefined
  }
  const price = MODEL_PRICES[model]
  if (!price) {
    return undefined
  }
  // 缓存写入按未命中价计；命中缓存的输入单独按更低价
  const cacheMiss = usage.input_tokens + usage.cache_creation_input_tokens
  const cost =
    (cacheMiss * price.cacheMiss +
      usage.cache_read_input_tokens * price.cacheHit +
      usage.output_tokens * price.output) /
    1_000_000
  return isPeakTime(at) ? cost : cost * 0.5
}

/** 显示成 ￥0.02；不足一分钱也显示 ￥0.00（每轮用，不改汇总口径） */
export const formatCost = (cost: number): string => `￥${cost.toFixed(2)}`

/**
 * 汇总费用显示：￥1.23。
 * 总额是未取整的，很多轮单独看是 ￥0.00；所以四舍五入后仍是 0 但实际有费用时
 * 兜底显示 <￥0.01，绝不允许「花了钱显示 0 元」。
 */
export const formatCostTotal = (cost: number): string =>
  cost > 0 && Number(cost.toFixed(2)) === 0 ? `<${formatCost(0.01)}` : formatCost(cost)
