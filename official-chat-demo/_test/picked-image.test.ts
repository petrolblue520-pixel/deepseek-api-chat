/**
 * 进「对话缓冲区」的图片：决策表、并发限 1 的队列、发送闸门三态。
 * 前四段都是纯函数在 Node 里直接断言；最后两段是源码守卫（防后来人把修法改回去）。
 *
 * 跑法与其余自测一样：
 *   .\node_modules\.bin\rspack.cmd build -c rspack.test.config.ts ; node _test-out/test.js
 */
import {
  PICKED_IMAGE_CONCURRENT,
  PICKED_IMAGE_MAX_SIDE,
  decidePickedImage,
  enqueuePickedImage,
  imageLocalGateOf,
  jpegNameOf,
  pickedImageFormatOf,
  pickedImageQueueStats,
  canProbeImages,
  readImageHeader,
  preparePickedImage,
  type PickedImageAction,
  type PickedImageDecision,
} from '../src/services/chat/pickedImage.js'
import { MAX_OUTPUT_SIDE } from '../src/components/chatInput/photoEdit/geometry.js'
import { en } from '../src/i18n/en.js'
import { zh } from '../src/i18n/zh.js'
import { readFileSync } from 'node:fs'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）')

/** 读源文件；读不到直接红（静默跳过等于没守卫） */
const readSource = (relative: string): string => {
  for (const candidate of [relative, '../' + relative, 'official-chat-demo/' + relative]) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}

// ---------- ① 决策表 ----------

console.log('\n[picked-image] ① 决策表：什么时候一个字节都不重编码')

eq(PICKED_IMAGE_MAX_SIDE, MAX_OUTPUT_SIDE, '长边上限与拍照编辑层是同一个常量（不是抄一份两个数）')

const decide = (over: Partial<PickedImageDecision>): PickedImageAction =>
  decidePickedImage({
    decoded: true,
    width: 1200,
    height: 800,
    mimeType: 'image/jpeg',
    name: 'IMG_0001.jpg',
    edited: false,
    header: 'jpeg',
    ...over,
  })

eq(decide({}), 'keep', 'JPEG 且长边在上限内、用户没编辑过 → 原样保留（不无谓掉画质，也不白花时间）')
eq(decide({ width: MAX_OUTPUT_SIDE, height: 1 }), 'keep', '长边正好压在上限上 → 仍算够小')
eq(decide({ width: MAX_OUTPUT_SIDE + 1, height: 1 }), 'reencode', '长边超一个像素就要重编码（边界不是"差不多就行"）')
eq(decide({ width: 5000, height: 3000 }), 'reencode', '手机原件 5000×3000 → 削到长边上限')
eq(decide({ mimeType: 'image/png', name: 'shot.png', header: 'png' }), 'keep', 'PNG 名字 / MIME / 字节三样都对得上：原样保留')
eq(decide({ mimeType: 'image/png', name: 'shot.png', header: 'png', width: 5000, height: 3000 }), 'reencode', 'PNG 超限一样要重编码')
eq(decide({ mimeType: 'image/jpeg', name: 'IMG_0001.HEIC' }), 'reencode', 'HEIC 被相册报成 image/jpeg：后缀优先于 MIME，必须编成真 JPEG')
eq(decide({ mimeType: 'image/heic', name: 'IMG_0001' }), 'reencode', 'MIME 老实说 HEIC、名字没后缀 → 也要重编码')
eq(decide({ mimeType: '', name: 'image' }), 'reencode', 'MIME 与后缀都认不出来（content:// 常见）→ 不赌，重编码')
eq(decide({ width: 800, height: 600, edited: true }), 'reencode', '用户在编辑层动过裁剪 / 旋转：不管多小都必须重编码')
eq(decide({ decoded: false }), 'invalid', '本机解不开 → invalid（HEIC 解不开、超出解码上限、content:// 授权被收回都走这一条）')
eq(decide({ decoded: false, width: 800, height: 600, mimeType: 'image/jpeg' }), 'invalid', '解不开优先于"格式够小"：不能因为看着是 jpeg 就放行')
eq(decide({ width: 0, height: 0 }), 'invalid', '解出 0×0 当解不开处理（有些内核失败时就这样）')
eq(decide({ width: Number.NaN, height: 800 }), 'invalid', '尺寸不是有限数 → invalid，不让 NaN 混进后面的算式')
eq(
  decidePickedImage({ decoded: true, width: 101, height: 10, mimeType: 'image/jpeg', name: 'a.jpg', edited: false, header: 'jpeg', maxSide: 100 }),
  'reencode',
  'maxSide 可注入：判据能吃边界值，断言才钉得住'
)

