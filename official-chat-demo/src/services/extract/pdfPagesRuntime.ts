/**
 * PDF 整页转图：唯一静态 import pdf.js 的模块。
 *
 * **为什么单独开这一个文件**（上层 `pdfPages.ts` 只用 dynamic import 拉它）：
 * 1. 常规构建 / APK / 局域网：pdf.js 落在独立异步 chunk，用户没打开「PDF 转成图片」这条时一个字节都不下载；
 * 2. 单文件版（file://）：`build-single.mjs` 把异步 chunk 原样内联成 `<script>`，
 *    而 jsonp chunk 的**模块工厂只在真的 import 时才执行**，所以内联了也不等于开机就跑 pdf.js；
 * 3. 老内核兼容性：pdf.js 6.x 用了 `Promise.withResolvers`（api 里 30 处、worker 里 14 处，
 *    **legacy build 也不 polyfill**）。实测（`_shots/_tmp-pdfspike/spike-nowith.mjs`）：
 *    **模块顶层不碰它**，炸点在实际调用 —— 所以调用前必须先过 `pdfEngineReady()`，
 *    不支持时只有「切图」这件事不可用（退回文字层），其它功能一个都不受影响。
 *
 * **为什么不 new Worker**：pdf.js 的 `#mainThreadWorkerMessageHandler` 读的就是 `globalThis.pdfjsWorker`，
 * 挂上去之后它自己走 `LoopbackPort` 的**主线程 fake worker**，完全不需要 Worker 脚本源。
 * file:// 的 origin 是 null，blob worker 起不来（extractRunner.ts 里同样的坑，实测过），
 * APK 壳内虽然是 http 源，但栅格化本来就要用页面里的 canvas 与 DOM，主线程反而是它该在的地方。
 * 代价：渲染占主线程 —— 所以每一页之间都必须让出事件循环（见 pdfPages.ts 的 onPage）。
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs'
import { PDF_PAGE_JPEG_QUALITY, PDF_PAGE_MAX_EDGE } from './limits.js'

const globalScope = globalThis as Record<string, unknown>
if (!globalScope.pdfjsWorker) {
  globalScope.pdfjsWorker = { WorkerMessageHandler: pdfWorker.WorkerMessageHandler }
}

/** 一页的产物：JPEG 原件 + 实际像素尺寸 */
export type RasterizedPage = {
  blob: Blob
  width: number
  height: number
}

export type RasterizeOptions = {
  /** 单页最长边像素（缺省取 limits.ts 的常量） */
  maxEdge?: number
  /** JPEG 质量 0–100 */
  quality?: number
  /** 最多渲几页（调用方按上限传，这里只负责「到数就停」） */
  maxPages?: number
  /**
   * 每页**开始之前**回调：返回 false 就收工（用来实现字节上限与耗时上限）。
   * 这里也是让出主线程的位置——回调里 await 一下，页面就能响应点击与滚动。
   */
  onBeforePage?: (done: number, total: number) => boolean | Promise<boolean>
  /** 每页**完成之后**回调（进度显示与累计字节都挂这里） */
  onPage?: (done: number, total: number, page: RasterizedPage) => void | Promise<void>
}

export type RasterizeResult = {
  /** 页序 = 数组序（第 1 页在下标 0） */
  pages: RasterizedPage[]
  /** PDF 声明的总页数（用来判断有没有被上限截断） */
  total: number
}

/**
 * 把 PDF 逐页渲染成 JPEG。
 * 不做任何上限判断（那是 pdfPages.ts 的事），这里只管「一页一页渲、一页一页交」。
 */
export const rasterizePdf = async (
  bytes: Uint8Array,
  options: RasterizeOptions = {}
): Promise<RasterizeResult> => {
  const maxEdge = options.maxEdge ?? PDF_PAGE_MAX_EDGE
  const quality = options.quality ?? PDF_PAGE_JPEG_QUALITY
  // getDocument 会 transfer 掉传进去的 buffer（用一次就废），所以给它一份自己的副本
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    verbosity: 0,
  })
  const doc = await loadingTask.promise
  try {
    const total = doc.numPages
    const limit = Math.min(total, options.maxPages ?? total)
    const pages: RasterizedPage[] = []
    for (let index = 1; index <= limit; index += 1) {
      if (options.onBeforePage && !(await options.onBeforePage(pages.length, total))) {
        break
      }
      const page = await doc.getPage(index)
      const base = page.getViewport({ scale: 1 })
      // A4 是 595×842 pt：按最长边缩到 maxEdge，横版卷面同样适用
      const scale = Math.min(4, maxEdge / Math.max(base.width, base.height))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const context = canvas.getContext('2d')
      if (!context) {
        throw new Error('canvas-2d-unavailable')
      }
      // 先铺白底：PDF 页面本身是透明的，直接编码 JPEG 会把「没画到」的地方压成黑
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, canvas, viewport }).promise
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality / 100)
      )
      canvas.width = 0
      canvas.height = 0
      page.cleanup()
      if (!blob) {
        throw new Error('canvas-to-blob-failed')
      }
      const rasterized = { blob, width: canvas.width, height: canvas.height }
      pages.push(rasterized)
      if (options.onPage) {
        await options.onPage(pages.length, total, rasterized)
      }
    }
    return { pages, total }
  } finally {
    // 注意：destroy() 在 loadingTask 上，PDFDocumentProxy 没有这个方法
    await loadingTask.destroy().catch(() => undefined)
  }
}
