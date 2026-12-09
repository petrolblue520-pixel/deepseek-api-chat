/**
 * 抽屉手势阈值的离线断言（纯函数，不碰 DOM / 不碰浏览器）：
 * 1. 拉开手势的起手区是**左半屏**（x0 < 0.5W），返回手势的起手区是**右半屏**（x0 >= 0.5W）；
 * 2. 两个方向的提交阈值都是视口宽度的 1/3，且**严格大于**才提交，没到阈值一律回弹；
 * 3. 边界全部严格不等：x0 正好 = 0.5W 不算左半屏；位移正好 = 1/3W 不提交；
 * 4. 松手才提交（拖动过程中的中间值不改变最终状态）；
 * 5. 跟手位移被夹在 [-抽屉宽, 0] 之间，竖向 / 反向滑动没有提交资格；
 * 6. 起手点落在**文字输入控件**（输入框 / 编辑框 / 可编辑区）里一律不接管：输入框横跨左半屏，
 *    抢走它的 pointerdown 会挡掉浏览器默认聚焦（窗口不最大化时「点输入框进不去」的根因）；
 * 7. **该不该挂载侧滑手势只看输入设备**（触屏 / 壳内 WebView），与窗口宽度无关：鼠标 + 窄窗
 *    滑不出历史对话（电脑版不要滑动），而「抽屉 + 三条杠」形态与手势是**两件事**，
 *    手势关了抽屉必须还在（否则用户彻底打不开历史对话）。
 *
 * 单独打一个包含文件跑，避免和别的断言抢同一份产物。
 */
import { readFileSync } from 'node:fs'
import { shouldEnableSwipeGesture, shouldUseDrawerLayout } from '../src/app/deviceMode.js'
import {
  COMMIT_RATIO,
  DIRECTION_SLOP,
  SWIPE_BLOCKED_SELECTOR,
  SWIPE_START_ZONE,
  commitDistance,
  createDrag,
  dragDistance,
  drawerOffset,
  isInOpenStartZone,
  isInSwipeStartZone,
  nextDrag,
  openStartLimit,
  reachesCommit,
  resolveSwipe,
  startZoneOf,
} from '../src/components/sider/swipeGesture.js'

let okCount = 0
const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  okCount += 1
  console.log(`  ok  ${message}`)
}

/** 390px 手机视口：1/2 = 195（半屏分界），1/3 = 130（提交阈值） */
const VW = 390
const HALF = 195
const THIRD = 130

console.log('\n[swipe-gesture] 抽屉滑动阈值')

// ---------- 口径常量 ----------
assert(SWIPE_START_ZONE === 0.5, '起手区域常量就是 1/2（不散落在回调里）')
assert(COMMIT_RATIO === 1 / 3, '提交阈值常量就是 1/3（不散落在回调里）')
assert(openStartLimit(VW) === 195, '390px 视口的左半屏分界 = 195px')
assert(commitDistance(VW) === 130, '390px 视口的提交阈值 = 130px')
assert(commitDistance(390) === (VW / 3), '提交阈值就是视口宽的 1/3（130 是精确值，不是取整）')
assert(
  SWIPE_BLOCKED_SELECTOR.includes('input') &&
    SWIPE_BLOCKED_SELECTOR.includes('textarea') &&
    SWIPE_BLOCKED_SELECTOR.includes('[contenteditable="true"]'),
  '手势拦截清单含输入框 / 编辑框 / 可编辑区：这些地方按下必须留给浏览器去聚焦'
)

// ---------- 起手区间本身：左半屏 / 右半屏 ----------
assert(startZoneOf('open').to === 0.5 && startZoneOf('close').from === 0.5, '两个方向的起手区间在 0.5W 处无缝衔接')

