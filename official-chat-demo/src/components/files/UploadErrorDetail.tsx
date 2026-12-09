import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatUploadErrorDetail } from '../../services/attachments.js'
import type { UploadErrorDetail as UploadErrorDetailData } from '../../services/api/errors.js'
import styles from './UploadErrorDetail.module.css'

/**
 * 上传失败的「查看错误详情」入口。
 *
 * 手机上 Tooltip 是禁用的（Tooltip.tsx 里 visible = open && !isMobile），所以原文不能用 hover 提示，
 * 这里做成卡片内可点的文字按钮：点一下在卡片里展开一行「状态码 · 服务端原文」，再点收起。
 * 原文只进文本节点（不经过任何 HTML 拼接），长按可选中复制；展开行不影响重试 / 删除按钮。
 */
export const UploadErrorDetail = ({ detail }: { detail: UploadErrorDetailData }) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const text = formatUploadErrorDetail(detail, t)
  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={expanded}
        aria-label={t(expanded ? 'uploadErrorDetailHide' : 'uploadErrorDetailShow')}
        onClick={(event) => {
          // 失败卡片整块是「点击重试 / 打开」的热区，展开详情不能顺手把重试也触发了
          event.stopPropagation()
          event.preventDefault()
          setExpanded((value) => !value)
        }}
      >
        {t(expanded ? 'uploadErrorDetailHide' : 'uploadErrorDetailShow')}
      </button>
      {expanded ? (
        <div className={styles.detail} role="note" dir="auto">
          {text}
        </div>
      ) : null}
    </div>
  )
}
