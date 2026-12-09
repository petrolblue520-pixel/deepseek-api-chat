/**
 * 流式输出滚动对齐的离线断言。
 *
 * 分两层：
 * 1. computeStreamingAnchor 纯函数的三态判定（只喂数字，完全不碰 DOM）；
 * 2. ScrollController 在假滚动容器上的状态迁移（假容器只提供 scrollTop / scrollHeight /
 *    clientHeight 与事件派发，写 scrollTop 会像浏览器一样被夹紧）。
 */
import {
  STICKY_THRESHOLD,
  ScrollController,
  computeStreamingAnchor,
  type ScrollMode,
  type StreamingAnchorMeasurement,
} from '../src/components/messages/scrollController.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

// ---------- 1. 纯函数：这一刻该把视口放在哪儿 ----------
console.log('\n[scroll-align 1] computeStreamingAnchor')

/** 视口 400 高，提问占 100，流式回答从内容 y=100 开始 */
const BASE: StreamingAnchorMeasurement = {
  scrollTop: 0,
  scrollHeight: 424,
  clientHeight: 400,
  itemTop: 100,
  itemHeight: 300,
  anchorOffset: 0,
}

const decide = (
  patch: Partial<StreamingAnchorMeasurement> & { mode?: ScrollMode; threshold?: number } = {}
) =>
  computeStreamingAnchor({
    ...BASE,
    mode: 'follow',
    threshold: STICKY_THRESHOLD,
    ...patch,
  })

const short = decide()
assert(short.mode === 'follow' && short.scrollTop === 24, '内容没溢出一屏时继续贴底跟随')
assert(decide({ scrollTop: 24 }).scrollTop === null, '已在最大滚动位置时不再重复写 scrollTop')
assert(
  decide({ scrollTop: 23.6 }).scrollTop === null,
  '0.4px 的亚像素差不补写（高 DPR 抖动不产生多余滚动）'
)
assert(
  decide({ scrollHeight: 540 }).mode === 'follow',
  '回答顶部高出标题栏下沿还不到阈值时不钉顶，避免落点掉进贴底区'
)
const pinned = decide({ scrollHeight: 560 })
assert(pinned.mode === 'anchorTop', '回答顶部越过标题栏下沿超过阈值时进入 anchorTop')
assert(pinned.scrollTop === 100, '钉顶落点即回答根元素顶端，把「已思考用时」那行留在标题栏下沿')
assert(
  decide({ scrollHeight: 560, anchorOffset: 48 }).scrollTop === 52,
  '标题栏下沿内缩 48px 时落点跟着下移（itemTop-anchorOffset=52，不写死像素）'
)
assert(
  decide({ scrollHeight: 900, itemTop: 20, anchorOffset: 48 }).scrollTop === 0,
  '回答顶端比标题栏下沿还高时落点夹到 0，不产生负 scrollTop'
)
assert(
  decide({ scrollHeight: 1600, itemHeight: 0 }).mode === 'follow',
  '回答高度量为 0（尚未渲染）时退回纯贴底跟随'
)
assert(
  decide({ scrollHeight: 541, threshold: 0 }).mode === 'anchorTop',
  '阈值可配：threshold 传 0 时刚越过就钉'
)
assert(
  decide({ scrollHeight: 1600, mode: 'anchorTop' }).scrollTop === null,
  'anchorTop 状态下不产出任何写操作（新输出不动视口）'
)
assert(
  decide({ scrollHeight: 1600, mode: 'free' }).scrollTop === null,
  'free 状态下不产出任何写操作（用户接管后彻底放手）'
)
assert(decide({ scrollHeight: 1600, mode: 'free' }).mode === 'free', '纯函数不会自己把 free 翻回 follow')

// ---------- 2. 控制器：假滚动容器上的状态迁移 ----------
console.log('\n[scroll-align 2] ScrollController 三态迁移')

/** 只提供控制器用到的那点接口：写 scrollTop 会被夹紧到 [0, scrollHeight-clientHeight] */
class FakeScroller {
  scrollHeight: number
  clientHeight: number
  private top = 0
  private handlers = new Map<string, Array<() => void>>()

  constructor(scrollHeight: number, clientHeight: number) {
    this.scrollHeight = scrollHeight
    this.clientHeight = clientHeight
  }