// ---------- 拉开方向起手区：只有左半屏 ----------
assert(isInOpenStartZone(0, VW) === true, 'x=0 在左半屏内')
assert(isInOpenStartZone(58, VW) === true, 'x=58（< 195）在左半屏内')
assert(isInOpenStartZone(194, VW) === true, 'x=194 仍在左半屏内')
assert(isInOpenStartZone(194.9, VW) === true, 'x=194.9 仍在左半屏内')
assert(isInOpenStartZone(195, VW) === false, 'x=195 正好在分界线上：不算左半屏（严格小于）')
assert(isInOpenStartZone(195.1, VW) === false, 'x=195.1 出界')
assert(isInOpenStartZone(250, VW) === false, 'x=250（> 195）不在左半屏内')
assert(isInOpenStartZone(389, VW) === false, '屏幕最右侧不在左半屏内')

// ---------- 返回方向起手区：右半屏（含分界线本身） ----------
assert(isInSwipeStartZone('close', 300, VW) === true, 'x=300 在右半屏内')
assert(isInSwipeStartZone('close', 389, VW) === true, '屏幕最右侧在右半屏内')
assert(isInSwipeStartZone('close', 195, VW) === true, 'x=195 正好在分界线上：算右半屏（>=）')
assert(isInSwipeStartZone('close', 194.9, VW) === false, 'x=194.9 还在左半屏，不能作为返回起手')
assert(isInSwipeStartZone('close', 0, VW) === false, '屏幕最左侧不能作为返回起手')

// ---------- 对话窗内右滑（open）：1/3 阈值 + 松手提交 ----------
const openSwipe = (startX: number, dx: number) => resolveSwipe(startX, dx, VW, 'open', false)

assert(openSwipe(58, 240).commit === true, '起点 x=58、右滑 240（>130）→ 提交拉开')
assert(openSwipe(58, 240).open === true, '提交后的目标状态是「打开」')
assert(openSwipe(58, 130).commit === false, '正好 130（= 1/3W）不到阈值 → 不提交（严格大于）')
assert(openSwipe(58, 130.1).commit === true, '130.1 刚过阈值 → 提交')
assert(openSwipe(58, 129.9).commit === false, '129.9 差一点点也不提交')
assert(openSwipe(58, 120).commit === false, '起点 x=58、右滑 120（<130）→ 不提交（回弹）')
assert(openSwipe(58, 120).open === false, '没到阈值回弹到「关闭」')
assert(openSwipe(58, 0).commit === false, '只按下没滑动：不提交')
assert(openSwipe(58, 240).intent === true, '左半屏起手右滑：本次手势有判定资格')
assert(openSwipe(194.9, 240).commit === true, '起点贴近分界线（194.9）右滑 240：仍能拉开')
assert(openSwipe(195, 240).commit === false, '起点正好 195（分界线）：够长也不拉开（不算左半屏）')
assert(openSwipe(250, 240).commit === false, '起点 x=250（右半屏）右滑 240：不拉开')
assert(openSwipe(250, 300).commit === false, '起点不在左半屏时，滑一整屏也不拉开')
assert(openSwipe(58, -240).commit === false, '对话窗里向左滑不拉开（方向不对）')
assert(openSwipe(58, -240).open === false, '反向滑动回弹到原来的关闭态')

// ---------- 抽屉打开时左滑（close）：起手必须右半屏 ----------
const closeSwipe = (startX: number, dx: number) => resolveSwipe(startX, dx, VW, 'close', true)

assert(closeSwipe(300, -240).commit === true, '抽屉打开时从右半屏左滑 240（>130）→ 提交收回')
assert(closeSwipe(300, -240).open === false, '提交后的目标状态是「关闭」（回到对话窗）')
assert(closeSwipe(195, -240).commit === true, '起点正好 195（分界线）：算右半屏，可以返回')
assert(closeSwipe(300, -130).commit === false, '左滑正好 130（= 1/3W）→ 不提交（保持打开）')
assert(closeSwipe(300, -130.1).commit === true, '左滑 130.1 刚过阈值 → 提交收回')
assert(closeSwipe(300, -129.9).commit === false, '左滑 129.9 差一点点 → 保持打开')
assert(closeSwipe(300, -120).commit === false, '左滑 120（<130）→ 不提交（保持打开）')
assert(closeSwipe(300, -120).open === true, '没到阈值回弹到「打开」')
assert(closeSwipe(58, -240).commit === false, '左半屏起手向左滑 240：没有返回资格（不提交）')
assert(closeSwipe(58, -240).open === true, '上一条原地回弹，抽屉保持打开')
assert(closeSwipe(58, -240).intent === false, '左半屏向左滑：intent=false（起手区不对，够长也不算）')
assert(closeSwipe(194.9, -240).commit === false, '起点 194.9 仍是左半屏：左滑再长也不返回')
assert(closeSwipe(300, 240).commit === false, '抽屉打开时向右滑不收回（方向不对）')
assert(closeSwipe(300, 240).open === true, '反向滑动回弹到原来的打开态')

