import {
  isProviderReady,
  resolveDelegate,
  supportsCapability,
  useProviders,
  type Capability,
  type Provider,
} from '../providers.js'

/**
 * 能力补位路由。
 *
 * 一次请求只会发给一个服务商：
 * - 普通文本：当前服务商（学校集群，免费/便宜）；
 * - 打开联网搜索：整轮交给补位服务商（DeepSeek 官方），搜索和读页面都在官方服务端完成；
 * - 本轮或上下文里有文档（PDF/Word/PPT）：整轮交给补位服务商；
 * - 图片不在这里路由，也不额外花钱：服务商自己支持「图片输入」时（内置学校集群默认就开着）
 *   图片原样内联直发它，一次补位请求都不发；只有它真的看不懂图（设置里关掉「图片输入」，
 *   或换成不支持视觉的网关）时，才先把图片交给补位服务商转写成文字，回答仍由当前服务商完成
 *   （见 imageDigest.ts）。
 *
 * 补位服务商覆盖不了缺口时保持主服务商，由上层给出明确提示，避免一半内容悄悄丢失。
 */

/** 本轮请求需要的能力 */
export type RequestNeeds = {
  /** 用户打开了智能搜索（同时也会读取提问里的链接） */
  search?: boolean
  documents?: boolean
}

export type ReplyRoute = {
  /** 实际负责回答的服务商 */
  provider: Provider
  /** 主服务商缺少、由补位服务商接手的能力；空数组表示就是主服务商 */
  reasons: Capability[]
}

/** 把需要的能力按固定顺序列出，`reasons` 的顺序才稳定 */
const requiredCapabilities = (needs: RequestNeeds): Capability[] => {
  const required: Capability[] = []
  if (needs.search) {
    required.push('search')
  }
  if (needs.documents) {
    required.push('document')
  }
  return required
}

export const planReplyRoute = (
  primary: Provider,
  needs: RequestNeeds,
  providers: Provider[] = useProviders.getState().providers
): ReplyRoute => {
  const required = requiredCapabilities(needs)
  const missing = required.filter((capability) => !supportsCapability(primary, capability))
  if (missing.length === 0) {
    return { provider: primary, reasons: [] }
  }
  const delegate = resolveDelegate(primary, providers)
  if (
    delegate &&
    isProviderReady(delegate) &&
    required.every((capability) => supportsCapability(delegate, capability))
  ) {
    return { provider: delegate, reasons: missing }
  }
  // 补位服务商缺失或覆盖不全：保持主服务商，让调用方按缺少的能力给出明确提示
  return { provider: primary, reasons: [] }
}
