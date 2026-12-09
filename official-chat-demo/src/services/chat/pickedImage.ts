/**
 * 进「对话缓冲区」的每一张图片，先在本机过一道：**解不解得开 + 长边超限就重编码**。
 *
 * 用户真机反馈的两个 bug 都在这条路上：
 * - 「相册添加照片后显示全黑」：草稿预览就是 \`<img src={objectURL}>\`，内核解不开时露出来的是
 *   卡片那层深色底 —— 于是"黑"。相册 / 文件入口拿到的是**手机原件**（超大，或 HEIC 被
 *   ContentResolver 报成 \`image/jpeg\`，壳按 MIME 转 JPG 那一步就被骗过去了）；
 * - 「拍照点确认后卡好几秒」：编辑层原来在点击回调里 \`await canvas.toBlob\`。
 *
 * 四个根因候选（MIME 骗人 / 超出内核解码上限 / content:// 授权在 Activity 重建后被收回 /
 * 内核压根不支持这格式）在「**拿解码当探针**」这一条面前是同一件事：解得开就重编码成 JPEG，
 * 解不开就明着标出来 —— **绝不静默吞照片**。
 *
 * 这一层刻意不碰 React、不碰样式：service（drafts.ts）与 Node 离线断言都要导得进来。
 * 长边上限与 JPEG 质量沿用拍照编辑层那一套常量，两处不可能算出两个数。
 */
import { fullFrame, MAX_OUTPUT_SIDE, type PhotoEditIntent } from '../../components/chatInput/photoEdit/geometry.js'
import { renderEditedFile } from '../../components/chatInput/photoEdit/renderEdited.js'
import { resolveMimeType } from '../attachments.js'

/** 与拍照编辑层同一个长边上限（同一个常量，不是抄一份） */
export const PICKED_IMAGE_MAX_SIDE = MAX_OUTPUT_SIDE

/** 本机对这张图的处理结论：原样留着 / 重编码成 JPEG / 本机解不开 */
export type PickedImageAction = 'keep' | 'reencode' | 'invalid'

/**
 * 文件头四个字节读出来的真实格式。
 * 相册与 content:// 回来的 MIME 与后缀都可能骗人（HEIC 常被写成 image/jpeg + .jpg），
 * 「原样保留」这条快路要求名字、MIME、字节三者一致，所以必须真读四个字节。
 */
export type PickedImageHeader = 'jpeg' | 'png' | 'other' | 'unknown'

/**
 * 这张图「按字节看」是什么格式。HEIC 常被报成 \`image/jpeg\`，所以**后缀优先于 MIME**：
 * 后缀写着 heic/heif/hif 就不许走「原样保留」那条快路 —— 必须重新编成真 JPEG，
 * 否则我们只是把一份服务端也可能解不开的 HEIC 字节挂上 jpeg 的标签发出去。
 */
export const pickedImageFormatOf = (mimeType: string, name: string): 'jpeg' | 'png' | 'other' => {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (ext === 'heic' || ext === 'heif' || ext === 'hif') {
    return 'other'
  }
  const type = (mimeType || '').toLowerCase()
  if (type === 'image/jpeg' || type === 'image/jpg') {
    return 'jpeg'
  }
  if (type === 'image/png') {
    return 'png'
  }
  if (ext === 'jpg' || ext === 'jpeg') {
    return 'jpeg'
  }
  if (ext === 'png') {
    return 'png'
  }
  return 'other'
}

/**
 * 重编码出来的是 JPEG，名字后缀必须跟着**字节**走：
 * 否则发送端拿着 \`IMG_0001.HEIC\` 的名字发 JPEG 的字节，MIME / 后缀 / 字节三者不自洽。
 * 没有后缀（content:// 常见）就补一个；只剩空串时给个兜底名。
 */
export const jpegNameOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return (stem || 'photo') + '.jpg'
}

export type PickedImageDecision = {
  /** 解码探针的结果：false = 本机解不开 */
  decoded: boolean
  width: number
  height: number
  mimeType: string
  name: string
  /** 用户在编辑层动过裁剪或旋转：不管多大都必须重编码，"够小"不构成跳过的理由 */
  edited: boolean
  /** 长边上限：默认与编辑层同一个常量，离线断言要能单独喂值验证边界 */
  maxSide?: number
  /**
   * 文件头读出来的真实格式。**默认 unknown = 不轻放**：没验过字节就不许走「原样保留」。
   * 与 mimeType / name 一起构成「名字、MIME、字节三者自洽」这一条判据。
   */
  header?: PickedImageHeader
}

