import type { TranslationMessage } from '../../../i18n/index.js'
import { isAcceptedExt, isImage, resolveMimeType } from '../../../services/attachments.js'

/**
 * 拍照 / 相册两个图片入口的选图处理。
 * 只做两件事：给 content:// 回来的无名图片补扩展名、按「图片最多 20 张」校验。
 * 上传白名单、单文件大小、全局 50 个上限都仍由 services/attachments.ts 的 validateFiles 负责。
 */

/** 图片入口（拍照、相册）的单次上限：只作用于图片，不改全局 MAX_COUNT */
export const MAX_IMAGE_COUNT = 20

/** 已知图片 MIME → 上传白名单里的扩展名；content:// 回来的文件常叫 `1699999999999`、`image` */
const IMAGE_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'pjpeg',
  'image/png': 'png',
  'image/apng': 'apng',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
  'image/svg+xml': 'svg',
}

/** 这个文件算不算图片：优先看 MIME，MIME 缺失时按扩展名兜底 */
export const isImageFile = (file: File) =>
  isImage(resolveMimeType(file)) || isAcceptedExt(file.name)

/**
 * 按 MIME 猜一个可用扩展名：先查已知映射，再拿子类型当扩展名试。
 * 猜不出（如 image/heic 不在白名单）返回空字符串，交给既有校验给出「格式不支持」。
 */
const guessImageExt = (mimeType: string) => {
  const mime = mimeType.toLowerCase()
  const mapped = IMAGE_EXT_BY_MIME[mime]
  if (mapped) {
    return mapped
  }
  if (!mime.startsWith('image/')) {
    return ''
  }
  const subtype = mime.slice('image/'.length).replace(/\+xml$/, '').replace(/[^a-z0-9]+$/, '')
  return subtype && isAcceptedExt(`x.${subtype}`) ? subtype : ''
}

/**
 * Android 相机与相册经 content:// 回来的 File 常常没有扩展名，会被扩展名白名单挡下。
 * 这里只动「MIME 是 image/* 且文件名没有可用扩展名」的文件：按 MIME 补一个扩展名，
 * 让它能过既有的格式校验；其它文件（含没有 MIME 的无名文件）一律原样返回，
 * 保持既有校验行为不变。补名只换 File 的包装，不复制字节。
 */
export const normalizeImageFile = (file: File): File => {
  const mime = resolveMimeType(file)
  const type = file.type || mime
  if (!isImage(type) || isAcceptedExt(file.name)) {
    return file
  }
  const ext = guessImageExt(type)
  if (!ext) {
    return file
  }
  // 名字里已有的扩展名不在白名单里时一并换掉，避免出现 `photo.heic.jpg` 这种双扩展名
  const dot = file.name.lastIndexOf('.')
  const stem = (dot > 0 ? file.name.slice(0, dot) : file.name) || 'image'
  return new File([file], `${stem}.${ext}`, {
    type: type || `image/${ext}`,
    lastModified: file.lastModified,
  })
}

export const normalizeImageFiles = (files: File[]) => files.map(normalizeImageFile)

/** 数量校验结果：error 为 null 表示可以添加 */
export type ImageLimitCheck = { files: File[]; error: TranslationMessage | null }

/**
 * 图片数量上限：草稿里已有的图片 + 本次选的图片 ≤ MAX_IMAGE_COUNT。
 * 只数图片，文档不受这层限制（走全局 MAX_COUNT）。超限时整批不添加，并给出还能加几张。
 */
export const checkImageLimit = (
  files: File[],
  currentImageCount: number
): TranslationMessage | null => {
  const images = files.filter(isImageFile).length
  if (images === 0 || currentImageCount + images <= MAX_IMAGE_COUNT) {
    return null
  }
  return {
    key: 'attachPanelImageMax',
    params: { count: MAX_IMAGE_COUNT, remaining: Math.max(MAX_IMAGE_COUNT - currentImageCount, 0) },
  }
}

/** 拍照 / 相册选完的统一入口：补扩展名 → 20 张上限，错误交给调用方弹 toast */
export const prepareImageSelection = (files: File[], currentImageCount: number): ImageLimitCheck => {
  const normalized = normalizeImageFiles(files)
  return { files: normalized, error: checkImageLimit(normalized, currentImageCount) }
}