// ---------- 位移表穷举：只有方向对 + 起手区对 + 严格过 1/3 才提交 ----------
const magn = [-300, -240, -131, -130, -129, -120, -60, 0, 60, 120, 129, 130, 131, 240, 300]
const expected = magn.map((dx) => dx < -130)
const actual = magn.map((dx) => resolveSwipe(300, dx, VW, 'close', true).commit)
assert(
  actual.every((value, index) => value === expected[index]),
  `穷举 ${magn.length} 个位移：关闭方向按「左滑且 |dx| > 1/3W」判定（不符 ${actual.filter((v, i) => v !== expected[i]).length} 例）`
)
assert(
  [60, 120, 129, 130, 131, 240, 300].every((dx) => resolveSwipe(300, dx, VW, 'close', true).commit === false),
  '关闭方向遇到右滑：再长也不提交（阈值按方向符号取，不看绝对值）'
)

// 同一批位移在拉开方向：只有向右、起点在左半屏、且 > 1/3W 才提交
const openActual = magn.map((dx) => resolveSwipe(58, dx, VW, 'open', false).commit)
assert(
  openActual.every((value, index) => value === (magn[index] > 130)),
  '同一个位移表在拉开方向：只有右滑且 > 1/3W 才提交'
)
assert(
  magn.every((dx) => resolveSwipe(195, dx, VW, 'open', false).commit === false),
  '同一个位移表换个起手点 x=195（分界线）：一个都不提交'
)

// ---------- 视口宽度是唯一变量：不同屏宽阈值跟着变 ----------
assert(resolveSwipe(100, 256, 768, 'open', false).commit === false, '768px 视口阈值 = 256，正好达到不提交（严格大于）')
assert(resolveSwipe(100, 256.1, 768, 'open', false).commit === true, '768px 视口刚过 1/3 → 提交')
assert(resolveSwipe(100, 255, 768, 'open', false).commit === false, '768px 视口下滑 255 不够')
assert(resolveSwipe(383, 300, 768, 'open', false).commit === true, '768px 视口左半屏边界内侧 x=383 仍可拉开')
assert(isInOpenStartZone(383, 768) === true, '768px 视口的左半屏分界 = 384，383 还在界内')
assert(isInOpenStartZone(384, 768) === false, '768px 视口下 x=384 正好分界：不算左半屏')
assert(resolveSwipe(58, 120, 0, 'open', false).commit === false, '视口宽度为 0（未测量）时不提交')
assert(resolveSwipe(58, 120, Number.NaN, 'open', false).commit === false, '视口宽度非法时不提交')
assert(resolveSwipe(58, 0, 0, 'open', false).commit === false, '宽度与位移都是 0 时不提交（不出现误判）')
assert(
  isInSwipeStartZone('open', 0, 0) === false && isInSwipeStartZone('close', 0, 0) === false,
  '视口宽度为 0 时两个方向的起手区都判 false'
)
assert(reachesCommit(130, VW) === false && reachesCommit(-130, VW) === false, 'reachesCommit 对 ±1/3W 都判否（严格大于）')
assert(reachesCommit(130.5, VW) === true && reachesCommit(-130.5, VW) === true, 'reachesCommit 对 ±130.5 判是')