/** 只读四个字节就够定格式；读不到（异常 / 太短）算 unknown，不许蒙混成「已经是 JPEG」 */
export const readImageHeader = async (file: File): Promise<PickedImageHeader> => {
  try {
    const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    if (bytes.length < 4) {
      return 'other'
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'jpeg'
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'png'
    }
    return 'other'
  } catch {
    return 'unknown'
  }
}

/**
 * 决策表（纯函数，_test/picked-image.test.ts 逐条钉住）：
 * - 解不开 → \`invalid\`（原件保留，卡片标红，发送闸拦住它）；
 * - 用户编辑过 → \`reencode\`；
 * - 不是 JPEG/PNG（含后缀是 HEIC 而 MIME 谎报 jpeg）→ \`reencode\`；
 * - 文件头与名字 / MIME 不一致（含没读过文件头）→ \`reencode\`；
 * - 名字、MIME、字节三者都是 JPEG/PNG 且长边 ≤ 上限 → \`keep\`：**一个字节都不重编码**，
 *   不无谓掉画质也不白花时间。
 */
export const decidePickedImage = (input: PickedImageDecision): PickedImageAction => {
  const maxSide = input.maxSide ?? PICKED_IMAGE_MAX_SIDE
  if (
    !input.decoded ||
    !Number.isFinite(input.width) ||
    !Number.isFinite(input.height) ||
    input.width < 1 ||
    input.height < 1
  ) {
    return 'invalid'
  }
  if (input.edited) {
    return 'reencode'
  }
  const format = pickedImageFormatOf(input.mimeType, input.name)
  if (format !== 'jpeg' && format !== 'png') {
    return 'reencode'
  }
  // 后缀与 MIME 说是 jpeg、字节却是 HEIC（.heic 改名 .jpg、或相册只按扩展名给 MIME）：
  // 这种原件传上去服务端一样不收，必须重编码成真 JPEG 再传。
  const header = input.header ?? 'unknown'
  if (header !== format) {
    return 'reencode'
  }
  return Math.max(input.width, input.height) <= maxSide ? 'keep' : 'reencode'
}

/**
 * 解码探针：解得开就给出那张位图。
 * EXIF 方向由 Chromium 的 \`image-orientation: from-image\` 在解码时就地处理，
 * 所以 naturalWidth/Height 与后面 drawImage 看到的是同一份已转正的图（与编辑层同一口径）。
 * 解不开时**隔一小会儿再读一次**：content:// 的授权偶尔是刚重建完抖一下，别一上来就判死。
 */
/** 这台机器有没有「验真」的能力（拿 Image + objectURL 试解一次） */
export const canProbeImages = (): boolean =>
  typeof Image === 'function' && typeof URL?.createObjectURL === 'function'

export const decodeImageFile = (file: File, retryDelayMs = 250): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    // 没有 DOM（Node 自测包、极端环境下内核不给 Image 构造器）一律当「本机解不开」，
    // **绝不把异常抛出去**：这条链路上面是 fire-and-forget 的队列，抛出去就是未处理的 rejection。
    if (typeof Image !== 'function' || typeof URL?.createObjectURL !== 'function') {
      resolve(null)
      return
    }
    const attempt = (mayRetry: boolean) => {
      let url = ''
      let revoked = false
      const release = () => {
        if (revoked || !url) {
          return
        }
        revoked = true
        URL.revokeObjectURL(url)
      }
      try {
        url = URL.createObjectURL(file)
        const image = new Image()
        image.onload = () => {
          release()
          resolve(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null)
        }
        image.onerror = () => {
          release()
          if (mayRetry && retryDelayMs > 0) {
            setTimeout(() => attempt(false), retryDelayMs)
            return
          }
          resolve(null)
        }
        image.src = url
      } catch {
        release()
        resolve(null)
      }
    }
    attempt(true)
  })

