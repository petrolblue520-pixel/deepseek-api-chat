import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import {
  MESSAGE_WINDOW_SIZE,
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

export const MessageList = ({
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
}) => {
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
  // 渲染更新后的跟随请求：一律交给控制器按当前模式裁决
  const scrollToBottom = useCallback(() => controller.autoFollow(), [controller])

  // 流式状态交给控制器，对齐策略统一从控制器读。
  const streamingTail = streaming && isStreamingTail(messages)
  const streamingTailRef = useRef(streamingTail)
  streamingTailRef.current = streamingTail
  useLayoutEffect(() => {
    controller.setStreaming(streamingTail)
  }, [controller, streamingTail])

  /**
   * 供控制器算对齐用的几何读数。流式中的那条回答就是列表最后一项，
   * 所以取 .column 的最后一个元素子节点，不必给消息根节点加 data 属性。
   * 非流式时返回 null，控制器退回纯贴底跟随。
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
    const containerRect = element.getBoundingClientRect()
    const itemRect = item.getBoundingClientRect()
    const header = getHeaderElement?.()
    const headerBottom = header ? header.getBoundingClientRect().bottom : containerRect.top
    return {
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      itemTop: itemRect.top - containerRect.top + element.scrollTop,
      itemHeight: itemRect.height,
      // 标题栏在滚动容器之上时下沿为负，按 0 处理即贴容器上沿
      anchorOffset: Math.max(0, headerBottom - containerRect.top),
    }
  }, [getHeaderElement])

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
    const observer = new ResizeObserver(() => controller.autoFollow())
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, controller])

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
  const loadAnchorRef = useRef<number | null>(null)
  const loadEarlier = useCallback(() => {
    const scroll = scrollRef.current
    loadAnchorRef.current = scroll ? scroll.scrollHeight - scroll.scrollTop : null
    controller.release()
    setWindowCount((count) => growWindowCount(count, allMessages.length))
  }, [controller, allMessages.length])

  useLayoutEffect(() => {
    const anchor = loadAnchorRef.current
    const scroll = scrollRef.current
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
}
