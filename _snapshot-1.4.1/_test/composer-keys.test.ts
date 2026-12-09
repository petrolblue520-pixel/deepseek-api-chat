/**
 * 输入框按键口径的离线断言（纯函数，不碰 DOM / 不碰浏览器）：
 * 1. **触屏端**（软键盘，touchInput）回车一律只换行（不发送），Shift+回车 / Ctrl+回车同样不发送；
 * 2. 鼠标键盘端回车发送、Shift+回车 / Ctrl+回车换行（保持原有行为）；
 * 3. 输入法组字期间（isComposing / keyCode 229）的回车不发送、不被误判；
 * 4. 触屏端的发送出口是发送按钮：提交闸门 canSubmitComposer 与「回车是否发送」完全解耦。
 *
 * 注意口径判的是**输入设备**而不是窗口宽度：桌面浏览器把窗口拖到 768px 以下时布局会切成移动端，
 * 但用户手里还是鼠标 + 物理键盘，回车必须照发（回归过：窗口不最大化时回车发不出去）。
 * 「窄窗口」这件事由 useIsMobile 管布局，回车口径只认 useIsTouchInput，两者不共用读数。
 */
import {
  canSubmitComposer,
  isImeComposing,
  shouldSendOnComposerKey,
  type ComposerKeyEvent,
} from '../src/components/chatInput/composerKeys.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

/** touchInput=false 就是鼠标 / 触控板 + 物理键盘（含把窗口拖窄的桌面浏览器） */
const enter = (patch: Partial<ComposerKeyEvent> = {}): ComposerKeyEvent => ({
  key: 'Enter',
  shiftKey: false,
  ctrlKey: false,
  isComposing: false,
  keyCode: 13,
  touchInput: false,
  ...patch,
})

console.log('\n[composer-keys]')

// ---------- 鼠标键盘：回车发送，Shift / Ctrl+回车换行 ----------
assert(shouldSendOnComposerKey(enter()) === true, '鼠标键盘端裸回车发送（行为未变）')
assert(
  shouldSendOnComposerKey(enter({ shiftKey: true })) === false,
  '鼠标键盘端 Shift+回车不发送（交给浏览器换行）'
)
assert(
  shouldSendOnComposerKey(enter({ ctrlKey: true })) === false,
  '鼠标键盘端 Ctrl+回车不发送（与消息编辑框先例一致）'
)

// ---------- 触屏：回车只换行 ----------
assert(shouldSendOnComposerKey(enter({ touchInput: true })) === false, '触屏端回车不发送（只换行）')
assert(
  shouldSendOnComposerKey(enter({ touchInput: true, shiftKey: true })) === false,
  '触屏端 Shift+回车同样不发送'
)
assert(
  shouldSendOnComposerKey(enter({ touchInput: true, ctrlKey: true })) === false,
  '触屏端 Ctrl+回车不发送'
)

// ---------- 输入法组字：一律不发送 ----------
assert(
  shouldSendOnComposerKey(enter({ isComposing: true })) === false,
  '鼠标键盘端组字中的回车不发送（isComposing）'
)
assert(
  shouldSendOnComposerKey(enter({ isComposing: undefined, keyCode: 229 })) === false,
  '只有 keyCode 229（Safari 组字）时也不发送'
)
assert(
  shouldSendOnComposerKey(enter({ touchInput: true, isComposing: true })) === false,
  '触屏端组字中的回车不发送'
)
assert(
  shouldSendOnComposerKey(enter({ shiftKey: true, isComposing: true })) === false,
  '组字中按 Shift+回车也不发送'
)
assert(
  shouldSendOnComposerKey(enter({ isComposing: undefined, keyCode: 229, touchInput: true })) === false,
  '触屏端 keyCode 229 兜底同样不发送'
)

// ---------- 非回车按键不参与 ----------
const otherKeys = ['a', 'Escape', 'ArrowUp', 'Process']
assert(
  otherKeys.every((key) => shouldSendOnComposerKey(enter({ key })) === false),
  '非回车按键不会触发发送（含 IME 的 Process 键）'
)

// ---------- 穷举：唯一的 true 是「鼠标键盘 + 无修饰键 + 非组字 + 回车」 ----------
const composingStates = [
  { isComposing: false, keyCode: 13 },
  { isComposing: true, keyCode: 13 },
  { isComposing: undefined, keyCode: 229 },
]
const combinations: { event: ComposerKeyEvent; expected: boolean }[] = []
for (const key of ['Enter', 'a']) {
  for (const shiftKey of [false, true]) {
    for (const ctrlKey of [false, true]) {
      for (const state of composingStates) {
        for (const touchInput of [false, true]) {
          combinations.push({
            event: enter({ key, shiftKey, ctrlKey, touchInput, ...state }),
            expected: key === 'Enter' && !shiftKey && !ctrlKey && !touchInput && state.isComposing === false,
          })
        }
      }
    }
  }
}
const wrong = combinations.filter(
  ({ event, expected }) => shouldSendOnComposerKey(event) !== expected
)
assert(
  wrong.length === 0 && combinations.length === 48,
  `穷举 ${combinations.length} 种组合：只有「鼠标键盘 + 无修饰键 + 非组字 + 回车」才发送（不符 ${wrong.length} 例）`
)
assert(
  combinations.filter(({ event }) => shouldSendOnComposerKey(event) && event.touchInput).length === 0,
  '穷举里触屏端没有任何一种组合会发送'
)

// ---------- isImeComposing 的三条口径 ----------
assert(isImeComposing({ isComposing: true }) === true, 'isImeComposing：isComposing=true 判定为组字中')
assert(isImeComposing({ keyCode: 229 }) === true, 'isImeComposing：keyCode 229 判定为组字中')
assert(
  isImeComposing({ isComposing: false, keyCode: 13 }) === false,
  'isImeComposing：正常回车不算组字'
)

// ---------- 触屏端的发送出口是按钮：提交闸门与回车口径解耦 ----------
const ready = { importingHistory: false, streaming: false, draftReady: true }
assert(canSubmitComposer(ready) === true, '触屏端发送按钮仍可发送（提交闸门打开）')
assert(
  shouldSendOnComposerKey(enter({ touchInput: true })) === false && canSubmitComposer(ready) === true,
  '触屏端回车不发送、但发送按钮可用：唯一出口是按钮'
)
assert(
  canSubmitComposer({ ...ready, importingHistory: true }) === false,
  '导入历史时发送按钮不可用（口径未变）'
)
assert(canSubmitComposer({ ...ready, streaming: true }) === false, '正在生成时发送按钮不可用（口径未变）')
assert(canSubmitComposer({ ...ready, draftReady: false }) === false, '附件还在上传时发送按钮不可用（口径未变）')

console.log('\n[composer-keys] 全部通过\n')
