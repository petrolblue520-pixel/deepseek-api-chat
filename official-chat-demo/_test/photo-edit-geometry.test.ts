/**
 * 拍照裁剪编辑器纯几何的离线断言（**只测数字，不起浏览器**）。
 *
 * 覆盖：夹取 / 平移 / 8 把手缩放的边界与不变式、旋转尺寸、**逆时针方向**、
 * 显示裁剪框 → 源图绘制参数（含一个软件光栅器做逐像素闭环：连点 4 次旋转 == 不旋转），
 * 最后几条是源码守卫：接线没跑偏、样式类名与 d.ts 同步、禁用 API 没混进来。
 *
 * 浮点口径：本文件里的裁剪框一律取二进制可精确表示的分数（1/2、1/4、3/8……），
 * 归一化映射来回转四圈要求逐位相等，用 0.1 这种数会引来无意义的噪声。
 */
import { readFileSync } from 'node:fs'
import {
  JPEG_QUALITY,
  MAX_OUTPUT_SIDE,
  MIN_CROP_SIZE,
  clamp,
  clampRect,
  cropTransform,
  displayPointToSource,
  fitDisplay,
  fullFrame,
  mapCropToSource,
  moveRect,
  normalizeSteps,
  outputScale,
  resizeRect,
  rotateCropWithStep,
  rotatedSize,
  sourcePointToDisplay,
  type Affine,
  type CropMapping,
  type Handle,
  type Point,
  type Rect,
  type Size,
} from '../src/components/chatInput/photoEdit/geometry.js'
// 文案与接线守卫要读这两份与 ChatInput / PhotoEditor 的源码
import { en } from '../src/i18n/en.js'
import { zh } from '../src/i18n/zh.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）')
const near = (actual: number, expected: number, message: string, epsilon = 1e-9) =>
  assert(Math.abs(actual - expected) <= epsilon, message + '（实测 ' + actual + '，期望 ' + expected + '）')

/** 从离线断言的运行目录读源文件；读不到直接红——静默跳过等于没守卫 */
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

const rectOf = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h })
const inside = (rect: Rect, bounds: Rect, epsilon = 1e-9) =>
  rect.x >= bounds.x - epsilon &&
  rect.y >= bounds.y - epsilon &&
  rect.x + rect.w <= bounds.x + bounds.w + epsilon &&
  rect.y + rect.h <= bounds.y + bounds.h + epsilon
const finiteRect = (rect: Rect) =>
  [rect.x, rect.y, rect.w, rect.h].every((value) => Number.isFinite(value))

const BOX: Rect = { x: 0, y: 0, w: 100, h: 80 }
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

// ---------- ① 夹取与平移 ----------
console.log('\n[photo-edit] ① clampRect / moveRect：框永远出不去边界')

eq(JSON.stringify(clampRect(rectOf(-10, -10, 200, 200), BOX)), JSON.stringify(rectOf(0, 0, 100, 80)), '整框越界时夹成整幅边界')
eq(JSON.stringify(clampRect(rectOf(90, 75, 40, 40), BOX)), JSON.stringify(rectOf(60, 40, 40, 40)), '右下角越界时整框往里推，尺寸不动')
eq(JSON.stringify(clampRect(rectOf(10, 10, 5, 5), BOX)), JSON.stringify(rectOf(10, 10, MIN_CROP_SIZE, MIN_CROP_SIZE)), '小于最小边长时抬到最小边长')
eq(JSON.stringify(clampRect(rectOf(95, 75, 5, 5), BOX)), JSON.stringify(rectOf(76, 56, MIN_CROP_SIZE, MIN_CROP_SIZE)), '既贴边又过小：先给足最小边长再往里推')
eq(JSON.stringify(clampRect(rectOf(5, 5, 95, 95), BOX)), JSON.stringify(rectOf(5, 0, 95, 80)), '只有高超界：只削高并往下夹回界内，宽与 x 一位不动')
eq(JSON.stringify(clampRect(rectOf(5, 5, 120, 120), BOX)), JSON.stringify(rectOf(0, 0, 100, 80)), '两条边都超界：削成整幅边界')
eq(clampRect(rectOf(50, 10, 100, 40), BOX).x, 0, '框宽 = 边界宽时 x 钉在 bounds.x（不出现负宽或负偏移）')
assert(inside(clampRect(rectOf(-5, -5, 10, 10), BOX), BOX), '夹完一定在界内（左上角越界这一支）')
eq(JSON.stringify(clampRect(rectOf(0, 0, 10, 10), { x: 0, y: 0, w: 0, h: 0 })), JSON.stringify(rectOf(0, 0, 0, 0)), '退化边界（舞台还没量到）产出零框，不产出负数')
assert(finiteRect(clampRect(rectOf(NaN, NaN, NaN, NaN), BOX)), 'NaN 输入不产出 NaN（指针事件偶尔喂 NaN）')
assert(inside(clampRect(rectOf(NaN, NaN, NaN, NaN), BOX), BOX), 'NaN 输入的兜底框仍在界内')

eq(JSON.stringify(moveRect(rectOf(10, 10, 20, 20), { x: 5, y: -5 }, BOX)), JSON.stringify(rectOf(15, 5, 20, 20)), 'moveRect 正常平移，尺寸一位不动')
eq(JSON.stringify(moveRect(rectOf(30, 30, 10, 10), { x: 5, y: 0 }, BOX)), JSON.stringify(rectOf(35, 30, 10, 10)), 'moveRect 绝不改尺寸：比最小边长还小的框也只是搬过去，不顺手放大')
eq(moveRect(rectOf(5, 5, 20, 20), { x: -1000, y: 0 }, BOX).x, 0, 'moveRect 往左上拖过头 → 贴住左边')
eq(moveRect(rectOf(70, 5, 20, 20), { x: 1000, y: 0 }, BOX).x, 80, 'moveRect 往右下拖过头 → 贴住右边（右下沿 = 边界宽）')
eq(moveRect(rectOf(10, 10, 20, 20), { x: NaN, y: NaN }, BOX).x, 10, 'moveRect 吃到 NaN 位移时原地不动')
assert(inside(moveRect(rectOf(90, 70, 20, 20), { x: 500, y: 500 }, BOX), BOX), 'moveRect 拖到底仍在界内')

