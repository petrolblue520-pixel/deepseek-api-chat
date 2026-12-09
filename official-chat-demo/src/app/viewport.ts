import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { shouldEnableSwipeGesture, shouldUseDrawerLayout } from './deviceMode.js'

/** 窄于 768px 按移动端布局 */
const mobileQuery = window.matchMedia('not all and (min-width: 768px)')

/**
 * 触屏为主的设备（手机 / 平板）：粗指针 + 没有 hover。
 *
 * **只用来判输入习惯**（回车只换行、软键盘相关处理），不要用它判布局。
 * 反过来也不能用 `useIsMobile` 判输入习惯：桌面浏览器把窗口拖窄（不最大化）时它也是 true，
 * 但用户手里还是鼠标 + 物理键盘，回车必须照发、点输入框必须能聚焦。
 * 也不用 `navigator.maxTouchPoints`：带触摸屏的笔记本常见 fine/hover，那种情况回车也该发送。
 */
const touchQuery = window.matchMedia('(hover: none) and (pointer: coarse)')

const subscribeMobile = (onChange: () => void) => {
  mobileQuery.addEventListener('change', onChange)
  return () => mobileQuery.removeEventListener('change', onChange)
}

const subscribeTouch = (onChange: () => void) => {
  touchQuery.addEventListener('change', onChange)
  return () => touchQuery.removeEventListener('change', onChange)
}

/** 同时跟随「宽度」与「指针类型」两条媒体查询：侧栏形态两个条件都可能让它翻转 */
const subscribeViewport = (onChange: () => void) => {
  mobileQuery.addEventListener('change', onChange)
  touchQuery.addEventListener('change', onChange)
  return () => {
    mobileQuery.removeEventListener('change', onChange)
    touchQuery.removeEventListener('change', onChange)
  }
}

/**
 * 是否跑在 APK 壳的 WebView 里：UA 带 「; wv）」，或原生注入了 `AndroidHost`。
 *
 * 只用作触屏读数的**兜底**（个别 ROM 的 WebView 把媒体特性报成 hover/fine，会让手机丢掉侧滑手势）。
 * 判据与 `services/viewer/viewerTargets.ts` 的 `readViewerEnv()` 保持一致。
 */
export const isWebViewShell = () => {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  return /; wv\)/.test(ua) || typeof window.AndroidHost !== 'undefined'
}

/** 侧滑手势当前该不该挂载（只看输入设备，**不看窗口宽度**；口径见 app/deviceMode.ts） */
export const swipeGestureEnabledNow = () =>
  shouldEnableSwipeGesture({ touchInput: touchQuery.matches, webViewLike: isWebViewShell() })

/** 布局是否走「抽屉 + 三条杠」形态：窄窗口 **或** 触屏设备（手机横屏 / 平板也算） */
export const useDrawerLayout = () =>
  useSyncExternalStore(subscribeViewport, () =>
    shouldUseDrawerLayout({ viewportNarrow: mobileQuery.matches, touchInput: touchQuery.matches })
  )

/** 是否挂载侧滑手势：触屏（或壳内 WebView）才挂载；鼠标无论窗口多窄都不挂载 */
export const useSwipeGestureEnabled = () =>
  useSyncExternalStore(subscribeTouch, swipeGestureEnabledNow)

/** 布局是否走移动端（**只看宽度**：窄窗口要紧凑布局） */
export const useIsMobile = () => useSyncExternalStore(subscribeMobile, () => mobileQuery.matches)

/** 输入习惯是否按触屏走（**只看指针类型**：窄窗口不是手机） */
export const useIsTouchInput = () => useSyncExternalStore(subscribeTouch, () => touchQuery.matches)

const preventPageScroll = (event: TouchEvent) => {
  if (event.touches.length !== 1) {
    return
  }
  for (
    let element = event.target instanceof Element ? event.target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    const scrollsY =
      /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight
    const scrollsX =
      /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth
    if (scrollsY || scrollsX) {
      return
    }
  }
  event.preventDefault()
}

/** 阻止移动端整页滚动，保留内部可滚动区域的滚动和双指缩放。 */
export const usePreventPageScroll = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) {
      return
    }
    document.addEventListener('touchmove', preventPageScroll, { passive: false })
    return () => document.removeEventListener('touchmove', preventPageScroll)
  }, [enabled])
}

/** 移动端页面跟随视觉视口，键盘弹出后顶栏和输入框仍留在可见区域。 */
export const useMobileViewport = (enabled: boolean) => {
  const frameRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!enabled || !frame) {
      return
    }
    const viewport = window.visualViewport
    const inputSelector = 'textarea, input:not([type="file"])'
    let animationFrame = 0
    const reset = () => {
      frame.style.removeProperty('--app-viewport-height')
      frame.style.removeProperty('--app-viewport-top')
    }
    const update = () => {
      // 双指缩放由浏览器处理，保持当前布局尺寸。
      if (viewport && viewport.scale !== 1) {
        return
      }
      // 失焦后直接恢复 CSS 的全高布局，不等 Safari 收键盘后的 resize。
      if (!document.activeElement?.matches(inputSelector)) {
        reset()
        return
      }
      frame.style.setProperty(
        '--app-viewport-height',
        `${viewport?.height ?? window.innerHeight}px`
      )
      frame.style.setProperty('--app-viewport-top', `${viewport?.offsetTop ?? 0}px`)
    }
    const scheduleFrame = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(update)
    }
    const schedule = () => {
      // 先同步跟上键盘动画，下一帧再校准 Safari 延迟更新的视口读数。
      update()
      scheduleFrame()
    }
    const onFocusIn = () => {
      if (document.activeElement?.matches(inputSelector)) {
        schedule()
      }
    }

    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    document.addEventListener('focusin', onFocusIn)
    // 等点击和焦点切换完成，避免按钮移动、或切换输入框时短暂恢复全高。
    document.addEventListener('focusout', scheduleFrame)
    return () => {
      cancelAnimationFrame(animationFrame)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', scheduleFrame)
      reset()
    }
  }, [enabled])

  return frameRef
}