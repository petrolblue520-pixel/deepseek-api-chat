/**
 * 拍照裁剪编辑器的**纯几何**：矩形夹取、8 把手缩放、平移、旋转后的显示尺寸，
 * 以及最要紧的一件——把「显示坐标里的裁剪框」映射回「源图的绘制参数」。
 *
 * 这一层只有数字：不碰 DOM、不碰 canvas、不读 EXIF，所以整块能在 Node 里穷尽断言
 * （见 _test/photo-edit-geometry.test.ts）。组件那边只负责把指针事件换算成 delta。
 *
 * 方向口径（**唯一口径**，改这里必须连断言一起改）：
 * - steps 是「**逆时针 90°**」的步数，正数 = 逆时针，一律先归一化到 0..3；
 * - steps=1 时画面的**顶边转到左边**，也就是原图的左上角落在显示框的**左下角**；
 * - 画布坐标 x 向右、y 向下（Canvas 常规），所以「视觉逆时针」写成 ctx.rotate 是**负角度**。
 *   这里刻意不给角度、只给 setTransform 的六元仿射矩阵，把正负号这类低级错误挡在门外。
 *
 * 单位口径（也只有一套）：
 * - crop 与 display 是**同一套单位**：照片在屏幕上那个盒子里的 CSS 像素，
 *   所以舞台怎么缩放（fitDisplay）都不影响映射结果；
 * - 源图坐标是解码后位图的整数像素。**EXIF 方向由 Chromium 的 image-orientation: from-image
 *   在解码时就地处理**，img.naturalWidth/Height 与 drawImage 看到的是同一份已转正的位图，
 *   所以这里绝不出现 EXIF 字样。
 */

/** 裁剪框最小边长（显示坐标 CSS 像素）：比这更小等于把整张照片糊成一个点，没有编辑意义 */
export const MIN_CROP_SIZE = 24

/**
 * 输出长边上限。手机随手一拍就是 4000×3000，低端 WebView 上分配 48MP 的 canvas
 * （RGBA 约 190MB）会被系统直接杀掉进程；2560 长边对多模态看图足够，也把上传体积压住。
 */
export const MAX_OUTPUT_SIDE = 2560

/** 输出 JPEG 质量：裁完仍要让模型看得清字，0.92 在体积与文字可读性之间取中 */
export const JPEG_QUALITY = 0.92

/** 矩形（x/y 是左上角） */
export type Rect = { x: number; y: number; w: number; h: number }
/** 尺寸 */
export type Size = { width: number; height: number }
/** 点 / 位移 */
export type Point = { x: number; y: number }
/**
 * 「编辑意图」：显示坐标里的裁剪框 + 显示盒子 + 逆时针步数。
 * 编码发生在哪（面板里、还是缓冲区那条串行队列里）都只认这三个值，不另传一套形状。
 */
export type PhotoEditIntent = { crop: Rect; display: Size; steps: number }

/** 8 个把手：四角 + 四边（n=北边中点、w=西边中点……） */
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

/** 仿射六元：ctx.setTransform(a, b, c, d, e, f)，(x,y) → (a·x + c·y + e, b·x + d·y + f) */
export type Affine = { a: number; b: number; c: number; d: number; e: number; f: number }

/** 裁剪映射结果：源图取哪一块、输出多大、以及怎么摆正 */
export type CropMapping = {
  /** 源图裁剪区（整数像素，保证 1 ≤ sw ≤ srcW、1 ≤ sh ≤ srcH） */
  sx: number
  sy: number
  sw: number
  sh: number
  /** 归一化后的旋转步数 0..3 */
  steps: number
  /** 输出画布尺寸（已按 maxSide 等比缩过） */
  width: number
  height: number
  /** 输出相对「未缩放的裁剪区」的等比系数（≤ 1） */
  scale: number
  /** 喂给 ctx.setTransform 的矩阵：把「以源裁剪区左上角为原点的局部坐标」摆到输出画布上 */
  transform: Affine
}

/** 非有限数（NaN / Infinity）一律换成兜底值：指针事件偶尔会喂进 NaN */
const num = (value: number, fallback = 0) => (Number.isFinite(value) ? value : fallback)

/** 夹到 [min, max]；调用方保证 min ≤ max（本文件所有调用点都成立，断言里有专门一条盯着） */
export const clamp = (value: number, min: number, max: number) =>
  value < min ? min : value > max ? max : value

/** 步数归一化到 0..3：负数（反着点）与超过 4 圈都在这里收口 */
export const normalizeSteps = (steps: number): number => {
  const value = Math.trunc(num(steps, 0)) % 4
  return value < 0 ? value + 4 : value
}