// ---------- ② 8 把手缩放 ----------
console.log('\n[photo-edit] ② resizeRect：8 个把手各只动自己碰到的边')

const base = rectOf(20, 20, 40, 40)
const edges = (rect: Rect) => ({ left: rect.x, top: rect.y, right: rect.x + rect.w, bottom: rect.y + rect.h })
/** 每个把手该动哪两条边：w=西（左边）、e=东、n=北、s=南 */
const MOVED: Record<Handle, { west: boolean; east: boolean; north: boolean; south: boolean }> = {
  nw: { west: true, east: false, north: true, south: false },
  n: { west: false, east: false, north: true, south: false },
  ne: { west: false, east: true, north: true, south: false },
  e: { west: false, east: true, north: false, south: false },
  se: { west: false, east: true, north: false, south: true },
  s: { west: false, east: false, north: false, south: true },
  sw: { west: true, east: false, north: false, south: true },
  w: { west: true, east: false, north: false, south: false },
}
for (const handle of HANDLES) {
  const moved = MOVED[handle]
  const before = edges(base)
  const after = edges(resizeRect(base, handle, { x: 6, y: 4 }, BOX))
  eq(after.left !== before.left, moved.west, handle + ' 把手只改左边：动 = ' + moved.west)
  eq(after.right !== before.right, moved.east, handle + ' 把手只改右边：动 = ' + moved.east)
  eq(after.top !== before.top, moved.north, handle + ' 把手只改上边：动 = ' + moved.north)
  eq(after.bottom !== before.bottom, moved.south, handle + ' 把手只改下边：动 = ' + moved.south)
}
eq(resizeRect(base, 'e', { x: 10, y: 0 }, BOX).w, 50, '拖东边 +10 → 宽 +10、x 不变')
eq(resizeRect(base, 'w', { x: 10, y: 0 }, BOX).x, 30, '拖西边 +10 → x +10（框收缩），右沿不动')
eq(resizeRect(base, 'w', { x: 10, y: 0 }, BOX).w, 30, '拖西边 +10 → 宽 −10')
eq(edges(resizeRect(base, 'w', { x: 10, y: 0 }, BOX)).right, edges(base).right, '拖西边时右沿逐位不变')
eq(resizeRect(base, 'n', { x: 0, y: 8 }, BOX).h, 32, '拖北边 +8 → 高 −8、下沿不动')
eq(resizeRect(base, 'se', { x: 5, y: 5 }, BOX).w, 45, '拖东南角：宽 +5')
eq(resizeRect(base, 'se', { x: 5, y: 5 }, BOX).h, 45, '拖东南角：高 +5')
eq(resizeRect(base, 'e', { x: 1000, y: 0 }, BOX).w, 80, '东边拖出界 → 削到边界右沿')
eq(resizeRect(base, 'w', { x: 1000, y: 0 }, BOX).w, MIN_CROP_SIZE, '西边拖过对边 → 停在最小边长，不翻转成反向框')
eq(resizeRect(base, 'w', { x: 1000, y: 0 }, BOX).x, 36, '西边拖过对边 → 左沿停在「右沿 60 − 最小边长」处，右沿仍是 60')
eq(resizeRect(base, 'sw', { x: -1000, y: -1000 }, BOX).x, 0, '西南角拖出左上界 → 夹在 (0,0)')
for (const handle of HANDLES) {
  assert(
    inside(resizeRect(base, handle, { x: 5000, y: 5000 }, BOX), BOX) &&
      inside(resizeRect(base, handle, { x: -5000, y: -5000 }, BOX), BOX),
    handle + ' 把手往两个方向各拖到底都仍在界内'
  )
}
for (const handle of HANDLES) {
  const wide = resizeRect(base, handle, { x: 5000, y: 5000 }, BOX, 400)
  assert(inside(wide, BOX) && wide.w <= BOX.w && wide.h <= BOX.h, handle + ' 把手在「最小边长 > 边界」时也不越界')
}
eq(JSON.stringify(resizeRect(rectOf(0, 0, 0, 0), 'se', { x: 10, y: 10 }, { x: 0, y: 0, w: 0, h: 0 })), JSON.stringify(rectOf(0, 0, 0, 0)), '退化边界上缩放产出零框（不产出负宽高）')
assert(finiteRect(resizeRect(base, 'n', { x: NaN, y: NaN }, BOX)), 'resizeRect 吃到 NaN 位移不产出 NaN')
// ---------- ③ 旋转步数与**逆时针方向** ----------
console.log('\n[photo-edit] ③ rotatedSize / 方向：steps=1 是逆时针 90°，顶边转到左边')

