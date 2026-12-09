/**
 * 会话消息的渲染窗口。
 *
 * 导入来的历史动辄几千上万条，而消息列表不做虚拟化 —— 一次把整条会话挂载出来，
 * 实测 12000 条就要 8.4s 主线程时间 / 11.2s 帧空档、26.6 万 DOM 节点、284MB 堆，
 * 浏览器直接报「此页面没有响应」。这里只渲染末尾一屏，更早的内容留在 store 与库里，
 * 由用户点「显示更早的消息」按屏往前翻。
 *
 * 只有超长会话才走窗口：条数不超过一屏时 `tailMessages` 原样返回，行为与不分窗时完全一致。
 */

/** 首屏渲染的末尾条数 */
export const MESSAGE_WINDOW_SIZE = 150
/** 每次「显示更早的消息」往前翻的条数 */
export const MESSAGE_WINDOW_STEP = 150
/** 跳转定位时在目标下方多留几条，免得命中的消息贴在最上沿 */
export const MESSAGE_WINDOW_JUMP_PAD = 3

/** 取末尾 count 条；不足一屏时原样返回（同一个数组引用，普通会话不多一次拷贝） */
export const tailMessages = <T>(messages: T[], count: number): T[] =>
  count >= messages.length ? messages : messages.slice(-Math.max(1, count))

/** 被窗口挡在渲染之外的条数 */
export const hiddenMessageCount = (total: number, count: number): number =>
  total - Math.max(0, Math.min(total, count))

/** 往前翻一屏之后的窗口大小（不超过总数） */
export const growWindowCount = (
  current: number,
  total: number,
  step = MESSAGE_WINDOW_STEP
): number => Math.max(0, Math.min(total, current + step))

/** 让第 index 条落进窗口所需的窗口大小；index < 0（不在当前分支上）时保持整窗 */
export const windowCountForIndex = (total: number, index: number): number =>
  index < 0 ? total : Math.min(total, total - index + MESSAGE_WINDOW_JUMP_PAD)