/** 整图作为裁剪框：初始状态与「还原」都是它 */
export const fullFrame = (display: Size): Rect => ({
  x: 0,
  y: 0,
  w: Math.max(0, num(display.width, 0)),
  h: Math.max(0, num(display.height, 0)),
})

/** 把裁剪框夹进边界：先定边长（≥ 最小、≤ 边界），再定位置；两条都夹住才保证整框在界内 */
export const clampRect = (rect: Rect, bounds: Rect, minSize: number = MIN_CROP_SIZE): Rect => {
  const min = Math.max(1, num(minSize, 1))
  const maxW = Math.max(0, num(bounds.w, 0))
  const maxH = Math.max(0, num(bounds.h, 0))
  // 极窄照片 / 极小舞台容不下最小边长时以边界为准：绝不产出越界的框
  const w = clamp(num(rect.w, Math.min(min, maxW)), Math.min(min, maxW), maxW)
  const h = clamp(num(rect.h, Math.min(min, maxH)), Math.min(min, maxH), maxH)
  return {
    x: clamp(num(rect.x, bounds.x), bounds.x, bounds.x + maxW - w),
    y: clamp(num(rect.y, bounds.y), bounds.y, bounds.y + maxH - h),
    w,
    h,
  }
}

const touchesWest = (handle: Handle) => handle === 'w' || handle === 'nw' || handle === 'sw'
const touchesEast = (handle: Handle) => handle === 'e' || handle === 'ne' || handle === 'se'
const touchesNorth = (handle: Handle) => handle === 'n' || handle === 'nw' || handle === 'ne'
const touchesSouth = (handle: Handle) => handle === 's' || handle === 'sw' || handle === 'se'

/**
 * 拖一个把手改框。
 * 只动这个把手碰到的边，其余边**逐位不变**（四角把手动两条）；
 * 拖过的边被夹在「对边 − 最小边长」与边界之间，既翻不过去也顶不出界。
 */
export const resizeRect = (
  rect: Rect,
  handle: Handle,
  delta: Point,
  bounds: Rect,
  minSize: number = MIN_CROP_SIZE
): Rect => {
  const min = Math.max(1, num(minSize, 1))
  // 起点先自洽：越界的旧框在放大成更大的越界之前先夹回来
  const base = clampRect(rect, bounds, min)
  const maxW = Math.max(0, num(bounds.w, 0))
  const maxH = Math.max(0, num(bounds.h, 0))
  // base 在界内且边长 ≥ minW，所以 right − minW ≥ bounds.x，下面每个夹取区间都合法
  const minW = Math.min(min, maxW)
  const minH = Math.min(min, maxH)
  const right = base.x + base.w
  const bottom = base.y + base.h
  const dx = num(delta.x, 0)
  const dy = num(delta.y, 0)
  const left = touchesWest(handle) ? clamp(base.x + dx, bounds.x, right - minW) : base.x
  const east = touchesEast(handle) ? clamp(right + dx, left + minW, bounds.x + maxW) : right
  const top = touchesNorth(handle) ? clamp(base.y + dy, bounds.y, bottom - minH) : base.y
  const south = touchesSouth(handle) ? clamp(bottom + dy, top + minH, bounds.y + maxH) : bottom
  return { x: left, y: top, w: east - left, h: south - top }
}

/**
 * 平移裁剪框：**尺寸一位都不改**，只把整框夹在界内（框比界宽时贴上界，不会出现负宽度）。
 * 这里刻意不传最小边长：拖一下就把框撑大是幻觉，最小边长只在 resizeRect 里说话。
 */
export const moveRect = (rect: Rect, delta: Point, bounds: Rect): Rect => {
  const base = clampRect(rect, bounds, 1)
  return {
    x: clamp(base.x + num(delta.x, 0), bounds.x, bounds.x + Math.max(0, num(bounds.w, 0)) - base.w),
    y: clamp(base.y + num(delta.y, 0), bounds.y, bounds.y + Math.max(0, num(bounds.h, 0)) - base.h),
    w: base.w,
    h: base.h,
  }
}

/** 旋转后的**图像像素**尺寸：奇数步交换长宽；归一化保证 ±4 步等价于原地 */
export const rotatedSize = (srcW: number, srcH: number, steps: number): Size => {
  const width = Math.max(1, Math.round(num(srcW, 1)))
  const height = Math.max(1, Math.round(num(srcH, 1)))
  return normalizeSteps(steps) % 2 === 1 ? { width: height, height: width } : { width, height }
}

/**
 * 等比缩放到舞台内（允许放大：小图也得占满裁剪区，否则手指没地方拖）。
 * 取 floor 保证结果**一定**不超过舞台，宁少半个像素也不溢出。
 */
