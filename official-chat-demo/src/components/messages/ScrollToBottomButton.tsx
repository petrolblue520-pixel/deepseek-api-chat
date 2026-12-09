import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { usePinnedToBottom, useScrollController } from './scrollController.js'
import styles from './ScrollToBottomButton.module.css'

/** 向下尖角：「>」顺时针转 90°，跟 base/icons 的 chevron 同一形状语言 */
const ChevronDownIcon = () => (
  <svg
    width={18}
    height={18}
    viewBox="0 0 18 18"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M4.5 6.75L9 11.25L13.5 6.75"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/**
 * 「回到最下方」圆形按钮。
 * 由 SessionView 绝对定位在输入区上方、贴右侧；贴底状态由 MessageList 的滚动控制器提供：
 * 用户向上滚离底部、或流式回答被钉在标题栏下沿时淡入，已在底部就淡出；
 * 点击一律瞬时滚到底（不做平滑滚动动画），并取消本轮的钉顶，让新输出继续贴着底部走。
 */
export const ScrollToBottomButton = () => {
  const t = useTranslate()
  const controller = useScrollController()
  const pinned = usePinnedToBottom(controller)
  const visible = !pinned
  const label = t('scrollToBottom')
  return (
    <button
      type="button"
      className={clsx(styles.button, visible && styles.visible)}
      aria-label={label}
      title={label}
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      onClick={() => controller?.scrollToBottom({ disarmAnchor: true })}
    >
      <span className={styles.circle}>
        <ChevronDownIcon />
      </span>
    </button>
  )
}