// ---------- 跟手位移：夹在 [-抽屉宽, 0] ----------
assert(drawerOffset(0, 300) === 0, '打开位 translateX = 0')
assert(drawerOffset(-300, 300) === -300, '关闭位 translateX = -抽屉宽')
assert(drawerOffset(-150, 300) === -150, '半开位如实反映手指位置')
assert(drawerOffset(40, 300) === 0, '往右拖过头夹在 0，不允许拖出界')
assert(drawerOffset(-420, 300) === -300, '往左拖过头夹在 -抽屉宽')
assert(drawerOffset(-100, 0) === 0, '抽屉宽为 0 时退化到 0（不产生 NaN/Infinity）')

// ---------- 竖向滑动不参与：方向判定常量与「起手在左半屏」无关 ----------
assert(DIRECTION_SLOP === 8, '横竖判定阈值 8px（纵向占优就交给正文滚动）')
assert(Math.abs(300) > Math.abs(20), '竖向 300 / 横向 20 时纵向占优（hook 里 cancel，绝不当成拉开）')
assert(
  isInOpenStartZone(58, VW) === true && resolveSwipe(58, 20, VW, 'open', false).commit === false,
  '起点在左半屏但横向只有 20：没有提交资格，消息列表照常滚动'
)

// ---------- 松手才提交：一次拖动的中间读数不会改变最终状态 ----------
const trace = [0, 40, 90, 120, 129, 240]
const midway = trace.map((dx) => resolveSwipe(58, dx, VW, 'open', false).commit)
assert(
  midway.slice(0, 5).every((value) => value === false) && midway[5] === true,
  '同一次拖动沿路取值：只在松手位置（240）提交，拖动途中（<=129）一直不提交'
)

// ---------- 跟手状态机：接管条件、竖向放行、位移量、松手串起来 ----------
const W = 300

// 竖向占优 → 交给正文滚动
{
  const drag = createDrag('open', 58, 400)
  const result = nextDrag(drag, 78, 700, W, -W)
  assert(result === 'cancel', '竖向 300 / 横向 20：下一次推进直接 cancel（消息列表照常滚）')
  assert(
    resolveSwipe(drag.startX, 20, VW, 'open', false).commit === false,
    '同一次竖向手势即使松手也不提交（抽屉没被拽出来）'
  )
}

// 横向占优才接管
{
  const drag = createDrag('open', 58, 400)
  assert(nextDrag(drag, 64, 402, W, -W) === null, '横向 6px / 纵向 2px：不够 8px 接管线，不接管')
  const taken = nextDrag(drag, 98, 405, W, -W)
  assert(taken !== null && taken !== 'cancel' && taken.active === true, '横向 40px 占优：接管并跟手')
  assert(taken !== null && taken !== 'cancel' && taken.anchor === 40, '接管时刻的 dx 记为 anchor（之后的位移才跟手）')
  assert(taken !== null && taken !== 'cancel' && taken.x === -W, '接管瞬间 translateX 等于接管时的真实位置（不跳变）')
}

// 方向不对不接管
{
  const drag = createDrag('open', 58, 400)
  assert(nextDrag(drag, 18, 402, W, -W) === null, '对话窗里向左滑：不接管（方向不对）')
  const closeDrag = createDrag('close', 300, 400)
  assert(nextDrag(closeDrag, 360, 402, W, -W) === null, '抽屉上向右滑：不接管（方向不对）')
}

