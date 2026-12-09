declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

/** 公开 API 的地址，见 rspack.config.ts 的 createConfig */
declare const __API_ORIGIN__: string

/** 是否为开发构建（`rspack serve`）；生产构建为 false */
declare const __DEV__: boolean

/** Prism 语言包通过副作用注册到全局 Prism */
declare module 'prismjs/components/*' {}

/** KaTeX 化学公式扩展通过副作用注册到 KaTeX */
declare module 'katex/contrib/mhchem' {}

/**
 * pdf.js 的 worker 只有 JS 没有 .d.ts（legacy/build/pdf.worker.min.mjs）。
 * 我们不 new Worker，只把它的 WorkerMessageHandler 挂到 globalThis.pdfjsWorker 上走**主线程 fake worker**
 * （file:// 与 APK 里 blob worker 起不来，见 services/extract/pdfPagesRuntime.ts 的注释），所以不需要它的类型。
 */
declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs' {
  export const WorkerMessageHandler: unknown
}
