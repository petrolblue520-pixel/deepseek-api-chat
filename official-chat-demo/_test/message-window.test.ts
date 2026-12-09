/**
 * 消息列表渲染窗口的离线断言。
 *
 * 只测纯函数（窗口怎么切、翻页怎么长、跳转要多大窗口），不碰 DOM；
 * 组件里的接线（按钮、滚动锚定、跳转扩窗）由 `_shots/freeze-window-check.mjs` 在真浏览器里验。
 */
import { existsSync, readFileSync } from 'node:fs'
import {
  MESSAGE_WINDOW_JUMP_PAD,
  MESSAGE_WINDOW_MAX,
  MESSAGE_WINDOW_SIZE,
  MESSAGE_WINDOW_STEP,
  boundWindowCount,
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
// ---------- 6. 往前翻只**封顶**，不「收回」（2026-12-02 真缺陷的回归哨兵） ----------
// 第一版写的是「贴底就把窗口收回 150」：用户往上翻过再滚回最底部时脚下的行会被抽走，
// 往上再滚发现内容凭空消失；而点「显示更早」时本来就贴着底，锚点补偿写完 scrollTop 又落在
// 底部区域，于是「点了 → 扩窗 → 立刻被自己收回」，探针宽窗幕里表现为连点 12 次行数死在 150。
// 现在的语义：显式往前翻 = 尊重，最多累积三屏，超上限才削最上面的。
assert(MESSAGE_WINDOW_MAX === MESSAGE_WINDOW_SIZE * 3, '封顶是首屏的三屏（450）')
assert(boundWindowCount(MESSAGE_WINDOW_SIZE) === MESSAGE_WINDOW_SIZE, '上限以内原样返回：一行都不动')
assert(boundWindowCount(MESSAGE_WINDOW_MAX - 1) === MESSAGE_WINDOW_MAX - 1, '差一条到上限也不动')
assert(boundWindowCount(MESSAGE_WINDOW_MAX) === MESSAGE_WINDOW_MAX, '正好在上限：原样返回')
assert(boundWindowCount(MESSAGE_WINDOW_MAX + 1) === MESSAGE_WINDOW_MAX, '超上限一条也削到上限')
assert(boundWindowCount(4000) === MESSAGE_WINDOW_MAX, '翻过头也只留三屏')
assert(boundWindowCount(4) === 4, '跳转定位留下的窄窗不被撑大')
assert(boundWindowCount(0) === 0, '窗口为 0 时不放大')
assert(boundWindowCount(boundWindowCount(900)) === MESSAGE_WINDOW_MAX, '幂等：削一次就停在上限，不会继续往下削')
assert(boundWindowCount(600, 300) === 300, '可以指定别的上限')
assert(boundWindowCount(growWindowCount(600, 5000)) === MESSAGE_WINDOW_MAX, '继续往前翻也顶在上限：最坏挂载行数是常量')

// 哨兵：连点「显示更早」→ 窗口长到上限之上 → 贴底（锚点此时早已消费完）
let opened = MESSAGE_WINDOW_SIZE
for (let clicks = 0; clicks < 2; clicks += 1) {
  opened = growWindowCount(opened, 5000)
}
assert(opened === MESSAGE_WINDOW_MAX, '连点两次正好翻到上限 450')
assert(boundWindowCount(opened) === opened, '哨兵：点了显示更早 + 之后贴底 ⇒ 450 一行不少（这就是今天那个坑）')
let over = opened
for (let clicks = 0; clicks < 4; clicks += 1) {
  over = growWindowCount(over, 5000)
}
assert(over === 1050, '连点六次窗口长到 1050（growWindowCount 不知道上限）')
assert(boundWindowCount(over) === MESSAGE_WINDOW_MAX, '超上限的部分才削：削到 450 就停')
assert(boundWindowCount(over) > MESSAGE_WINDOW_SIZE, '用户翻出来的行数永不掉回首屏：最多只被封顶')
assert(boundWindowCount(MESSAGE_WINDOW_SIZE + MESSAGE_WINDOW_STEP) === 300, '翻一屏（300）贴底时同样一行都不动')

// 削减不许跳：只削顶上，末尾一屏逐条不变
assert(
  tailMessages(long, MESSAGE_WINDOW_MAX)
    .slice(-MESSAGE_WINDOW_SIZE)
    .every((id, index) => id === tailMessages(long, MESSAGE_WINDOW_SIZE)[index]),
  '削到上限后末尾一屏逐条相同：贴底时顶上少多少、最大滚动位置也少多少，视口内容不动'
)
assert(tailMessages(long, boundWindowCount(over)).at(-1) === 'm4999', '削减后最后一条仍是最后一条（流式那条绝不被摘掉）')
assert(
  hiddenMessageCount(5000, boundWindowCount(over)) === 5000 - MESSAGE_WINDOW_MAX,
  '隐藏条数按封顶算：「显示更早的消息」提示还在，用户能继续往前翻'
)

// ---------- 7. 组件侧接线的源码守卫（判定本身是上面那些纯函数） ----------
const readSource = (relative: string) => {
  const found = ['src/' + relative, '../official-chat-demo/src/' + relative].find((candidate) =>
    existsSync(candidate)
  )
  if (!found) {
    throw new Error('FAIL: 找不到源文件 ' + relative)
  }
  return readFileSync(found, 'utf8')
}
const listSource = readSource('components/messages/MessageList.tsx')
assert(listSource.includes('boundWindowCount(windowCount, MESSAGE_WINDOW_MAX)'), '封顶判定走纯函数，不在组件里现写比较')
assert(listSource.includes('!streaming && pinned && loadAnchorRef.current === null'), '锚点还没消费（同一轮刚点过显示更早）时绝对不削')
assert(!/shrinkWindowCount/.test(listSource), '「贴底就收回 150」的老策略不许回来')
assert(listSource.includes('shrinkRepinRef'), '削减后按新 scrollHeight 重新钉底（不依赖浏览器自己夹 scrollTop）')