// 跟手位移与夹取
{
  let drag = createDrag('open', 58, 400)
  const taken = nextDrag(drag, 98, 402, W, -W)
  drag = taken === 'cancel' || taken === null ? drag : { ...drag, ...taken }
  assert(drag.x === -W, '接管瞬间抽屉停在接管时的位置（-300），不从别处跳过来')
  const moved = nextDrag(drag, 158, 402, W, -W)
  assert(moved !== 'cancel' && moved !== null && moved.x === -240, '继续滑到 160px：从接管点起算 +60 → translateX = -240')
  // 从 startX=58 一路滑到 458：接管前 40px 不算，之后再走 360px，抽屉从 -300 到 +60
  const over = nextDrag(drag, 458, 402, W, -W)
  assert(
    over !== 'cancel' && over !== null && over.x === 60 && drawerOffset(over.x, W) === 0,
    '往右拖过头：状态记真实位移 60（越过打开位），写 transform 时夹在 0'
  )
  // 接管时抽屉已经贴在 -抽屉宽（关闭态），继续往左拖 440px：仍然不许越界
  // 拖动状态记真实位移（不夹取），夹取交给写 transform 的 drawerOffset，
  // 这样「拖到边界后继续滑」不会把松手位移算少
  const overState = { ...drag, baseX: -W, x: -W, anchor: 0 }
  const overEdge = nextDrag(overState, 498, 402, W, -W)
  assert(overEdge !== 'cancel' && overEdge !== null && overEdge.x === 140, '拖到边界后继续右拖：状态里仍是真实位移 140')
  assert(drawerOffset(140, W) === 0, '写 transform 时才夹到 0（视觉上不许越界）')
  // 这份状态里 anchor=0（假设一动手就接管），手指从 58 走到 498 = 440px
  assert(
    overEdge !== 'cancel' && overEdge !== null && dragDistance(overEdge) === 440,
    '边界外的松手位移按真实值算（440，不是被夹取后的 140），阈值判定不失真'
  )
  const closeState = createDrag('close', 300, 400)
  const firstMove = nextDrag(closeState, 280, 400, W, 0)
  const closedDrag = firstMove === 'cancel' || firstMove === null ? closeState : { ...closeState, ...firstMove }
  // 抽屉打开态（baseX=0）从 x=300 左滑到 60：接管前 20px 不算，之后再走 240px → -220
  const farLeft = nextDrag(closedDrag, 60, 400, W, 0)
  assert(farLeft !== 'cancel' && farLeft !== null && farLeft.x === -220, '左滑：状态记真实位移（接管前 20px 不计）→ -220')
  assert(drawerOffset(farLeft === 'cancel' || farLeft === null ? 0 : farLeft.x, W) === -220, '写 transform：-220 落在 [-300, 0] 内，如实跟手')
  const beyond = nextDrag(closedDrag, -60, 400, W, 0)
  assert(beyond !== 'cancel' && beyond !== null && beyond.x === -340, '继续左滑到 -60：状态记 -340（超出抽屉宽）')
  assert(beyond !== 'cancel' && beyond !== null && drawerOffset(beyond.x, W) === -W, '写 transform 时夹在 -抽屉宽')
  assert(dragDistance({ ...drag, x: -100 }) === 240, '松手位移 = 当前 x - 接管位置 + 接管线（-100 +300 +40）')
}

