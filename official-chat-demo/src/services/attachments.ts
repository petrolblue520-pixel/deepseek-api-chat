import { create } from 'zustand'
import type { LinkedMessage, TranslationKey, TranslationMessage } from '../i18n/index.js'
import { ApiError, uploadFile } from './api/client.js'
import {
  classifyApiError,
  getUploadErrorDetail,
  getUploadErrorInfo,
  isRetryableApiError,
  type UploadErrorDetail,
} from './api/errors.js'
import type { FilePurpose } from './api/types.js'
import { ACCEPT_FILE_EXTS } from './uploadExts.js'

/** 允许上传的扩展名，按扩展名白名单过滤，清单见 uploadExts.ts */
export const ACCEPTED_EXTS = ACCEPT_FILE_EXTS
/** 选择文件对话框的过滤条件 */
export const ACCEPT = ACCEPTED_EXTS.map((ext) => `.${ext}`).join(',')
/** 单文件大小上限与 Files API 一致 */
export const MAX_SIZE_MB = 64
/** 按 user_data 上传的文件（纯文本、代码、表格、电子书）原文件上限更小 */
export const MAX_USER_DATA_SIZE_MB = 32
export const MAX_COUNT = 50
/** 同时上传的文件数 */
const MAX_CONCURRENT = 3

/** 文件扩展名（小写，不含点）；没有扩展名时为空 */
export const getFileExt = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export const isAcceptedExt = (name: string) => ACCEPTED_EXTS.includes(getFileExt(name))

/** 需要服务端做版面解析的文档；其余非图片文件（纯文本、代码、表格、电子书）无需解析 */
const LAYOUT_RECOGNITION_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx'])

/** 上传时的 purpose：图片不传，PDF 与 Word、PPT 做版面解析，其余按 user_data 上传 */
export const getUploadPurpose = (name: string, isImage: boolean): FilePurpose | null => {
  if (isImage) {
    return null
  }
  return LAYOUT_RECOGNITION_EXTS.has(getFileExt(name)) ? 'rich_layout_recognition' : 'user_data'
}

/** 文件允许的最大体积（MB），按上传时的 purpose 区分 */
const getMaxSizeMB = (file: File) =>
  getUploadPurpose(file.name, isImage(resolveMimeType(file))) === 'user_data'
    ? MAX_USER_DATA_SIZE_MB
    : MAX_SIZE_MB

/** 添加前校验：格式 → 大小 → 数量，任一不满足即整批不添加 */
export const validateFiles = (files: File[], currentCount: number): TranslationMessage | null => {
  if (files.some((file) => !isAcceptedExt(file.name))) {
    return { key: 'uploadUnsupportedFormat' }
  }
  const oversized = files.find((file) => file.size > getMaxSizeMB(file) * 1024 * 1024)
  if (oversized) {
    return { key: 'uploadMaxMBSize', params: { size: getMaxSizeMB(oversized) } }
  }
  if (currentCount + files.length > MAX_COUNT) {
    return { key: 'uploadMaxFiles', params: { count: MAX_COUNT } }
  }
  return null
}

/**
 * 上传失败在附件上显示的文案：与设计稿状态对应的用具体原因，其余统一「上传失败」。
 * 服务端原文多为英文且较长，不直接展示。
 */
export const describeUploadError = (error: unknown): TranslationMessage => {
  if (classifyApiError(error) === 'serverBusy') {
    return { key: 'uploadServerBusy' }
  }
  if (getUploadErrorInfo(error)?.code === 'parseFailed') {
    return { key: 'uploadParseFailed' }
  }
  return { key: 'uploadFileStatusFailed' }
}

/**
 * 展开行里给用户看的一行文本：状态码（没有状态码时说「网络错误」）+ 服务端原文。
 * 原文只经过 errors.ts 的纯文本化与截断，这里不做任何转义 —— 由渲染方按文本节点展示。
 */
export const formatUploadErrorDetail = (
  detail: UploadErrorDetail,
  translate: (key: TranslationKey) => string
) => {
  const status = detail.status === undefined ? translate('uploadErrorNetwork') : `HTTP ${detail.status}`
  return detail.message ? `${status} · ${detail.message}` : status
}

type NoticeListener = (notice: LinkedMessage) => void
const noticeListeners = new Set<NoticeListener>()

/** 订阅需要额外提示的上传失败（配额达到上限），由界面层转成 toast */
export const onUploadNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

/** 删除已上传文件的接口文档 */
const DELETE_FILE_DOCS_URL = 'https://api-docs.deepseek.com/api/delete-file'

/** 文件数或存储空间达到上限：附件上只放得下「上传失败」，原因另用 toast 说明并引导删除旧文件 */
export const describeUploadQuota = (error: unknown): LinkedMessage | undefined => {
  const info = getUploadErrorInfo(error)
  const link = { key: 'uploadDeleteFiles', href: DELETE_FILE_DOCS_URL } as const
  if (info?.code === 'fileCountLimit') {
    return { type: 'error', key: 'uploadFileCountLimit', params: { limit: info.limit ?? '' }, link }
  }
  if (info?.code === 'storageLimit') {
    return { type: 'error', key: 'uploadStorageLimit', params: { limit: info.limit ?? '' }, link }
  }
  return undefined
}

