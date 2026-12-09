export {}

declare global {
  interface Window {
    /**
     * 单文件网页版内联的 worker 源码（build-single.mjs 注入）。
     * 有它就用 blob URL 起 worker —— file:// 单文件里没有独立的 worker 脚本文件，
     * 这是唯一有机会起来的一条路；没有这个全局时走打包器给出的 worker 文件 URL。
     */
    __dsExtractWorkerSource?: string
    /**
     * 文档抽取的运行读数：实际走的哪条路（worker / blob-worker / main-thread）、抽了几次、
     * 每个附件的抽取状态。真浏览器 E2E 靠它证明「同一个附件只抽一次」与
     * 「file:// 下到底有没有起 worker」，不靠读日志猜。
     *
     * calls 与 attempts 的差别必须写清：**calls 是页面里 extractText 被调用的次数**，
     * worker 模式下抽取在 worker 自己的模块实例里跑，页面的 calls 恒为 0；
     * attempts 是页面侧「真的动手排了几次抽取」，与走哪条路无关 —— 证明零重抽看它。
     */
    __dsExtractStats?: {
      mode: string
      calls: number
      attempts: number
      records: { id: string; state: string; kind: string; chars: number; reason: string }[]
    }
    /**
     * PDF 整页转图的运行读数（services/extract/pdfPages.ts 写）。
     * 真浏览器 E2E 靠它证明两件事：**重复发送零重渲**（renders 不涨、cacheHits 涨），
     * 以及**上限那一刀真的落下来了**（cut 与 skippedPages）。
     */
    __dsPdfPages?: {
      /** 真的调用过 pdf.js 渲染的次数 */
      renders: number
      /** 命中 IndexedDB 页图缓存的次数（不重渲） */
      cacheHits: number
      /** 最近一次渲染的读数 */
      last: {
        sourceId: string
        /** 内容指纹（缓存认字节不认附件 id：同一份文件换个附件 id 也算命中） */
        contentKey: string
        /** 切出来的页数 */
        pages: number
        /** PDF 声明的总页数 */
        total: number
        /** 被哪条上限截断：pages / bytes / time；空字符串 = 没截 */
        cut: string
        /** 没切出来的页码（1 起） */
        skippedPages: number[]
        /** 页图原始字节合计 */
        bytes: number
        /** 渲染耗时（毫秒） */
        ms: number
        /** 是否命中缓存 */
        cached: boolean
      } | null
    }
  }
}