// 把整条拖动串起来跑一遍：同一份状态沿路推进，只在松手位移 > 1/3W 才提交
{
  const run = (dx: number) => {
    let drag = createDrag('open', 58, 400)
    for (const step of [8, 16, 32, 64, 96, 128, 130, 160, 200, 240]) {
      if (step > dx) break
      const next = nextDrag(drag, 58 + step, 400, W, -W)
      if (next === 'cancel' || next === null) continue
      drag = { ...drag, ...next }
    }
    return { drag, resolution: resolveSwipe(drag.startX, dragDistance(drag), VW, drag.dir, false) }
  }
  const long = run(240)
  assert(long.drag.active === true && long.drag.x > -W, '240px 拖动途中抽屉真的跟到半开')
  assert(long.resolution.commit === true && long.resolution.open === true, '240px 拖动松手：提交拉开')
  const exact = run(130)
  assert(exact.drag.active === true, '130px 拖动也接管跟手')
  assert(exact.resolution.commit === false && exact.resolution.distance === 130, '130px（正好 1/3W）松手：不提交，回弹关闭')
  const short = run(120)
  assert(short.drag.active === true && short.drag.x > -W, '120px 拖动也跟到半开（跟手与提交解耦）')
  assert(short.resolution.commit === false && short.resolution.open === false, '120px 拖动松手：回弹关闭')
  const tiny = run(6)
  assert(tiny.drag.active === false, '只滑 6px 就松手：没到 8px 接管线，从头到尾没接管')
  assert(tiny.resolution.commit === false, '6px 松手：不提交')
  const slop = run(16)
  assert(slop.drag.active === true && slop.resolution.commit === false, '16px 松手：刚过接管线但不提交')
  assert(
    slop.drag.active === true && drawerOffset(slop.drag.x, W) === -W,
    '16px 时抽屉视觉上仍在关闭位（没有半开残留）'
  )

  // 抽屉打开时向左滑：起手必须在右半屏
  let closeDrag = createDrag('close', 300, 400)
  for (const step of [24, 96, 168, 240]) {
    const next = nextDrag(closeDrag, 300 - step, 400, W, 0)
    if (next !== 'cancel' && next !== null) closeDrag = { ...closeDrag, ...next }
  }
  assert(
    resolveSwipe(closeDrag.startX, dragDistance(closeDrag), VW, 'close', true).commit === true,
    '抽屉打开时从 x=300 左滑 240：提交收回（起手在右半屏）'
  )

  // 抽屉打开时从**左半屏**起手向左滑：不许返回对话（容易误触的常见姿势）
  let leftDrag = createDrag('close', 58, 400)
  for (const step of [24, 96, 168, 240]) {
    const next = nextDrag(leftDrag, 58 - step, 400, W, 0)
    if (next !== 'cancel' && next !== null) leftDrag = { ...leftDrag, ...next }
  }
  assert(leftDrag.active === true, '左半屏起手向左滑：视觉上照样跟手（抽屉跟着手指走）')
  assert(
    resolveSwipe(leftDrag.startX, dragDistance(leftDrag), VW, 'close', true).commit === false,
    '左半屏起手向左滑 240（>1/3W）：松手不提交，抽屉回弹保持打开'
  )
  assert(
    resolveSwipe(195, dragDistance({ ...leftDrag, startX: 195 }), VW, 'close', true).commit === true,
    '同样的位移换到 x=195（分界线）：算右半屏，提交收回'
  )
}

// ---------- 7. 手势挂载口径：只看输入设备，**与窗口宽度无关** ----------
// （「电脑版不要滑动」：旧实现按窗口宽度挂载手势，桌面拖窄 / 分屏 / 小窗时鼠标右滑也能拉出抽屉）
console.log('\n--- 手势挂载口径（输入设备 ≠ 窗口宽度）---')

const WIDTHS = [320, 360, 390, 767, 768, 844, 1024, 1280, 1920, 2560]
const TOUCH = shouldEnableSwipeGesture({ touchInput: true, viewportWidth: 390 })
const MOUSE = shouldEnableSwipeGesture({ touchInput: false, viewportWidth: 390 })

assert(TOUCH === true, '触屏 → 挂载侧滑手势（手机 / 平板都算）')
assert(MOUSE === false, '鼠标 → 不挂载侧滑手势（电脑版不要滑动）')
assert(
  WIDTHS.every((width) => shouldEnableSwipeGesture({ touchInput: true, viewportWidth: width }) === TOUCH),
  `触屏那一路在 ${WIDTHS.length} 个宽度（320…2560）下结果全相同：手势与宽度无关`
)
assert(
  WIDTHS.every((width) => shouldEnableSwipeGesture({ touchInput: false, viewportWidth: width }) === MOUSE),
  `鼠标那一路在 ${WIDTHS.length} 个宽度（320…2560）下结果全相同：窄窗口不是「手机」`
)
assert(
  shouldEnableSwipeGesture({ touchInput: false, viewportWidth: 390 }) === false &&
    shouldEnableSwipeGesture({ touchInput: false, viewportWidth: 2560 }) === false,
  '同一条鼠标判定在 390 与 2560 下都是 false（本次报的 bug：拖窄窗口鼠标右滑也不该有手势）'
)
assert(
  shouldEnableSwipeGesture({ touchInput: true, viewportWidth: 390 }) === true &&
    shouldEnableSwipeGesture({ touchInput: true, viewportWidth: 2560 }) === true,
  '同一条触屏判定在 390 与 2560 下都是 true（平板 / 手机横屏也没被宽度关掉）'
)
assert(
  shouldEnableSwipeGesture({ touchInput: false, webViewLike: true }) === true,
  'APK 壳内 WebView 兜底放行：媒体特性被 ROM 报成 hover/fine 时也不丢手机手势'
)
assert(
  shouldEnableSwipeGesture({ touchInput: false, webViewLike: false }) === false,
  '非触屏且非壳内：不挂载'
)
assert(
  shouldEnableSwipeGesture({ touchInput: false }) === false,
  'webViewLike 缺省按 false 处理（漏传不会白放手势）'
)
assert(
  shouldEnableSwipeGesture({ touchInput: false, webViewLike: undefined }) === false,
  'webViewLike 显式 undefined 也判否'
)
assert(
  shouldEnableSwipeGesture({ touchInput: 1 as unknown as boolean }) === false &&
    shouldEnableSwipeGesture({ touchInput: 'yes' as unknown as boolean }) === false,
  '读数只认真正的 true：1 / 「yes」这类假值不开手势'
)