type Job = () => Promise<void>
const queue: Job[] = []
let running = 0

const next = () => {
  while (running < MAX_CONCURRENT) {
    const job = queue.shift()
    if (!job) {
      return
    }
    running++
    void job().finally(() => {
      running--
      next()
    })
  }
}

/** 排队上传，最多同时上传 MAX_CONCURRENT 个；排队期间中止的任务不会发出请求 */
const enqueueUpload = (
  apiKey: string,
  baseUrl: string,
  file: Blob,
  name: string,
  isImage: boolean,
  signal: AbortSignal
) =>
  new Promise<string>((resolve, reject) => {
    queue.push(async () => {
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      try {
        const body = file instanceof File ? file : new File([file], name, { type: file.type })
        resolve((await uploadFile(apiKey, baseUrl, body, getUploadPurpose(name, isImage), signal)).id)
      } catch (error) {
        reject(error)
      }
    })
    next()
  })

/**
 * 上传任务按附件的本地 id 登记：输入框选中即开始上传，全部成功后携带 serverId 发送，
 * 不会重复上传；导入的历史附件没有任务，发送前按本地原件补传。
 * 任务只在内存里，历史附件补传未完成时，刷新后会在下次请求前重新上传。
 */
export type UploadTask =
  | { status: 'uploading' }
  | { status: 'done'; serverId: string }
  | {
      status: 'error'
      /** 卡片上显示的友好文案（重试无效的情况多数是「上传失败」） */
      error: TranslationMessage
      retryable: boolean
      /** 服务端原文 + 状态码：手机上点「查看错误详情」展开看，缺失时不显示入口 */
      detail?: UploadErrorDetail
    }

type UploadState = { tasks: Record<string, UploadTask> }

export const useUploads = create<UploadState>(() => ({ tasks: {} }))

/**
 * 附件卡片该显示哪一态（纯函数，_test/attachment-status.test.ts 把四态钉死）。
 *
 * **任务表里没有这个附件 = 这份附件根本没有「上传」这回事**，不是「正在上传」：
 * - 图片：能看图的服务商是发送时内联 data: 直发的，官方协议下才会提前传一次 Files（见 imagePolicy）；
 * - 文档：本机抽得出正文的选文件时不上传，发送时才按原件补传（见 §33）；
 * - 判定要拦住、或补位服务商没配齐 Key 时：一个字节都不传（§30 那条铁律）。
 *
 * 以前这里把「查不到任务」当成 uploading 渲染（缺省值就是 { status: 'uploading' }），
 * 于是上面这三种附件永远挂着转圈蒙层、永远等不到头 —— 用户报的「上传图像一直转圈」就是这个。
 * 反过来真在传的一定做任务，绝不提前显示成功；失败原样显示失败（原文见 UploadErrorDetail）。
 */
export const attachmentCardStatus = (task: UploadTask | undefined): UploadTask['status'] =>
  task ? task.status : 'done'

const setTask = (id: string, task: UploadTask | null) =>
  useUploads.setState((state) => ({
    tasks: task
      ? { ...state.tasks, [id]: task }
      : Object.fromEntries(Object.entries(state.tasks).filter(([key]) => key !== id)),
  }))

