import clsx from 'clsx'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useIsMobile } from '../../app/viewport.js'
import {
  IconCloseOutline16,
  IconCostOutline16,
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLinkOutline14,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
  type HistoryImportProgress,
} from '../../services/chat/backup.js'
import { refreshCostStats, useChatStore } from '../../services/chat/store.js'
import { formatTokenCount, sumSessionCosts } from '../../services/costStats.js'
import { formatCostTotal } from '../../services/pricing.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setLocale,
  setLocation,
  setThemePreference,
  setVisualReplies,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { Capability, ProviderSettings } from './ProviderSettings.js'
import { VisualExamples } from '../markdown/VisualExamples.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、位置）与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层，从下往上滑出、关闭向下滑回
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const isMobile = useIsMobile()
  const phase = useSheetPhase(open, isMobile)
  // 关闭后彻底卸载：不残留遮罩、不挡点击、不可聚焦
  if (phase === 'closed' && !open) {
    return null
  }
  return <SettingsContent mobile={isMobile} phase={phase} />
}

/** 弹层阶段：closed 不渲染，open 到位，closing 下滑中 */
type SheetPhase = 'closed' | 'open' | 'closing'

/** 下滑动画时长（ms），与 CSS 里 transform 的时长保持一致 */
const SHEET_MS = 260

/**
 * 移动端：先挂到屏幕外再进到位；关闭时播完下滑再卸载。
 * 关闭途中重新打开，直接反向播回去（CSS 过渡天然可从当前位移打断），不重新挂载、不抖。
 */
const useSheetPhase = (open: boolean, mobile: boolean) => {
  const phaseRef = useRef<SheetPhase>(open ? 'open' : 'closed')
  const [phase, setPhaseState] = useState<SheetPhase>(phaseRef.current)
  const setPhase = useCallback((next: SheetPhase) => {
    if (phaseRef.current === next) {
      return
    }
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  useEffect(() => {
    if (!mobile) {
      // 桌面端居中弹窗没有滑入滑出，直接跟随开关
      setPhase(open ? 'open' : 'closed')
      return
    }
    if (open) {
      if (phaseRef.current !== 'closed') {
        setPhase('open')
        return
      }
      // 等首帧把 translateY(100%) 画出来，下一帧再进到位，过渡才有起点
      let second = 0
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setPhase('open'))
      })
      return () => {
        cancelAnimationFrame(first)
        cancelAnimationFrame(second)
      }
    }
    if (phaseRef.current === 'closed') {
      return
    }
    setPhase('closing')
    const timer = window.setTimeout(() => setPhase('closed'), SHEET_MS + 40)
    return () => window.clearTimeout(timer)
  }, [open, mobile, setPhase])

  return phase
}