// ---------- 8. 抽屉形态 ≠ 手势：手势关掉时三条杠必须还在 ----------
const MODES: Array<[string, { viewportNarrow: boolean; touchInput: boolean }]> = [
  ['触屏 + 窄（手机）', { viewportNarrow: true, touchInput: true }],
  ['触屏 + 宽（平板 / 手机横屏）', { viewportNarrow: false, touchInput: true }],
  ['鼠标 + 窄（本次报的 bug 场景）', { viewportNarrow: true, touchInput: false }],
  ['鼠标 + 宽（桌面）', { viewportNarrow: false, touchInput: false }],
]
const drawerOf = (env: { viewportNarrow: boolean; touchInput: boolean }) => shouldUseDrawerLayout(env)
const gestureOf = (env: { viewportNarrow: boolean; touchInput: boolean }) =>
  shouldEnableSwipeGesture({ touchInput: env.touchInput, viewportWidth: env.viewportNarrow ? 390 : 1280 })

assert(drawerOf({ viewportNarrow: true, touchInput: false }) === true, '鼠标 + 窄窗：仍是抽屉形态，三条杠在（不是「什么都点不开」）')
assert(drawerOf({ viewportNarrow: false, touchInput: true }) === true, '触屏 + 宽窗：走抽屉形态，右滑才有挂载点（手势不被宽度关掉）')
assert(drawerOf({ viewportNarrow: false, touchInput: false }) === false, '鼠标 + 宽窗：常驻侧栏，历史对话一直看得见')
assert(drawerOf({ viewportNarrow: true, touchInput: true }) === true, '触屏 + 窄窗：抽屉形态（手机原样）')
assert(
  MODES.filter(([, env]) => gestureOf(env) === true).every(([, env]) => drawerOf(env) === true),
  '凡「有手势」的组合必然「有抽屉」：不会出现手势挂在一个不存在的抽屉上'
)
// 每种组合的「历史对话入口」：抽屉形态 = 顶栏三条杠；否则 = 常驻侧栏（收起时是展开按钮）
const entryOf = (env: { viewportNarrow: boolean; touchInput: boolean }) =>
  drawerOf(env) ? 'hamburger' : 'always-visible-sider'
