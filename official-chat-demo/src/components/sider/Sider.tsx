import clsx from 'clsx'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, refreshCostStats, removeSession, useChatStore } from '../../services/chat/store.js'
import { sumSessionCosts } from '../../services/costStats.js'
import { formatCostTotal } from '../../services/pricing.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { ConversationSearch } from './ConversationSearch.js'
import {
  closeConversationSearch,
  openConversationSearch,
  resetConversationSearch,
  useConversationSearch,
} from './conversationSearchState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import { useSwipeDrawer } from './useSwipeDrawer.js'
import styles from './Sider.module.css'

/**
 * 展开的侧边栏：名称与收起按钮、开启新对话、按时间分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉。
 *
 * 必须 memo：流式输出时每帧都会产生新的 session 对象，App 跟着重渲染；
 * 本组件的 props 一个都没变，包了 memo 就整棵侧栏子树不参与这一帧的 diff
 *（没包的时候，会话数 × 每行约 15 个节点要在每一帧重算一遍）。
 */
export const Sider = memo(function Sider({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const sessionCosts = useChatStore((state) => state.sessionCosts)
  const costReady = useChatStore((state) => state.costReady)
  const searchOpen = useConversationSearch((state) => state.open)
  // 累计费用由每个会话的小计相加得到（小计按 token 用量重算，不是把显示的 ￥0.00 加起来）
  const totalCost = useMemo(
    () => sumSessionCosts(sessions.map((session) => sessionCosts[session.id])),
    [sessions, sessionCosts]
  )
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  /** 稳定的删除入口：写成 onDelete={() => setDeleting(session)} 会给每条会话每帧造一个新函数，
   *  正好击穿 SessionItem 的 memo，所以判定参数由 SessionItem 自己回传 */
  const requestDelete = useCallback((session: SessionSummary) => {
    setDeleting(session)
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  // 侧边栏可见时才统计一次；移动端抽屉常驻挂载，本机数据没变过不会重复读库
  useEffect(() => {
    void refreshCostStats()
  }, [])

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.top}>
        <div className={styles.appName}>{t('appName')}</div>
        <IconButton
          size="m"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('collapseSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        />
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <button
        type="button"
        className={clsx(styles.newChat, styles.searchEntry, searchOpen && styles.searchEntryActive)}
        aria-expanded={searchOpen}
        onClick={() => (searchOpen ? closeConversationSearch() : openConversationSearch())}
      >
        <span className={styles.newChatIcon}>
          <IconSearchOutline16 />
        </span>
        {t('sessionSearchButton')}
      </button>
      <div className={styles.listWrap}>
        {searchOpen ? (
          <ConversationSearch />
        ) : (
          <div className={styles.list}>
            {groups.map((group) => (
              <div key={group.key} className={styles.section}>
                <div className={styles.sectionHeader}>{group.label}</div>
                {group.sessions.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    active={session.id === activeId}
                    onDelete={requestDelete}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      {costReady && totalCost.rounds > 0 ? (
        <button
          type="button"
          className={styles.costRow}
          title={t('replyCostHint')}
          onClick={() => openSettings('cost')}
        >
          {t('siderTotalCost', { cost: formatCostTotal(totalCost.totalCost) })}
        </button>
      ) : null}
      <div className={styles.bottom}>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                      // 结果里可能还有这个会话的命中，收起重搜一遍
                      resetConversationSearch()
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
    </div>
  )
})

/**
 * 移动端抽屉：常驻挂载（收起时藏在左侧不可见），这样右滑才能边拖边显出。
 * 手势见 useSwipeDrawer：左边缘右滑拉出、抽屉或遮罩上左滑收回，拖动跟手、松手补间；点空白区域也可关闭。
 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  const { drawerRef, maskRef } = useSwipeDrawer()
  return (
    <>
      <div
        ref={maskRef}
        data-open={open}
        className={styles.drawerMask}
        onClick={closeMobileSider}
      />
      <div ref={drawerRef} data-open={open} className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