eq(
  decidePickedImage({ decoded: true, width: 1200, height: 800, mimeType: 'image/jpeg', name: 'a.jpg', edited: false }),
  'reencode',
  'header 缺省（没读过文件头）不算「已经是 JPEG」：默认不轻放'
)
eq(decide({ header: 'unknown' }), 'reencode', '文件头读不出来（content:// 抽风）→ 重编码，不赌它一定是 jpeg')
eq(decide({ header: 'other' }), 'reencode', '后缀 .jpg + MIME image/jpeg 但字节是别的格式（HEIC 改名混进来）→ 重编码')
eq(decide({ header: 'png' }), 'reencode', '名字与 MIME 都说 jpeg、字节却是 PNG：三者不自洽就重编码')
eq(decide({ header: 'jpeg' }), 'keep', '只有名字 + MIME + 字节都是 JPEG 且够小，才允许一个字节都不动')
eq(await readImageHeader(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xdb])], 'a.jpg')), 'jpeg', 'FF D8 FF 判 jpeg')
eq(await readImageHeader(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png')), 'png', '89 50 4E 47 判 png')
eq(await readImageHeader(new File([new Uint8Array([0, 0, 0, 0x18])], 'IMG_1.jpg')), 'other', 'HEIC 的 ftyp 头当场露馅：名字叫 .jpg 也不算 jpeg')
eq(await readImageHeader(new File([], 'a.jpg')), 'other', '短于四个字节的当 other（不是 unknown：读到了，只是不够长）')

// 没有 DOM 的运行时（就是这个自测包自己）：既不重编码，也不许把用户的照片说成"打不开"
eq(canProbeImages(), false, '这台"机器"（Node 自测包）确实没有验真能力')
const passed = await preparePickedImage(new File([new Uint8Array([255, 216])], 'IMG_9.jpg', { type: 'image/jpeg' }))
eq(passed.action, 'keep', '验真能力缺失时原样放行：没检查过就不许标 invalid（真机上 Image 恒在，走不到这条路）')
eq(passed.file.name, 'IMG_9.jpg', '原样放行交回的就是原件本身（不吞照片）')
const passedHeic = await preparePickedImage(new File([new Uint8Array([0])], 'IMG_9.heic', { type: 'image/jpeg' }))
eq(passedHeic.action, 'keep', '同一条路对 HEIC 也一样：没能力验真就不重编码，交给后面的闸门')

// ---------- ② 名字 / MIME / 字节自洽 ----------

console.log('\n[picked-image] ② 后缀、MIME 与字节三者必须自洽')

eq(pickedImageFormatOf('image/jpeg', 'IMG_1.HEIC'), 'other', '后缀写着 HEIC 就不算 jpeg（MIME 骗人时以后缀为准）')
eq(pickedImageFormatOf('image/heif', 'a.heif'), 'other', 'heif 同一条')
eq(pickedImageFormatOf('image/jpeg', 'a.jpg'), 'jpeg', '正常 jpeg')
eq(pickedImageFormatOf('IMAGE/JPEG', 'a'), 'jpeg', 'MIME 大小写不敏感')
eq(pickedImageFormatOf('image/png', 'x'), 'png', 'MIME 说 png 就按 png')
eq(pickedImageFormatOf('', 'x.webp'), 'other', 'webp 不在"原样保留"白名单里')
eq(jpegNameOf('IMG_0001.HEIC'), 'IMG_0001.jpg', '重编码出来的是 JPEG：HEIC 的名字必须换成 .jpg')
eq(jpegNameOf('a.jpeg'), 'a.jpg', '已有后缀一并换掉，不留 .jpeg 与 .jpg 两套口径')
eq(jpegNameOf('noext'), 'noext.jpg', '没后缀就补一个（content:// 回来的原件常没后缀）')
eq(jpegNameOf(''), 'photo.jpg', '空名字给兜底，不发一个没有名字的 File 出去')

// ---------- ③ 并发限 1 的队列 ----------

console.log('\n[picked-image] ③ 队列：相册一次 20 张也不能同时开 20 张画布')

eq(PICKED_IMAGE_CONCURRENT, 1, '本机图片流水线并发就是 1（低端机上 20 张 2560 画布必炸）')

const order: number[] = []
let live = 0
let peak = 0
const twenty = Array.from({ length: 20 }, (_unused, index) => () => {
  live++
  peak = Math.max(peak, live)
  return new Promise<void>((resolve, reject) => {
    setTimeout(() => {
      order.push(index)
      live--
      if (index === 7) {
        reject(new Error('这张编不动'))
        return
      }
      resolve()
    }, index % 3)
  })
})
const settled = await Promise.allSettled(twenty.map((task) => enqueuePickedImage(task)))

eq(peak, 1, '一次进 20 个，任意时刻真正在跑的一直 ≤ 1（实测峰值 ' + peak + '）')
eq(order.join(','), Array.from({ length: 20 }, (_unused, index) => String(index)).join(','), '完成顺序与进队顺序逐位一致（FIFO，不会后来者插队）')
eq(settled.filter((item) => item.status === 'fulfilled').length, 19, '第 8 张失败不影响其余 19 张做完')
eq((settled[7] as PromiseRejectedResult).reason.message, '这张编不动', '失败那张把原因原样交回调用方，不静默吞掉')
eq(JSON.stringify(pickedImageQueueStats()), '{"running":0,"waiting":0}', '全部跑完后队列是空的（不涨队列、不漏任务）')

// ---------- ④ 发送闸门三态 ----------

console.log('\n[picked-image] ④ 发送闸门：处理中 / 打不开 / 就绪')

eq(imageLocalGateOf([]), 'ready', '没附件就谈不上拦')
eq(imageLocalGateOf([{ isImage: false }]), 'ready', '只有文档：图片这道闸不参与（文档有它自己的闸）')
eq(imageLocalGateOf([{ isImage: true }]), 'ready', '图片处理完了（没有 imageState 这个键）→ ready')
eq(imageLocalGateOf([{ isImage: true, imageState: 'processing' }]), 'processing', '还在本机处理 → 拦住并提示等待')
eq(imageLocalGateOf([{ isImage: true, imageState: 'invalid' }]), 'invalid', '本机打不开 → 拦住并说清怎么办')
eq(
  imageLocalGateOf([{ isImage: true, imageState: 'processing' }, { isImage: true, imageState: 'invalid' }]),
  'invalid',
  'invalid 优先于 processing：有一张永远发不出去就别让用户白等'
)
eq(
  imageLocalGateOf([{ isImage: true, imageState: 'invalid' }, { isImage: true, imageState: 'processing' }]),
  'invalid',
  '顺序换一下结论不变（判定不依赖数组顺序）'
)
eq(
  imageLocalGateOf([{ isImage: false, imageState: 'processing' }, { isImage: true }]),
  'ready',
  '非图片条目即使带着处理中的字段也不参与判定（文档那条路自己管自己）'
)

// ---------- ⑤ i18n 新键 ----------

console.log('\n[picked-image] ⑤ 三句新文案：中英都在，卡片那句短、toast 那句能自查')

for (const key of ['imageProcessingHint', 'imageProcessingToast', 'imageUnreadableCard', 'imageUnreadableToast'] as const) {
  assert(typeof zh[key] === 'string' && zh[key].length > 0, 'zh 里有 ' + key)
  assert(typeof en[key] === 'string' && en[key].length > 0, 'en 里有 ' + key)
}
assert(Object.keys(zh).length === Object.keys(en).length, '加了新键之后 zh 与 en 的键数仍相等（' + Object.keys(zh).length + '）')
assert(zh.imageProcessingHint.length <= 8, '卡片上那句「' + zh.imageProcessingHint + '」收得进 64px 的缩略图')
assert(zh.imageUnreadableCard.length <= 6, '卡片上的失败标签短到放得下（' + zh.imageUnreadableCard + '）')
assert(zh.imageUnreadableToast.includes('HEIC'), 'toast 里点名 HEIC：用户能自己去想"我这张是不是 iPhone 拍的"')
assert(zh.imageProcessingToast.includes('稍'), '处理中的 toast 明确让人等，而不是含糊一句')

// ---------- ⑥ 结构守卫 ----------

console.log('\n[picked-image] ⑥ 结构守卫：修法本身钉住，别被"顺手优化"改回去')

const pickedSource = readSource('src/services/chat/pickedImage.ts')
const renderSource = readSource('src/components/chatInput/photoEdit/renderEdited.ts')
const editorSource = readSource('src/components/chatInput/photoEdit/PhotoEditor.tsx')
const draftsSource = readSource('src/services/chat/drafts.ts')
const storeSource = readSource('src/services/chat/store.ts')
const cardSource = readSource('src/components/chatInput/DraftAttachments.tsx')
const inputSource = readSource('src/components/chatInput/ChatInput.tsx')

assert(
  !/from 'react'/.test(pickedSource) && !/\.module\.css/.test(pickedSource),
  'pickedImage.ts 不 import React、不碰样式：service 与 Node 自测包都导得进来（测试配置里没有 CSS 规则）'
)
assert(
  !/from 'react'/.test(renderSource) && !/\.module\.css/.test(renderSource),
  'renderEdited.ts 同样不 import React、不碰样式：编码层是三条路共用的，不是组件私货'
)
assert(!draftsSource.includes('PhotoEditor.tsx') && !draftsSource.includes('photoEdit/PhotoEditor.js'), 'drafts.ts 不引组件：CSS Module 会顺着 import 链把自测包炸掉')
assert(/getContext\('2d'\)/.test(renderSource), '画布只要默认的 2d 上下文（编码层搬进 renderEdited.ts 后仍只此一处）')
assert(
  /new File\(\[blob\], file\.name,\s*\{[^}]*type: 'image\/jpeg'[^}]*lastModified: file\.lastModified/.test(renderSource),
  '输出 File 的名字与 lastModified 沿用原件（后缀由调用方按真实字节再校正）'
)
assert(!/\.toBlob\(/.test(editorSource), '编辑层里再没有 canvas 编码调用：点「确定」不再等 JPEG 编完（用户反馈的「确认后卡好几秒」）')
assert(!editorSource.includes('renderEditedFile('), '编辑层也不自己调编码：它只交出编辑意图，画布那一步在队列里')
assert(/onDone\(\{ file, intent/.test(editorSource), '编辑层交出的是「原件 + 编辑意图」，不是一个编完的 File')
assert(
  inputSource.indexOf('setCameraPhoto(null)') < inputSource.indexOf('addDraftFiles(sessionId, images, getActiveProvider(), undefined, intent)'),
  'ChatInput 先关面板、再把编辑意图排进队列（顺序反了就又变成"点了确定没反应"）'
)
assert(/data-image-state=/.test(cardSource), '卡片给浏览器探针留了读数点：data-image-state')
assert(/onError=\{\(\) => setDecodeFailed\(true\)\}/.test(cardSource), '预览解不开时卡片当场标成「本机打不开」，不留一块黑当谜团')
assert(
  /header,/.test(pickedSource) && /await readImageHeader\(file\)/.test(pickedSource),
  '流水线真的读了那四个字节并喂进决策表（不是只在表里留个字段好看）'
)
assert(draftsSource.includes("imageState: 'processing' as const"), '图片进缓冲区那一刻就是「处理中」：卡片先出现，预览先用原件')
assert(
  draftsSource.indexOf('imageLocalGateOf(draft.attachments)') < draftsSource.indexOf('planReplyRoute('),
  'drafts 里本机闸门排在路由计算之前（§36：先本机处理 → 再算路由 → 再过闸）'
)
assert(
  draftsSource.indexOf('preparePickedImage(attachment.file, intent)') < draftsSource.indexOf('upload(done.next, provider)'),
  '图片的上传任务在**本机处理完成之后**才建：传上去的与预览的是同一张图'
)
assert(!/added\.forEach\(\(attachment\) => upload\(attachment, provider\)\)/.test(draftsSource), '旧的"图片一进来就上传"那条没有了：原件字节不再绕过验真')
assert(
  storeSource.indexOf("imageLocalGateOf(getDraft(targetSessionId).attachments) !== 'ready'") < storeSource.indexOf("planDraftImages(files, getActiveProvider()).plan.mode === 'block'"),
  'sendMessage 里第零道闸在最前：本机没处理完就一条请求都不发'
)
assert(storeSource.includes('draftImageLocalBlock') && storeSource.includes("key: 'imageProcessingToast'"), '发送按钮为什么点不动，有一条同口径的判定说得出口')
assert(/return \{ file, action \}/.test(pickedSource), '解不开时返回的是**原件**（invalid 不许吞照片）')
assert(/export const PICKED_IMAGE_MAX_SIDE = MAX_OUTPUT_SIDE/.test(pickedSource), '长边上限直接等于 geometry 里那个常量，没有在 service 里另写一个数字')

