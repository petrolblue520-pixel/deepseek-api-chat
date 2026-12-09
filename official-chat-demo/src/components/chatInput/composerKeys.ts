/**
 * 输入框的按键与提交口径（纯函数，不碰 DOM，可离线断言）。
 *
 * 口径（与 UserMessage 编辑框的先例一致）：
 * - 只在回车时考虑发送；
 * - 输入法组字期间（中文 / 日文 IME）一律不发送——回车是选词，不能被当成发送或断行；
 * - **触屏设备**（软键盘，`useIsTouchInput`）回车**只换行**，发送只能点发送按钮（移动端惯例）；
 * - 其余（鼠标 / 触控板 + 物理键盘）：回车发送，Shift+回车 / Ctrl+回车换行。
 *
 * 这里判的是**输入设备**，不是窗口宽度：桌面浏览器把窗口拖到 768px 以下时布局会切成移动端
 * （`useIsMobile` 为 true），但用户手里还是鼠标 + 物理键盘，回车必须照发 —— 之前把两者混用，
 * 表现为「窗口不最大化时回车发不出去」。
 */
export type ComposerKeyEvent = {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  /** KeyboardEvent.isComposing：标准字段，组字期间为 true */
  isComposing?: boolean
  /** Safari / 旧 WebKit 组字期间 keyCode 固定是 229，作为兜底 */
  keyCode?: number
  /** 触屏为主、靠软键盘输入的设备（useIsTouchInput 的读数）；**不是**「窗口窄」 */
  touchInput: boolean
}

/** 输入法组字中：isComposing 为主，keyCode 229 兜底（有的浏览器组字时不置 isComposing） */
export const isImeComposing = (event: { isComposing?: boolean; keyCode?: number }): boolean =>
  event.isComposing === true || event.keyCode === 229

/** 这一次回车该不该发送（触屏恒为 false → 不 preventDefault，交给浏览器插入换行） */
export const shouldSendOnComposerKey = (event: ComposerKeyEvent): boolean => {
  if (event.key !== 'Enter') {
    return false
  }
  if (isImeComposing(event)) {
    return false
  }
  if (event.touchInput) {
    return false
  }
  return !event.shiftKey && !event.ctrlKey
}

/** 输入框当前能否提交：附件在传、正在生成、导入历史都发不了；与平台无关，手机端点按钮就能发 */
export const canSubmitComposer = (state: {
  importingHistory: boolean
  streaming: boolean
  draftReady: boolean
}): boolean => !state.importingHistory && !state.streaming && state.draftReady