  get scrollTop() {
    return this.top
  }

  set scrollTop(value: number) {
    this.top = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)))
  }

  addEventListener(type: string, handler: () => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler])
  }

  removeEventListener(type: string, handler: () => void) {
    this.handlers.set(
      type,
      (this.handlers.get(type) ?? []).filter((item) => item !== handler)
    )
  }

  emit(type: string) {
    for (const handler of [...(this.handlers.get(type) ?? [])]) {
      handler()
    }
  }
}

type Rig = {
  scroller: FakeScroller
  controller: ScrollController
  /** 回答继续输出 delta 像素：内容变高 + 一次 ResizeObserver 回调 + 浏览器该派的 scroll */
  stream: (delta: number) => void
  /** 用户滚动：先落位置，浏览器随后才派发 scroll */
  userScrollTo: (value: number) => void
}

const VIEWPORT = 400
const ITEM_TOP = 100

const createRig = (options: { header?: number; answer?: number } = {}): Rig => {
  const header = options.header ?? 0
  const answer = options.answer ?? 100
  const scroller = new FakeScroller(ITEM_TOP + answer + 24, VIEWPORT)
  const controller = new ScrollController()
  let itemHeight = answer
  controller.setGeometrySource(() => ({
    scrollTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
    clientHeight: scroller.clientHeight,
    itemTop: ITEM_TOP,
    itemHeight,
    anchorOffset: header,
  }))
  controller.setStreaming(true)
  controller.attach(scroller as unknown as HTMLElement)
  return {
    scroller,
    controller,
    stream: (delta) => {
      const before = scroller.scrollTop
      itemHeight += delta
      scroller.scrollHeight += delta
      controller.autoFollow()
      // 浏览器只在 scrollTop 真的变了的时候派发 scroll
      if (scroller.scrollTop !== before) {
        scroller.emit('scroll')
      }
    },
    userScrollTo: (value) => {
      scroller.scrollTop = value
      scroller.emit('scroll')
    },
  }
}

/** 一路输出 8×40px：先贴底跟随，越过阈值后钉顶，落点 scrollTop=100 */
const streamToAnchor = (rig: Rig) => {
  for (let index = 0; index < 8; index += 1) {
    rig.stream(40)
  }
}

const fresh = createRig()
assert(
  fresh.controller.isPinned() && fresh.controller.getMode() === 'follow',
  '初始为 follow，「回到最下方」按钮不出现'
)

const shortRig = createRig()
for (let index = 0; index < 5; index += 1) {
  shortRig.stream(40)
}
assert(
  shortRig.scroller.scrollTop === 24 && shortRig.controller.getMode() === 'follow',
  '短回复流式时贴底跟随（内容刚溢出一屏，跟到 scrollTop=24）'
)
assert(
  shortRig.controller.getDistance() === 0 && !shortRig.controller.isUserInControl(),
  '贴底时距底为 0，按钮不出现'
)

const longRig = createRig()
streamToAnchor(longRig)
assert(longRig.controller.getMode() === 'anchorTop', '回答长到越过标题栏下沿后进入 anchorTop')
assert(longRig.scroller.scrollTop === ITEM_TOP, '钉顶是一次瞬时赋值，把回答顶端放到标题栏下沿')
assert(longRig.controller.isUserInControl(), '钉顶离开底部后「回到最下方」按钮出现')

for (let index = 0; index < 10; index += 1) {
  longRig.stream(60)
}
assert(
  longRig.scroller.scrollTop === ITEM_TOP && longRig.controller.getMode() === 'anchorTop',
  '钉顶只执行一次：再输出 600px 视口纹丝不动，也没被误判成用户接管'
)
longRig.scroller.emit('scroll')
assert(longRig.controller.getMode() === 'anchorTop', '钉顶期间收到零位移的 scroll 不算用户接管')

const upRig = createRig()
streamToAnchor(upRig)
upRig.scroller.emit('touchstart')
upRig.stream(40)
assert(
  upRig.scroller.scrollTop === ITEM_TOP,
  '手指按住期间新输出绝不写 scrollTop（不再「一边上滑一边被往下拽」）'
)
upRig.userScrollTo(40)
upRig.scroller.emit('touchend')
assert(upRig.controller.getMode() === 'free', '用户上滑立刻转 free，自动滚动彻底停')
for (let index = 0; index < 6; index += 1) {
  upRig.stream(50)
}
assert(upRig.scroller.scrollTop === 40, 'free 之后新输出不得以任何形式移动视口')