eq(normalizeSteps(0), 0, '0 步还是 0 步')
eq(normalizeSteps(1), 1, '1 步')
eq(normalizeSteps(4), 0, '连点 4 次 = 原地')
eq(normalizeSteps(5), 1, '5 步 = 1 步')
eq(normalizeSteps(-1), 3, '负一步（反着数）= 3 步')
eq(normalizeSteps(-4), 0, '负四步 = 原地')
eq(normalizeSteps(-6), 2, '负六步 = 2 步')
eq(normalizeSteps(NaN), 0, 'NaN 归 0 步，不炸')
eq(rotatedSize(40, 20, 0).width, 40, '0 步：宽不变')
eq(JSON.stringify(rotatedSize(40, 20, 1)), JSON.stringify({ width: 20, height: 40 }), '1 步：长宽互换')
eq(JSON.stringify(rotatedSize(40, 20, 2)), JSON.stringify({ width: 40, height: 20 }), '2 步：换回来（朝向相反，尺寸相同）')
eq(JSON.stringify(rotatedSize(40, 20, 3)), JSON.stringify({ width: 20, height: 40 }), '3 步：又是互换')
eq(JSON.stringify(rotatedSize(40, 20, 4)), JSON.stringify(rotatedSize(40, 20, 0)), '4 步与 0 步的尺寸逐位相同')
eq(JSON.stringify(rotatedSize(40, 20, -1)), JSON.stringify(rotatedSize(40, 20, 3)), '−1 步与 3 步等价')
eq(JSON.stringify(rotatedSize(40, 20, 2)), JSON.stringify(rotatedSize(40, 20, 6)), '±4 的整数倍不改尺寸')

/** 源图四个角的名字，用来把「哪个角跑到哪」写成可判定的形式 */
const SRC_W = 40
const SRC_H = 20
const SRC_CORNERS: { name: string; x: number; y: number }[] = [
  { name: '左上', x: 0, y: 0 },
  { name: '右上', x: SRC_W, y: 0 },
  { name: '右下', x: SRC_W, y: SRC_H },
  { name: '左下', x: 0, y: SRC_H },
]
/** 期望表：源图每个角落到显示框的哪个角（CSS 像素，显示盒子取 rotatedSize） */
const CORNER_EXPECT: Record<number, string[]> = {
  0: ['左上', '右上', '右下', '左下'],
  1: ['左下', '左上', '右上', '右下'],
  2: ['右下', '左下', '左上', '右上'],
  3: ['右上', '右下', '左下', '左上'],
}
const CORNER_PX: Record<string, Point> = {}
for (const step of [0, 1, 2, 3]) {
  const box = rotatedSize(SRC_W, SRC_H, step)
  CORNER_PX['左上'] = { x: 0, y: 0 }
  CORNER_PX['右上'] = { x: box.width, y: 0 }
  CORNER_PX['右下'] = { x: box.width, y: box.height }
  CORNER_PX['左下'] = { x: 0, y: box.height }
  for (let index = 0; index < SRC_CORNERS.length; index += 1) {
    const corner = SRC_CORNERS[index]
    const expected = CORNER_PX[CORNER_EXPECT[step][index]]
    const actual = sourcePointToDisplay(corner.x, corner.y, box, step, SRC_W, SRC_H)
    eq(
      JSON.stringify(actual),
      JSON.stringify(expected),
      'step=' + step + '：原图' + corner.name + '角落在显示框' + CORNER_EXPECT[step][index]
    )
  }
}
// 方向的反例守卫：把「逆时针」写错成顺时针时，上面这 16 条会一起红；这里再钉一条口径描述
eq(
  JSON.stringify(sourcePointToDisplay(0, 0, rotatedSize(SRC_W, SRC_H, 1), 1, SRC_W, SRC_H)),
  JSON.stringify({ x: 0, y: 40 }),
  'step=1 是**逆时针**：原图左上角落在显示框左下角（顺时针写反会落在右上角）'
)
eq(
  JSON.stringify(displayPointToSource(10, 0, rotatedSize(SRC_W, SRC_H, 1), 1, SRC_W, SRC_H)),
  JSON.stringify({ x: 40, y: 10 }),
  'step=1 的显示框**顶边**中点 = 原图**右边**中点：顶边确实转到了左边那侧'
)
eq(
  JSON.stringify(displayPointToSource(0, 20, rotatedSize(SRC_W, SRC_H, 1), 1, SRC_W, SRC_H)),
  JSON.stringify({ x: 20, y: 0 }),
  'step=1 的显示框左边中点 = 原图顶边中点（同一条方向的另一种说法）'
)
/** 正反两条分支互为逆：四个方向 × 四个角，来回一次必须逐位回到原地 */
for (const step of [0, 1, 2, 3]) {
  const box = rotatedSize(SRC_W, SRC_H, step)
  const probes: Point[] = [
    { x: 0, y: 0 },
    { x: box.width, y: 0 },
    { x: box.width, y: box.height },
    { x: 0, y: box.height },
  ]
  for (const probe of probes) {
    const source = displayPointToSource(probe.x, probe.y, box, step, SRC_W, SRC_H)
    const back = sourcePointToDisplay(source.x, source.y, box, step, SRC_W, SRC_H)
    near(back.x, probe.x, 'step=' + step + '：显示角 (' + probe.x + ',' + probe.y + ') 走到源图再走回来 x 复原')
    near(back.y, probe.y, 'step=' + step + '：显示角 (' + probe.x + ',' + probe.y + ') 走到源图再走回来 y 复原')
  }
}

// ---------- ④ 舞台缩放 ----------
console.log('\n[photo-edit] ④ fitDisplay：照片一定装得进舞台，比例不变')

const STAGE: Size = { width: 300, height: 500 }
eq(JSON.stringify(fitDisplay({ width: 30, height: 50 }, STAGE)), JSON.stringify({ width: 300, height: 500 }), '同比例时放大铺满舞台')
eq(JSON.stringify(fitDisplay({ width: 4000, height: 3000 }, STAGE)), JSON.stringify({ width: 300, height: 225 }), '横图在竖舞台里按宽缩放')
eq(JSON.stringify(fitDisplay({ width: 1000, height: 4000 }, STAGE)), JSON.stringify({ width: 125, height: 500 }), '瘦长图按高缩放')
const fitted = fitDisplay({ width: 1234, height: 777 }, { width: 357, height: 611 })
assert(fitted.width <= 357 && fitted.height <= 611, 'fitDisplay 的结果一定不超过舞台')
near(fitted.width / fitted.height, 1234 / 777, 'fitDisplay 保持宽高比（floor 带来的误差远小于 1 像素）', 0.02)
eq(JSON.stringify(fitDisplay({ width: 10, height: 10 }, { width: 0, height: 0 })), JSON.stringify({ width: 1, height: 1 }), '舞台还没量到（0×0）时给 1×1，不产出 0 尺寸')
assert(finiteRect(rectOf(fitted.width, fitted.height, 0, 0)), 'fitDisplay 不产出 NaN')

