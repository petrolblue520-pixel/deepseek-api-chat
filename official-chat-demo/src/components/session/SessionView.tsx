import clsx from 'clsx'
import { useCallback, useMemo, useRef } from 'react'
import { useDrawerLayout } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { ScrollToBottomButton } from '../messages/ScrollToBottomButton.js'
import { ModelPickerTrigger } from '../modelPicker/ModelPicker.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  // 顶栏（含三条杠）跟着「侧栏形态」走：抽屉形态才有三条杠，宽屏触屏也一样（口径见 app/deviceMode.ts）
  const drawerLayout = useDrawerLayout()
  const title = session.title || t('untitledChat')
  const viewRef = useRef<HTMLDivElement>(null)
  /**
   * 流式回答钉顶时的基线：标题栏就是消息区之上的第一个元素，
   * 两个分支（移动端顶栏 / 桌面端标题栏）都由这里量，不写死像素、也不碰 MobileHeader。
   * 断点切换或转屏后元素会换，读取发生在滚动回调里，天然是新读数。
   */
  const getHeaderElement = useCallback(() => {
    const header = viewRef.current?.firstElementChild
    return header instanceof HTMLElement ? header : null
  }, [])
  /**
   * 输入区这一整块要跨渲染稳定：MessageList 包了 memo，footer 每次是新元素的话，
   * memo 立刻被击穿，省下来的那一整棵消息树白省。
   */
  const footer = useMemo(
    () => (
      <div className={styles.inputContainer}>
        {/* 贴在输入区上沿之外的「回到最下方」按钮，不侵入 ChatInput */}
        <ScrollToBottomButton />
        <ChatInput sessionId={session.id} />
        <div className={styles.caveat}>{t('contentCaveat')}</div>
      </div>
    ),
    [session.id, t]
  )
  return (
    <div className={styles.view} ref={viewRef}>
      {drawerLayout ? (
        <MobileHeader title={title} />
      ) : (
        <div className={styles.header}>
          <div className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}>
            {title}
          </div>
          <ModelPickerTrigger />
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        getHeaderElement={getHeaderElement}
        footer={footer}
      />
    </div>
  )
}