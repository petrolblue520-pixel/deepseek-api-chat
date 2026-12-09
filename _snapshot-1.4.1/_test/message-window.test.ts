/**
 * 消息列表渲染窗口的离线断言。
 *
 * 只测纯函数（窗口怎么切、翻页怎么长、跳转要多大窗口），不碰 DOM；
 * 组件里的接线（按钮、滚动锚定、跳转扩窗）由 `_shots/freeze-window-check.mjs` 在真浏览器里验。
 */
import {
  MESSAGE_WINDOW_JUMP_PAD,
  MESSAGE_WINDOW_SIZE,
  MESSAGE_WINDOW_STEP,
  growWindowCount,
  hiddenMessageCount,
  tailMessages,
  windowCountForIndex,
} from '../src/components/messages/messageWindow.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

console.log('\n[message-window] 超长会话只渲染末尾一屏')

const ids = (count: number) => Array.from({ length: count }, (_, index) => `m${index}`)

// ---------- 1. 普通会话：原样返回，行为与不分窗时完全一致 ----------
const short = ids(10)
assert(tailMessages(short, MESSAGE_WINDOW_SIZE) === short, '不超过一屏时原样返回（不复制、不切片）')
assert(hiddenMessageCount(10, MESSAGE_WINDOW_SIZE) === 0, '不超过一屏时不隐藏任何消息')
assert(hiddenMessageCount(10, 10) === 0, '窗口刚好等于总数时不隐藏')
assert(hiddenMessageCount(0, MESSAGE_WINDOW_SIZE) === 0, '空会话不出现负数')

// ---------- 2. 长会话：只给末尾连续一屏，最后一条仍是最后一条 ----------
const long = ids(5000)
const tail = tailMessages(long, MESSAGE_WINDOW_SIZE)
assert(tail.length === MESSAGE_WINDOW_SIZE, `5000 条只渲染末尾 ${MESSAGE_WINDOW_SIZE} 条`)
assert(tail[0] === 'm4850' && tail.at(-1) === 'm4999', '窗口是末尾连续一段，最后一条（流式那条）仍在')
assert(
  hiddenMessageCount(5000, MESSAGE_WINDOW_SIZE) === 5000 - MESSAGE_WINDOW_SIZE,
  '隐藏条数 = 总数 - 窗口'
)

// ---------- 3. 往前翻：一次一屏，封顶到总数 ----------
assert(
  growWindowCount(MESSAGE_WINDOW_SIZE, 5000) === MESSAGE_WINDOW_SIZE + MESSAGE_WINDOW_STEP,
  '翻一次多一屏'
)
assert(
  tailMessages(long, growWindowCount(MESSAGE_WINDOW_SIZE, 5000)).length ===
    MESSAGE_WINDOW_SIZE + MESSAGE_WINDOW_STEP,
  '翻一次后渲染条数跟着涨'
)
assert(growWindowCount(4900, 5000) === 5000, '翻到总数就封顶')
assert(growWindowCount(5000, 5000) === 5000, '已经在顶部时不再增长')

// ---------- 4. 跳转定位：目标在窗口外时先扩窗，且刚好带一点下方留白 ----------
const hidden = hiddenMessageCount(5000, MESSAGE_WINDOW_SIZE)
assert(
  windowCountForIndex(5000, hidden - 1) === 5000 - (hidden - 1) + MESSAGE_WINDOW_JUMP_PAD,
  '目标落在窗口外一条时，窗口扩到「目标 + 留白」'
)
assert(windowCountForIndex(5000, hidden - 1) > 5000 - (hidden - 1), '扩出来的窗口确实包含目标')
assert(windowCountForIndex(5000, 0) === 5000, '目标是第一条时要能渲染整条会话')
assert(windowCountForIndex(5000, 4999) === 1 + MESSAGE_WINDOW_JUMP_PAD, '目标是最后一条时只需末尾几条')
assert(windowCountForIndex(5000, -1) === 5000, '目标不在当前分支上（index < 0）时保持整窗，交给切分支那条路径')
assert(windowCountForIndex(3, 1) === 3, '总数比窗口还小时不越界')

// ---------- 5. 退化输入 ----------
assert(tailMessages([], MESSAGE_WINDOW_SIZE).length === 0, '空数组不抛异常')
assert(tailMessages(ids(1), MESSAGE_WINDOW_SIZE).length === 1, '只有一条时原样返回')
assert(hiddenMessageCount(5000, 0) === 5000, '窗口为 0 时全部隐藏，不出现负数')
assert(tailMessages(ids(4), 0).length === 1, '窗口为 0 时至少保留一条（不至于把列表清空）')
