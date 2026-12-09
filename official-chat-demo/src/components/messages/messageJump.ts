/**
 * 「跳到某条消息」的待办目标。
 *
 * 搜索结果点击后，目标会话可能还没从 IndexedDB 读进内存，消息元素自然也不在 DOM 里，
 * 所以这里只登记意图，由 MessageList 在渲染之后自己取走并定位——
 * 这样不用把会话加载状态暴露给侧栏，也不用猜加载要等几帧。
 */
type JumpTarget = {
  sessionId: string
  messageId: string
  /** 已经试过几次分支切换；避免在「切了还是看不见」时反复重试 */
  attempts: number
  at: number
}

/** 超过这个时间还没落地的跳转直接作废：避免用户后来自己打开该会话时被莫名滚动 */
const TTL_MS = 5000

let pending: JumpTarget | null = null

export const requestMessageJump = (sessionId: string, messageId: string) => {
  pending = { sessionId, messageId, attempts: 0, at: Date.now() }
}

/** 取待办目标但**不**清除：定位还没成功时（比如要先切分支）还要留着 */
export const peekMessageJump = (sessionId: string) => {
  if (!pending || pending.sessionId !== sessionId) {
    return null
  }
  if (Date.now() - pending.at > TTL_MS) {
    pending = null
    return null
  }
  return pending
}

export const consumeMessageJump = () => {
  pending = null
}
