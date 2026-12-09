import { createContext, useContext, useSyncExternalStore } from 'react'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话消息列表的滚动控制中枢。
 *
 * 这里集中管四件事，组件只读结果、不再各自记状态：
 * 1. 跟随模式：贴底跟随 / 钉住回答顶部 / 用户接管，见 ScrollMode；
 * 2. 滚到底部：一律瞬时到位，不做 smooth 动画；
 * 3. 是否流式输出中：钉顶与跟随策略都据此决定；
 * 4. 用户是否已经接管滚动：「回到最下方」按钮据此出现。
 *
 * 约定：所有滚动都直接写 scrollTop（等价于 behavior: 'auto'），
 * 任何时候都不要在这里用 scrollIntoView 或 behavior: 'smooth'。
 * 判定几何一律交给 computeStreamingAnchor 这个纯函数，控制器只负责调用它并落 scrollTop。
 */

/** 距底部不超过该像素即视为已在底部：流式内容增长时继续跟随，按钮也不出现 */
export const STICKY_THRESHOLD = 40

/** 1px 容差：高 DPR 下 scrollTop 是小数，别让亚像素抖动冒充有效位移 */
const EPSILON = 1

/** 待认领的程序滚动落点上限，防止长时间没有 scroll 事件时无限堆积 */
const PROGRAMMATIC_INTENT_LIMIT = 8

/** 滚轮停止多久后认为用户不再直接操作滚动层（滚轮不派发「结束」事件，只能超时收尾） */
const WHEEL_HOLD_MS = 200

/**
 * 跟随模式：
 * - follow：贴底跟随。短回复的正常状态，新内容把视图一路带到底部；
 * - anchorTop：这条流式回答的顶部已经顶到标题栏下沿，此后新输出不再移动视口；
 * - free：用户主动滚动了（上滑或下滑），程序彻底放手，直到用户自己滚回底部。
 */
export type ScrollMode = 'follow' | 'anchorTop' | 'free'

/** 一次测量得到的几何量，全部是相对滚动容器的像素值，不含任何判定逻辑 */
export type StreamingAnchorMeasurement = {
  /** 当前 scrollTop */
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  /** 流式回答根元素顶端在滚动内容坐标系中的位置（已折算掉当前 scrollTop） */
  itemTop: number
  /** 流式回答根元素高度 */
  itemHeight: number
  /** 标题栏下沿到滚动容器上沿的距离，取不到标题栏时为 0 */
  anchorOffset: number
}

export type StreamingAnchorInput = StreamingAnchorMeasurement & {
  mode: ScrollMode
  threshold: number
}

export type StreamingAnchorDecision = {
  mode: ScrollMode
  /** 要写入的 scrollTop；null 表示这一刻程序不该移动视口 */
  scrollTop: number | null
}

const near = (a: number, b: number) => Math.abs(a - b) <= EPSILON

/**
 * 流式输出时该把视口放在哪儿（纯函数，不碰 DOM，可离线断言）。
 *
 * 关键量是「贴底时这条回答的顶部会比标题栏下沿高出多少」：
 * 高出不到阈值就继续贴底跟随；高出超过阈值说明回答已经长过一屏，
 * 改把回答顶部对齐到标题栏下沿（此后会话窗口向下延伸，视口不再动）。
 *
 * 只有 follow 会产出写操作：anchorTop 已经钉过一次、free 是用户接管，
 * 两者一律返回 scrollTop: null，新输出一个字都不许移动视口。
 */
export const computeStreamingAnchor = (input: StreamingAnchorInput): StreamingAnchorDecision => {
  const { mode, threshold } = input
  if (mode !== 'follow') {
    return { mode, scrollTop: null }
  }
  const maxTop = Math.max(0, input.scrollHeight - input.clientHeight)
  if (input.itemHeight <= 0) {
    // 拿不到回答高度时退回纯贴底跟随，不做任何对齐
    return { mode: 'follow', scrollTop: near(input.scrollTop, maxTop) ? null : maxTop }
  }
  const anchoredTop = Math.max(0, input.itemTop - Math.max(0, input.anchorOffset))
  // 阈值同时兜住抖动：钉顶落点距底部必然大于阈值，否则紧随的 scroll 又落进贴底区，
  // 会在 anchorTop 与 follow 之间来回弹
  if (maxTop - anchoredTop > threshold) {
    return { mode: 'anchorTop', scrollTop: anchoredTop }
  }
  return { mode: 'follow', scrollTop: near(input.scrollTop, maxTop) ? null : maxTop }
}