/** 设置弹窗的分组：通用设置 / 费用统计 / 服务商与模型 / 数据管理 */
export const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'cost', label: 'costStatsSectionLabel', icon: <IconCostOutline16 /> },
  { value: 'provider', label: 'providerSectionLabel', icon: <IconLinkOutline14 /> },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = ({ mobile, phase }: { mobile: boolean; phase: SheetPhase }) => {
  const t = useTranslate()
  const titleId = useId()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef({ from: 0, y: 0, at: 0, speed: 0, offset: 0, active: false })
  const shown = phase === 'open'

  const requestClose = () => {
    if (!historyDelete.busy) {
      closeSettings()
    }
  }

  // 打开时把焦点收进面板，卸载后还给触发它的元素
  useEffect(() => {
    if (!mobile) {
      return
    }
    const opener = document.activeElement as HTMLElement | null
    panelRef.current?.focus({ preventScroll: true })
    return () => {
      opener?.focus({ preventScroll: true })
    }
  }, [mobile])

  // 下滑期间整层不可点击、不可聚焦；重新打开时清掉拖拽留下的行内位移，让过渡反向播回
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) {
      return
    }
    panel.toggleAttribute('inert', phase === 'closing')
    if (phase === 'open') {
      panel.style.transform = ''
    }
  }, [phase])

  /** 顶部把手下拉关闭：只在把手区域响应，位移或速度够了才关 */
  const onGripDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    if (!panel || phase !== 'open') {
      return
    }
    panel.style.transition = 'none'
    dragRef.current = {
      from: event.clientY,
      y: event.clientY,
      at: event.timeStamp,
      speed: 0,
      offset: 0,
      active: true,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onGripMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    const drag = dragRef.current
    if (!panel || !drag.active) {
      return
    }
    const duration = Math.max(1, event.timeStamp - drag.at)
    drag.speed = (event.clientY - drag.y) / duration
    drag.y = event.clientY
    drag.at = event.timeStamp
    drag.offset = Math.max(0, event.clientY - drag.from)
    panel.style.transform = drag.offset ? `translateY(${drag.offset}px)` : ''
  }

  /** 先一帧恢复 transition，下一帧再改位移，避免从把手位置直接跳到底部 */
  const onGripEnd = (shouldClose: boolean) => {
    const panel = panelRef.current
    const drag = dragRef.current
    if (!panel || !drag.active) {
      return
    }
    drag.active = false
    panel.style.transition = ''
    requestAnimationFrame(() => {
      if (shouldClose) {
        panel.style.transform = 'translateY(100%)'
        requestClose()
      } else {
        panel.style.transform = ''
      }
    })
  }

  const panels = (
    <>
      <div role="tablist" className={styles.navigation}>
        {sections.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={section === item.value}
            className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
            onClick={() => setSection(item.value)}
          >
            {item.icon}
            {t(item.label)}
          </button>
        ))}
      </div>
      <div role="tabpanel" className={styles.content}>
        {section === 'general' ? (
          <>
            <ThemeSetting />
            <VisualSetting />
            <LocaleSetting />
            <LocationSetting />
          </>
        ) : section === 'cost' ? (
          <CostStatsSection />
        ) : section === 'provider' ? (
          <ProviderSettings />
        ) : (
          <>
            <ImportHistory historyImport={historyImport} disabled={historyBusy} />
            <ExportHistory disabled={historyBusy} />
            <SettingCell
              label={t('deleteAllSessions')}
              status={null}
              action={
                <Button
                  variant="dangerOutlined"
                  size="m"
                  className={styles.cellButton}
                  disabled={historyBusy}
                  onClick={historyDelete.open}
                >
                  {t('delete')}
                </Button>
              }
            />
          </>
        )}
      </div>
    </>
  )

  const confirms = (
    <>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )

  if (!mobile) {
    return (
      <>
        <Modal
          title={t('settings')}
          closable
          className={styles.dialog}
          mainClassName={styles.dialogMain}
          onClose={requestClose}
        >
          {panels}
        </Modal>
        {confirms}
      </>
    )
  }

  return (
    <>
      {createPortal(
        <div
          className={clsx(styles.sheet, shown && styles.sheetShown, phase === 'closing' && styles.sheetClosing)}
        >
          <div className={styles.sheetOverlay} onMouseDown={requestClose} />
          <div
            ref={panelRef}
            className={styles.sheetPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={(event) => event.key === 'Escape' && requestClose()}
          >
            <div
              className={styles.sheetGrip}
              onPointerDown={onGripDown}
              onPointerMove={onGripMove}
              onPointerUp={() =>
                onGripEnd(dragRef.current.offset > 120 || dragRef.current.speed > 0.6)
              }
              onPointerCancel={() => onGripEnd(false)}
            >
              <span className={styles.sheetGripBar} />
            </div>
            <div className={styles.sheetHeader}>
              <div id={titleId} className={styles.sheetTitle}>
                {t('settings')}
              </div>
              <IconButton
                className={styles.sheetClose}
                tone="primary"
                icon={<IconCloseOutline16 />}
                aria-label={t('close')}
                onClick={requestClose}
              />
            </div>
            <div className={clsx(styles.dialogMain, styles.sheetMain)}>{panels}</div>
          </div>
        </div>,
        document.body
      )}
      {confirms}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

/**
 * 费用统计：全部会话的累计费用与明细。
 * 金额由每条消息的原始 token 用量重算（未取整相加），不是把界面上显示的 ￥0.00 加起来；
 * 只有打开这一节（以及侧边栏、导入 / 删除全部历史）才读一次库，不在渲染路径里全库重算。
 */
const CostStatsSection = () => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const sessionCosts = useChatStore((state) => state.sessionCosts)
  const costReady = useChatStore((state) => state.costReady)
  useEffect(() => {
    void refreshCostStats()
  }, [])
  const total = useMemo(
    () => sumSessionCosts(sessions.map((session) => sessionCosts[session.id])),
    [sessions, sessionCosts]
  )

  if (!costReady) {
    return <div className={styles.costEmpty}>{t('costStatsLoading')}</div>
  }
  if (total.rounds === 0) {
    // 一轮官方调用都没有（比如只用学校集群）：整块留空，别显示一堆 0 让人以为算错了
    return <div className={styles.costEmpty}>{t('costStatsEmpty')}</div>
  }

  const rows: { label: string; value: string }[] = [
    { label: t('costStatsSessions'), value: formatTokenCount(total.sessions) },
    { label: t('costStatsRounds'), value: formatTokenCount(total.rounds) },
    { label: t('costStatsInputTokens'), value: formatTokenCount(total.inputTokens) },
    { label: t('costStatsOutputTokens'), value: formatTokenCount(total.outputTokens) },
    { label: t('costStatsTotalCost'), value: formatCostTotal(total.totalCost) },
  ]
  return (
    <>
      <div className={styles.costTotal}>
        <div className={styles.costTotalLabel}>{t('costStatsTotal')}</div>
        <div className={styles.costTotalValue}>{formatCostTotal(total.totalCost)}</div>
      </div>
      <div className={styles.costStats}>
        {rows.map((row) => (
          <div key={row.label} className={styles.costStat}>
            <span className={styles.costStatLabel}>{row.label}</span>
            <span className={styles.costStatValue}>{row.value}</span>
          </div>
        ))}
      </div>
      <div className={styles.costHint}>{t('costStatsHint')}</div>
    </>
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

const VisualSetting = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.visualReplies)
  return (
    <>
      <Capability
        label={t('visualReplies')}
        checked={enabled}
        onChange={setVisualReplies}
        hint={t('visualHint')}
      />
      {enabled && <VisualExamples />}
    </>
  )
}

/** 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
  progress,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
  /** 导入等长任务的进度条，跟在说明文字下面 */
  progress?: ReactNode
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
        {progress}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<HistoryImportProgress | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setBusy(true)
    setStatus(null)
    setProgress({ percent: 0, phase: 'prepare' })
    try {
      const count = await importHistory(file, (next) => setProgress(next))
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch (error) {
      setStatus(errorStatus('historyImportError', error))
    } finally {
      importing.current = false
      setBusy(false)
      setProgress(null)
    }
  }

  return { file, busy, status, progress, select: setFile, cancel: () => setFile(null), confirm }
}