// ---------- ⑤ 显示裁剪框 → 源图绘制参数 ----------
console.log('\n[photo-edit] ⑤ mapCropToSource：四个方向、贴边、细框、非方形、与舞台缩放无关')

const box0 = rotatedSize(SRC_W, SRC_H, 0)
const box1 = rotatedSize(SRC_W, SRC_H, 1)
const box2 = rotatedSize(SRC_W, SRC_H, 2)
const box3 = rotatedSize(SRC_W, SRC_H, 3)
eq(JSON.stringify(box0), JSON.stringify({ width: 40, height: 20 }), '0 步显示盒子 = 源图尺寸（本段用 1:1 显示，便于写死期望）')
const whole0 = mapCropToSource(fullFrame(box0), box0, 0, SRC_W, SRC_H)
eq(whole0.sx, 0, '0 步整图裁剪的源区从 0 开始')
eq(whole0.sw, SRC_W, '0 步整图裁剪的源区横向取满')
eq(whole0.sh, SRC_H, '0 步整图裁剪的源区纵向取满')
eq(JSON.stringify(whole0.transform), JSON.stringify({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), '0 步整图：矩阵就是单位矩阵')
const whole1 = mapCropToSource(fullFrame(box1), box1, 1, SRC_W, SRC_H)
eq(JSON.stringify([whole1.sx, whole1.sy, whole1.sw, whole1.sh]), '[0,0,40,20]', '1 步整图裁剪的源区仍是整图（旋转不改源区，只改摆法）')
eq(JSON.stringify([whole1.width, whole1.height]), '[20,40]', '1 步整图输出的画布尺寸换了向')
const quarter1 = mapCropToSource(rectOf(0, 0, 10, 20), box1, 1, SRC_W, SRC_H)
eq(JSON.stringify([quarter1.sx, quarter1.sy, quarter1.sw, quarter1.sh]), '[20,0,20,10]', '1 步取显示框左上 1/4 → 源图右半的下半（逆时针换算的具体落点）')
eq(quarter1.width, 10, '1 步那块输出的宽 = 显示框那块的宽（1:1 显示时本来就等值）')
eq(quarter1.height, 20, '1 步那块输出的高 = 显示框那块的高，长宽由 sw/sh 换向而来')
const quarter2 = mapCropToSource(rectOf(10, 0, 10, 10), box2, 2, SRC_W, SRC_H)
eq(JSON.stringify([quarter2.sx, quarter2.sy, quarter2.sw, quarter2.sh]), '[20,10,10,10]', '2 步取显示框左上角那块 → 源图右下那块（中心对称）')
const quarter3 = mapCropToSource(rectOf(0, 0, 10, 20), box3, 3, SRC_W, SRC_H)
eq(JSON.stringify([quarter3.sx, quarter3.sy, quarter3.sw, quarter3.sh]), '[0,10,20,10]', '3 步取显示框左上 1/4 → 源图左半的下半（与 1 步镜像，方向没写反）')
const corner0 = mapCropToSource(rectOf(30, 15, 10, 5), box0, 0, SRC_W, SRC_H)
eq(JSON.stringify([corner0.sx, corner0.sy, corner0.sw, corner0.sh]), '[30,15,10,5]', '0 步贴右下角：源区精确贴右下（四条边各 round 一次，不多不少）')
eq(corner0.width, 10, '0 步贴右下角：输出宽 = 10')
eq(mapCropToSource(rectOf(30, 15, 10, 5), box0, 0, SRC_W, SRC_H).scale, 1, '没超上限时 scale = 1，矩阵不掺缩放')

/** 舞台缩放无关：同一块内容在 2× 大的显示盒子里必须映射到同一个源区 */
const small = mapCropToSource(rectOf(10, 5, 20, 10), box0, 0, SRC_W, SRC_H)
const doubled = mapCropToSource(rectOf(20, 10, 40, 20), { width: 80, height: 40 }, 0, SRC_W, SRC_H)
eq(JSON.stringify([small.sx, small.sy, small.sw, small.sh]), JSON.stringify([doubled.sx, doubled.sy, doubled.sw, doubled.sh]), '显示盒子放大一倍 → 源区完全不变（crop 与 display 同一套单位）')
const smallRot = mapCropToSource(rectOf(0, 10, 10, 20), box1, 1, SRC_W, SRC_H)
const bigRot = mapCropToSource(rectOf(0, 20, 20, 40), { width: 40, height: 80 }, 1, SRC_W, SRC_H)
eq(JSON.stringify([smallRot.sx, smallRot.sy, smallRot.sw, smallRot.sh]), JSON.stringify([bigRot.sx, bigRot.sy, bigRot.sw, bigRot.sh]), '旋转过之后同样与舞台缩放无关')

/** 越界与退化输入：只能被夹住，不能映射出图外的像素 */
for (const step of [0, 1, 2, 3]) {
  const box = rotatedSize(SRC_W, SRC_H, step)
  const outside = mapCropToSource(rectOf(-10, -10, 1000, 1000), box, step, SRC_W, SRC_H)
  eq(outside.sx + outside.sw <= SRC_W && outside.sy + outside.sh <= SRC_H, true, 'step=' + step + '：裁剪框大幅越界也不映射出源图外')
  const thin = mapCropToSource(rectOf(box.width / 4 + 0.1, box.height / 4 + 0.1, 0.2, 0.2), box, step, SRC_W, SRC_H)
  assert(thin.sw >= 1 && thin.sh >= 1, 'step=' + step + '：不足 1 像素的细框也至少留 1 像素')
  assert(thin.sx >= 0 && thin.sy >= 0 && thin.sx + thin.sw <= SRC_W && thin.sy + thin.sh <= SRC_H, 'step=' + step + '：细框仍完整落在源图里')
  const zeroBox = mapCropToSource(rectOf(0, 0, 0, 0), { width: 0, height: 0 }, step, SRC_W, SRC_H)
  assert(zeroBox.sw >= 1 && zeroBox.sh >= 1 && zeroBox.width >= 1 && zeroBox.height >= 1, 'step=' + step + '：显示盒子塌陷时产出 1 像素框而不是 NaN/0')
}
// 矩阵用「输出像素 → 源图像素」的最近邻采样交叉验证：一条路径走仿射逆变换，另一条走归一化映射表
const CHAIN_W = 24
const CHAIN_H = 16
/** 源图的「颜色」：只由整数坐标决定，任何一次取色都可复现 */
const sourceColor = (x: number, y: number) => {
  const xi = Math.max(0, Math.min(CHAIN_W - 1, Math.floor(x)))
  const yi = Math.max(0, Math.min(CHAIN_H - 1, Math.floor(y)))
  return (xi * 31 + yi * 7919) % 65536
}
/** 一张「画出来」的图：只有尺寸与像素，用来做逐像素比对 */
type Raster = { width: number; height: number; pixels: number[] }
/** 按 map 的矩阵把输出画布画出来：输出像素中心做仿射逆变换回源图取色，等价于 drawImage 的最近邻 */
const render = (map: CropMapping): Raster => {
  const { a, b, c, d, e, f } = map.transform
  const det = a * d - b * c
  assert(det !== 0, '映射矩阵可逆（det 不为 0）')
  const pixels: number[] = []
  for (let row = 0; row < map.height; row += 1) {
    for (let col = 0; col < map.width; col += 1) {
      const ux = col + 0.5 - e
      const uy = row + 0.5 - f
      pixels.push(sourceColor(map.sx + (d * ux - c * uy) / det, map.sy + (-b * ux + a * uy) / det))
    }
  }
  return { width: map.width, height: map.height, pixels }
}
const sameRaster = (left: Raster, right: Raster) =>
  left.width === right.width &&
  left.height === right.height &&
  left.pixels.every((value, index) => value === right.pixels[index])
/** 把一张图**逆时针**转 90°：旧像素 (i, j) → 新像素 (j, 宽−1−i)，顶边确实转到左边 */
const rotateCCW = (image: Raster): Raster => {
  const width = image.width
  const pixels: number[] = []
  for (let row = 0; row < width; row += 1) {
    for (let col = 0; col < image.height; col += 1) {
      pixels.push(image.pixels[col * width + (width - 1 - row)])
    }
  }
  return { width: image.height, height: width, pixels }
}

console.log('\n[photo-edit] ⑥ 矩阵交叉验证：仿射逆变换 == 归一化映射表')

/** 四个方向各挑一块「源图边界正好落在整数像素」的裁剪框，两条路径必须逐位吻合 */
const CROSS: { step: number; crop: Rect; box: Size }[] = [
  { step: 0, crop: rectOf(10, 5, 20, 10), box: box0 },
  { step: 1, crop: rectOf(0, 0, 10, 20), box: box1 },
  { step: 2, crop: rectOf(10, 0, 10, 10), box: box2 },
  { step: 3, crop: rectOf(0, 0, 10, 20), box: box3 },
]
for (const item of CROSS) {
  const map = mapCropToSource(item.crop, item.box, item.step, SRC_W, SRC_H)
  eq(map.scale, 1, 'step=' + item.step + '：这组交叉验证的样本没有触发长边缩放')
  for (const [col, row] of [[0, 0], [1, 3], [5, 2], [9, 9]] as [number, number][]) {
    if (col >= map.width || row >= map.height) {
      continue
    }
    const { a, b, c, d, e, f } = map.transform
    const det = a * d - b * c
    const ux = col + 0.5 - e
    const uy = row + 0.5 - f
    const viaMatrix = {
      x: map.sx + (d * ux - c * uy) / det,
      y: map.sy + (-b * ux + a * uy) / det,
    }
    const viaNorm = displayPointToSource(
      item.crop.x + col + 0.5,
      item.crop.y + row + 0.5,
      item.box,
      item.step,
      SRC_W,
      SRC_H
    )
    near(viaMatrix.x, viaNorm.x, 'step=' + item.step + '：输出像素 (' + col + ',' + row + ') 的源图 x 两条路径一致')
    near(viaMatrix.y, viaNorm.y, 'step=' + item.step + '：输出像素 (' + col + ',' + row + ') 的源图 y 两条路径一致')
  }
}

console.log('\n[photo-edit] ⑦ 逐像素闭环：裁剪框随画面连点 4 次旋转 == 不旋转')

const chainBox0 = rotatedSize(CHAIN_W, CHAIN_H, 0)
const base0 = render(mapCropToSource(fullFrame(chainBox0), chainBox0, 0, CHAIN_W, CHAIN_H))
eq(base0.width, CHAIN_W, '0 步整图渲染宽 = 源宽')
eq(base0.height, CHAIN_H, '0 步整图渲染高 = 源高')
eq(base0.pixels[0], sourceColor(0, 0), '0 步渲染的左上像素就是源图左上像素')
let chainRect = fullFrame(chainBox0)
let chainBox = chainBox0
let rotated: Raster = base0
for (let step = 1; step <= 4; step += 1) {
  const turned = rotateCropWithStep(chainRect, chainBox, step - 1)
  chainRect = turned.rect
  chainBox = turned.display
  const drawn = render(mapCropToSource(chainRect, chainBox, step, CHAIN_W, CHAIN_H))
  rotated = rotateCCW(rotated)
  eq(JSON.stringify([drawn.width, drawn.height]), JSON.stringify([rotated.width, rotated.height]), '第 ' + step + ' 次旋转后输出尺寸与「把上一张逆时针转 90°」一致')
  assert(sameRaster(drawn, rotated), '第 ' + step + ' 次旋转的渲染与「上一张逆时针转 90°」逐像素相同')
}
assert(sameRaster(base0, rotated), '连点 4 次旋转（裁剪框随画面走）与完全不旋转**逐像素等价**')
eq(JSON.stringify([chainRect.x, chainRect.y, chainRect.w, chainRect.h]), '[0,0,24,16]', '随画面转 4 圈后裁剪框逐位回到原地')
const afterOne = mapCropToSource(fullFrame(rotatedSize(CHAIN_W, CHAIN_H, 1)), rotatedSize(CHAIN_W, CHAIN_H, 1), 1, CHAIN_W, CHAIN_H)
const afterOnePixels = render(afterOne)
eq(afterOnePixels.pixels[(afterOnePixels.height - 1) * afterOnePixels.width], sourceColor(0, 0), '1 步渲染的**左下**像素 = 源图左上像素（方向的反面证据：写成顺时针会跑到右下）')
eq(afterOnePixels.pixels[0], sourceColor(CHAIN_W - 1, 0), '1 步渲染的左上像素 = 源图右上像素')

/** 界面上的「旋转」是另一套语义：画面转、框在屏幕上不动，只做一次重新夹取 */
const uiRotate = (rect: Rect, display: Size) => {
  const next = { width: display.height, height: display.width }
  // 与 PhotoEditor 同一个口径：重新夹取只往里收（下限 1），不许把用户框好的范围放大
  return { rect: clampRect(rect, fullFrame(next), 1), display: next }
}
const fits = rectOf(2, 2, 12, 12)
let uiRect = fits
let uiBox = chainBox0
let uiMap = mapCropToSource(uiRect, uiBox, 0, CHAIN_W, CHAIN_H)
for (let step = 1; step <= 4; step += 1) {
  const turned = uiRotate(uiRect, uiBox)
  uiRect = turned.rect
  uiBox = turned.display
  uiMap = mapCropToSource(uiRect, uiBox, step, CHAIN_W, CHAIN_H)
}
eq(JSON.stringify(uiRect), JSON.stringify(fits), '框在两种朝向下都装得下时，连点 4 次后裁剪框逐位复原')
eq(JSON.stringify(uiMap), JSON.stringify(mapCropToSource(fits, chainBox0, 0, CHAIN_W, CHAIN_H)), '连点 4 次后的绘制参数与不点完全一致（含矩阵）')
const wide = rectOf(2, 6, 20, 4)
const squeezed = uiRotate(wide, chainBox0)
eq(squeezed.rect.w, 16, '横长条裁剪框在转成竖屏后按新显示盒子夹住（这就是「框不动、只重新夹」的代价）')
assert(inside(squeezed.rect, fullFrame(squeezed.display)), '被夹过的框仍在新的显示盒子内，映射不会跑到图外')

console.log('\n[photo-edit] ⑧ 长边上限与输出参数')

eq(MAX_OUTPUT_SIDE, 2560, '长边上限常量就是 2560（改它要连注释一起改）')
eq(JPEG_QUALITY, 0.92, 'JPEG 质量常量就是 0.92')
eq(MIN_CROP_SIZE, 24, '最小裁剪边长常量就是 24 CSS 像素')
const hugeBox = rotatedSize(4000, 3000, 0)
const shrunk = mapCropToSource(fullFrame(hugeBox), hugeBox, 0, 4000, 3000)
eq(shrunk.width, 2560, '4000×3000 整图输出长边缩到 2560')
eq(shrunk.height, 1920, '短边等比到 1920')
near(shrunk.scale, 0.64, '缩放系数 0.64')
// 缩放后的画布尺寸**向上**取整：矩阵把内容铺到 natural × scale（可能带小数），
// 向下取整会在右边 / 下边留下一条没画到的缝（JPEG 里是黑边），向上取整最多裁掉半个像素
assert(shrunk.width >= Math.floor(4000 * shrunk.scale), '缩放后的画布宽不小于内容宽（不留没画到的缝）')
assert(shrunk.height >= Math.floor(3000 * shrunk.scale), '缩放后的画布高不小于内容高')
assert(shrunk.width <= Math.ceil(4000 * shrunk.scale) && shrunk.height <= Math.ceil(3000 * shrunk.scale), '向上取整最多半个像素，不会多出一整行')
eq(JSON.stringify([shrunk.sx, shrunk.sy, shrunk.sw, shrunk.sh]), '[0,0,4000,3000]', '缩的是输出画布，源图取样的仍是整图（不因缩放丢边）')
const shrunkRot = mapCropToSource(fullFrame(rotatedSize(4000, 3000, 1)), rotatedSize(4000, 3000, 1), 1, 4000, 3000)
eq(JSON.stringify([shrunkRot.width, shrunkRot.height]), '[1920,2560]', '转 90° 后同样压长边：输出 1920×2560')
eq(shrunkRot.transform.c, shrunkRot.scale, '1 步矩阵里的缩放确实乘进去了（c = scale）')
eq(shrunkRot.transform.f, shrunkRot.sw * shrunkRot.scale, '1 步矩阵的 f = sw × scale')
eq(outputScale(100, 50), 1, '没超上限时不缩放')
near(outputScale(5000, 100), 2560 / 5000, '只有一边超长时按那条边缩')
eq(outputScale(5000, 100, 0), 1, 'maxSide = 0 当作不限制')
eq(outputScale(5000, 100, Number.POSITIVE_INFINITY), 1, 'maxSide = Infinity 当作不限制')
eq(JSON.stringify(cropTransform(0, 8, 6, 1)), JSON.stringify({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), '0 步矩阵就是单位矩阵')
// ---------- ⑨ 源码守卫：接线没跑偏、样式与 d.ts 同步、禁用 API 没混进来 ----------
console.log('\n[photo-edit] ⑨ 接线守卫：只有拍照这条路会弹编辑器')

const chatInput = readSource('src/components/chatInput/ChatInput.tsx')
assert(/capture="environment"[\s\S]{0,240}acceptCameraImage\(/.test(chatInput), '拍照 input 的 onChange 走 acceptCameraImage')
assert(!/capture="environment"[\s\S]{0,240}acceptImages\(/.test(chatInput), '拍照 input 不再直接调 acceptImages')
assert(/ref=\{albumInputRef\}[\s\S]{0,240}acceptImages\(Array\.from/.test(chatInput), '相册 input 仍直接走 acceptImages（多选不弹编辑器）')
assert(/ref=\{fileInputRef\}[\s\S]{0,240}acceptFiles\(Array\.from/.test(chatInput), '文件 input 仍走 acceptFiles，与编辑器无关')
eq(chatInput.split('acceptCameraImage').length - 1, 2, 'acceptCameraImage 只出现两次：定义 + 拍照 input 的 onChange')
eq(chatInput.split('acceptImages(').length - 1, 1, 'acceptImages 只剩相册那一个调用点（编辑层确认改走带编辑意图那条路，别的路一律不许绕进来）')
assert(
  /onDone=\{\(\{ file, intent \}\)[\s\S]{0,900}addDraftFiles\(sessionId, images, getActiveProvider\(\), undefined, intent\)/.test(chatInput),
  '编辑层确认回调把「原件 + 编辑意图」交给 addDraftFiles：绘制与编码在面板外的队列里做（点确定不再卡好几秒）'
)
assert(chatInput.includes('<PhotoEditor'), 'ChatInput 里挂了 PhotoEditor')
/** acceptImages 本体逐字符比对：相册 / 文件 / 粘贴 / 拖拽共用这条路，**一行都不许动** */
const ACCEPT_IMAGES_SOURCE = [
  '  const acceptImages = (files: File[]) => {',
  '    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {',
  '      return',
  '    }',
  '    const currentImages = attachments.filter((item) => item.isImage).length',
  '    const { files: images, error } = prepareImageSelection(files, currentImages)',
  '    if (error) {',
  '      showToast(error)',
  '      return',
  '    }',
  '    void addDraftFiles(sessionId, images, getActiveProvider()).then(reportAddError)',
  '  }',
].join('\n')
assert(chatInput.includes(ACCEPT_IMAGES_SOURCE), 'acceptImages 本体逐字符未改（相册 / 文件 / 粘贴 / 拖拽那条路一行都没动）')

console.log('\n[photo-edit] ⑩ 编辑器守卫：兼容口径、失败退回、无障碍与内存')

const editor = readSource('src/components/chatInput/photoEdit/PhotoEditor.tsx')
const cssSource = readSource('src/components/chatInput/photoEdit/PhotoEditor.module.css')
const geometrySource = readSource('src/components/chatInput/photoEdit/geometry.ts')
/** 编码层搬进 renderEdited.ts 了（相册 / 文件 / 拍照三条路共用，且不能带 CSS 链），守卫跟着搬 */
const renderSource = readSource('src/components/chatInput/photoEdit/renderEdited.ts')
/** 老 WebView 兼容：这些 API 版本未知时不能赌（解码走 img + createObjectURL，绘制走单张 canvas） */
const BANNED = ['OffscreenCanvas', 'structuredClone', '.toSorted(', '.toReversed(', '.toSpliced(', 'createImageBitmap', 'showModal()', 'ResizeObserverEntry(', 'toDataURL']
for (const token of BANNED) {
  assert(!editor.includes(token), '编辑器里没有 ' + token + '（壳与 WebView 的内核版本未知）')
  assert(!renderSource.includes(token), '编码层 renderEdited.ts 里也没有 ' + token)
}
assert(!/^import /m.test(geometrySource) && !geometrySource.includes('document.') && !geometrySource.includes('window.'), 'geometry.ts 零 import、不碰 document / window：纯到可以在 Node 里直接断言')
assert(editor.includes('URL.createObjectURL(file)') && /URL\.revokeObjectURL\(url\)/.test(editor), '临时地址建了也随卸载回收（不漏内存）')
assert(editor.includes('setPointerCapture') && editor.includes('releasePointerCapture'), '拖动用 Pointer Events + 指针捕获（鼠标与触屏一套代码）')
assert(/new File\(\[blob\], file\.name,\s*\{[^}]*type: 'image\/jpeg'[^}]*lastModified: file\.lastModified/.test(renderSource), '输出 File 的名字与 lastModified 沿用原件，type 为 image/jpeg')
assert(renderSource.includes('JPEG_QUALITY') && renderSource.includes('MAX_OUTPUT_SIDE'), '输出走 geometry 里的质量与长边上限常量，不在组件里另写一套')
assert(renderSource.includes("getContext('2d')"), '画布只要默认的 2d 上下文，不额外要缓冲（内存吃紧时少要一点是一张是一张）')
assert(/showToast\(\{ type: 'error', key: 'photoEditFailed' \}\)/.test(editor), '编辑失败弹提示并把原文件交回去（绝不吞照片）')
assert(editor.includes('onError={fallbackToOriginal}'), '解码失败也走同一条退回原图的路')
assert(editor.includes('role="dialog"') && editor.includes('aria-modal="true"') && editor.includes("aria-label={t('photoEditTitle')}"), '编辑层是有名字的 dialog')
assert(editor.includes("aria-label={t('cancel')}") && editor.includes("aria-label={t('photoEditReset')}") && editor.includes("aria-label={t('photoEditRotate')}"), '×、还原、旋转三个按钮都有 aria-label')
assert(editor.includes("useDismiss(true, [panelRef], onCancel, { captureEscape: true })"), 'Esc 取消沿用仓库现成的 useDismiss')
assert(editor.includes('panelRef.current?.focus('), '遮罩打开时焦点进到面板里')
for (const action of ['cancel', 'reset', 'rotate', 'confirm']) {
  assert(editor.includes('data-editor-action="' + action + '"'), '编辑器给浏览器探针留了读数点：data-editor-action=' + action)
}
assert(/data-crop=/.test(editor) && /data-steps=/.test(editor), '裁剪框与旋转步数都写在 data-* 上，探针能读不用猜')
assert(/clampRect\(crop, bounds, 1\)/.test(editor), '渲染期的重新夹取只往里收：不把用户框好的范围放大回去')
assert(/resizeRect\(drag\.origin, drag\.handle, delta, bounds, MIN_CROP_SIZE\)/.test(editor), '最小边长只在缩放这一条路上生效')
assert(/moveRect\(drag\.origin, delta, bounds\)/.test(editor), '平移不传最小边长：moveRect 只搬不改尺寸')
assert(/\.surface\s*\{[\s\S]*?touch-action:\s*none/.test(cssSource), '.surface 写了 touch-action: none（拖框时页面不跟手滚）')
assert(/\.root\s*\{[\s\S]*?position:\s*fixed/.test(cssSource) && /z-index:\s*1100/.test(cssSource), '.root 是铺满视口的固定层，层级压在弹窗之上、查看器之下')
assert(/env\(safe-area-inset-/.test(cssSource), '顶栏与底栏避开刘海与手势条')
/** 压暗层级：裁剪框外那层压暗只许盖照片，工具栏必须始终亮着（实测被糊住时按钮底 (37,59,112)） */
assert(/\.stage\s*\{[^}]*isolation:\s*isolate/.test(cssSource), '.stage 自成层叠上下文：裁剪框外那层压暗只许画在舞台里，不许漫到顶栏 / 底栏上')
for (const bar of ['topBar', 'bottomBar']) {
  const rule = new RegExp('\\.' + bar + '\\s*\\{([^}]*)\\}').exec(cssSource)
  assert(
    !!rule && /position:\s*relative/.test(rule[1]) && /z-index:\s*1\b/.test(rule[1]),
    '.' + bar + ' 显式压在压暗之上（position: relative + z-index: 1）：不给层级「确定」按钮底就被 0.56 的黑蒙成 (37,59,112)，对比度不达标'
  )
}
const frameShadow = /\.frame\s*\{[^}]*box-shadow:\s*([^;]+);/.exec(cssSource)
eq(
  frameShadow ? frameShadow[1].replace(/\s+/g, ' ').trim() : null,
  '0 0 0 100vmax rgba(0, 0, 0, 0.56)',
  '反向断言：框外压暗仍是 100vmax 满铺 + rgba(0, 0, 0, 0.56)（压暗要保留，工具栏发暗靠层级修，拿「缩小半径 / 调淡阴影」当修法是禁止的）'
)

/** 类名 ↔ d.ts 双向一致：这是仓库里那批守卫的同款口径，漏一个键就判红 */
const dts = readSource('src/components/chatInput/photoEdit/PhotoEditor.module.css.d.ts')
const cssNames = new Set<string>()
for (const match of cssSource.matchAll(/(^|[\s,{:;>+~])\.([A-Za-z][A-Za-z0-9_-]*)/gm)) {
  cssNames.add(match[2])
}
assert(cssNames.size >= 12, '从 PhotoEditor.module.css 抓到 ' + cssNames.size + ' 个类名（太少说明正则或文件不对）')
for (const name of cssNames) {
  assert(dts.includes('"' + name + '"'), '样式改了要同步 d.ts：.' + name + ' 在 PhotoEditor.module.css.d.ts 里有键')
}
const declared = [...dts.matchAll(/readonly "([A-Za-z0-9_-]+)"/g)].map((match) => match[1])
eq(declared.length, cssNames.size, 'd.ts 的键数量与 css 的类名数量一致（不多也不少）')
for (const name of declared) {
  assert(cssNames.has(name), 'd.ts 里的 ' + name + ' 在 css 里确有这条规则（不留死键）')
}

console.log('\n[photo-edit] ⑪ i18n：中英键数与顺序一致，新键都在')

eq(Object.keys(zh).length, Object.keys(en).length, 'zh 与 en 的键数相等')
eq(Object.keys(zh).join('|'), Object.keys(en).join('|'), 'zh 与 en 的键名与顺序逐位一致')
const photoKeys = Object.keys(zh).filter((key) => key.startsWith('photoEdit'))
eq(photoKeys.join('|'), 'photoEditTitle|photoEditLoading|photoEditReset|photoEditRotate|photoEditHint|photoEditFailed', '新增的 6 个 photoEdit 键都在 zh 里（en 由上一条逐位盯着）')
for (const key of ['cancel', 'confirm']) {
  assert(Object.hasOwn(zh, key) && Object.hasOwn(en, key), '复用的现成键 ' + key + ' 还在')
}
assert(typeof zh.photoEditFailed === 'string' && zh.photoEditFailed.includes('原图'), '失败提示说的是「已按原图添加」，不是一句「出错了」')