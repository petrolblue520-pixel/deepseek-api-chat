/**
 * 移动端抽屉手势的**纯判定口径**（不碰 DOM、不碰 React，可在 Node 里离线断言）。
 *
 * 两个手势的方向 + 起手区 + 提交距离都在这里，只改这一个文件就能调手感：
 * 1. 拉开历史菜单栏：起手点在**左半屏**（x0 < 0.5W），向右滑；
 * 2. 返回当前对话：起手点在**右半屏**（x0 >= 0.5W），向左滑；
 * 两个方向的**提交距离都是「严格大于视口宽度的 1/3」**，松手时才提交，没到阈值一律回弹。
 * 边界一律严格不等：x0 正好 = 0.5W 不算左半屏（算右半屏）；位移正好 = 1/3W 不提交。
 * 跟手位移只写 transform，阈值判定全部走这里，别把数字散落到事件回调里。
 */

/** 当前手势方向：open = 在对话窗里右滑拉开历史菜单栏，close = 在抽屉上左滑返回对话 */
export type SwipeDir = 'open' | 'close'

/** 每个方向占半个屏幕：左半屏拉开、右半屏返回（严格不等，见 isInSwipeStartZone） */
export const SWIPE_START_ZONE = 0.5

/** 松手提交阈值：横向位移必须**严格大于**视口宽度的 1/3 */
export const COMMIT_RATIO = 1 / 3

/** 位移超过此值且横向占优才接管手势，之前完全不拦截，纵向交给正文滚动 */
export const DIRECTION_SLOP = 8

/**
 * 起手点落在这些元素里时**一律不接管手势**（输入框 / 编辑框 / 下拉 / 可编辑区）。
 *
 * 两个方向都要拦，原因都是「别抢走输入」：
 * - **拉开**的起手区是左半屏，而输入框横跨左半屏。鼠标路径在 pointerdown 里就 `preventDefault()`
 *   （为了跟手拖动不选中文字），这会挡掉浏览器默认聚焦 —— 用户看到的是
 *   「窗口不最大化（移动布局）时点输入框进不去、打不了字」；触摸路径按下不拦，但手指横抖
 *   超过 8px 就被判成横滑，那次点击的聚焦同样没了；
 * - **返回**的起手区在抽屉上，抽屉里有会话搜索框，理由和上面一样。
 * 起手点仍可在正文 / 空白处（手势本来就用这些地方）。
 */
export const SWIPE_BLOCKED_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="textbox"]'

/** 视口宽度归一化：非法 / 未测量一律按 0 处理，后面所有判定都会因此拒绝接管 */
const widthOf = (viewportWidth: number) => (Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0)

/** 该方向要求的起手区间（视口宽度比例，左闭右开 / 右侧含 0.5W） */
export const startZoneOf = (dir: SwipeDir) =>
  dir === 'open' ? { from: 0, to: SWIPE_START_ZONE } : { from: SWIPE_START_ZONE, to: 1 }

/**
 * 起手点是否落在该方向的半屏区间里。
 * 严格不等：x0 = 0.5W 不算左半屏（open=false），但算右半屏（close=true）。
 */
export const isInSwipeStartZone = (dir: SwipeDir, startX: number, viewportWidth: number) => {
  const width = widthOf(viewportWidth)
  if (width <= 0) {
    return false
  }
  return dir === 'open' ? startX < width * SWIPE_START_ZONE : startX >= width * SWIPE_START_ZONE
}

/** 兼容旧名：拉开方向的起手区（就是左半屏） */
export const isInOpenStartZone = (startX: number, viewportWidth: number) =>
  isInSwipeStartZone('open', startX, viewportWidth)

/** 起手区的像素边界：open 是左半屏宽（0.5W），close 是右半屏的起点（0.5W） */
export const startLimit = (dir: SwipeDir, viewportWidth: number) =>
  widthOf(viewportWidth) * (dir === 'open' ? SWIPE_START_ZONE : SWIPE_START_ZONE)

/** 拉开方向的起手区像素宽度，给断言与调试读数用 */
export const openStartLimit = (viewportWidth: number) => startLimit('open', viewportWidth)

/** 松手提交阈值（px）：视口宽度的 1/3 */
export const commitDistance = (viewportWidth: number) => widthOf(viewportWidth) * COMMIT_RATIO