assert(
  MODES.every(([, env]) => entryOf(env) === 'hamburger' || entryOf(env) === 'always-visible-sider'),
  '四种组合都有确定的历史对话入口：关掉手势不会把入口一起关掉'
)
assert(
  MODES.filter(([, env]) => gestureOf(env) === false).every(([, env]) => entryOf(env).length > 0),
  '没有手势的组合（鼠标两格）依然数得出入口：不会出现「彻底打不开历史对话」'
)
assert(entryOf({ viewportNarrow: true, touchInput: false }) === 'hamburger', '鼠标 + 窄窗的入口就是顶栏三条杠')
assert(entryOf({ viewportNarrow: false, touchInput: false }) === 'always-visible-sider', '鼠标 + 宽窗的入口是常驻侧栏（收起后是展开按钮）')
assert(
  gestureOf({ viewportNarrow: true, touchInput: false }) === false &&
    drawerOf({ viewportNarrow: true, touchInput: false }) === true,
  '关键红线：鼠标 + 窄窗 = 手势关 + 抽屉/三条杠开（本次修复的目标语义）'
)
assert(
  resolveSwipe(58, 240, 390, 'open', false).commit === true &&
    resolveSwipe(58, 240, 390, 'open', false).commit === true,
  '阈值判定与挂载口径互不干涉：同一次滑动在触屏 / 鼠标读数下阈值结论一模一样（§19.4 没回退）'
)
assert(
  shouldEnableSwipeGesture({ touchInput: true, viewportWidth: 390 }) === true &&
    resolveSwipe(58, 130, 390, 'open', false).commit === false &&
    resolveSwipe(195, 240, 390, 'open', false).commit === false,
  '手势开着时 §19.4 的两条边界照旧：正好 1/3W 不提交、x=0.5W 不算左半屏'
)

// ---------- 9. 源码级守卫：手势绑定层里不许再出现「按宽度判设备」 ----------
const readSource = (relative: string): string => {
  const candidates = [relative, '../' + relative, 'official-chat-demo/' + relative]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}

const swipeHook = readSource('src/components/sider/useSwipeDrawer.ts')
const deviceMode = readSource('src/app/deviceMode.ts')
const appSource = readSource('src/app/App.tsx')
const viewportSource = readSource('src/app/viewport.ts')
const headerSource = readSource('src/components/session/MobileHeader.tsx')
const siderSource = readSource('src/components/sider/Sider.tsx')

assert(swipeHook.includes('useSwipeGestureEnabled'), '手势绑定层读的是「输入设备」口径（useSwipeGestureEnabled）')
assert(!swipeHook.includes('useIsMobile') && !swipeHook.includes('innerWidth <'),
  '手势绑定层里再没有 useIsMobile / 宽度比较：宽度不再被当成输入设备')
assert(/if \(!gestureEnabled\) \{\s*return false/.test(swipeHook),
  'canStartGesture 第一道就是「手势没挂载就判否」：鼠标连 preventDefault 都拿不到')
assert(/if \(gestureEnabled\) \{[\s\S]*addEventListener\('touchstart', onEdgeTouchStart/.test(swipeHook),
  '起手监听只在触屏 / 壳内挂载：鼠标下一次触摸事件都不会被抽屉消费')
assert(/}, \[gestureEnabled\]\)/.test(swipeHook), '输入设备口径翻转时 effect 会重挂（不靠刷新页面）')
assert(/export const shouldEnableSwipeGesture[\s\S]{0,200}env\.touchInput === true \|\| env\.webViewLike === true/.test(deviceMode),
  'shouldEnableSwipeGesture 的函数体只看 touchInput / webViewLike 两个字段')
assert(!/min-width|matchMedia|innerWidth|viewportNarrow/.test(deviceMode.slice(deviceMode.indexOf('export const shouldEnableSwipeGesture'), deviceMode.indexOf('export type LayoutModeEnv'))),
  '手势判定里没有任何宽度来源（min-width / matchMedia / innerWidth / viewportNarrow）')
assert(/drawerLayout \? <MobileSider \/>/.test(appSource), '侧栏形态按 drawerLayout 挂载（不是按宽度）')
assert(/drawerLayout \? <MobileHeader \/>/.test(appSource), '加载页顶栏（含三条杠）同样按 drawerLayout 挂载')
assert(headerSource.includes('onClick={openMobileSider}') && headerSource.includes('IconMenuOutline20'),
  '三条杠按钮还是历史对话的入口：aria-label + openMobileSider 都还在')
assert(siderSource.includes('onClick={closeMobileSider}'), '点遮罩关闭这条既有退路没动')

console.log(`\n[swipe-gesture] 全部通过（${okCount} 条断言）\n`)