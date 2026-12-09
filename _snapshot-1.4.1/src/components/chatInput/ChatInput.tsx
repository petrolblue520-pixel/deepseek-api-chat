import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import {
  getActiveProvider,
  resolveCapabilityProvider,
  updateProvider,
  useProviders,
} from '../../services/providers.js'
import { useIsMobile, useIsTouchInput } from '../../app/viewport.js'
import { canSubmitComposer, shouldSendOnComposerKey } from './composerKeys.js'
import { draftDocumentBlock, draftImageBlock, sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { IconButton } from '../base/IconButton.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { useExtracts } from '../../services/extract/attachmentExtract.js'
import { DraftAttachments } from './DraftAttachments.js'
import { AttachPanel } from './attachPanel/AttachPanel.js'
import { IconPanelClose16, IconPanelPlus16 } from './attachPanel/panelIcons.js'
import { prepareImageSelection } from './attachPanel/imageSelection.js'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 拍照与相册入口的过滤条件：只要图片，交给系统相机 / 相册处理具体格式 */
const IMAGE_ACCEPT = 'image/*'

/**
 * 输入框：自适应高度的文本框 + 附件 + 深度思考与智能搜索开关 + 发送 / 停止。
 * 移动端右下角是加号，点开拓展面板（第一层是这行输入行，第二层是拍照 / 相册 / 文件）；
 * 桌面保持原来的「上传文件」按钮，直接开文件选择。
 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时重置 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  // 本机抽取状态参与「能不能发」：OpenAI 兼容协议下，抽出正文后带文档的消息才可发
  // （判定在 prepareDraftMessage 里，这里只是让抽完的那一刻重新算一次）
  const extractRecords = useExtracts((state) => state.records)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  // 深度思考与联网搜索跟随当前服务商；联网搜索可以交给补位服务商（通常是 DeepSeek 官方）
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const provider = providers.find((item) => item.id === activeId)
  const thinking = provider?.thinking ?? false
  const search = provider?.search ?? false
  // 自己或补位服务商能搜索，才允许打开搜索开关
  const searchAvailable = provider
    ? resolveCapabilityProvider(provider, 'search', providers) !== undefined
    : false
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  // 输入习惯看设备（触屏 → 回车只换行、点击手动聚焦），布局看宽度：两者不能混用，
  // 否则桌面窗口一不最大化（< 768px）就被当成手机（见 viewport.ts 的注释）
  const touchInput = useIsTouchInput()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const albumInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)
  // 拓展面板只在移动端启用：第一层是下面这行输入行，第二层是拍照 / 相册 / 文件三个方块
  const [expanded, setExpanded] = useState(false)
  /**
   * 发送被图片能力判定拦住时的常驻提示（toast 3 秒就没了，用户来不及照着去设置里改）。
   * 草稿被动过就清掉：他可能刚去开了「图片输入」，也可能换了附件，旧提示不该一直挂着。
   */
  const [imageBlockNotice, setImageBlockNotice] = useState<TranslationMessage | null>(null)

  useEffect(() => {
    setImageBlockNotice(null)
  }, [text, attachments, extractRecords])

  // 转成桌面布局时不保留展开态，回到窄屏不会突然弹出面板
  useEffect(() => {
    if (!isMobile) {
      setExpanded(false)
    }
  }, [isMobile])

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t])

  /** 添加结果（可能是补名之后才拿到的失败原因）统一弹 toast */
  const reportAddError = (error: TranslationMessage | null) => {
    if (error) {
      showToast(error)
    }
  }

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return
    }
    // 补名要读文件头，因此是异步的；失败原因照旧用 toast 说明
    void addDraftFiles(sessionId, files, getActiveProvider()).then(reportAddError)
  }
  /**
   * 拍照与相册入口：content:// 回来的图片常没有扩展名，先按 MIME 补齐，
   * 再按「最多 20 张图片」校验；其余校验和上传流程与文件入口完全一致。
   */
  const acceptImages = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return
    }
    const currentImages = attachments.filter((item) => item.isImage).length
    const { files: images, error } = prepareImageSelection(files, currentImages)
    if (error) {
      showToast(error)
      return
    }
    void addDraftFiles(sessionId, images, getActiveProvider()).then(reportAddError)
  }

  /** 加号 ↔ 叉号：展开前先把键盘收掉，面板和键盘不同时占位 */
  const togglePanel = () => {
    const next = !expanded
    if (next) {
      textareaRef.current?.blur()
    }
    setExpanded(next)
  }

  /** 三个方块：拍照、相册走图片入口，文件走原来的流程；面板原地不动 */
  const openCamera = () => {
    if (ensureApiKey()) {
      cameraInputRef.current?.click()
    }
  }
  const openAlbum = () => {
    if (ensureApiKey()) {
      albumInputRef.current?.click()
    }
  }
  const openFiles = () => {
    if (ensureApiKey()) {
      fileInputRef.current?.click()
    }
  }

  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, getActiveProvider())
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送
  const canSend = canSubmitComposer({ importingHistory, streaming, draftReady })

  const send = () => {
    if (
      useChatStore.getState().importingHistory ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    // 图片能力不足（当前这家没开「图片输入」，也没开「让 DeepSeek 官方代看一眼」）：
    // **就在这里停住** —— 不发消息、不清草稿，文字与已选附件原样留着；
    // 提示走应用现有通道（toast）+ 输入框上方的常驻提示，两处文案来自同一条判定。
    // 两道闸同一条通道：图片能力不足、或本机读不出正文的文档没开代读，都停在这里
    const blocked = draftImageBlock(sessionId) ?? draftDocumentBlock(sessionId)
    setImageBlockNotice(blocked)
    if (blocked) {
      showToast({ ...blocked, type: 'error' })
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    // 拓展面板只存在于移动布局，发完一律收回；软键盘只有触屏才需要收
    if (isMobile) {
      setExpanded(false)
    }
    if (touchInput) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      {imageBlockNotice ? (
        <div className={styles.blockNotice} role="alert">
          {t(imageBlockNotice.key, imageBlockNotice.params)}
        </div>
      ) : null}
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={styles.textarea}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 触屏不自动聚焦，避免一打开就弹出键盘；鼠标键盘照旧自动进输入态
          autoFocus={!touchInput}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={() => {
            // 键盘和面板互斥：要打字就先把拓展面板收回去
            if (isMobile && expanded) {
              setExpanded(false)
            }
          }}
          onMouseDown={(event) => {
            // 触屏上首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            // 鼠标 / 触控板不做这件事：自己 preventDefault 反而会挡掉浏览器默认聚焦，
            // 表现为「点一下输入框进不去输入」（窄窗口 + 移动布局时尤其明显）。
            if (touchInput && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            // 触屏回车只换行（不 preventDefault，让浏览器插入换行）；鼠标键盘回车发送。
            // 组字期间的回车一律不处理，交给输入法选词。
            if (
              shouldSendOnComposerKey({
                key: event.key,
                shiftKey: event.shiftKey,
                ctrlKey: event.ctrlKey,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.nativeEvent.keyCode,
                touchInput,
              })
            ) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 深度思考 / 智能搜索开关，tooltip 在按钮上方 */}
        <div ref={togglesRef} className={styles.toggles}>
          <Tooltip content={t('deactivatedThinkTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, thinking && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={thinking}
              onClick={() => {
                if (provider) {
                  updateProvider(provider.id, { thinking: !thinking })
                }
              }}
            >
              <IconThinkOutline14 />
              <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('deactivatedSearchTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, search && styles.selected)}
              aria-label={t('search')}
              aria-pressed={search}
              disabled={!searchAvailable}
              title={searchAvailable ? undefined : t('searchUnsupportedHint')}
              onClick={() => {
                if (provider) {
                  updateProvider(provider.id, { search: !search })
                }
              }}
            >
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          </Tooltip>
        </div>
        <div className={styles.right}>
          {/* 移动端右下角是加号：点开输入区里的拓展面板；桌面保持原来的直接选文件 */}
          {isMobile ? (
            <button
              type="button"
              className={clsx(styles.plusButton, expanded && styles.plusOpen)}
              aria-label={expanded ? t('attachPanelClose') : t('attachPanelOpen')}
              aria-expanded={expanded}
              disabled={importingHistory}
              onClick={togglePanel}
            >
              <span className={styles.plusIcon}>
                <IconPanelPlus16 />
              </span>
              <span className={styles.closeIcon}>
                <IconPanelClose16 />
              </span>
            </button>
          ) : (
            <IconButton
              size="m"
              tone="primary"
              icon={<IconPaperclipOutline16 />}
              tooltip={t('uploadFile')}
              disabled={importingHistory}
              onClick={() => ensureApiKey() && fileInputRef.current?.click()}
            />
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {/* 拍照：capture 让 Android 壳识别为相机请求；相册：multiple 多选，上限 20 张 */}
          <input
            ref={cameraInputRef}
            type="file"
            hidden
            accept={IMAGE_ACCEPT}
            capture="environment"
            onChange={(event) => {
              acceptImages(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <input
            ref={albumInputRef}
            type="file"
            multiple
            hidden
            accept={IMAGE_ACCEPT}
            onChange={(event) => {
              acceptImages(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {/* 拓展面板的第二层：和输入行同一个卡片里展开，不跳页也不弹全屏 */}
      {isMobile ? (
        <AttachPanel
          open={expanded}
          disabled={importingHistory}
          onPhoto={openCamera}
          onAlbum={openAlbum}
          onFiles={openFiles}
        />
      ) : null}
      {dragging ? <DragMask /> : null}
    </div>
  )
}