export const fitDisplay = (size: Size, stage: Size): Size => {
  const width = Math.max(1, num(size.width, 1))
  const height = Math.max(1, num(size.height, 1))
  const stageW = Math.max(1, num(stage.width, 1))
  const stageH = Math.max(1, num(stage.height, 1))
  const scale = Math.min(stageW / width, stageH / height)
  return {
    width: Math.max(1, Math.min(stageW, Math.floor(width * scale))),
    height: Math.max(1, Math.min(stageH, Math.floor(height * scale))),
  }
}

// 下面两张归一化映射表是整个功能的心脏：源图归一化 (sx, sy) ⇄ 显示框归一化 (ux, uy)。
// 归一化之后与舞台缩放完全无关；正反两条分支必须互为逆，断言里逐个方向、逐角验证。
const forwardNorm = (sx: number, sy: number, step: number): Point => {
  switch (step) {
    case 1:
      // 逆时针 90°：顶边转到左边 → 源图左上角 (0,0) 落到显示框左下角 (0,1)
      return { x: sy, y: 1 - sx }
    case 2:
      return { x: 1 - sx, y: 1 - sy }
    case 3:
      return { x: 1 - sy, y: sx }
    default:
      return { x: sx, y: sy }
  }
}

const inverseNorm = (ux: number, uy: number, step: number): Point => {
  switch (step) {
    case 1:
      return { x: 1 - uy, y: ux }
    case 2:
      return { x: 1 - ux, y: 1 - uy }
    case 3:
      return { x: uy, y: 1 - ux }
    default:
      return { x: ux, y: uy }
  }
}

/** 源图坐标（允许浮点像素）→ 显示框里的 CSS 像素坐标 */
export const sourcePointToDisplay = (
  x: number,
  y: number,
  display: Size,
  steps: number,
  srcW: number,
  srcH: number
): Point => {
  const width = Math.max(1, Math.round(num(srcW, 1)))
  const height = Math.max(1, Math.round(num(srcH, 1)))
  const norm = forwardNorm(num(x, 0) / width, num(y, 0) / height, normalizeSteps(steps))
  return {
    x: norm.x * Math.max(1, num(display.width, 1)),
    y: norm.y * Math.max(1, num(display.height, 1)),
  }
}

/** 显示框里的 CSS 像素坐标 → 源图坐标（浮点像素，不做取整：取整只在算裁剪区边界时做一次） */
export const displayPointToSource = (
  x: number,
  y: number,
  display: Size,
  steps: number,
  srcW: number,
  srcH: number
): Point => {
  const width = Math.max(1, Math.round(num(srcW, 1)))
  const height = Math.max(1, Math.round(num(srcH, 1)))
  const norm = inverseNorm(
    num(x, 0) / Math.max(1, num(display.width, 1)),
    num(y, 0) / Math.max(1, num(display.height, 1)),
    normalizeSteps(steps)
  )
  return { x: norm.x * width, y: norm.y * height }
}

/**
 * 把裁剪框**随画面一起**转一步（内容不动、框跟着走），从 steps 的显示空间搬到 steps+1 的显示空间。
 *
 * 界面上点「旋转」时刻意**不**用它（那是「框在屏幕上不动、画面转」，见 PhotoEditor 的注释）；
 * 它存在的意义是给离线断言一条「同一个内容转四圈必须回到原地、且逐像素等价」的可用路径。
 * 转 90° 就是显示盒子换向，所以下一个新盒子直接取宽高互换。
 */
export const rotateCropWithStep = (
  crop: Rect,
  display: Size,
  steps: number
): { rect: Rect; display: Size } => {
  const box = {
    width: Math.max(1, num(display.width, 1)),
    height: Math.max(1, num(display.height, 1)),
  }
  const next = { width: box.height, height: box.width }
  const step = normalizeSteps(steps)
  const nextStep = normalizeSteps(steps + 1)
  const corners = [
    [crop.x, crop.y],
    [crop.x + crop.w, crop.y],
    [crop.x, crop.y + crop.h],
    [crop.x + crop.w, crop.y + crop.h],
  ]
  const mapped = corners.map(([px, py]) => {
    const source = inverseNorm(px / box.width, py / box.height, step)
    return forwardNorm(source.x, source.y, nextStep)
  })
  const xs = mapped.map((point) => point.x)
  const ys = mapped.map((point) => point.y)
  const rect: Rect = {
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  }
  return { rect: clampRect(rect, fullFrame(next)), display: next }
}

/**
 * 长边超过 maxSide 时等比缩到 maxSide。
 * 只有**正的有限数**才算上限：0、负数、NaN、Infinity 一律当作「不限制」（返回 1）。
 */
export const outputScale = (
  width: number,
  height: number,
  maxSide: number = MAX_OUTPUT_SIDE
): number => {
  const side = Math.max(num(width, 1), num(height, 1))
  const cap = num(maxSide, 0)
  if (!Number.isFinite(cap) || cap <= 0 || side <= cap) {
    return 1
  }
  return cap / side
}