/** 距底部像素数（四舍五入，避免高 DPR 下的亚像素抖动）；已在底部时为 0 */
export const getDistanceToBottom = (element: HTMLElement) =>
  Math.max(0, Math.round(element.scrollHeight - element.scrollTop - element.clientHeight))

/** 是否已在底部。内容没有溢出（压根不能滚）时距离为 0，同样算已在底部 */
export const isAtBottom = (element: HTMLElement, threshold = STICKY_THRESHOLD) =>
  getDistanceToBottom(element) <= threshold

/**
 * 瞬时滚到底部：直接写 scrollTop，浏览器会把它夹到最大滚动位置，写完回读真实值。
 * 返回值是写入后的 scrollTop，供调用方标记「这次滚动是程序发起的」。
 */
export const scrollToBottomInstant = (element: HTMLElement) => {
  element.scrollTop = element.scrollHeight
  return element.scrollTop
}

/** 这条消息是否还在输出中（等首包或正在流式）；提问和历史回答都为 false */
export const isStreamingMessage = (message: Message | undefined): boolean =>
  message?.role === 'assistant' &&
  (message.status === 'pending' || message.status === 'streaming')

/** 最后一条可见消息是否正在输出：流式贴底与对齐策略都只看这一条 */
export const isStreamingTail = (messages: readonly Message[]): boolean =>
  isStreamingMessage(messages.at(-1))

/** scrollToBottom 的选项：disarmAnchor 用于「回到最下方」按钮，本轮不再钉顶 */
export type ScrollToBottomOptions = { disarmAnchor?: boolean }

/**
 * 滚动控制器。一个消息列表一个实例，由 MessageList 创建并向下提供。
 *
 * 状态只有一个 mode（见 ScrollMode），「是否贴底」是 mode === 'follow' 的读数：
 * - follow：内容增高时自动跟随到底部，「回到最下方」按钮隐藏；
 * - anchorTop / free：程序不动视图，按钮显示。
 * 用户重新滚回底部（距底部 ≤ threshold）恢复 follow。
 */
