import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { attachmentCardStatus, useUploads } from '../../services/attachments.js'
import { useProviders } from '../../services/providers.js'
import { useExtracts, type ExtractRecord } from '../../services/extract/attachmentExtract.js'
import type { DraftAttachment } from '../../services/chat/drafts.js'
import { IconCloseFill14, IconEditOutline16, IconRefreshOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { FileCard } from '../files/FileCard.js'
import { openDraftViewer } from '../viewer/viewerState.js'
import { UploadErrorDetail } from '../files/UploadErrorDetail.js'
import styles from './ChatInput.module.css'

/**
 * 文档卡片上的「本机读出来没有」（图片不显示：图片走 §30 那条图片判定）。
 * 抽到正文就说清字数与「已节选」，没抽到就说清怎么办（另存格式 / 去哪儿开代读）——
 * 用户不等发出去就知道这份文件能不能用。
 */
const extractNote = (
  t: ReturnType<typeof useTranslate>,
  record: ExtractRecord | undefined,
  name: string,
  providerName: string
): string | undefined => {
  if (!record) {
    return undefined
  }
  if (record.state === 'pending') {
    return t('documentExtracting', { name })
  }
  if (record.state === 'ok') {
    return record.truncated
      ? t('documentExtractedTruncated', { chars: String(record.chars), provider: providerName })
      : t('documentExtracted', { chars: String(record.chars), provider: providerName })
  }
  return record.reason === 'legacy-office'
    ? t('documentLegacyOffice', { name })
    : t('documentNoText', { name })
}

/** 列表只随草稿附件变化更新；每张卡片独立订阅自己的上传状态。 */
export const DraftAttachments = memo(function DraftAttachments({
  items,
  onRetry,
  onRemove,
  onRestoreText,
}: {
  items: DraftAttachment[]
  onRetry: (id: string) => void
  onRemove: (id: string) => void
  /** 粘贴生成的那张 txt 卡片上点了「粘贴原文至输入框」 */
  onRestoreText: (id: string) => void
}) {
  if (items.length === 0) {
    return null
  }
  return (
    <div className={styles.attachments}>
      {items.map((item) => (
        <AttachmentItem
          key={item.id}
          item={item}
          siblings={items}
          onRetry={() => onRetry(item.id)}
          onRemove={() => onRemove(item.id)}
          onRestoreText={() => onRestoreText(item.id)}
        />
      ))}
    </div>
  )
})

/** 卡片此刻处于哪一态（写给浏览器探针的读数点，也决定叠哪层遮罩） */
const imageCardState = (unreadable: boolean, processing: boolean) => {
  if (unreadable) {
    return 'invalid'
  }
  if (processing) {
    return 'processing'
  }
  return 'ready'
}

/** 输入框里的文件：图片显示缩略图，其余显示文件卡片 */
const AttachmentItem = ({
  item,
  siblings,
  onRetry,
  onRemove,
  onRestoreText,
}: {
  item: DraftAttachment
  /** 同一批草稿附件：整批交给查看器，图片才能左右切换 */
  siblings: DraftAttachment[]
  onRetry: () => void
  onRemove: () => void
  /** 这张是粘贴生成的 txt：点次级那行把原文放回输入框 */
  onRestoreText: () => void
}) => {
  const t = useTranslate()
  // 点开草稿附件 = 内置查看器（草稿的原件就是手里的 File，地址当场可用）
  const openInViewer = () =>
    openDraftViewer(
      siblings,
      Math.max(0, siblings.findIndex((each) => each.id === item.id))
    )
  // 卡片只看任务表里那一条：没有任务就是「没有上传这回事」，不是「上传中」。
  // 图片在能看图的服务商下是发送时内联直发的、本机抽出正文的文档选文件时也不传，
  // 两者都永远不会有任务 —— 以前这里缺省成 uploading，缩略图上那层转圈蒙层就再也没有摘下来过
  const task = useUploads((state) => state.tasks[item.id])
  // 本机抽取状态（选文件时自动抽的那次）：抽到多少字、有没有截断、没抽到是什么原因
  const record = useExtracts((state) => state.records[item.id])
  const activeProviderName = useProviders(
    (state) => state.providers.find((each) => each.id === state.activeId)?.name ?? ''
  )
  // 预览解不出来（HEIC 被报成 jpeg、超出内核解码上限、content:// 授权被收回…）时，
  // 露出来的是卡片那层深色底 —— 用户看到的就是一块黑。当场标成「本机打不开」，
  // 这一条与根因无关：不让"全黑"再当谜团。
  const [decodeFailed, setDecodeFailed] = useState(false)
  const localUnreadable = decodeFailed || item.imageState === 'invalid'
  // 本机还在验真 / 重编码：卡片已经出现了（预览先用原件），完成后这张会换成真正发得出去的那份
  const processing = item.isImage && item.imageState === 'processing' && !localUnreadable
  const status = attachmentCardStatus(task)
  // 卡片只有 64px，放不下长句子：短标签写在图上，完整说明挂 title
  const localLabel = localUnreadable ? t('imageUnreadableCard') : undefined
  const localDetail = localUnreadable ? t('imageUnreadableToast') : undefined
  const error =
    localLabel ?? (task?.status === 'error' ? t(task.error.key, task.error.params) : undefined)
  // 服务端原文：文档卡片在卡片内展开，图片在图片下方展开（图片块只有 64×64，放不下）
  const detail = task?.status === 'error' ? task.detail : undefined
  // 过大、格式不支持等重试无效的失败只提示原因，需删除后再发送
  const retry = task?.status === 'error' && task.retryable ? onRetry : undefined
  const failed = status === 'error' || localUnreadable
  const retryLabel = t('uploadRetry', { message: error ?? t('uploadFileStatusFailed') })
  // 「上传失败」只显示重试图标，其余原因写在图片上：可重试时在图标下方，不可重试时贴底
  const showReason = failed && error !== undefined && error !== t('uploadFileStatusFailed')
  if (!item.previewUrl) {
    // 粘贴生成的那张 txt：次级那一行换成「粘贴原文至输入框」的按钮。
    // 原文本来就来自本机，「本机有没有读出正文」对它纯属废话，所以这个按钮**取代** extractNote。
    const pasteBackLabel = t('pasteBackToInput')
    const noteAction =
      item.pastedText === undefined ? undefined : (
        <button
          type="button"
          className={styles.pasteBack}
          aria-label={pasteBackLabel}
          onClick={(event) => {
            // 整张卡片的点击是「打开查看器」，这个按钮不能被卡片的点击吃掉
            event.stopPropagation()
            onRestoreText()
          }}
        >
          <IconEditOutline16 />
          <span>{pasteBackLabel}</span>
        </button>
      )
    return (
      <FileCard
        name={item.file.name}
        size={item.file.size}
        status={status}
        error={error}
        detail={detail}
        note={
          item.isImage
            ? undefined
            : extractNote(t, record, item.file.name, activeProviderName)
        }
        noteAction={noteAction}
        onRetry={retry}
        onOpen={openInViewer}
        onRemove={onRemove}
      />
    )
  }
  const imageCard = (
    <div
      className={clsx(styles.attachment, failed && styles.attachmentFailed)}
      title={localDetail ?? error ?? item.file.name}
      data-image-state={imageCardState(localUnreadable, processing)}
      onClick={openInViewer}
    >
      <img src={item.previewUrl} alt={item.file.name} onError={() => setDecodeFailed(true)} />
      {status === 'uploading' ? <div className={styles.uploading} /> : null}
      {processing ? (
        <div className={clsx(styles.uploading, styles.processing)}>
          <span className={styles.failedReason}>{t('imageProcessingHint')}</span>
        </div>
      ) : null}
      {failed && retry ? (
        <Tooltip content={retryLabel}>
          <button
            type="button"
            className={styles.failed}
            aria-label={retryLabel}
            onClick={(event) => {
              event.stopPropagation()
              retry?.()
            }}
          >
            <IconRefreshOutline16 />
            {showReason ? <span className={styles.failedReason}>{error}</span> : null}
          </button>
        </Tooltip>
      ) : null}
      {failed && !retry ? (
        <div className={clsx(styles.failed, styles.failedStatic)} aria-label={error}>
          {showReason ? <span className={styles.failedReason}>{error}</span> : null}
        </div>
      ) : null}
      <button
        type="button"
        className={clsx(styles.remove, failed && !retry && styles.invalidRemove)}
        aria-label={t('delete')}
        onClick={(event) => {
          event.stopPropagation()
          onRemove()
        }}
      >
        <IconCloseFill14 />
      </button>
    </div>
  )
  // 只有「失败且拿得到原文」的图片才多一层列容器（原文行挂在图片下方），正常图片的 DOM 不变
  return detail ? (
    <div className={styles.attachmentItem}>
      {imageCard}
      <UploadErrorDetail detail={detail} />
    </div>
  ) : (
    imageCard
  )
}
