/**
 * PDF 整页转图：**什么时候渲、渲几页、上限怎么切、结果存哪儿**。
 *
 * 三条口径写在这里（不是散在调用方）：
 * 1. **上限全部来自 limits.ts**，超了就**按页序截断**并说清是哪一条、少了哪几页 —— 绝不静默丢页；
 * 2. **每页之间让出主线程**（onBeforePage / onPage 各 await 一次），界面显示「正在把第 3/5 页转成图片」；
 *    桌面实测 85–312 ms/页，手机按 3–8 倍算，不让出就是拿用户的页面去陪跑（本项目踩过超长会话卡死）；
 * 3. **结果进 IndexedDB**：页图原件进 files 表（id 形如 `pdfpage:<附件id>:<页码>`），
 *    清单进 extracts 表（id 形如 `pdfpages:<附件id>`，kind 固定 'pdf-pages'）——
 *    同一份文件第二次发送**一页都不重渲**（renders 计数可证）。
 */
import { loadExtract, loadFile, saveExtract, saveFiles, type StoredFile } from '../chat/db.js'
import {
  PDF_PAGE_LIMIT,
  PDF_PAGE_MAX_EDGE,
  pdfPagesCutNow,
  pdfPagesSkipped,
  type PdfPagesCut,
} from './limits.js'
import { yieldToUi } from './extractRunner.js'

/** 一页页图的落盘形态（页序 = 数组序） */
export type PdfPageImage = {
  /** files 表主键，同时直接作为消息附件的 id */
  id: string
  bytes: number
  width: number
  height: number
}

/** 落盘到 extracts 表的清单（text 字段装这份 JSON，kind 固定 pdf-pages） */
export type PdfPagesManifest = {
  version: 1
  pages: PdfPageImage[]
  /** PDF 声明的总页数（用来判断有没有被上限截断） */
  total: number
  /** 被哪条上限截断；没截就是 null */
  cut: PdfPagesCut | null
  /** 因上限没切出来的页码（1 起） */
  skipped: number[]
  /** 渲染耗时（毫秒），命中缓存时为 0 */
  ms: number
  /** 页图原始字节合计 */
  bytes: number
}

export type PdfPagesOutcome =
  | { ok: true; manifest: PdfPagesManifest; cached: boolean }
  | {
      ok: false
      /** engine-unavailable：内核太老（没有 Promise.withResolvers），只有切图这件事不可用 */
      reason: 'engine-unavailable' | 'engine-load-failed' | 'render-failed' | 'no-pages'
      detail?: string
    }

/** 进度回调：done = 已经切完的页数 */
export type PdfPagesProgress = (done: number, total: number) => void

/** extracts 表里清单的键 */
const manifestId = (key: string): string => `pdfpages:${key}`

/** files 表里单页页图的键（键里带内容指纹，真附件 id 是 uuid，不可能撞这个前缀） */
export const pdfPageFileId = (key: string, index: number): string =>
  `pdfpage:${key}:${index}`

/**
 * **内容键**：同一份 PDF 第二次交给应用时（重新挑一次同一个文件、重新生成、追问、
 * 甚至换个会话），附件 id 是新的，但字节是同一份 —— 缓存必须认字节不认 id，
 * 否则「同一份扫描件不重渲」这条就成了空话（渲染是主线程上的贵活）。
 *
 * 首选 SHA-256（crypto.subtle，file:// 与 http 都是安全上下文）；
 * 拿不到就退回 FNV-1a —— 它**只用来做缓存键**，不参与任何安全判断，
 * 撞车的后果是「复用了一份别人的页图」，所以额外把长度也拼进去降低巧合。
 */
export const pdfContentKey = async (bytes: Uint8Array): Promise<string> => {
  const subtle = typeof crypto === 'undefined' ? undefined : crypto.subtle
  if (subtle && typeof subtle.digest === 'function') {
    try {
      // 传 ArrayBuffer 而不是视图：TS 7 的类型里 Uint8Array<ArrayBufferLike> 不算 BufferSource，
      // 而 digest 内部本来就会拷一份，这里这份拷贝不额外花钱
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer
      const digest = await subtle.digest('SHA-256', buffer)
      const hex = Array.from(new Uint8Array(digest).subarray(0, 16))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
      return `sha256:${hex}`
    } catch {
      // 非安全上下文或被禁用：走下面的兜底
    }
  }
  let hash = 0x811c9dc5
  for (let index = 0; index < bytes.length; index += 1) {
    hash = ((hash ^ bytes[index]) * 0x01000193) >>> 0
  }
  return `fnv1a:${bytes.length.toString(16)}:${hash.toString(16)}`
}

/**
 * 这台内核能不能跑 pdf.js。
 * pdf.js 6.x 依赖 `Promise.withResolvers`（api 30 处 / worker 14 处，legacy build 也不补），
 * 而那是**运行时属性访问**、不是语法 —— 所以模块顶层不炸（实测 spike-nowith.mjs），
 * 只要调用前探一次就行：不支持时**只有切图不可用**，其余功能一行都不受影响。
 */
export const pdfEngineReady = (): boolean =>
  typeof Promise !== 'undefined' && typeof Promise.withResolvers === 'function'

/**
 * 运行读数（与 __dsExtractStats 同一套做法）：给真浏览器 E2E 证明「重复发送零重渲」
 * 与「上限那一刀真的落下来了」。非浏览器环境不挂。
 */
/** 与 window.__dsPdfPages.last 同一个形态（读数只经这一处落进 window，形态不可能跑偏） */
type PdfPagesLast = NonNullable<Window['__dsPdfPages']>['last']

