/**
 * 「编辑意图 → JPEG」这一步：一张画布、一次 drawImage。
 *
 * 从 PhotoEditor.tsx 里搬出来，是为了让**相册 / 文件 / 拍照**三条路共用同一套编码
 * （services 与 Node 离线断言都导得进来：组件文件带着 CSS Module，rspack.test.config.ts 里没有 CSS 规则）。
 * 这一层只 import geometry，不碰 React、不碰样式。
 *
 * 只画一次：旋转变换直接折进 setTransform（见 geometry.ts 的 cropTransform），
 * **绝不**先做一张「整图旋转」的大 canvas —— 4000×3000 的位图在低端 WebView 上
 * 再拷一份就是几十到上百 MB 的 RGBA，进程会被系统直接杀掉。
 * 任何一步失败都往外抛，由调用方退回原图。
 */
import { JPEG_QUALITY, MAX_OUTPUT_SIDE, mapCropToSource, type Rect, type Size } from './geometry.js'

const renderEdited = (
  image: HTMLImageElement,
  crop: Rect,
  display: Size,
  steps: number
): Promise<Blob> =>
  new Promise((resolve, reject) => {
    const map = mapCropToSource(
      crop,
      display,
      steps,
      image.naturalWidth,
      image.naturalHeight,
      MAX_OUTPUT_SIDE
    )
    const canvas = document.createElement('canvas')
    canvas.width = map.width
    canvas.height = map.height
    const ctx = canvas.getContext('2d')
    // 内核没给 2d 上下文（内存吃紧时真的会给 null）：交给退回原图那条路
    if (!ctx) {
      reject(new Error('canvas 2d context unavailable'))
      return
    }
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('canvas.toBlob unavailable'))
      return
    }
    const t = map.transform
    ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
    ctx.drawImage(image, map.sx, map.sy, map.sw, map.sh, 0, 0, map.sw, map.sh)
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('toBlob returned null'))),
      'image/jpeg',
      JPEG_QUALITY
    )
  })

/**
 * 编出来的那张：名字与 lastModified 沿用原件，附件卡与去重逻辑看不出它被裁过。
 * 字节是 JPEG 而原件后缀不是 jpg 时，**后缀由调用方按真实字节校正**（见 services/chat/pickedImage.ts）：
 * 名字/MIME/字节三者必须自洽，否则发送端会拿着 HEIC 的名字发 JPEG 的字节。
 */
export const renderEditedFile = (
  file: File,
  image: HTMLImageElement,
  crop: Rect,
  display: Size,
  steps: number
): Promise<File> =>
  renderEdited(image, crop, display, steps).then(
    (blob) =>
      new File([blob], file.name, {
        type: 'image/jpeg',
        lastModified: file.lastModified,
      })
  )

