import { detectKind } from '../extract/kinds.js'
import { supportsCapability, type Provider } from '../providers.js'
import type { TranslationMessage } from '../../i18n/index.js'
import type { FileAttachment } from './types.js'

/**
 * 「这份 PDF 到底怎么喂给模型」的唯一判定处（图片那套见 imagePolicy.ts，文档那套见 documentPolicy.ts）。
 *
 * 用户口径（2026-11-29 原话）：
 * > 你不去抽 PDF 的字，也不去抠 PDF 的图片，而是按 PDF 一面有多大就把它裁成一面的图片，然后上传出去。
 *
 * 两条约束（指挥官 2026-11-29 定）：
 * 1. **服务商看不了图就不许硬发图**：退回原有的文字层抽取并明确告诉用户，
 *    文字层代码一条都没删，只在这条路走不通时降级使用；
 * 2. 上限（页数 / 最长边 / 单轮字节 / 渲染耗时）全部在 `extract/limits.ts`，
 *    超出按页序截断并说清少了哪几页 —— 这一条在 pdfPages.ts，不在这里。
 *
 * 判定只看**设置里那一家的能力开关**（`supportsCapability(provider, 'vision')`，
 * 与图片那套同一把开关），不看模型名、不猜网关、不做任何探测请求。
 */

/** 走不通的原因枚举：决定给哪一条提示 */
export type PdfPagesFallback =
  /** 用户在设置里关掉了这个开关 → 与 1.4.1 完全一致的行为，不提示 */
  | 'switch-off'
  /** 这一轮压根没有 PDF → 与本功能无关，不提示 */
  | 'no-pdf'
  /** 服务商看不了图 → 降级文字层，必须提示 */
  | 'no-vision'
  /** 本机内核跑不了 pdf.js（没有 Promise.withResolvers）→ 降级文字层，必须提示 */
  | 'no-engine'

export type PdfPagesPlan = { mode: 'images' } | { mode: 'text'; reason: PdfPagesFallback }

/** 服务商是否打开「PDF 整页转成图片」（缺省 = 打开，与 `vision` 同一套写法） */
export const isPdfPagesOn = (provider: Provider): boolean => provider.pdfPages !== false

/** 这份附件是不是 PDF（后缀优先、其次 MIME，与本机抽取用的是同一个分类器） */
export const isPdfAttachment = (file: {
  name?: string
  mimeType?: string
  isImage?: boolean
}): boolean => detectKind({ name: file.name, mimeType: file.mimeType, isImage: file.isImage }) === 'pdf'

/** 这一轮里有哪些附件该被整页转图 */
export const pdfAttachmentsOf = <T extends { name: string; mimeType?: string; isImage?: boolean }>(
  files: T[],
  provider: Provider
): T[] =>
  isPdfPagesOn(provider)
    ? files.filter((file) => !file.isImage && isPdfAttachment(file))
    : []

/**
 * 「这一份 PDF 会被整页转图吗」——**发送之前**用的预判（草稿卡片、输入框那三道闸、
 * 要不要提前把原件传给官方 Files）。只看配置与内核能力，**不看渲染成不成功**：
 * 真转的时候转不动另有降级路径（store 里那一条会给用户说明），这里只负责「本来该走哪条」。
 */
export const pdfPagesCovers = (
  provider: Provider,
  file: { name?: string; mimeType?: string; isImage?: boolean },
  engineReady: boolean
): boolean =>
  isPdfPagesOn(provider) &&
  !file.isImage &&
  isPdfAttachment(file) &&
  supportsCapability(provider, 'vision') &&
  engineReady

/**
 * 纯判定：这一轮的 PDF 走整页图片，还是走原来的文字层。
 * `engineReady` 由调用方传（`pdfEngineReady()`），保持本函数可在 Node 里直接断言。
 */
export const planPdfPages = (
  provider: Provider,
  files: { name: string; mimeType?: string; isImage?: boolean }[],
  engineReady: boolean
): PdfPagesPlan => {
  if (!isPdfPagesOn(provider)) {
    return { mode: 'text', reason: 'switch-off' }
  }
  if (!files.some((file) => !file.isImage && isPdfAttachment(file))) {
    return { mode: 'text', reason: 'no-pdf' }
  }
  // 能力以设置里这一家的开关为唯一判据：看不了图就绝不发图（发出去也是白发 + 白花钱）
  if (!supportsCapability(provider, 'vision')) {
    return { mode: 'text', reason: 'no-vision' }
  }
  if (!engineReady) {
    return { mode: 'text', reason: 'no-engine' }
  }
  return { mode: 'images' }
}

/** 降级提示：只有「本来该发图却发不了」这两种情况才打扰用户 */
export const pdfPagesFallbackMessage = (plan: PdfPagesPlan): TranslationMessage | null => {
  if (plan.mode === 'images') {
    return null
  }
  if (plan.reason === 'no-vision') {
    return { key: 'pdfPagesFallbackVision' }
  }
  return plan.reason === 'no-engine' ? { key: 'pdfPagesFallbackEngine' } : null
}

/**
 * 页图清单里「已经整页转成图片」的原件 id。**关掉开关时 `pdfPages` 永远缺省 → 空集合**，
 * 下面几处判定就退回 1.4.1 的原表达式（这条等价性由 _test/pdf-pages.test.ts 第 9 组钉住）。
 */
export const imagedSourceIdsOf = (pdfPages?: { sourceId: string }[] | undefined): Set<string> =>
  new Set((pdfPages ?? []).map((set) => set.sourceId))

/**
 * 这条提问里**仍然要靠服务商读原件**的附件（原来内联在 store 的 requestNeeds 里）。
 * 已整页转图的原件不算：内容已经以整页原样图进请求了，再算一份「要文档能力」就会把整轮派给官方 Files（要花钱）。
 */
export const documentFilesOf = (message: {
  files: FileAttachment[]
  pdfPages?: { sourceId: string }[] | undefined
}): FileAttachment[] => {
  const imaged = imagedSourceIdsOf(message.pdfPages)
  return message.files.filter((file) => !file.isImage && !imaged.has(file.id))
}

/**
 * 这份附件会被整页转图吗？会的话它这一轮就已经解决了：既不用提前把原件传给官方 Files，
 * 也不用等本机把文字层抽完（扫描件本来就抽不出字）。判定本体在这里，草稿层只做形状适配。
 */
export const willBeImaged = (
  provider: Provider,
  attachment: { isImage?: boolean; name: string; mimeType?: string },
  engineReady: boolean
): boolean => !attachment.isImage && pdfPagesCovers(provider, attachment, engineReady)

/**
 * 文档门禁的**输入读数**：已被整页转图的原件记 `'text'`（本轮已解决），其余照本机抽取读数。
 * `documentPolicy.ts` 的判定表一行没改，这里只负责喂它的输入；
 * `resolved` 恒为 false 时逐项等于 `stateOf(id)` —— 就是 1.4.1 的那份读数。
 */
export const documentGateStates = <T extends { id: string }, S>(
  files: T[],
  resolved: (file: T) => boolean,
  stateOf: (id: string) => S
): { state: S | 'text' }[] =>
  files.map((file) => ({ state: resolved(file) ? ('text' as const) : stateOf(file.id) }))