export class ScrollController {
  /** 当前滚动容器；桌面端是 .container、移动端是 .scroll，切换断点时重新绑定 */
  private element: HTMLElement | null = null
  private readonly threshold: number
  private readonly listeners = new Set<() => void>()
  private mode: ScrollMode = 'follow'
  private streaming = false
  /** 本轮是否还允许钉顶：一条回答只钉一次，用户主动回到底部后本轮不再钉 */
  private anchorArmed = true
  /** 几何测量由 MessageList 注入；返回 null 表示这一轮不需要对齐（非流式或未挂载） */
  private measure: (() => StreamingAnchorMeasurement | null) | null = null
  /** 上一次读到的 scrollTop，用来判断这次滚动是向上还是向下 */
  private lastTop = 0
  /** 程序刚写入的 scrollTop 落点集合；scroll 事件命中其中任一值即认领为程序滚动 */
  private programmaticTops = new Set<number>()
  /** 手指或滚轮正在直接操作这个滚动层：期间程序一律不写 scrollTop */
  private holding = false
  private holdTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: { threshold?: number } = {}) {
    this.threshold = options.threshold ?? STICKY_THRESHOLD
  }

  /** 绑定滚动容器并挂上监听；传 null 等效解绑。换滚动层时先取走 getLastTop() 再调用。 */
  attach = (element: HTMLElement | null) => {
    if (element === this.element) {
      return
    }
    this.unbind(this.element)
    this.element = element
    this.programmaticTops.clear()
    this.holding = false
    if (element) {
      this.lastTop = element.scrollTop
      element.addEventListener('scroll', this.handleScroll, { passive: true })
      element.addEventListener('touchstart', this.beginHold, { passive: true })
      element.addEventListener('touchend', this.endHold, { passive: true })
      element.addEventListener('touchcancel', this.endHold, { passive: true })
      element.addEventListener('wheel', this.holdWheel, { passive: true })
    }
  }

  /** 解绑容器与监听（组件卸载时用；容器还在时可以反复 attach） */
  detach = () => {
    this.attach(null)
  }

  /** 当前滚动容器，未绑定为 null */
  getElement = () => this.element

  /** 当前跟随模式 */
  getMode = () => this.mode

  /** 是否贴底跟随。初始（还没绑定容器）按贴底处理，按钮默认不出现 */
  isPinned = () => this.mode === 'follow'

  /** 用户是否已脱离底部（钉顶或接管）。「回到最下方」按钮只在为 true 时显示 */
  isUserInControl = () => this.mode !== 'follow'

  /** 距底部像素；未绑定容器时为 0。非响应式，需要订阅请用 subscribe/getSnapshot */
  getDistance = () => (this.element ? getDistanceToBottom(this.element) : 0)

  /** 最近一次读到的 scrollTop。跨移动端断点换滚动层时用它保持阅读位置。 */
  getLastTop = () => this.lastTop

  /** 注入几何测量；传 null 收回。之后所有跟随/钉顶都只认这一次测量的读数。 */
  setGeometrySource = (source: (() => StreamingAnchorMeasurement | null) | null) => {
    this.measure = source
  }

  /** 记录本轮是否流式输出中；新一轮重新允许钉一次顶，收尾时把钉顶让位给用户 */
  setStreaming = (streaming: boolean) => {
    if (streaming === this.streaming) {
      return
    }
    this.streaming = streaming
    if (streaming) {
      this.anchorArmed = true
      return
    }
    // 输出已结束：钉顶状态没有意义了，转成 free，避免下一轮开头还被上一轮的对齐卡住
    if (this.mode === 'anchorTop') {
      this.setMode('free')
    }
  }

  /** 当前是否流式输出中 */
  isStreaming = () => this.streaming

  /** 无条件瞬时滚到底部，并回到贴底跟随：点按钮、切会话、发新提问时用 */
  scrollToBottom = (options: ScrollToBottomOptions = {}) => {
    const element = this.element
    if (!element) {
      return
    }
    if (options.disarmAnchor) {
      // 用户明确要看到最新输出，本轮剩下的内容继续贴底跟着走，不再钉回顶部
      this.anchorArmed = false
    }
    this.lastTop = scrollToBottomInstant(element)
    this.noteProgrammatic(this.lastTop)
    this.setMode('follow')
  }

  /**
   * 流式期间唯一的自动滚动入口：内容变高（ResizeObserver）、Markdown 增量渲染、
   * 键盘或 visualViewport 让容器变高，全都只走这一个口子，由模式决定动不动视口。
   * 手指/滚轮正在操作时直接跳过，绝不在用户滑的瞬间抢着改 scrollTop。
   */
  autoFollow = () => {
    if (!this.element || this.holding || this.mode !== 'follow') {
      return
    }
    const measurement = this.measure?.() ?? null
    if (!measurement) {
      if (this.getDistance() > this.threshold) {
        this.scrollToBottom()
      }
      return
    }
    const decision = computeStreamingAnchor({
      ...measurement,
      mode: this.mode,
      threshold: this.threshold,
    })
    if (decision.scrollTop === null) {
      return
    }
    if (decision.mode === 'anchorTop' && this.anchorArmed) {
      this.anchorArmed = false
      this.setMode('anchorTop')
      this.writeScrollTop(decision.scrollTop)
      return
    }
    this.scrollToBottom()
  }

  /**
   * 主动退出贴底，把视图留在当前位置：切换回答版本等「内容会换高度」的操作用。
   * 内容本身没溢出时无处可滚，保持贴底，避免按钮无意义地出现。
   */
  release = () => {
    const element = this.element
    if (!element || element.scrollHeight - element.clientHeight <= this.threshold) {
      return
    }
    this.anchorArmed = false
    this.setMode('free')
  }

  /**
   * 外部（切换版本时的锚点补偿、断点换滚动层）直接写了 scrollTop，
   * 事后登记为程序滚动，免得紧随的 scroll 事件被当成用户接管。
   */
  noteProgrammaticScroll = () => {
    const element = this.element
    if (!element) {
      return
    }
    this.lastTop = element.scrollTop
    this.noteProgrammatic(this.lastTop)
  }

  /** 订阅贴底状态变化：只在模式真的变了才通知。返回取消订阅函数。 */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** useSyncExternalStore 的快照：恒为布尔，值不变时引用不变 */
  getSnapshot = () => this.mode === 'follow'

  private setMode = (mode: ScrollMode) => {
    if (this.mode === mode) {
      return
    }
    this.mode = mode
    for (const listener of this.listeners) {
      listener()
    }
  }

  /** 写 scrollTop 并认领这次滚动：写完回读，浏览器夹紧后的真实值才是落点 */
  private writeScrollTop = (top: number) => {
    const element = this.element
    if (!element) {
      return
    }
    element.scrollTop = top
    this.lastTop = element.scrollTop
    this.noteProgrammatic(this.lastTop)
  }

  private noteProgrammatic = (top: number) => {
    if (this.programmaticTops.size >= PROGRAMMATIC_INTENT_LIMIT) {
      this.programmaticTops.clear()
    }
    this.programmaticTops.add(Math.round(top))
  }

  /** 认领一次程序滚动：每个 scroll 事件只结算一次，不让旧落点长期免检 */
  private claimProgrammatic = (top: number) => {
    const matched = this.programmaticTops.has(Math.round(top))
    this.programmaticTops.clear()
    return matched
  }

  private unbind = (element: HTMLElement | null) => {
    element?.removeEventListener('scroll', this.handleScroll)
    element?.removeEventListener('touchstart', this.beginHold)
    element?.removeEventListener('touchend', this.endHold)
    element?.removeEventListener('touchcancel', this.endHold)
    element?.removeEventListener('wheel', this.holdWheel)
    this.clearHoldTimer()
  }

  private clearHoldTimer = () => {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer)
      this.holdTimer = null
    }
  }

  private beginHold = () => {
    this.holding = true
  }

  private endHold = () => {
    this.clearHoldTimer()
    this.holding = false
  }

  private holdWheel = () => {
    this.beginHold()
    this.clearHoldTimer()
    this.holdTimer = setTimeout(this.endHold, WHEEL_HOLD_MS)
  }

  /**
   * 区分「程序滚的」和「用户滚的」：
   * - 谁把视图带进底部区域都算贴底（程序跟随、用户滚轮到底都一样），
   *   用户自己滚进来的还要顺手取消本轮钉顶；
   * - 命中程序刚写入的落点，就是自己刚写的那次，不改变跟随意图；
   * - 钉顶期间出现任何一次非程序滚动，说明用户在主动翻看（上滑或下滑都算），彻底放手；
   * - 其余情况只有 scrollTop 明显变小（向上滚）才算用户接管；
   *   向下滚但还没到底、以及内容增高让距底部变远，都维持当前意图。
   */
  private handleScroll = () => {
    const element = this.element
    if (!element) {
      return
    }
    const top = element.scrollTop
    const programmatic = this.claimProgrammatic(top)
    if (getDistanceToBottom(element) <= this.threshold) {
      if (!programmatic) {
        this.anchorArmed = false
      }
      this.lastTop = top
      this.setMode('follow')
      return
    }
    // 1px 容差：高 DPR 下 scrollTop 可能是小数，别让舍入误差和零位移事件冒充用户滑动
    const moved = Math.abs(top - this.lastTop) > EPSILON
    if (!programmatic && moved && (this.mode === 'anchorTop' || top < this.lastTop - EPSILON)) {
      this.setMode('free')
    }
    this.lastTop = top
  }
}

/** 由 MessageList 提供，消息区之外的控件（如「回到最下方」按钮）用它拿到同一个控制器 */
export const ScrollControllerContext = createContext<ScrollController | null>(null)

/** 取当前会话的滚动控制器；不在 MessageList 内时为 null */
export const useScrollController = () => useContext(ScrollControllerContext)

const subscribeNothing = () => () => {}
const snapshotPinned = () => true

/** 订阅贴底状态；拿不到控制器时按贴底处理（按钮不显示） */
export const usePinnedToBottom = (controller: ScrollController | null) =>
  useSyncExternalStore(
    controller ? controller.subscribe : subscribeNothing,
    controller ? controller.getSnapshot : snapshotPinned
  )
