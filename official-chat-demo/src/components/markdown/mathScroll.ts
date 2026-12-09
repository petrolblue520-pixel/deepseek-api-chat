/**
 * 公式横向溢出的判定与滑条换算：**纯函数、不碰 DOM**。
 *
 * 单独拎一个文件的原因：这条线上最容易出错的就是「到底该不该出滑条」和「滑条画多长、摆在哪、
 * 被拖到哪儿」这几笔账。把它们写成纯函数就能在 Node 里离线穷举边界（见 _test/math-scroll.test.ts），
 * 真浏览器里只负责读数（scrollWidth / clientWidth / scrollLeft / 指针坐标）。
 *
 * 硬口径（§26 的不变式，这条线上不许回退）：溢出**只给横向出口，绝不靠折行解决**。
 * 所以这里的任何函数都不涉及「换行」，判定只看宽度账，也绝不按字符数猜。
 */

/**
 * 判定「这一行公式真的溢出」的阈值 = 2px。理由：
 * 1. scrollWidth 是**向上取整的整数**，getBoundingClientRect().width 是小数，同一条公式这两个
 *    读数天生能差 1px（DPR=2/3 的手机上更明显）——1px 以内是测量噪声，不是溢出；
 * 2. 1px 的溢出在 390px 窄屏上用户完全看不出来，为它挂一条常驻滑条就变成「每条公式下面都多
 *    一条杠」（用户明确不要）。
 * 口径：**溢出量严格大于 2px 才算溢出**（等于不算，已写进断言）。
 */
export const MATH_SCROLL_THRESHOLD_PX = 2

/**
 * 滞回带宽 = 3px：滑条已经在显示时，要溢出量掉到「阈值 + 3」以下才收回去。
 * 没有这条就会抖：出滑条 → 布局变了 / ResizeObserver 回调 → 判定变不溢出 → 收滑条 →
 * 宽度又回来 → 再判溢出…… 轻则一闪一闪，重则把 ResizeObserver 拖成死循环。
 */
export const MATH_SCROLL_RELEASE_PX = 3

/** 滑块最小可见宽度（px）：再短手指就点不到了（内容再宽也不给小于这个的把手） */
export const MATH_SCROLL_MIN_THUMB_PX = 28

/** 键盘左右方向键一次滚多远：可视宽度的 60%，但至少 48px（宽屏上别磨蹭） */
export const MATH_SCROLL_KEY_RATIO = 0.6
export const MATH_SCROLL_KEY_MIN_PX = 48

/** 「已经滚到最右」的容差：1px 内算到底（整数取整 + 页面缩放后 scrollLeft 是小数） */
export const MATH_SCROLL_EDGE_PX = 1

