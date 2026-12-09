import { useLayoutEffect, useRef } from 'react'
import { useSwipeGestureEnabled } from '../../app/viewport.js'
import { closeMobileSider, openMobileSider, useMobileSider } from './mobileSiderState.js'
import {
  createDrag,
  dragDistance,
  isInSwipeStartZone,
  nextDrag,
  resolveSwipe,
  SWIPE_BLOCKED_SELECTOR,
  type DragState,
  type SwipeDir,
} from './swipeGesture.js'
import styles from './Sider.module.css'

/**
 * 手势结束后这段时间内标记「刚被滑动过」，让抽屉列表吞掉这次 touch 派生的 click，
 * 避免指尖落点被当成点选会话（mouse 的 click 会读到同一次 pointerup 的标记）。
 */
const CLICK_GUARD = 250

const clamp = (value: number, min: number, max: number) => (value < min ? min : value > max ? max : value)

/** 松手提交阈值与起手区域都在 swipeGesture.ts 里；这里只用视口宽度换算成 px */
const viewportWidth = () => (typeof window === 'undefined' ? 0 : window.innerWidth)

/** 从 computed transform 读出当前 x；matrix() 与 matrix3d() 都能取到实时值，接管瞬间不跳变 */
const readX = (element: HTMLElement) => {
  const text = getComputedStyle(element).transform
  if (!text || text === 'none') {
    return 0
  }
  const values = text.slice(text.indexOf('(') + 1, -1).split(',').map(Number)
  const x = values.length === 16 ? values[12] : values[4]
  return Number.isFinite(x) ? x : 0
}

/** 起点落在横向可滚元素里（代码块、宽表格）就让给它自己横滚，本次手势不接管 */
const inHorizontalScroller = (target: EventTarget | null) => {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    if (/auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1) {
      return true
    }
  }
  return false
}

/**
 * 起点是否落在文字输入控件上（清单与理由见 swipeGesture.ts 的 SWIPE_BLOCKED_SELECTOR）。
 * 一句话：输入框横跨左半屏，抢走它的 pointerdown 就等于让人点不进去。
 */
const inTextField = (target: EventTarget | null) => {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    if (element.matches(SWIPE_BLOCKED_SELECTOR)) {
      return true
    }
  }
  return false
}

/** 触摸用 Touch.identifier，鼠标为 null；推进逻辑在 swipeGesture.ts 的 nextDrag */
type Drag = DragState & { touchId: number | null }

/**
 * 抽屉的滑动手势绑定层。**是否挂载手势只看输入设备，不看窗口宽度**（`useSwipeGestureEnabled`，
 * 口径在 `app/deviceMode.ts`）：触屏（或 APK 壳内 WebView）才挂载；鼠标哪怕窗口只有 320px 宽也不挂载，
 * 于是「电脑版拖窄 / 分屏 / 小窗时鼠标右滑拉出历史对话」不再可能，历史对话只走顶栏三条杠。
 *
 * 手势本身（触屏路径）口径一字未改：
 * - 对话窗内起点落在**左半屏**、向右滑 → 拉开；
 * - 抽屉（或遮罩）上起点落在**右半屏**、向左滑 → 返回对话；
 * 拖动中只写 inline transform / opacity（不做每帧 setState），
 * 松手按「横向位移 > 视口宽度 1/3」定目标，剩下的距离交给 CSS transition 补间，绝不半开停住。
 * 触摸走 touch 事件（保住正文纵向滚动与代码块横滚），鼠标走 pointer 事件 + capture。
 *
 * 手势关着时这里**照旧**负责抽屉的开合补间与状态同步（三条杠、点遮罩、切会话都要用它），
 * 所以不能整段 effect 跳过，只能既不挂手势监听、也让 `canStartGesture` 直接判否。
 */
