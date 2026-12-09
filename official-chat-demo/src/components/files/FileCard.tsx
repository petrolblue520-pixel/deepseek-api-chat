import clsx from 'clsx'
import type { ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import type { UploadErrorDetail as UploadErrorDetailData } from '../../services/api/errors.js'
import { IconCloseFill14, IconRefreshOutline16 } from '../base/icons.js'
import { FileIcon } from './FileIcon.js'
import { UploadErrorDetail } from './UploadErrorDetail.js'
import styles from './FileCard.module.css'

/**
 * 文档文件卡片：图标 + 文件名 + 「扩展名 大小」或状态文案。
 * 输入框内失败时描边和说明标红；可重试时显示刷新图标，不可重试时常显红色删除按钮。
 * 消息里的不可重试文件保留普通边框和状态说明。
 */
export const FileCard = ({
  name,
  size,
  status = 'done',
  error,
  detail,
  note,
  noteAction,
  onRetry,
  onRemove,
  onOpen,
}: {
  name: string
  size: number
  status?: 'uploading' | 'done' | 'error'
  error?: string
  /** 上传失败时的服务端原文：卡片内给一个可点的「查看错误详情」，不再只进控制台 */
  detail?: UploadErrorDetailData
  /**
   * 本机抽取状态的一句话（「已在本机读出 3421 字正文」/「没能读出文字」/「已节选」）。
   * 只有文档卡片会有：用户要能在发送前就看见「这份文件我们读没读出来」，而不是发出去才知道。
   */
  note?: string
  /**
   * 次级操作槽：一个小图标 + 一句可点的浅灰文字（如「粘贴原文至输入框」）。
   * 传了就**取代**上面那行 note —— 两者是同一个位置、同一号字的次级信息，不叠成两行。
   */
  noteAction?: ReactNode
  onRetry?: () => void
  onRemove?: () => void
  onOpen?: () => void
}) => {
  const t = useTranslate()
  const ext = getExtension(name)
  let icon: ReactNode = <FileIcon ext={ext} />
  let description = [ext, formatSize(size)].filter(Boolean).join(' ')
  if (status === 'uploading') {
    icon = <span className={styles.spinner} />
    description = t('uploadFileStatusUploading')
  } else if (status === 'error') {
    // 不可重试（过大、格式不支持）时保留文件图标并显示原因
    if (onRetry) {
      icon = <IconRefreshOutline16 />
    }
    description = error ?? t('uploadFileStatusFailed')
  }
  const onClick = status === 'error' ? onRetry : status === 'done' ? onOpen : undefined
  return (
    <div
      className={clsx(
        styles.card,
        onRemove && styles.editable,
        status === 'error' && (onRemove || onRetry) && styles.failed,
        onClick && styles.clickable
      )}
      title={
        status === 'error'
          ? onRetry
            ? t('uploadRetry', { message: description })
            : description
          : name
      }
      onClick={onClick}
    >
      <div className={clsx(styles.icon, status === 'error' && onRetry && styles.retry)}>{icon}</div>
      <div className={styles.content}>
        <div className={styles.caption}>{name}</div>
        <div className={styles.subCaption}>{description}</div>
        {noteAction ?? (note ? <div className={styles.extractNote}>{note}</div> : null)}
        {status === 'error' && detail ? <UploadErrorDetail detail={detail} /> : null}
      </div>
      {onRemove ? (
        <button
          type="button"
          className={clsx(styles.remove, status === 'error' && !onRetry && styles.invalidRemove)}
          aria-label={t('delete')}
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          <IconCloseFill14 />
        </button>
      ) : null}
    </div>
  )
}