export type PickedImageResult = { file: File; action: PickedImageAction }

/**
 * 一条路处理所有进缓冲区的图片。**不抛异常吞照片**：解不开返回原件 + \`invalid\`，
 * 编码环节挂了也退回原件（至少照片还在用户手里，预览也还解得开）。
 *
 * @param intent 拍照编辑层的编辑意图；null / 不传 = 没编辑，只做验真与尺寸处理
 */
export const preparePickedImage = async (
  file: File,
  intent: PhotoEditIntent | null = null
): Promise<PickedImageResult> => {
  // 连验真的能力都没有（现实里只有 Node 自测包会走到这条路）：**原样放行**。
  // 没能力检查就去标「本机打不开」是诬陷用户的照片，那条路只能由真的解码失败来触发。
  if (!canProbeImages()) {
    return { file, action: 'keep' }
  }
  // 编辑层动过的必重编码，那几个字节就不用读了
  const header = intent === null ? await readImageHeader(file) : 'unknown'
  const image = await decodeImageFile(file)
  const action = decidePickedImage({
    decoded: image !== null,
    width: image?.naturalWidth ?? 0,
    height: image?.naturalHeight ?? 0,
    mimeType: resolveMimeType(file),
    header,
    name: file.name,
    edited: intent !== null,
  })
  if (action !== 'reencode' || image === null) {
    return { file, action }
  }
  try {
    // 没编辑过就把「整幅」当意图：显示盒子按源图原始尺寸给，映射结果 = 整图 + 长边上限
    const frame =
      intent ??
      {
        crop: fullFrame({ width: image.naturalWidth, height: image.naturalHeight }),
        display: { width: image.naturalWidth, height: image.naturalHeight },
        steps: 0,
      }
    const encoded = await renderEditedFile(file, image, frame.crop, frame.display, frame.steps)
    const name = jpegNameOf(file.name)
    return {
      file:
        name === file.name
          ? encoded
          : new File([encoded], name, { type: 'image/jpeg', lastModified: file.lastModified }),
      action,
    }
  } catch {
    return { file, action: 'keep' }
  }
}

/**
 * 相册一次能选 20 张：同时开 20 张 2560 的画布，低端机必炸。所以整条本机图片流水线**串行**
 * （写法照 attachments.ts 里 MAX_CONCURRENT 那个队列，只是并发限 1）。
 */
export const PICKED_IMAGE_CONCURRENT = 1

type PickedJob = () => void
const pickedQueue: PickedJob[] = []
let pickedRunning = 0

const runNextPicked = () => {
  while (pickedRunning < PICKED_IMAGE_CONCURRENT) {
    const job = pickedQueue.shift()
    if (!job) {
      return
    }
    job()
  }
}

/** 排队处理一张图：FIFO；某一张失败只影响它自己，不卡住后面的 */
export const enqueuePickedImage = <T>(task: () => Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    pickedQueue.push(() => {
      pickedRunning++
      task()
        .then(resolve, reject)
        .finally(() => {
          pickedRunning--
          runNextPicked()
        })
    })
    runNextPicked()
  })

/** 探针与离线断言用：此刻跑着几个、排着几个 */
export const pickedImageQueueStats = () => ({ running: pickedRunning, waiting: pickedQueue.length })

/** 图片卡片的本机处理态（非图片条目不带这个字段） */
export type DraftImageState = 'processing' | 'invalid'

/** 发送闸门的三态 */
export type ImageLocalGate = 'ready' | 'processing' | 'invalid'

/**
 * 发送闸门判定（纯函数）：invalid **优先于** processing —— 有一张本机根本打不开的图，
 * 提示就该是「删掉这张」，而不是让用户对着一张永远发不出去的照片白等。
 * 都处理完才 ready；非图片一律不参与判定（文档那条路有它自己的闸）。
 */
export const imageLocalGateOf = (
  items: { isImage: boolean; imageState?: DraftImageState }[]
): ImageLocalGate => {
  let processing = false
  for (const item of items) {
    if (!item.isImage) {
      continue
    }
    if (item.imageState === 'invalid') {
      return 'invalid'
    }
    if (item.imageState === 'processing') {
      processing = true
    }
  }
  return processing ? 'processing' : 'ready'
}