/** 上传失败写日志用的一行描述：服务端原文 + HTTP 状态（ApiError.message 就是服务端文案） */
const describeErrorForLog = (error: unknown) => {
  if (error instanceof ApiError) {
    return `${error.kind}${error.status === undefined ? '' : ' ' + error.status} ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

const pending = new Map<string, { promise: Promise<string>; controller: AbortController }>()

/** 开始（或复用进行中的）上传，返回服务端 file_id；失败时任务记为 error 并抛出原错误 */
export const uploadAttachment = (
  apiKey: string,
  baseUrl: string,
  id: string,
  blob: Blob,
  name: string,
  isImage: boolean
): Promise<string> => {
  const current = pending.get(id)
  if (current) {
    return current.promise
  }
  const controller = new AbortController()
  setTask(id, { status: 'uploading' })
  const promise = enqueueUpload(apiKey, baseUrl, blob, name, isImage, controller.signal)
    .then((serverId) => {
      setTask(id, { status: 'done', serverId })
      return serverId
    })
    .catch((error: unknown) => {
      if (controller.signal.aborted) {
        setTask(id, null)
      } else {
        // 服务端原文基本不上屏（describeUploadError 大多收敛成「上传失败」），
        // 留在控制台里才能查：APK 里由壳的 onConsoleMessage 转成 adb logcat -s DeepSeekWeb
        console.warn(`[upload] failed: ${name} → ${describeErrorForLog(error)}`)
        setTask(id, {
          status: 'error',
          error: describeUploadError(error),
          retryable: isRetryableApiError(error),
          // 友好文案之外再带一份原文，手机上展开能看到服务端到底说了什么
          detail: getUploadErrorDetail(error),
        })
        const notice = describeUploadQuota(error)
        if (notice) {
          for (const listener of noticeListeners) {
            listener(notice)
          }
        }
      }
      throw error
    })
    .finally(() => pending.delete(id))
  pending.set(id, { promise, controller })
  return promise
}

export const cancelUpload = (id: string) => {
  pending.get(id)?.controller.abort()
  setTask(id, null)
}

/** 各扩展名对应的 MIME：部分系统（如 Windows）给不出 file.type，按扩展名补齐 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

/** 取文件的 MIME：优先用浏览器给出的类型，缺失时按扩展名推断 */
export const resolveMimeType = (file: File) => file.type || MIME_BY_EXT[getFileExt(file.name)] || ''

/** 文档 MIME → 扩展名：桌面拖拽、部分系统会给 MIME 却不给后缀 */
const DOC_EXT_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'application/zip': 'zip',
  'application/epub+zip': 'epub',
}

/** 反查扩展名对应的 MIME（补名时一并补上，多部分表单里的 Content-Type 才正确） */
const mimeForDocExt = (ext: string) =>
  Object.keys(DOC_EXT_BY_MIME).find((mime) => DOC_EXT_BY_MIME[mime] === ext) ?? ''

/** 嗅探文件头时读的字节数：PDF 魔数在最前，OOXML 前几个条目名也落在这一小段里 */
const SNIFF_BYTES = 4096

const startsWithAscii = (bytes: Uint8Array, ascii: string) =>
  ascii.split('').every((char, index) => bytes[index] === char.charCodeAt(0))

const containsAscii = (bytes: Uint8Array, ascii: string) => {
  const codes = ascii.split('').map((char) => char.charCodeAt(0))
  return bytes.some((_, start) => codes.every((code, offset) => bytes[start + offset] === code))
}

/** zip 的第一个条目名（local file header：偏移 26 是名字长度，30 开始是名字） */
const firstZipEntryName = (bytes: Uint8Array) => {
  const nameLength = (bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)
  return String.fromCharCode(...bytes.slice(30, 30 + nameLength))
}

/**
 * 按文件内容猜扩展名（只读头部，不复制字节）。
 * Android「文档」provider 交回的 content:// 既没有后缀、WebView 也猜不出 MIME
 * （Blink 的 File.type 是从文件名推的），只能看内容：
 * - PDF：`%PDF-`；
 * - OOXML（docx / xlsx / pptx）：zip 且第一个条目是 `[Content_Types].xml`，再看包内目录前缀。
 * 认不出来返回空字符串，保持既有「格式不支持」的提示。
 */
export const sniffFileExt = async (file: Blob): Promise<string> => {
  if (file.size < 4) {
    return ''
  }
  let head: Uint8Array
  try {
    head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())
  } catch {
    // 读不出来（原件已被释放等）：当作认不出来，不阻断其它文件
    return ''
  }
  if (startsWithAscii(head, '%PDF-')) {
    return 'pdf'
  }
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
  if (isZip && firstZipEntryName(head) === '[Content_Types].xml') {
    if (containsAscii(head, 'word/')) {
      return 'docx'
    }
    if (containsAscii(head, 'xl/')) {
      return 'xlsx'
    }
    if (containsAscii(head, 'ppt/')) {
      return 'pptx'
    }
  }
  return ''
}

/**
 * 给「没有可用扩展名」的文件补一个后缀，让 content:// 回来的文档能过既有的扩展名白名单。
 * 只换 File 的包装（名字 / MIME），不复制字节；认不出来就原样返回，校验行为不变。
 * 图片入口另有 MIME 兜底（attachPanel/imageSelection.ts）。
 */
export const normalizePickedFile = async (file: File): Promise<File> => {
  if (isAcceptedExt(file.name)) {
    return file
  }
  const type = (file.type || '').toLowerCase()
  const ext = DOC_EXT_BY_MIME[type] || (await sniffFileExt(file))
  if (!ext || !isAcceptedExt(`x.${ext}`)) {
    return file
  }
  // 名字里已有的后缀不在白名单里时一并换掉，避免出现 `report.pdf.txt` 这种双后缀
  const dot = file.name.lastIndexOf('.')
  const stem = (dot > 0 ? file.name.slice(0, dot) : file.name) || 'file'
  return new File([file], `${stem}.${ext}`, {
    type: file.type || mimeForDocExt(ext),
    lastModified: file.lastModified,
  })
}

/** 整批补名：顺序不变，供上传入口在准入校验前调用 */
export const normalizePickedFiles = (files: File[]): Promise<File[]> =>
  Promise.all(files.map(normalizePickedFile))

export const isImage = (mimeType: string) => mimeType.startsWith('image/')

/** 文件扩展名（大写），用于卡片元信息 */
export const getExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
}

export const formatSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