/** 位移是否达到提交距离（严格大于：正好 1/3W 不提交） */
export const reachesCommit = (dx: number, viewportWidth: number) =>
  Math.abs(dx) > commitDistance(viewportWidth)

export type SwipeResolution = {
  /** 是否由本次滑动提交（true = 松手后按目标状态收尾，false = 回弹） */
  commit: boolean
  /** 提交后的目标状态；未提交时等于起始状态 */
  open: boolean
  /** 本次滑动是否有资格参与判定（方向或起手区不对时为 false） */
  intent: boolean
  /** 松手时的横向位移 */
  distance: number
}

/**
 * 松手时判定。
 * - dir='open'：右滑 + 起手在左半屏才有资格；
 * - dir='close'：左滑 + 起手在右半屏才有资格（左半屏起手向左滑**不会**返回）；
 * - 位移严格大于 1/3W 才提交，否则回弹到起始状态。
 */
export const resolveSwipe = (
  startX: number,
  dx: number,
  viewportWidth: number,
  dir: SwipeDir,
  open: boolean
): SwipeResolution => {
  const width = widthOf(viewportWidth)
  const rightward = dx > 0
  const directionOk = dir === 'open' ? rightward : !rightward
  const intent = directionOk && isInSwipeStartZone(dir, startX, width)
  const commit = intent && reachesCommit(dx, width)
  return { commit, open: commit ? dir === 'open' : open, intent, distance: dx }
}

/** 跟手拖动的状态（由 hook 持有，推进逻辑全在这里，方便离线断言） */
export type DragState = {
  /** 手势方向 */
  dir: SwipeDir
  startX: number
  startY: number
  /** 接管那一刻的 dx，之后按增量跟手 */
  anchor: number
  /** 接管那一刻抽屉的真实位置 */
  baseX: number
  /** 接管那一刻的抽屉宽度 */
  width: number
  /** 当前 translateX */
  x: number
  /** 是否已经接管（接管之前纵向占优就让给正文滚动） */
  active: boolean
}

export const createDrag = (dir: SwipeDir, startX: number, startY: number): DragState => ({
  dir,
  startX,
  startY,
  anchor: 0,
  baseX: 0,
  width: 0,
  x: 0,
  active: false,
})

/**
 * 推进一次滑动。返回：
 * - null：这次移动还不足以接管（或方向不对），调用方不要阻止默认行为；
 * - 'cancel'：纵向占优，这次手势彻底让给正文滚动 / 选词；
 * - 新的拖动状态：已经接管，按增量跟手（调用方据此阻止默认行为）。
 */
export const nextDrag = (drag: DragState, x: number, y: number, drawerWidth: number, baseX: number) => {
  const dx = x - drag.startX
  const dy = y - drag.startY
  let next = drag
  if (!next.active) {
    // 纵向占优：这次手势交给正文滚动 / 选词，抽屉不参与
    if (Math.abs(dy) > DIRECTION_SLOP && Math.abs(dy) >= Math.abs(dx)) {
      return 'cancel' as const
    }
    if (Math.abs(dx) <= DIRECTION_SLOP || Math.abs(dx) <= Math.abs(dy)) {
      return null
    }
    if ((next.dir === 'open' && dx <= 0) || (next.dir === 'close' && dx >= 0)) {
      return null
    }
    next = { ...next, active: true, anchor: dx, width: drawerWidth, baseX, x: baseX }
  }
  // 这里记录**真实位移**（不夹取），夹取只发生在写 transform 的 drawerOffset；
  // 否则「拖到边界后继续滑」会把松手位移算少，阈值判定跟着失真。
  return { ...next, x: next.baseX + dx - next.anchor }
}

/** 松手时的横向位移（接管之后按增量算，接管之前的位移不计） */
export const dragDistance = (drag: DragState) => drag.x - drag.baseX + drag.anchor

/**
 * 拖动跟手：把「当前横向位移」换算成抽屉的 translateX。
 * 关闭态停在 -width、打开态停在 0，两端夹住，不允许拖出界。
 */
export const drawerOffset = (openX: number, drawerWidth: number) => {
  if (!Number.isFinite(drawerWidth) || drawerWidth <= 0) {
    return 0
  }
  return openX < -drawerWidth ? -drawerWidth : openX > 0 ? 0 : openX
}
