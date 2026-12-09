import clsx from 'clsx'
import { memo } from 'react'
import { useTranslate } from '../../../i18n/index.js'
import { IconPanelAlbum20, IconPanelCamera20, IconPanelFile20 } from './panelIcons.js'
import styles from './AttachPanel.module.css'

/**
 * 输入区里的第二层：拍照 / 相册 / 文件三个方块。
 * 高度用 grid-template-rows: 0fr → 1fr 过渡，方块只做 transform + opacity，
 * 收起时靠 overflow: hidden 裁剪，DOM 常驻，连点可以中途打断动画。
 */
export const AttachPanel = memo(function AttachPanel({
  open,
  disabled,
  onPhoto,
  onAlbum,
  onFiles,
}: {
  /** 是否展开：只切一个类名，动画交给 CSS，收起过程可中断 */
  open: boolean
  disabled?: boolean
  onPhoto: () => void
  onAlbum: () => void
  onFiles: () => void
}) {
  const t = useTranslate()
  return (
    <div className={clsx(styles.panel, open && styles.open)} aria-hidden={!open}>
      <div className={styles.inner}>
        <div className={styles.tiles}>
          <button
            type="button"
            className={styles.tile}
            disabled={disabled}
            aria-label={t('panelPhoto')}
            onClick={onPhoto}
          >
            <IconPanelCamera20 />
            <span>{t('panelPhoto')}</span>
          </button>
          <button
            type="button"
            className={styles.tile}
            disabled={disabled}
            aria-label={t('panelAlbum')}
            onClick={onAlbum}
          >
            <IconPanelAlbum20 />
            <span>{t('panelAlbum')}</span>
          </button>
          <button
            type="button"
            className={styles.tile}
            disabled={disabled}
            aria-label={t('panelFiles')}
            onClick={onFiles}
          >
            <IconPanelFile20 />
            <span>{t('panelFiles')}</span>
          </button>
        </div>
      </div>
    </div>
  )
})