const isMeasurable = (value: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0

const measurableThreshold = (value: number, fallback: number) => (isMeasurable(value) ? value : fallback)

/** 溢出量：脏读数（NaN / Infinity / 负数 / 还没布局）一律按「没有溢出 = 0」处理，绝不把噪声变成滑条 */
export const mathOverflowPx = (scrollWidth: number, clientWidth: number): number =>
  isMeasurable(scrollWidth) && isMeasurable(clientWidth) ? scrollWidth - clientWidth : 0

/** 该不该显示滑条：溢出量严格大于阈值（等于阈值不算溢出） */
export const shouldShowMathScroll = (
  scrollWidth: number,
  clientWidth: number,
  threshold: number = MATH_SCROLL_THRESHOLD_PX
): boolean => mathOverflowPx(scrollWidth, clientWidth) > measurableThreshold(threshold, 0)

/**
 * 状态机的唯一入口：当前是否显示滑条 + 新读数 → 下一个是否显示。
 * 已经在显示时要多让 MATH_SCROLL_RELEASE_PX 才肯收回（滞回，见上面注释）。
 */
export const nextMathScrollOverflow = (
  overflowing: boolean,
  scrollWidth: number,
  clientWidth: number,
  threshold: number = MATH_SCROLL_THRESHOLD_PX,
  release: number = MATH_SCROLL_RELEASE_PX
): boolean => {
  if (!overflowing) {
    return shouldShowMathScroll(scrollWidth, clientWidth, threshold)
  }
  return (
    mathOverflowPx(scrollWidth, clientWidth) >
    measurableThreshold(threshold, 0) + measurableThreshold(release, 0)
  )
}

const clamp = (value: number, min: number, max: number) => (value < min ? min : value > max ? max : value)

/**
 * 滑块该多宽：按「可视宽度 / 内容宽度」占槽，但不短于最小宽度、不超过槽宽。
 * 脏读数（0 / 负 / 非有限：还没布局、公式在 display:none 的抽屉里）退化成「占满整条槽」，
 * 视觉上等于没有可拖的余量，不会画出一个跳来跳去的小方块。
 */
export const mathThumbWidth = (
  trackWidth: number,
  clientWidth: number,
  scrollWidth: number,
  minThumb: number = MATH_SCROLL_MIN_THUMB_PX
): number => {
  if (!isMeasurable(trackWidth) || trackWidth <= 0) {
    return 0
  }
  if (!isMeasurable(clientWidth) || !isMeasurable(scrollWidth) || clientWidth <= 0) {
    return trackWidth
  }
  if (scrollWidth <= clientWidth) {
    return trackWidth
  }
  const floor = Math.min(measurableThreshold(minThumb, 0), trackWidth)
  return clamp(trackWidth * (clientWidth / scrollWidth), floor, trackWidth)
}

/** 滑块该摆在哪：scrollLeft 在 [0, maxScroll] 上的比例 × 可走行程（槽宽 - 滑块宽） */
export const mathThumbOffset = (
  scrollLeft: number,
  maxScroll: number,
  trackWidth: number,
  thumbWidth: number
): number => {
  if (!isMeasurable(maxScroll) || maxScroll <= 0) {
    return 0
  }
  const travel = trackWidth - thumbWidth
  if (!isMeasurable(travel) || travel <= 0) {
    return 0
  }
  return ((isMeasurable(scrollLeft) ? clamp(scrollLeft, 0, maxScroll) : 0) / maxScroll) * travel
}

/**
 * 拖滑条 → 内容滚多少：指针在槽里的位置换算成 scrollLeft。
 * 先扣掉半个滑块（让滑块中心跟着手指），再按可走行程归一化并夹住两端。
 * 槽不可走（槽宽 ≤ 滑块宽，即完全不溢出）时固定回 0，绝不做除零。
 */
export const mathScrollLeftFromPointer = (
  pointerX: number,
  trackLeft: number,
  trackWidth: number,
  thumbWidth: number,
  maxScroll: number
): number => {
  if (!isMeasurable(maxScroll) || maxScroll <= 0 || !isMeasurable(pointerX) || !isMeasurable(trackLeft)) {
    return 0
  }
  const travel = trackWidth - thumbWidth
  if (!isMeasurable(travel) || travel <= 0) {
    return 0
  }
  return clamp((pointerX - trackLeft - thumbWidth / 2) / travel, 0, 1) * maxScroll
}

/** 键盘一次滚多远（方向键与 PageUp / PageDown 共用） */
export const mathKeyboardStep = (clientWidth: number): number => {
  const width = isMeasurable(clientWidth) ? clientWidth : 0
  return Math.max(MATH_SCROLL_KEY_MIN_PX, width * MATH_SCROLL_KEY_RATIO)
}

/**
 * 键盘换算出的新 scrollLeft：只认 ArrowLeft / ArrowRight / Home / End / PageUp / PageDown，
 * 其它键返回 null = 「不归我管」，调用方必须放行（Tab 还要能走出公式区）。
 */
export const mathKeyboardScrollLeft = (
  key: string,
  scrollLeft: number,
  maxScroll: number,
  clientWidth: number
): number | null => {
  if (!isMeasurable(maxScroll) || maxScroll <= 0) {
    return null
  }
  const current = isMeasurable(scrollLeft) ? clamp(scrollLeft, 0, maxScroll) : 0
  const step = mathKeyboardStep(clientWidth)
  switch (key) {
    case 'ArrowRight':
    case 'PageDown':
      return clamp(current + step, 0, maxScroll)
    case 'ArrowLeft':
    case 'PageUp':
      return clamp(current - step, 0, maxScroll)
    case 'Home':
      return 0
    case 'End':
      return maxScroll
    default:
      return null
  }
}

/** 右边是否还有没读到的内容（决定右侧渐隐遮罩亮不亮）；脏读数按「没有更多」处理 */
export const mathHasMoreToRead = (
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  edge: number = MATH_SCROLL_EDGE_PX
): boolean => {
  if (!isMeasurable(scrollWidth) || !isMeasurable(clientWidth)) {
    return false
  }
  const left = isMeasurable(scrollLeft) ? scrollLeft : 0
  return left + clientWidth < scrollWidth - measurableThreshold(edge, 0)
}