/**
 * 导入进度条：解压阶段按「已解压字节 / 总字节」推进；
 * 替换本地数据阶段没有百分比可算，切成不确定态滑动，别停在 100% 让人以为卡死。
 */
const ImportProgress = ({ progress }: { progress: HistoryImportProgress }) => {
  const t = useTranslate()
  const extracting = progress.phase === 'extract' && progress.percent > 0
  const label = {
    prepare: 'historyImportPreparing',
    extract: 'historyImporting',
    commit: 'historyImportCommitting',
  } as const
  return (
    <div className={styles.importProgress}>
      <div
        className={clsx(styles.importProgressTrack, !extracting && styles.importProgressBusy)}
        role="progressbar"
        aria-label={t('historyImporting')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={extracting ? progress.percent : undefined}
      >
        <div
          className={styles.importProgressFill}
          style={{ '--import-progress': `${progress.percent}%` } as CSSProperties}
        />
      </div>
      <div className={styles.importProgressText}>
        {extracting
          ? t('historyImportProgress', { percent: progress.percent })
          : t(label[progress.phase])}
      </div>
    </div>
  )
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <SettingCell
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      progress={
        historyImport.progress ? <ImportProgress progress={historyImport.progress} /> : null
      }
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** Android 壳里没有可用的 blob 下载：有原生保存桥时读成 base64 交给它 */
const saveBlobInShell = async (name: string, blob: Blob): Promise<boolean> => {
  const bridge = window.AndroidHost
  if (!bridge?.saveFile) {
    return false
  }
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })
  bridge.saveFile(name, blob.type || 'application/octet-stream', base64)
  return true
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      // APK 里没有浏览器下载，交给原生保存框
      if (await saveBlobInShell(name, blob)) {
        return
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
