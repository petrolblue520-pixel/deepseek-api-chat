import { useEffect, useState } from 'react'
import { Intro, needsIntro } from './Intro.js'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useDrawerLayout, useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { ensureApiKey } from '../components/settings/settingsDialogState.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { Toast } from '../components/base/Toast.js'
import { ViewerOverlay } from '../components/viewer/ViewerOverlay.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

export const App = () => {
  const [intro, setIntro] = useState(needsIntro)
  const t = useTranslate()
  /**
   * 两个读数各管一摊（第 23 节的口径，别混）：
   * - `isMobile`：**只看宽度**的布局口径（紧凑布局、整页禁滚、键盘视口）；
   * - `drawerLayout`：侧栏走「抽屉 + 三条杠」还是「常驻侧栏」= 窄窗口 **或** 触屏设备。
   *   触屏那一路不看宽度，所以手机横屏 / 平板仍拿得到抽屉与侧滑手势，
   *   而鼠标哪怕把窗口拖到 320px 也还是抽屉形态 + 三条杠（只是滑不动，见 useSwipeDrawer）。
   */
  const isMobile = useIsMobile()
  const drawerLayout = useDrawerLayout()
  const locale = useSettings((state) => state.locale)
  // 抽屉形态下没有「收起侧栏」这条状态：历史对话由抽屉自己管
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !drawerLayout
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 选中会话、切换侧栏形态后收起抽屉
  useEffect(closeMobileSider, [activeId, drawerLayout])

  useEffect(() => {
    void initChat()
  }, [])

  useEffect(() => {
    if (!intro) {
      ensureApiKey()
    }
  }, [intro])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {drawerLayout ? <MobileSider /> : siderCollapsed ? null : <Sider />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {drawerLayout ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <SearchPanel />
      </div>
      {intro && <Intro onDone={setIntro} />}
      <SettingsDialog />
      <Toast />
      {/* 内置查看器：图片 / PDF / 文本 / 降级面板，全应用一个挂载点 */}
      <ViewerOverlay />
    </>
  )
}