const downRig = createRig()
streamToAnchor(downRig)
for (let index = 0; index < 4; index += 1) {
  downRig.stream(60)
}
downRig.userScrollTo(250)
assert(downRig.controller.getMode() === 'free', '钉顶后向下滑即取消对齐，恢复自由滚动')
downRig.userScrollTo(downRig.scroller.scrollHeight)
assert(
  downRig.controller.getMode() === 'follow' && downRig.controller.getDistance() === 0,
  '用户手动滚到底时按现有规则恢复贴底跟随'
)
const backAtBottom = downRig.scroller.scrollTop
for (let index = 0; index < 10; index += 1) {
  downRig.stream(60)
}
assert(
  downRig.scroller.scrollTop === backAtBottom + 600 && downRig.controller.getMode() === 'follow',
  '用户自己回到底部后本轮不再钉顶，新输出继续贴底跟随'
)

const buttonRig = createRig()
streamToAnchor(buttonRig)
buttonRig.controller.scrollToBottom({ disarmAnchor: true })
assert(
  buttonRig.controller.getDistance() === 0 && buttonRig.controller.isPinned(),
  '点「回到最下方」瞬时到底并回到 follow'
)
for (let index = 0; index < 8; index += 1) {
  buttonRig.stream(50)
}
assert(buttonRig.controller.getMode() === 'follow', '按钮回到底部后不会被钉回回答顶部')

buttonRig.controller.setStreaming(false)
buttonRig.controller.setStreaming(true)
buttonRig.controller.scrollToBottom()
buttonRig.stream(60)
assert(
  buttonRig.controller.getMode() === 'anchorTop' && buttonRig.scroller.scrollTop === ITEM_TOP,
  '发新提问式滚到底 + 新一轮流式，重新允许钉一次顶'
)

const endRig = createRig()
streamToAnchor(endRig)
endRig.controller.setStreaming(false)
assert(endRig.controller.getMode() === 'free', '输出结束时 anchorTop 让位成 free，不把对齐漏到下一轮')
endRig.scroller.scrollHeight += 200
endRig.controller.autoFollow()
assert(endRig.scroller.scrollTop === ITEM_TOP, '结束后按钮仍显示，程序不再动视口')

const jitterRig = createRig()
streamToAnchor(jitterRig)
jitterRig.userScrollTo(jitterRig.scroller.scrollTop + 0.6)
assert(jitterRig.controller.getMode() === 'anchorTop', '0.6px 的小数抖动不算接管')

const nudgeRig = createRig()
streamToAnchor(nudgeRig)
nudgeRig.scroller.scrollTop = ITEM_TOP - 30
nudgeRig.controller.noteProgrammaticScroll()
nudgeRig.scroller.emit('scroll')
assert(
  nudgeRig.controller.getMode() === 'anchorTop',
  '外部写入 scrollTop 后登记为程序滚动，不会被误判成用户接管'
)

const unnotedRig = createRig()
streamToAnchor(unnotedRig)
unnotedRig.scroller.scrollTop = ITEM_TOP - 30
unnotedRig.scroller.emit('scroll')
assert(unnotedRig.controller.getMode() === 'free', '没登记的上移写入会被判成接管：外部补偿必须登记')

const releaseRig = createRig({ answer: 600 })
releaseRig.controller.release()
assert(releaseRig.controller.getMode() === 'free', '切换回答版本 release 后为 free，不带钉顶')
releaseRig.stream(60)
assert(releaseRig.scroller.scrollTop === 0, '版本切换后新内容不会把视口拽走')

const bottomRig = createRig()
bottomRig.controller.scrollToBottom()
assert(bottomRig.controller.getMode() === 'follow', '程序无条件滚到底一律回到 follow')
bottomRig.scroller.emit('scroll')
assert(bottomRig.controller.getMode() === 'follow', '程序自己滚到底的那次 scroll 不改变跟随意图')

console.log('\n[scroll-align] 全部通过\n')
