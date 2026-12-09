import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  mathHasMoreToRead,
  mathKeyboardScrollLeft,
  mathScrollLeftFromPointer,
  mathThumbOffset,
  mathThumbWidth,
  nextMathScrollOverflow,
} from './mathScroll.js'

type MathRef = RefObject<HTMLElement | null>

/**
 * 公式横向溢出：**测量 + 双向同步滑条**的挂载层（判定与换算都在 mathScroll.ts 的纯函数里）。
 *
 * 分工（谁在裁、谁在滚）：
 * - 行间公式本来就由 `.ds-markdown-math.katex-display` 自己 `overflow-x:auto` 横滚（§7.2），
 *   这里只补「看得见的滑条 + 右侧渐隐 + 键盘出口」；
 * - 行内公式以前被消息列 `overflow-x:hidden` 直接裁掉（§26.3 第 1 条），这里给它自己的滚动容器。
 * 两条路都只给**横向出口**：容器上只写 overflow / white-space:nowrap，
 * 绝不给 `.katex .base` 任何折行属性（KaTeX 的原子盒不变式，§26）。
 *
 * 重测时机（不每次 render 盲扫全文）：
 * 1. 挂载后布局完成时量一次（useLayoutEffect）；
 * 2. 宽度真的变了才再量 —— 共享一个 ResizeObserver 挂在「公式所在块级容器 + 滚动容器」上，
 *    窗口缩放、抽屉开合、虚拟滚动复用节点换内容都走这一条；
 * 3. 字体真就绪后再量一次：`document.fonts.ready` 只等「已经发起」的加载（§26 踩过提前兑现的坑），
 *    所以先逼两帧布局、再 await ready、再补两帧；同时挂 `loadingdone`，KaTeX 按需发起的字体
 *    落地时也会回来重量（字体没到位时的宽度是错的，判定会假阴性）。
 */

/** 共享 ResizeObserver：每个公式只登记一次回调，元素卸载就摘掉，不给每条公式开一个 observer */
const widthCallbacks = new Map<Element, Set<() => void>>()
let sharedObserver: ResizeObserver | null = null

const observeWidth = (element: Element, callback: () => void) => {
  const bucket = widthCallbacks.get(element)
  if (bucket) {
    bucket.add(callback)
  } else {
    widthCallbacks.set(element, new Set([callback]))
  }
  sharedObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const bucketOfEntry = widthCallbacks.get(entry.target)
      if (!bucketOfEntry) {
        continue
      }
      for (const fn of bucketOfEntry) {
        fn()
      }
    }
  })
  sharedObserver.observe(element)
  return () => {
    const bucketNow = widthCallbacks.get(element)
    bucketNow?.delete(callback)
    if (bucketNow && bucketNow.size === 0) {
      widthCallbacks.delete(element)
      sharedObserver?.unobserve(element)
    }
  }
}

/** 字体加载回调：一次接线，所有在页面里的公式共享（KaTeX 的 20 个 @font-face 是按需发起的） */
const fontCallbacks = new Set<() => void>()
let fontsWired = false

const watchFonts = (callback: () => void) => {
  fontCallbacks.add(callback)
  if (!fontsWired && typeof document !== 'undefined' && document.fonts) {
    fontsWired = true
    const notify = () => {
      for (const fn of Array.from(fontCallbacks)) {
        fn()
      }
    }
    document.fonts.addEventListener('loadingdone', notify)
    document.fonts.addEventListener('loadingerror', notify)
  }
  return () => {
    fontCallbacks.delete(callback)
  }
}

/** 字体「真」就绪之后回调一次：两帧布局 → fonts.ready → 两帧（§26 的坑） */
const settleThen = (callback: () => void) => {
  if (typeof requestAnimationFrame !== 'function') {
    callback()
    return
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const done = () => {
        requestAnimationFrame(() => requestAnimationFrame(callback))
      }
      if (typeof document === 'undefined' || !document.fonts) {
        done()
        return
      }
      document.fonts.ready.then(done, done)
    })
  })
}

const numberOrZero = (text: string) => {
  const value = Number.parseFloat(text)
  return Number.isFinite(value) ? value : 0
}

