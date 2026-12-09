import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import {
  MESSAGE_WINDOW_MAX,
  MESSAGE_WINDOW_SIZE,
  boundWindowCount,
  growWindowCount,
  hiddenMessageCount,
  tailMessages,
  windowCountForIndex,
} from './messageWindow.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import { showToast } from '../base/toastState.js'
import type { Session } from '../../services/chat/types.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { consumeMessageJump, peekMessageJump } from './messageJump.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import {
  ScrollController,
  ScrollControllerContext,
  isStreamingTail,
  usePinnedToBottom,
  type StreamingAnchorMeasurement,
} from './scrollController.js'
import { UserMessage } from './UserMessage.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

/** 跳转落点的高亮：类名写在 global.css（全局样式不参与 CSS module 哈希） */
const JUMP_HIGHLIGHT_CLASS = 'messageJumpHighlight'
const JUMP_HIGHLIGHT_MS = 1600

/**
 * 消息列表。包 memo + footer 元素稳定（见 SessionView）之后，App 因为别的原因重渲染时
 * 这一整棵树不再跟着重渲染；会话内容真变了（session 身份变了）才重渲染。
 */
export const MessageList = memo(function MessageList({
  session,
  streaming,
  footer,
  getHeaderElement,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
  /** 标题栏元素（移动端为顶栏）：量它的下沿作为钉顶基线，不写死像素 */
  getHeaderElement?: () => HTMLElement | null
}) {
  const isMobile = useIsMobile()
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  // 贴底判定、瞬时滚底、用户接管状态统一收在控制器里
  const controller = useMemo(() => new ScrollController(), [])
  // 渲染窗口：超长会话只挂载末尾一屏（几万条一次挂载会把主线程占住十几秒）。
  // 会话切换时重置窗口，写法与下面的 versions 一致：渲染期同步状态，不额外多跑一帧。
  const [windowCount, setWindowCount] = useState(MESSAGE_WINDOW_SIZE)
  const [windowSessionId, setWindowSessionId] = useState(session.id)
  if (windowSessionId !== session.id) {
    setWindowSessionId(session.id)
    setWindowCount(MESSAGE_WINDOW_SIZE)
  }
  /**
   * 往前翻的窗口只**封顶**，不「收回」。
   *
   * 原来（2026-12-02 第一版）是「贴底就收回 150」，被实测否掉：用户往上翻过再滚回最底部时，
   * 脚下的行会被抽走，往上再滚发现内容凭空消失 —— 比卡顿严重；而且点「显示更早」时本来就贴着底，
   * 翻页的锚点补偿写完 scrollTop 又正好落在底部区域，于是「点了 → 扩窗 → 立刻被自己收回」，
   * 探针宽窗幕里表现为连点 12 次行数死在 150。
   *
   * 现在的语义：用户显式往前翻 = 尊重，最多累积到 MESSAGE_WINDOW_MAX（3 屏）；
   * 只有超过上限的那部分才削掉最上面的，上限以内一行都不动。
   * 于是最坏挂载行数变成有界常量 450（cpu4 下挂 400 行的尾部实测帧 p95 44.6 ms、最差帧 616 ms），
   * 而不是无上限。
   *
   * 削的时机仍然只有「贴底跟随 + 没在输出」，而且锚点还没消费完（同一轮刚点过「显示更早」）
   * 时绝对不削；削完在下面的 useLayoutEffect 里按新高度重新钉一次底，
   * 末尾一屏逐条不变 + 贴底时最大滚动位置同步减少 ⇒ 视口里那几条一像素都不动。
   */
  const pinned = usePinnedToBottom(controller)
  const shrinkRepinRef = useRef(false)
  // 往前翻一屏时记住的「距底部多远」；声明在这里是因为下面的封顶判定也要读它
  const loadAnchorRef = useRef<number | null>(null)
  if (!streaming && pinned && loadAnchorRef.current === null) {
    const bounded = boundWindowCount(windowCount, MESSAGE_WINDOW_MAX)
    if (bounded !== windowCount) {
      shrinkRepinRef.current = true
      setWindowCount(bounded)
    }
  }
  const allMessages = getVisibleMessages(session)
  const hiddenCount = hiddenMessageCount(allMessages.length, windowCount)
  const messages = tailMessages(allMessages, windowCount)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  /**
   * 渲染更新后的跟随请求（Markdown 增量渲染完、Prism 异步高亮完、公式字体加载完都调它）。
   *
   * 这里什么都不量、什么都不写：真正会让视口动的只有「内容高度变了」，
   * 而这件事由观测 content 的 ResizeObserver 在绘制前那一步拿到新高度后按当前跟随模式裁决
   *（见下面的 observer）。原来这条路径是在 layoutEffect 里同步量几何的，
   * 也就是在 React 提交路径上读 rect，同一帧里 Markdown 与 ResizeObserver 各量一遍，
   * 强制同步布局翻着倍付（实测等回答期间 getBoundingClientRect 自耗第一名）。
   */
  const scrollToBottom = useCallback(() => {
    // 交给 ResizeObserver：它一帧最多来一次，读到的必然是这一帧的最终高度
  }, [])

  // 流式状态交给控制器，对齐策略统一从控制器读。
  const streamingTail = streaming && isStreamingTail(messages)
  const streamingTailRef = useRef(streamingTail)
  streamingTailRef.current = streamingTail
  useLayoutEffect(() => {
    controller.setStreaming(streamingTail)
  }, [controller, streamingTail])

  /**
   * 不随流式内容增长的静态读数：滚动容器上沿、标题栏下沿（钉顶基线）、可视高度。
   * 缓存它们就是为了别每帧强制同步布局 —— 实测等回答期间自耗时第一名就是
   * getBoundingClientRect（CPU×4 宽窗那一幕 117-207 ms）。
   * 只在几何时序真的变化时重取：容器尺寸变化（ResizeObserver / resize）、
   * 标题栏元素换了（getHeaderElement 变化）、移动端断点切换换了滚动层、切会话。
   */
  const geometryRef = useRef({ containerTop: 0, anchorOffset: 0, clientHeight: 0, ready: false })
  const refreshGeometry = useCallback(() => {
    const element = scrollRef.current
    if (!element) {
      geometryRef.current.ready = false
      return
    }
    const containerTop = element.getBoundingClientRect().top
    const header = getHeaderElement?.()
    const headerBottom = header ? header.getBoundingClientRect().bottom : containerTop
    geometryRef.current = {
      containerTop,
      anchorOffset: Math.max(0, headerBottom - containerTop),
      clientHeight: element.clientHeight,
      ready: true,
    }
  }, [getHeaderElement])
  // 换滚动层（移动端断点切换）或换会话：缓存的读数一律作废，下一次量之前重新取
  useEffect(() => {
    geometryRef.current.ready = false
  }, [isMobile, session.id, refreshGeometry])

  /**
   * 供控制器算对齐用的几何读数。流式中的那条回答就是列表最后一项，
   * 所以取 .column 的最后一个元素子节点，不必给消息根节点加 data 属性。
   * 非流式时返回 null，控制器退回纯贴底跟随。
   *
   * 每帧只现读「这条回答自己的位置与高度」一个量（它在长，必须现读），
   * 容器上沿与标题栏基线走上面的缓存。唯一调用方是观测 content 的 ResizeObserver（见下面），
   */
  const measure = useCallback((): StreamingAnchorMeasurement | null => {
    const element = scrollRef.current
    const content = contentRef.current
    if (!streamingTailRef.current || !element || !content) {
      return null
    }
    const item = content.lastElementChild
    if (!(item instanceof HTMLElement)) {
      return null
    }
    if (!geometryRef.current.ready) {
      refreshGeometry()
    }
    const geometry = geometryRef.current
    const itemRect = item.getBoundingClientRect()
    const scrollTop = element.scrollTop
    return {
      scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: geometry.clientHeight || element.clientHeight,
      itemTop: itemRect.top - geometry.containerTop + scrollTop,
      itemHeight: itemRect.height,
      // 标题栏在滚动容器之上时下沿为负，按 0 处理即贴容器上沿
      anchorOffset: geometry.anchorOffset,
    }
  }, [refreshGeometry])

  useLayoutEffect(() => {
    controller.setGeometrySource(measure)
    return () => controller.setGeometrySource(null)
  }, [controller, measure])

  // 卸载时解绑滚动容器和监听。
  useEffect(() => () => controller.detach(), [controller])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态（钉顶/接管期间不动视口）。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    // 观测到的尺寸变化顺带刷一次静态读数：容器变高（键盘弹起、输入框长高、断点切换）
    // 才会让缓存的 clientHeight / 标题栏基线失效，内容单纯变高不用刷。
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === scroll) {
          refreshGeometry()
          break
        }
      }
      controller.autoFollow()
    })
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, controller, refreshGeometry])

  // 兜底：容器尺寸没变但整个页面被挪动的情形（少见），窗口尺寸变化时一律刷一次
  useEffect(() => {
    refreshGeometry()
    window.addEventListener('resize', refreshGeometry)
    return () => window.removeEventListener('resize', refreshGeometry)
  }, [refreshGeometry])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
        // 这次补偿是程序写的，登记掉，别让紧随的 scroll 事件当成用户接管
        controller.noteProgrammaticScroll()
      }
      restoreScrollRef.current = null
      return
    }
    controller.scrollToBottom()
  }, [session.id, lastMessageId, controller])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      controller.release()
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [controller, session.id, streaming]
  )

  /**
   * 往前翻一屏：新追加的内容都长在当前内容上方，所以先记住「距底部多远」，
   * 渲染后按新的 scrollHeight 写回同一个距离，视口里的内容就不动
   *（否则一按就被顶到新内容的上沿，等于每次翻页都跳一下）。
   */
  const loadEarlier = useCallback(() => {
    const scroll = scrollRef.current
    loadAnchorRef.current = scroll ? scroll.scrollHeight - scroll.scrollTop : null
    controller.release()
    setWindowCount((count) => growWindowCount(count, allMessages.length))
  }, [controller, allMessages.length])

  useLayoutEffect(() => {
    const anchor = loadAnchorRef.current
    const scroll = scrollRef.current
    if (shrinkRepinRef.current) {
      shrinkRepinRef.current = false
      // 窗口刚削掉顶上那一截：按新的 scrollHeight 重新钉一次底，
      // 视口里那几条就留在原来的屏幕位置（不指望浏览器自己去夹 scrollTop）。
      // 与「往前翻一屏」的锚点补偿互斥：真去翻历史时以锚点为准。
      if (anchor === null && scroll) {
        controller.scrollToBottom()
      }
    }
    if (anchor === null || !scroll) {
      return
    }
    loadAnchorRef.current = null
    scroll.scrollTop = scroll.scrollHeight - anchor
    // 这次补偿是程序写的，登记掉，别让紧随的 scroll 事件当成用户接管
    controller.noteProgrammaticScroll()
  }, [windowCount, controller])

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    // 先取走旧滚动层的位置，attach 会把记录换成新容器的读数
    const keepTop = controller.getLastTop()
    controller.attach(el)
    if (el) {
      if (controller.isPinned()) {
        controller.scrollToBottom()
      } else {
        el.scrollTop = keepTop
        controller.noteProgrammaticScroll()
      }
    }
  }, [isMobile, controller])

  /**
   * 从搜索结果跳过来的定位：目标会话此刻一定已经渲染（会话没加载完时本组件还没挂载），
   * 所以直接找带 `data-message-id` 的节点。
   * 命中的消息若不在当前分支上，先切到那条分支，下一次渲染再定位。
   *
   * 必须排在「绑定滚动容器」那个 effect **之后**：绑定时会按贴底跟随把视口滚到底部，
   * 先跑跳转会被它顶掉（表现为停在最新一条，而不是命中的那条）。
   */
  useLayoutEffect(() => {
    const target = peekMessageJump(session.id)
    if (!target) {
      return
    }
    // 命中的消息被窗口挡在外面：先扩窗把它纳入渲染，下一轮再定位
    //（不先扩窗的话，DOM 里找不到它，就会被当成「这条消息不存在」弹错误提示）
    const targetIndex = allMessages.findIndex((message) => message.id === target.messageId)
    if (targetIndex >= 0 && targetIndex < hiddenCount) {
      setWindowCount(windowCountForIndex(allMessages.length, targetIndex))
      return
    }
    const element = scrollRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(target.messageId)}"]`
    )
    if (!element) {
      if (
        target.attempts === 0 &&
        session.messages.some((message) => message.id === target.messageId)
      ) {
        target.attempts += 1
        selectMessageVersion(session.id, target.messageId)
        return
      }
      consumeMessageJump()
      showToast({ key: 'sessionSearchMessageMissing', type: 'error' })
      return
    }
    consumeMessageJump()
    // 让控制器退出贴底跟随，否则下一次内容变化又会把视图拉回底部
    controller.release()
    element.scrollIntoView({ block: 'center' })
    controller.noteProgrammaticScroll()
    element.classList.add(JUMP_HIGHLIGHT_CLASS)
    window.setTimeout(() => element.classList.remove(JUMP_HIGHLIGHT_CLASS), JUMP_HIGHLIGHT_MS)
  }, [session, controller, allMessages, hiddenCount])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollControllerContext.Provider value={controller}>
      <ScrollToBottomContext.Provider value={scrollToBottom}>
        <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
          <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
            <div ref={contentRef} className={styles.column}>
              {hiddenCount > 0 ? (
                <div className={styles.loadEarlierRow}>
                  <button
                    type="button"
                    className={styles.loadEarlier}
                    onClick={loadEarlier}
                    data-load-earlier="true"
                  >
                    {t('loadEarlierMessages')}
                  </button>
                  <span className={styles.loadEarlierHint}>
                    {t('loadEarlierHint', { count: hiddenCount })}
                  </span>
                </div>
              ) : null}
              {messages.map((message, index) =>
                message.role === 'user' ? (
                  <UserMessage
                    key={message.id}
                    sessionId={session.id}
                    message={message}
                    retryUploadId={uploadRetryId}
                    isFirst={index === 0 && hiddenCount === 0}
                    isLast={index === lastIndex || index === lastIndex - 1}
                    busy={streaming}
                    versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                    onSelectVersion={selectVersion}
                  />
                ) : (
                  <AssistantMessage
                    key={message.id}
                    sessionId={session.id}
                    message={message}
                    isLast={index === lastIndex}
                    streaming={streaming && index === lastIndex}
                    busy={streaming}
                    versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                    onSelectVersion={selectVersion}
                  />
                )
              )}
            </div>
          </div>
          {footer}
        </div>
      </ScrollToBottomContext.Provider>
    </ScrollControllerContext.Provider>
  )
})
