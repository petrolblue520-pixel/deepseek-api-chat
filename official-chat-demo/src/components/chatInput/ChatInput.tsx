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
import {
  draftDocumentBlock,
  draftImageBlock,
  draftImageLocalBlock,
  sendMessage,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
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
import {
  applyPaste,
  buildPastedTextFile,
  mergeRestoredText,
} from '../../services/chat/pastedText.js'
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
import { PhotoEditor } from './photoEdit/PhotoEditor.js'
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
  /**
   * 粘贴转附件之后要归还的光标位置。
   * 不能就在事件处理器里 setSelectionRange：那时 DOM 里还是覆写**之前**的 value，
   * React 随后把新 value 写下去会顺手把选区按旧值恢复掉，所以先存着，等布局副作用再定点。
   */
  const pendingCaretRef = useRef<number | null>(null)
  // 拓展面板只在移动端启用：第一层是下面这行输入行，第二层是拍照 / 相册 / 文件三个方块
  const [expanded, setExpanded] = useState(false)
  /**
   * 发送被图片能力判定拦住时的常驻提示（toast 3 秒就没了，用户来不及照着去设置里改）。
   * 草稿被动过就清掉：他可能刚去开了「图片输入」，也可能换了附件，旧提示不该一直挂着。
   */
  const [imageBlockNotice, setImageBlockNotice] = useState<TranslationMessage | null>(null)
  /**
   * 拍照回来的原件：非 null 就盖上裁剪编辑器。
   * **只有拍照这一条路**会用它——相册 / 文件 / 粘贴 / 拖拽仍然直接进 acceptImages，不弹编辑器。
   */
  const [cameraPhoto, setCameraPhoto] = useState<File | null>(null)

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

  // 受控 value 落到 DOM 之后再把光标还给插入点（不写依赖数组：每次渲染后看一眼，没有待办就立刻返回）
  useLayoutEffect(() => {
    const position = pendingCaretRef.current
    if (position === null) {
      return
    }
    pendingCaretRef.current = null
    textareaRef.current?.setSelectionRange(position, position)
  })

  /** 添加结果（可能是补名之后才拿到的失败原因）统一弹 toast */
  const reportAddError = (error: TranslationMessage | null) => {
    if (error) {
      showToast(error)
    }
  }

  const acceptFiles = (files: File[], pastedText?: string) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return
    }
    // 补名要读文件头，因此是异步的；失败原因照旧用 toast 说明
    void addDraftFiles(sessionId, files, getActiveProvider(), pastedText).then(reportAddError)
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

  /**
   * 拍照入口：这一张先交给裁剪编辑器，确认之后才走**原来那个** acceptImages。
   * capture 语义下只会回来一张，多出来的（个别机型的怪行为）直接忽略；
   * 编辑器里点「×」= 丢弃这张，什么都不加；编辑失败由编辑器自己退回原文件并弹提示。
   */
  const acceptCameraImage = (files: File[]) => {
    const file = files[0]
    if (file) {
      setCameraPhoto(file)
    }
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
  /**
   * 「粘贴原文至输入框」：原文先回输入框，再把这张 txt 卡片摘掉，最后把光标还给输入框。
   * 顺序不能反 —— 先 removeFile 的话条目就没了，原文再也取不到。
   */
  const restorePastedText = useCallback(
    (id: string) => {
      if (useChatStore.getState().importingHistory) {
        return
      }
      const draft = getDraft(sessionId)
      const pasted = draft.attachments.find((item) => item.id === id)?.pastedText
      if (pasted === undefined) {
        return
      }
      setDraftText(sessionId, mergeRestoredText(draft.text, pasted))
      removeFile(id)
      textareaRef.current?.focus()
    },
    [sessionId, removeFile]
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
    // 顺序照 §36 那条铁律：**先本机处理**（图片还在验真 / 重编码，或本机打不开）→ 再算路由 → 再过闸
    const blocked =
      draftImageLocalBlock(sessionId) ?? draftImageBlock(sessionId) ?? draftDocumentBlock(sessionId)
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
      <DraftAttachments
        items={attachments}
        onRetry={retryFile}
        onRemove={removeFile}
        onRestoreText={restorePastedText}
      />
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
              return
            }
            const pasted = event.clipboardData.getData('text/plain')
            const area = event.currentTarget
            // 判定只有一个入口：这次粘贴进输入框还是转附件、输入框剩下什么、光标停哪。
            // 阈值与拼接都在 pastedText.ts 里，组件不再自己数长度；
            // 基准取 DOM 里真正显示的 value —— selectionStart / selectionEnd 就是它的下标
            const outcome = applyPaste(area.value, area.selectionStart, area.selectionEnd, pasted)
            // 没过阈值（或纯空白）：什么都不做，保持浏览器默认粘贴，一个字节都不许多做
            if (!outcome.pastedAsFile) {
              return
            }
            // 收不下就一个字都不吞：导入历史中、或 API Key 这道闸没过时**连 preventDefault 都不做**，
            // 否则这段文本既没进附件又没粘进输入框，凭空没了（先判能不能收，再决定拦不拦默认行为）。
            if (importingHistory || !ensureApiKey()) {
              return
            }
            // **拦住默认粘贴**：不拦的话浏览器照旧把整段原文插进 textarea，
            // 于是「附件卡片」和「输入框里一整段原文」同时挂在那儿 —— 就是这次修的缺陷
            event.preventDefault()
            // 覆写成「选区换成空串」的结果：用户已经敲的字、插入点前后的原文都原样留着
            setDraftText(sessionId, outcome.text)
            // 光标回插入点：value 真的变了要等 React 把它落到 DOM（前面那个布局副作用），
            // value 没变说明 React 根本不会重渲染，那就当场定点
            if (area.value === outcome.text) {
              area.setSelectionRange(outcome.caret, outcome.caret)
            } else {
              pendingCaretRef.current = outcome.caret
            }
            // 正文进 .txt，原文挂在条目上，卡片上的「粘贴原文至输入框」随时能把它放回来
            const existingNames = attachments.map((item) => item.file.name)
            acceptFiles(
              [buildPastedTextFile(pasted, t('pastedTextFileName'), existingNames)],
              pasted
            )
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
          {/* 拍照走裁剪编辑器；相册保持原样（多选，一次弹一张编辑器也没法用） */}
          <input
            ref={cameraInputRef}
            type="file"
            hidden
            accept={IMAGE_ACCEPT}
            capture="environment"
            onChange={(event) => {
              acceptCameraImage(Array.from(event.target.files ?? []))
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
      {/* 拍照回来的那张：裁剪 + 逆时针旋转，确认后才进附件 */}
      {cameraPhoto ? (
        <PhotoEditor
          file={cameraPhoto}
          onDone={({ file, intent }) => {
            // 先关面板：绘制与 JPEG 编码交给缓冲区那条并发限 1 的队列，点击回调不再等
            // canvas.toBlob（用户反馈的「拍照点确认后卡好几秒」卡的就是这里）
            setCameraPhoto(null)
            const currentImages = attachments.filter((item) => item.isImage).length
            const { files: images, error } = prepareImageSelection([file], currentImages)
            if (error) {
              showToast(error)
              return
            }
            void addDraftFiles(sessionId, images, getActiveProvider(), undefined, intent).then(
              reportAddError
            )
          }}
          onCancel={() => setCameraPhoto(null)}
        />
      ) : null}
      {dragging ? <DragMask /> : null}
    </div>
  )
}