const stats = { renders: 0, cacheHits: 0, last: null as PdfPagesLast }

const publishStats = (): void => {
  if (typeof window === 'undefined') {
    return
  }
  window.__dsPdfPages = { renders: stats.renders, cacheHits: stats.cacheHits, last: stats.last }
}

if (typeof window !== 'undefined') {
  publishStats()
}

/** 读缓存清单，并确认**每一页的原件都还在**（少一页就当没缓存，重渲而不是发半套图） */
export const loadPdfPages = async (sourceId: string): Promise<PdfPagesManifest | undefined> => {
  const record = await loadExtract(manifestId(sourceId))
  if (!record || record.kind !== 'pdf-pages' || record.state !== 'ok') {
    return undefined
  }
  try {
    const manifest = JSON.parse(record.text) as PdfPagesManifest
    if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.pages)) {
      return undefined
    }
    for (const page of manifest.pages) {
      const stored = await loadFile(page.id)
      if (!stored) {
        return undefined
      }
    }
    return manifest
  } catch {
    return undefined
  }
}

export type RenderPdfPagesInput = {
  /** 附件本地 id（原件在 files 表里的那个） */
  sourceId: string
  /** 文件名（只进控制台，不进模型上下文） */
  name?: string
  bytes: Uint8Array
  onProgress?: PdfPagesProgress
  signal?: AbortSignal
}

/**
 * 把一份 PDF 逐页切成 JPEG 并落盘。
 * **不抛异常**：任何意外都收敛成 PdfPagesOutcome，与 extractText.ts 同一套做法
 * （附件链路里抛栈会让整批附件消失，那是最糟的失败方式）。
 */
export const renderPdfPages = async (
  input: RenderPdfPagesInput
): Promise<PdfPagesOutcome> => {
  if (!pdfEngineReady()) {
    return { ok: false, reason: 'engine-unavailable' }
  }
  const key = await pdfContentKey(input.bytes)
  const cached = await loadPdfPages(key).catch(() => undefined)
  if (cached) {
    stats.cacheHits += 1
    stats.last = {
      sourceId: input.sourceId,
      contentKey: key,
      pages: cached.pages.length,
      total: cached.total,
      cut: cached.cut ?? '',
      skippedPages: cached.skipped,
      bytes: cached.bytes,
      ms: 0,
      cached: true,
    }
    publishStats()
    return { ok: true, manifest: cached, cached: true }
  }
  const started = Date.now()
  try {
    // 只有真要走这条路时才把 pdf.js 拉进来（1.7 MB 的 chunk 不进首屏）
    const { rasterizePdf } = await import('./pdfPagesRuntime.js')
    stats.renders += 1
    let bytesSoFar = 0
    let cut: PdfPagesCut | null = null
    const stored: StoredFile[] = []
    const pages: PdfPageImage[] = []
    const result = await rasterizePdf(input.bytes, {
      maxEdge: PDF_PAGE_MAX_EDGE,
      maxPages: PDF_PAGE_LIMIT,
      // 每页开始前：先让出主线程，再判两条会「提前收工」的上限（判定本身在 limits.ts，可离线断言）
      onBeforePage: async () => {
        input.signal?.throwIfAborted?.()
        await yieldToUi()
        const cutNow = pdfPagesCutNow(bytesSoFar, Date.now() - started)
        if (cutNow) {
          cut = cutNow
          return false
        }
        return true
      },
      onPage: async (done, total, page) => {
        const id = pdfPageFileId(key, done)
        bytesSoFar += page.blob.size
        pages.push({ id, bytes: page.blob.size, width: page.width, height: page.height })
        stored.push({ id, blob: page.blob })
        input.onProgress?.(done, total)
        // 每页之间让出主线程：进度条要真的动得起来，用户才不是对着一个死屏等
        await yieldToUi()
      },
    })
    if (pages.length === 0) {
      return { ok: false, reason: 'no-pages', detail: '渲染出来 0 页' }
    }
    if (pages.length < result.total && !cut) {
      cut = 'pages'
    }
    const skipped = cut ? pdfPagesSkipped(pages.length, result.total) : []
    const manifest: PdfPagesManifest = {
      version: 1,
      pages,
      total: result.total,
      cut,
      skipped,
      ms: Date.now() - started,
      bytes: bytesSoFar,
    }
    // 先落页图原件，再落清单：反过来会出现「清单说有、原件还没有」的半套状态
    await saveFiles(stored)
    await saveExtract({
      id: manifestId(key),
      state: 'ok',
      kind: 'pdf-pages',
      text: JSON.stringify(manifest),
      chars: 0,
      truncated: false,
      note: cut ? `上限截断：${cut}` : undefined,
      createdAt: Date.now(),
    })
    stats.last = {
      sourceId: input.sourceId,
      contentKey: key,
      pages: manifest.pages.length,
      total: manifest.total,
      cut: manifest.cut ?? '',
      skippedPages: manifest.skipped,
      bytes: manifest.bytes,
      ms: manifest.ms,
      cached: false,
    }
    publishStats()
    return { ok: true, manifest, cached: false }
  } catch (error) {
    if (input.signal?.aborted) {
      throw error
    }
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    if (typeof console !== 'undefined') {
      console.warn('[pdf-pages] 渲染失败', input.name ?? input.sourceId, detail)
    }
    return { ok: false, reason: detail.includes('Failed to fetch') ? 'engine-load-failed' : 'render-failed', detail }
  }
}

/** 只给断言用：把运行读数清零（不影响 IndexedDB） */
export const resetPdfPagesStatsForTests = (): void => {
  stats.renders = 0
  stats.cacheHits = 0
  stats.last = null
  publishStats()
}