export const useSwipeDrawer = () => {
  const drawerRef = useRef<HTMLDivElement>(null)
  const maskRef = useRef<HTMLDivElement>(null)
  const gestureEnabled = useSwipeGestureEnabled()

  useLayoutEffect(() => {
    const drawer = drawerRef.current
    const mask = maskRef.current
    if (!drawer || !mask) {
      return
    }

    let drag: Drag | null = null
    let frame = 0
    let latestX = 0
    let clickTimer = 0
    let released = false

    const width = () => drawer.offsetWidth || drawer.getBoundingClientRect().width || 1

    const paint = (x: number) => {
      drawer.style.transform = `translateX(${x}px)`
      mask.style.opacity = String(clamp((x + width()) / width(), 0, 1))
    }

    /** 无动画定位（首次挂载、改屏宽），避免从 translateX(0) 滑出来闪一下 */
    const snap = (opened: boolean) => {
      drawer.classList.add(styles.dragging)
      mask.classList.add(styles.dragging)
      paint(opened ? 0 : -width())
      void drawer.offsetWidth
      drawer.classList.remove(styles.dragging)
      mask.classList.remove(styles.dragging)
    }

    /** 带动画定位：先回流一次，让浏览器以当前位置为补间起点（否则同帧改 transform 不产生过渡），松手不回弹 */
    const glide = (x: number) => {
      drawer.classList.remove(styles.dragging)
      mask.classList.remove(styles.dragging)
      void drawer.offsetWidth
      paint(x)
    }

    const stop = () => {
      document.removeEventListener('touchmove', onTouchMove, true)
      document.removeEventListener('touchend', onTouchEnd, true)
      document.removeEventListener('touchcancel', onTouchEnd, true)
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
      window.removeEventListener('dragstart', swallowDrag, true)
    }

    /** 放弃 / 结束当前手势，只清标记与监听（结束时抽屉停在当前位置，由 release / syncOpen 收尾） */
    const cancel = () => {
      drag = null
      stop()
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      drawer.classList.remove(styles.dragging)
      mask.classList.remove(styles.dragging)
    }

    /** 松手 / 被打断都走这里：按「1/2 视口宽度」定开合，再补间到端点，绝不半开停住 */
    const release = () => {
      const current = drag
      cancel()
      if (!current || !current.active) {
        return
      }
      const target = resolveSwipe(
        current.startX,
        dragDistance(current),
        viewportWidth(),
        current.dir,
        useMobileSider.getState().open
      )
      if (target.open !== useMobileSider.getState().open) {
        if (target.open) {
          openMobileSider()
        } else {
          closeMobileSider()
        }
      }
      glide(target.open ? 0 : -width())
      released = true
      window.clearTimeout(clickTimer)
      clickTimer = window.setTimeout(() => {
        released = false
      }, CLICK_GUARD)
    }

    /** 状态被别处改动（点遮罩、切会话、旋转）：把手势按新状态收尾，再补间 */
    const syncOpen = (opened: boolean) => {
      cancel()
      glide(opened ? 0 : -width())
    }

    /** 拖动 / 松手后这段时间内吞掉浏览器补发的原生拖拽，避免误选正文 */
    const swallowDrag = (event: Event) => {
      event.preventDefault()
    }

    let selectionGuard = 0
    /** 鼠标拖动期间压住文本选中（拖动结束 / 卸载时清掉） */
    const swallowSelection = () => {
      window.clearTimeout(selectionGuard)
      document.body.style.userSelect = 'none'
      selectionGuard = window.setTimeout(() => {
        document.body.style.userSelect = ''
      }, CLICK_GUARD)
    }

    /** 起手准入：**手势没挂载（鼠标 / 触控笔）就直接判否**——不 preventDefault、不接管拖动、
     *  不写跟手 transform，正文的文本选中与点击全部交回浏览器；
     *  其余条件：状态不对、起手点不在该方向的半屏（拉开=左半屏 / 返回=右半屏）、
     *  落在横滚元素或文字输入控件里，都不接管 */
    const canStartGesture = (dir: SwipeDir, x: number, target: EventTarget | null) => {
      if (!gestureEnabled) {
        return false
      }
      const isOpen = useMobileSider.getState().open
      if (dir === 'open' ? isOpen : !isOpen) {
        return false
      }
      if (!isInSwipeStartZone(dir, x, viewportWidth())) {
        // 起手点不在该方向的半屏：这次手势完全不属于抽屉
        return false
      }
      return !inHorizontalScroller(target) && !inTextField(target)
    }

    const beginGesture = (dir: SwipeDir, x: number, y: number, target: EventTarget | null, touchId: number | null) => {
      if (!canStartGesture(dir, x, target)) {
        return false
      }
      drag = { ...createDrag(dir, x, y), width: width(), touchId }
      window.clearTimeout(clickTimer)
      released = false
      document.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
      document.addEventListener('touchend', onTouchEnd, true)
      document.addEventListener('touchcancel', onTouchEnd, true)
      window.addEventListener('pointermove', onPointerMove, true)
      window.addEventListener('pointerup', onPointerUp, true)
      window.addEventListener('pointercancel', onPointerUp, true)
      window.addEventListener('dragstart', swallowDrag, true)
      return true
    }

    /**
     * 跟手位移推进（判定本身是 swipeGesture.ts 的纯函数）：
     * 纵向占优就让给正文滚动，横向占优才接管。
     * 返回 true 表示这次移动已经由抽屉接管（调用方据此决定是否阻止默认行为）。
     */
    const advanceGesture = (x: number, y: number) => {
      const current = drag
      if (!current) {
        return false
      }
      const wasActive = current.active
      const next = nextDrag(current, x, y, width(), readX(drawer))
      if (next === 'cancel') {
        cancel()
        return false
      }
      if (next === null) {
        return false
      }
      drag = { ...current, ...next }
      if (!wasActive) {
        drawer.classList.add(styles.dragging)
        mask.classList.add(styles.dragging)
        // 鼠标拖动只可能选中文字，直接吞掉
        if (current.touchId === null) {
          swallowSelection()
        }
      }
      latestX = drag.x
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          paint(latestX)
        })
      }
      return true
    }

    const onTouchStart = (event: TouchEvent, dir: SwipeDir) => {
      if (event.touches.length !== 1) {
        drag = null
        return
      }
      const touch = event.touches[0]
      beginGesture(dir, touch.clientX, touch.clientY, event.target, touch.identifier)
    }

    const onTouchMove = (event: TouchEvent) => {
      const current = drag
      if (!current || current.touchId === null) {
        return
      }
      const touch = Array.from(event.touches).find((item) => item.identifier === current.touchId)
      if (!touch) {
        return
      }
      // 接管之后才阻止默认行为，纵向滚动 / 横滚元素完全不受影响
      if (advanceGesture(touch.clientX, touch.clientY)) {
        event.preventDefault()
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      const current = drag
      if (!current) {
        return
      }
      if (
        current.touchId !== null &&
        event.type !== 'touchcancel' &&
        Array.from(event.touches).some((item) => item.identifier === current.touchId)
      ) {
        // 抬起的不是参与手势的那根手指（多指）：不动它，继续跟
        return
      }
      release()
    }

    const onPointerDown = (event: PointerEvent, dir: SwipeDir) => {
      // 触摸已经有 touchstart 这条路径（保住纵向滚动），指针这条只服务鼠标 / 触控笔
      if (event.pointerType === 'touch' || event.button !== 0) {
        return
      }
      if (!beginGesture(dir, event.clientX, event.clientY, event.target, null)) {
        return
      }
      event.preventDefault()
      try {
        ;(event.target as Element)?.setPointerCapture?.(event.pointerId)
      } catch {
        // 目标可能已经不在文档里，退化成 window 监听（已经挂上了）
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      const current = drag
      if (!current || current.touchId !== null) {
        return
      }
      if (advanceGesture(event.clientX, event.clientY)) {
        event.preventDefault()
      }
    }

    const onPointerUp = (event: PointerEvent) => {
      const current = drag
      if (!current || current.touchId !== null) {
        return
      }
      if (event.type === 'pointerup') {
        try {
          ;(event.target as Element)?.releasePointerCapture?.(event.pointerId)
        } catch {
          // 没捕获成功过，忽略
        }
      }
      release()
    }

    const onDrawerTouchStart = (event: TouchEvent) => onTouchStart(event, 'close')
    const onEdgeTouchStart = (event: TouchEvent) => onTouchStart(event, 'open')
    const onDrawerPointerDown = (event: PointerEvent) => onPointerDown(event, 'close')
    const onEdgePointerDown = (event: PointerEvent) => onPointerDown(event, 'open')
    const onResize = () => {
      if (drag) {
        cancel()
      }
      syncOpen(useMobileSider.getState().open)
    }
    /** 抽屉列表：滑动刚结束时吞掉这次 click，避免点选到会话 */
    const onListClick = (event: MouseEvent) => {
      if (released) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    /** 页面切走（后台、锁屏）时把手势按当前状态收尾，不留半开 */
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        release()
      }
    }

    snap(useMobileSider.getState().open)
    const unsubscribe = useMobileSider.subscribe((state) => syncOpen(state.open))
    drawer.addEventListener('click', onListClick, true)
    mask.addEventListener('click', onListClick, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    document.addEventListener('visibilitychange', onVisibilityChange)
    // 手势监听（起手事件）只在触屏 / 壳内 WebView 下挂：鼠标路径一个监听都不挂，
    // 这样 document 上的捕获阶段根本不存在「抽屉」这个消费者（鼠标拖窄窗口也滑不出抽屉）。
    if (gestureEnabled) {
      document.addEventListener('touchstart', onEdgeTouchStart, true)
      document.addEventListener('pointerdown', onEdgePointerDown, true)
      drawer.addEventListener('touchstart', onDrawerTouchStart)
      drawer.addEventListener('pointerdown', onDrawerPointerDown)
      mask.addEventListener('touchstart', onDrawerTouchStart)
      mask.addEventListener('pointerdown', onDrawerPointerDown)
    }

    return () => {
      unsubscribe()
      cancel()
      window.clearTimeout(clickTimer)
      window.clearTimeout(selectionGuard)
      document.body.style.userSelect = ''
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      document.removeEventListener('touchstart', onEdgeTouchStart, true)
      document.removeEventListener('pointerdown', onEdgePointerDown, true)
      drawer.removeEventListener('touchstart', onDrawerTouchStart)
      drawer.removeEventListener('pointerdown', onDrawerPointerDown)
      drawer.removeEventListener('click', onListClick, true)
      mask.removeEventListener('touchstart', onDrawerTouchStart)
      mask.removeEventListener('pointerdown', onDrawerPointerDown)
      mask.removeEventListener('click', onListClick, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    // 输入设备口径翻转（插拔触屏 / 模拟器改媒体特性）时重挂一次；snap + syncOpen 会把抽屉归位
  }, [gestureEnabled])

  return { drawerRef, maskRef }
}