/**
 * 「源裁剪区左上角为原点的局部坐标」→「输出画布坐标」的仿射矩阵（已叠上等比缩放 s）。
 *
 * 四个分支各自用「裁剪区四个角落在输出四角哪里」推出来，断言里逐角验一遍：
 * - 0 步：原样；
 * - 1 步（逆时针 90°）：裁剪区左上角 → 输出左下角，右上角 → 左上角；
 * - 2 步：中心对称；
 * - 3 步（逆时针 270°）：左上角 → 右上角。
 */
export const cropTransform = (steps: number, sw: number, sh: number, scale = 1): Affine => {
  const s = num(scale, 1)
  switch (normalizeSteps(steps)) {
    case 1:
      return { a: 0, b: -s, c: s, d: 0, e: 0, f: sw * s }
    case 2:
      return { a: -s, b: 0, c: 0, d: -s, e: sw * s, f: sh * s }
    case 3:
      return { a: 0, b: s, c: -s, d: 0, e: sh * s, f: 0 }
    default:
      return { a: s, b: 0, c: 0, d: s, e: 0, f: 0 }
  }
}

/**
 * 显示坐标里的裁剪框 → 源图绘制参数（**整个功能的心脏**）。
 *
 * 组件里只有这几行：
 *   const map = mapCropToSource(crop, display, steps, img.naturalWidth, img.naturalHeight)
 *   canvas.width = map.width
 *   canvas.height = map.height
 *   ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
 *   ctx.drawImage(img, map.sx, map.sy, map.sw, map.sh, 0, 0, map.sw, map.sh)
 * 一张画布、一次 drawImage 成图，绝不做「整图旋转的大 canvas」（低端 WebView 会 OOM）。
 *
 * 边界取整的做法：先把四个角映射回源图（浮点），取包围盒，**四条边各自 round 一次**，
 * 再用「右边 − 左边」得到宽度。这样整图裁剪一定精确落在 (0, 0, srcW, srcH) 上，
 * 1 像素的细框也至少留 1 像素，不会因两端各自取整而凭空少一条边。
 */
export const mapCropToSource = (
  crop: Rect,
  display: Size,
  steps: number,
  srcW: number,
  srcH: number,
  maxSide: number = MAX_OUTPUT_SIDE
): CropMapping => {
  const width = Math.max(1, Math.round(num(srcW, 1)))
  const height = Math.max(1, Math.round(num(srcH, 1)))
  const box = {
    width: Math.max(1, num(display.width, 1)),
    height: Math.max(1, num(display.height, 1)),
  }
  const step = normalizeSteps(steps)
  // 归一化 + 夹进 0..1：crop 越界（舞台刚变过、还没重新夹）也不会映射出图外的像素
  const u0 = clamp(num(crop.x, 0) / box.width, 0, 1)
  const u1 = clamp(num(crop.x + crop.w, 0) / box.width, 0, 1)
  const v0 = clamp(num(crop.y, 0) / box.height, 0, 1)
  const v1 = clamp(num(crop.y + crop.h, 0) / box.height, 0, 1)
  const corners = [
    inverseNorm(u0, v0, step),
    inverseNorm(u1, v0, step),
    inverseNorm(u0, v1, step),
    inverseNorm(u1, v1, step),
  ]
  const left = Math.round(Math.min(...corners.map((point) => point.x)) * width)
  const right = Math.round(Math.max(...corners.map((point) => point.x)) * width)
  const top = Math.round(Math.min(...corners.map((point) => point.y)) * height)
  const bottom = Math.round(Math.max(...corners.map((point) => point.y)) * height)
  // 先夹起点，再夹终点到 [起点 + 1, 边长]：细框最少留 1 像素，且一定在源图里
  const sx = clamp(left, 0, width - 1)
  const sy = clamp(top, 0, height - 1)
  const sw = clamp(right, sx + 1, width) - sx
  const sh = clamp(bottom, sy + 1, height) - sy
  // 90° 的整数倍旋转把一个 sw×sh 的块精确变成 sh×sw，所以输出尺寸从源裁剪区推，不碰浮点
  const odd = step % 2 === 1
  const natural = odd ? { width: sh, height: sw } : { width: sw, height: sh }
  const scale = outputScale(natural.width, natural.height, maxSide)
  return {
    sx,
    sy,
    sw,
    sh,
    steps: step,
    // 向上取整：宁可裁掉半个像素，也不在右边 / 下边留一条没画到的缝（JPEG 里那就是一条黑边）
    width: Math.max(1, Math.ceil(natural.width * scale)),
    height: Math.max(1, Math.ceil(natural.height * scale)),
    scale,
    transform: cropTransform(step, sw, sh, scale),
  }
}