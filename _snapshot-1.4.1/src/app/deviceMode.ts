/**
 * 「输入设备」与「窗口宽度」是**两个独立口径**（第 23 节那族病根的正式版）：
 *
 * - **宽度**只决定布局：窄窗口要紧凑布局、侧栏收成抽屉（CSS 媒体查询那条线）。
 * - **输入设备**只决定手势与按键：鼠标不该能侧滑拉出抽屉，触屏才该能。
 *
 * 旧实现把「窗口窄」当成「手机」，于是桌面浏览器把窗口拖窄 / 分屏 / 小窗时用鼠标右滑
 * 也能拉出历史对话。用户口径：**电脑版不要滑动**，历史对话走三条杠按钮。
 *
 * 这里只有纯函数：不碰 window、不碰 matchMedia，Node 里可以直接逐条断言。
 */

/** 手势挂载要的输入事实（全部由调用方读好后传进来，便于离线断言） */
export type SwipeGestureEnv = {
  /** `(hover: none) and (pointer: coarse)` 的读数：粗指针 + 没有 hover = 靠手指操作 */
  touchInput: boolean
  /** 是否跑在 APK 壳的 WebView 里（UA 带 「; wv）」或注入了 `AndroidHost`） */
  webViewLike?: boolean
  /**
   * 视口宽度：**刻意不参与判定**，收进来只是让断言能证明「同一函数在 390 与 2560 下结果相同」。
   * 谁以后拿它做条件，`_test/gesture-drawer.test.ts` 的宽度无关性断言会立刻判红。
   */
  viewportWidth?: number
}

/**
 * 该不该挂载侧滑手势：**只看是不是触屏**（外加「壳内 WebView」这道保险），与窗口宽度无关。
 *
 * - 手机（触屏 + 窄）→ true；平板 / 手机横屏（触屏 + 宽）→ **仍然 true**；
 * - 电脑（鼠标，哪怕窗口只有 320px 宽）→ **false**：右滑不许拉出历史对话，
 *   入口只剩顶栏三条杠（窄窗）与常驻侧栏 / 展开按钮（宽窗）。
 * 壳内 WebView 一并放行：APK 里必然是触屏设备，个别 ROM 的 WebView 会把媒体特性报成 hover/fine，
 * 那种情况下把手机的手势判没了才是真正的回归。
 */
export const shouldEnableSwipeGesture = (env: SwipeGestureEnv): boolean =>
  env.touchInput === true || env.webViewLike === true

/** 侧栏形态要的输入事实 */
export type LayoutModeEnv = {
  /** 宽度媒体查询的读数（窄窗口）：来自 `not all and (min-width: 768px)` */
  viewportNarrow: boolean
  /** 同 `SwipeGestureEnv.touchInput` */
  touchInput: boolean
}

/**
 * 该走「抽屉 + 三条杠」形态，还是「常驻侧栏」形态。
 *
 * 窄窗口**或**触屏设备走抽屉：窄窗是紧凑布局的要求（鼠标也能点三条杠，第 23 节已经修好那条），
 * 触屏则是因为侧滑手势只挂在抽屉上 —— 手机横屏（宽度 ≥768）与平板转屏时把侧栏常驻铺开，
 * 既挤掉正文，又让已经验收的侧滑手势凭空消失。
 * 触屏这一路**不看宽度**，所以不会再把「鼠标 + 窄窗」当成「触屏 + 窄窗」。
 */
export const shouldUseDrawerLayout = (env: LayoutModeEnv): boolean =>
  env.viewportNarrow === true || env.touchInput === true