/** 最近的可含块容器（公式可能在 p / li / blockquote / td 里），inline 的祖先不算盒子 */
const blockContainerOf = (element: HTMLElement): HTMLElement | null => {
  let node: HTMLElement | null = element.parentElement
  while (node && getComputedStyle(node).display === 'inline') {
    node = node.parentElement
  }
  return node
}

/** 容器内容宽度 = 这一行公式能用掉的宽度（clientWidth 含 padding，要减掉） */
const contentWidthOf = (element: HTMLElement) => {
  const style = getComputedStyle(element)
  return element.clientWidth - numberOrZero(style.paddingLeft) - numberOrZero(style.paddingRight)
}

export const useMathScroll = ({
  mode,
  contentKey,
  hostRef,
  viewportRef,
  thumbRef,
}: {
  /** inline：行内公式，先按「自然宽 vs 容器宽」判定；display：行间公式，本来就是滚动容器，直接读 scrollWidth */
  mode: 'inline' | 'display'
  /** 渲染结果（KaTeX HTML）：变了就重测，覆盖虚拟滚动复用节点与流式补全 */
  contentKey: string
  hostRef: MathRef
  viewportRef: MathRef
  thumbRef: MathRef
}) => {
  const [overflowing, setOverflowing] = useState(false)
  const overflowingRef = useRef(false)
  const frameRef = useRef(0)
  const draggingRef = useRef(false)

  /** 把 scrollLeft 的比例映射到滑块：拖内容 → 滑条跟着走 */
  const paint = useCallback(() => {
    const host = hostRef.current
    const viewport = viewportRef.current
    if (!host || !viewport) {
      return
    }
    host.dataset.dsMathMore = mathHasMoreToRead(
      viewport.scrollLeft,
      viewport.clientWidth,
      viewport.scrollWidth
    )
      ? '1'
      : '0'
    const thumb = thumbRef.current
    const track = thumb?.parentElement
    if (!thumb || !track) {
      return
    }
    const trackWidth = track.clientWidth
    const thumbWidth = mathThumbWidth(trackWidth, viewport.clientWidth, viewport.scrollWidth)
    const offset = mathThumbOffset(
      viewport.scrollLeft,
      viewport.scrollWidth - viewport.clientWidth,
      trackWidth,
      thumbWidth
    )
    thumb.style.width = thumbWidth.toFixed(2) + 'px'
    thumb.style.transform = 'translateX(' + offset.toFixed(2) + 'px)'
  }, [hostRef, viewportRef, thumbRef])

  const cancelFrame = useCallback(() => {
    if (frameRef.current && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frameRef.current)
    }
    frameRef.current = 0
  }, [])

  /** 一帧内合并所有触发源（RO / 字体 / 内容变化）后再量，避免同一帧反复强制布局 */
  const schedule = useCallback(() => {
    if (frameRef.current || typeof requestAnimationFrame !== 'function') {
      return
    }
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0
      const host = hostRef.current
      const viewport = viewportRef.current
      if (!host || !viewport || !viewport.isConnected) {
        return
      }
      const shown = overflowingRef.current
      let scrollable = 0
      let visible = 0
      if (mode === 'display' || shown) {
        // 已经是滚动容器：用权威读数 scrollWidth / clientWidth（阈值判据的原始形态）
        scrollable = viewport.scrollWidth
        visible = viewport.clientWidth
      } else {
        const container = blockContainerOf(host)
        const formula = viewport.firstElementChild
        visible = container ? contentWidthOf(container) : 0
        scrollable = formula ? formula.getBoundingClientRect().width : 0
      }
      if (visible <= 0 || scrollable <= 0) {
        // 还没布局 / 在 display:none 的容器里：读数不可信，保持现状什么都不改
        return
      }
      const next = nextMathScrollOverflow(shown, scrollable, visible)
      if (next !== shown) {
        overflowingRef.current = next
        // 行内样式先落一次，让 CSS 与 React 状态在同一帧里对上（否则滑条慢一帧）
        host.dataset.dsMathOverflow = next ? '1' : '0'
        setOverflowing(next)
      }
      paint()
    })
  }, [hostRef, mode, paint, viewportRef])

  // 内容变了（流式补全、虚拟滚动复用节点）：布局完成后立刻量一次
  useLayoutEffect(() => {
    schedule()
    return cancelFrame
  }, [cancelFrame, contentKey, schedule])

  useEffect(() => {
    const host = hostRef.current
    const viewport = viewportRef.current
    const targets = [
      viewport,
      host ? blockContainerOf(host) : null,
    ].filter((item): item is HTMLElement => item !== null)
    const offs = targets.map((target) => observeWidth(target, schedule))
    const unwatchFonts = watchFonts(schedule)
    settleThen(schedule)
    return () => {
      for (const off of offs) {
        off()
      }
      unwatchFonts()
      cancelFrame()
    }
    // 只在挂载时接线：宽度变化由 ResizeObserver 负责，不需要每次 render 重来
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedule])

  // 溢出之后才接线：滚内容 → 滑条走；拖滑条 → 内容滚；键盘 → 左右滚
  useEffect(() => {
    const host = hostRef.current
    const viewport = viewportRef.current
    if (!overflowing || !host || !viewport) {
      return
    }
    viewport.dataset.dsMathOverflow = '1'
    if (viewport.scrollLeft !== 0) {
      viewport.scrollLeft = 0
    }
    paint()

    const onScroll = () => {
      paint()
    }
    const onPointerDown = (event: PointerEvent) => {
      // 手指：让浏览器原生横滚接手（滑条跟着内容走），顺带被 §19.4 的
      // inHorizontalScroller 认成「横滚元素」→ 抽屉手势不抢这次触摸
      if (event.pointerType === 'touch') {
        return
      }
      const track = event.currentTarget as HTMLElement
      const maxScroll = viewport.scrollWidth - viewport.clientWidth
      const move = (clientX: number) => {
        const rect = track.getBoundingClientRect()
        viewport.scrollLeft = mathScrollLeftFromPointer(
          clientX,
          rect.left,
          track.clientWidth,
          thumbRef.current ? thumbRef.current.offsetWidth : 0,
          maxScroll
        )
      }
      draggingRef.current = true
      event.preventDefault()
      move(event.clientX)
      const onPointerMove = (moveEvent: PointerEvent) => {
        if (draggingRef.current) {
          move(moveEvent.clientX)
        }
      }
      const onPointerUp = () => {
        draggingRef.current = false
        track.removeEventListener('pointermove', onPointerMove)
        track.removeEventListener('pointerup', onPointerUp)
        track.removeEventListener('pointercancel', onPointerUp)
      }
      track.addEventListener('pointermove', onPointerMove)
      track.addEventListener('pointerup', onPointerUp)
      track.addEventListener('pointercancel', onPointerUp)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const next = mathKeyboardScrollLeft(
        event.key,
        viewport.scrollLeft,
        viewport.scrollWidth - viewport.clientWidth,
        viewport.clientWidth
      )
      if (next === null) {
        return
      }
      // 只在真的还能动的时候吞键，已经贴边时把按键交回页面（Tab / 方向键翻页面不受影响）
      if (Math.abs(next - viewport.scrollLeft) < 0.5) {
        return
      }
      event.preventDefault()
      viewport.scrollLeft = next
    }
    viewport.addEventListener('scroll', onScroll, { passive: true })
    const track = viewport.querySelector<HTMLElement>('.ds-math-track')
    track?.addEventListener('pointerdown', onPointerDown)
    viewport.addEventListener('keydown', onKeyDown)
    return () => {
      viewport.removeEventListener('scroll', onScroll)
      track?.removeEventListener('pointerdown', onPointerDown)
      viewport.removeEventListener('keydown', onKeyDown)
    }
  }, [hostRef, paint, thumbRef, viewportRef, overflowing])

  // React 侧的 data-ds-math-overflow 与 ref 里的判定对齐（虚拟滚动复用了 DOM 时也不会留脏值）
  useLayoutEffect(() => {
    const host = hostRef.current
    if (host) {
      host.dataset.dsMathOverflow = overflowing ? '1' : '0'
    }
  }, [hostRef, overflowing])

  return { overflowing }
}
