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
  }
}
