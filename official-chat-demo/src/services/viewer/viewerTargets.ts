import type { TranslationKey } from '../../i18n/index.js'

/**
 * 内置查看器的判定层（纯函数，离线断言直接覆盖）。
 *
 * 要解决的问题：附件原件存在 IndexedDB 里，界面上拿到的是 `blob:` / `data:` 这类**只在当前页面里有效**
 * 的地址。把它们交给系统（`target=_blank` / `window.open` → APK 壳的 `ACTION_VIEW`）一定找不到
 * handler，APK 里就只剩壳侧那句死胡同提示（见 DEAD_END_MESSAGE）。
 * 所以先把「谁来打开这个地址」「用什么方式打开这份内容」判清楚，界面层照结论执行。
 */

/** 内容类型：图片 / PDF / Office 文档 / 文本类 / 认不出来 */
export type ViewerKind = 'image' | 'pdf' | 'office' | 'text' | 'unknown'

/**
 * 打开方式：
 * - `image`：应用内全屏查看层（缩放 / 拖动 / 双指 / 左右切换）
 * - `pdfInline`：内嵌 `<iframe>`，交给浏览器内核自带的 PDF 阅读器
 * - `text`：读成文本用 `<pre>` 显示
 * - `fallback`：降级面板（文件名 + 大小 + 类型 + 为什么不能内置预览 + 用其他应用打开 / 保存到本机）
 */
export type ViewerMode = 'image' | 'pdfInline' | 'text' | 'fallback'

/** 查看器可提供的动作 */
export type ViewerAction = 'openWith' | 'save'

/** 判定时要的环境事实，全部由调用方读好后传进来（便于离线断言） */
export type ViewerEnv = {
  /** `navigator.pdfViewerEnabled`：内核是否自带 PDF 阅读器 */
  pdfViewerEnabled: boolean
  /** 是否 Android WebView 这类「没有 PDF 插件」的壳内内核 */
  webViewLike: boolean
  /** 有没有 APK 壳注入的桥（`window.AndroidHost`） */
  hasShellBridge: boolean
}

/** 只有这些 scheme 的系统能接手；其余交给系统等于打不开 */
const SYSTEM_OPENABLE_SCHEMES = ['http', 'https', 'mailto', 'tel', 'sms']

/** 只在当前页面上下文里有效的地址：交给系统必然失败，必须由内置查看器吃下 */
const IN_PAGE_ONLY_SCHEMES = ['blob', 'data', 'content', 'file', 'filesystem', 'about']

/** 绝不该被当作链接导航的 scheme */
const NEVER_NAVIGATE_SCHEMES = ['javascript', 'intent', 'view-source', 'chrome', 'chrome-extension']

const IMAGE_EXTS = [
  'png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp', 'bmp', 'dib', 'apng', 'avif', 'avifs',
  'svg', 'svgz', 'ico', 'cur', 'xbm', 'pbm', 'pgm', 'pnm', 'ppm', 'tif', 'tiff', 'pjp', 'pjpeg',
  'heic', 'heif', 'hif', 'icns', 'qoi', 'ras', 'sgi', 'tga', 'icb',
]

const PDF_EXTS = ['pdf']

/** 浏览器内核 / WebView 都画不出来的办公文档与电子书 */
const OFFICE_EXTS = [
  'doc', 'docx', 'dot', 'docm', 'dotx', 'dotm', 'rtf', 'odt', 'wpd', 'wps',
  'ppt', 'pptx', 'pps', 'pptm', 'odp', 'key', 'dps', 'keynote',
  'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'et', 'numbers', 'pages',
  'epub', 'mobi', 'azw3', 'fb2', 'lit', 'pdb',
]

/** 能直接读成文本给人看的类型（纯文本、代码、表格文本、配置、字幕） */
const TEXT_EXTS = [
  'txt', 'text', 'md', 'markdown', 'mdx', 'csv', 'tsv', 'json', 'json5', 'jsonl', 'ndjson',
  'log', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'properties', 'env', 'xml', 'html', 'htm',
  'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'php', 'py', 'py3',
  'java', 'kt', 'kts', 'go', 'rs', 'rb', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'swift',
  'm', 'dart', 'lua', 'pl', 'pm', 'r', 'sql', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1',
  'gradle', 'make', 'cmake', 'diff', 'patch', 'srt', 'vtt', 'ics', 'tex', 'bib', 'rst',
  'gitignore', 'gitattributes', 'editorconfig', 'npmrc', 'lock',
]

const extOfName = (name: string) => {
  const clean = name.split(/[?#]/)[0]
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  const base = slash >= 0 ? clean.slice(slash + 1) : clean
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/** 取地址的 scheme（小写、不含冒号）；相对地址 / 无协议返回 'relative' */
export const viewerSchemeOf = (url: string): string => {
  if (typeof url !== 'string' || url.length === 0) {
    return 'relative'
  }
  // 协议相对地址（//host/path）与站内路径一样按相对处理
  if (url.startsWith('//') || url.startsWith('/') || url.startsWith('#') || url.startsWith('?')) {
    return 'relative'
  }
  const match = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(url)
  return match ? match[1].toLowerCase() : 'relative'
}

/** 这个地址交给系统（浏览器 / Intent）能不能打开：`blob:` / `data:` / `content:` / `file:` 都是否 */
export const isSystemOpenableUrl = (url: string): boolean =>
  SYSTEM_OPENABLE_SCHEMES.includes(viewerSchemeOf(url))

/** 这个地址禁止任何形式的导航（javascript: / intent: 之类），既不内置也不外链 */
export const isNeverNavigableUrl = (url: string): boolean =>
  NEVER_NAVIGATE_SCHEMES.includes(viewerSchemeOf(url))

/** 只在页面内有效的地址：内置查看器是唯一出口 */
export const isInPageOnlyUrl = (url: string): boolean =>
  IN_PAGE_ONLY_SCHEMES.includes(viewerSchemeOf(url))

/**
 * 内容类型判定：附件上的显式类别优先，其次 MIME，最后文件名 / 地址后缀。
 * `isImage` 来自附件记录本身（导入的历史附件没有原件也认得自己是图片）。
 */
export const viewerKindOf = (input: {
  name?: string
  mimeType?: string
  url?: string
  isImage?: boolean
}): ViewerKind => {
  // 没有 MIME 时，data: 地址自己带 MIME（Markdown 里内联的图片就是这种）
  const mime = (input.mimeType || /^data:([^;,]+)/.exec(input.url ?? '')?.[1] || '').toLowerCase().trim()
  const ext = extOfName(input.name ?? '') || extOfName(input.url ?? '')
  if (input.isImage === true || mime.startsWith('image/')) {
    return 'image'
  }
  if (mime === 'application/pdf') {
    return 'pdf'
  }
  if (mime.startsWith('text/')) {
    return 'text'
  }
  if (ext && IMAGE_EXTS.includes(ext)) {
    return 'image'
  }
  if (ext && PDF_EXTS.includes(ext)) {
    return 'pdf'
  }
  if (ext && OFFICE_EXTS.includes(ext)) {
    return 'office'
  }
  if (ext && TEXT_EXTS.includes(ext)) {
    return 'text'
  }
  // 只有 MIME 的场合：办公文档的 MIME 都带这些特征
  if (
    mime.includes('word') ||
    mime.includes('powerpoint') ||
    mime.includes('presentation') ||
    mime.includes('excel') ||
    mime.includes('spreadsheet') ||
    mime.includes('msword') ||
    mime.includes('officedocument') ||
    mime.includes('opendocument') ||
    mime.includes('epub')
  ) {
    return 'office'
  }
  if (mime.includes('pdf')) {
    return 'pdf'
  }
  return 'unknown'
}

/**
 * 这个地址该由谁打开：
 * - `internal`：内置查看器（页面内地址，以及内核能自己画的 http 图片 / PDF / 文本）
 * - `external`：交给系统 / 浏览器（普通网页链接、办公文档的下载链接）
 * - `blocked`：不该导航的地址（`javascript:` 等）
 */
export const viewerRouteForUrl = (
  url: string,
  kind: ViewerKind
): 'internal' | 'external' | 'blocked' => {
  if (isNeverNavigableUrl(url)) {
    return 'blocked'
  }
  if (isInPageOnlyUrl(url)) {
    return 'internal'
  }
  const scheme = viewerSchemeOf(url)
  if (scheme === 'http' || scheme === 'https') {
    // 图片 / PDF / 文本内置看得到；其余（网页、办公文档）交系统更合适
    return kind === 'image' || kind === 'pdf' || kind === 'text' ? 'internal' : 'external'
  }
  return 'external'
}

/** 当前环境能不能把 PDF 直接画出来：内核自带阅读器，且不是 WebView 这种没插件的壳 */
export const canRenderPdfInline = (env: ViewerEnv): boolean =>
  env.pdfViewerEnabled === true && env.webViewLike === false

/** 用哪种方式打开这份内容 */
export const viewerModeFor = (kind: ViewerKind, env: ViewerEnv): ViewerMode => {
  if (kind === 'image') {
    return 'image'
  }
  if (kind === 'pdf') {
    return canRenderPdfInline(env) ? 'pdfInline' : 'fallback'
  }
  if (kind === 'text') {
    return 'text'
  }
  return 'fallback'
}

/** 降级面板上「为什么这里看不了」的文案键 */
export const viewerFallbackReasonKey = (kind: ViewerKind, env: ViewerEnv): TranslationKey => {
  if (kind === 'pdf') {
    return 'viewerReasonPdf'
  }
  if (kind === 'office') {
    return 'viewerReasonOffice'
  }
  return env.hasShellBridge ? 'viewerReasonUnknownApp' : 'viewerReasonUnknown'
}

/** 降级面板上能提供的动作：「用其他应用打开」只有 APK 壳里才有 */
export const viewerActionsFor = (env: ViewerEnv): ViewerAction[] =>
  env.hasShellBridge ? ['openWith', 'save'] : ['save']

/** 图片缩放的取值范围与步进（纯函数，便于断言夹取口径） */
export const VIEWER_SCALE_MIN = 1
export const VIEWER_SCALE_MAX = 8
export const VIEWER_SCALE_STEP = 1.35

export const clampViewerScale = (scale: number): number =>
  Number.isFinite(scale)
    ? Math.min(VIEWER_SCALE_MAX, Math.max(VIEWER_SCALE_MIN, scale))
    : VIEWER_SCALE_MIN

/** 步进后的缩放倍率（step 为正放大、为负缩小），夹到 [1, 8] */
export const stepViewerScale = (scale: number, step: number): number =>
  clampViewerScale(scale * (step >= 0 ? VIEWER_SCALE_STEP : 1 / VIEWER_SCALE_STEP))

/** 左右切换的下标：首尾环绕；只有一张时原地不动 */
export const nextViewerIndex = (index: number, delta: number, count: number): number => {
  if (!(count > 0)) {
    return 0
  }
  return (((index + delta) % count) + count) % count
}

/** 头部元信息：`PDF · 1.2 MB · 2/3`，无原件时不带大小 */
export const viewerMetaText = (parts: {
  ext?: string
  sizeText?: string
  index?: number
  total?: number
}) =>
  [
    parts.ext ? parts.ext.toUpperCase() : '',
    parts.sizeText ?? '',
    parts.total && parts.total > 1 && parts.index !== undefined
      ? `${parts.index + 1}/${parts.total}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')

/** 从地址里取一个给人看的文件名（Markdown 里的图片链接常常只有地址） */
export const viewerNameFromUrl = (url: string): string => {
  const scheme = viewerSchemeOf(url)
  if (scheme === 'data') {
    const mime = /^data:([^;,]+)/.exec(url)
    return mime ? `data:${mime[1]}` : 'data'
  }
  if (scheme === 'blob' || scheme === 'content') {
    return scheme
  }
  const path = url.split(/[?#]/)[0]
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = slash >= 0 ? path.slice(slash + 1) : path
  if (!base) {
    return url
  }
  try {
    return decodeURIComponent(base)
  } catch {
    return base
  }
}

/** 读环境事实：任何一项读不到都不影响内置查看器（图片永远内置） */
export const readViewerEnv = (): ViewerEnv => {
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  const ua = nav?.userAgent ?? ''
  // 壳里的 AndroidHost 存在就一定在 WebView 里；但「能不能交给其他应用」要按方法判，
  // 老 APK 的桥只有 saveFile——没有 openWith 就不该在面板上摆一个点了没反应的按钮
  const shell = typeof window !== 'undefined' ? window.AndroidHost : undefined
  const hasShellBridge = typeof shell?.openWith === 'function'
  const webViewLike = /; wv\)/.test(ua) || !!shell
  const pdfViewerEnabled =
    (nav as { pdfViewerEnabled?: boolean } | undefined)?.pdfViewerEnabled === true
  return { pdfViewerEnabled: pdfViewerEnabled && !webViewLike, webViewLike, hasShellBridge }
}

/**
 * 那句死胡同提示（「无法…链接」）。
 * 刻意**不用字面量**拼出来：全库再出现这条完整文案就该判红（见 _test/viewer-targets.test.ts），
 * 写成拼接形式既保留运行时守卫，又不让扫描把守卫本身当成命中。
 */
export const DEAD_END_MESSAGE = ['无法打开', '链接'].join('')

/** 界面上是否又出现了那句死胡同提示（渲染文本级检查） */
export const containsDeadEndMessage = (text: string): boolean =>
  typeof text === 'string' && text.includes(DEAD_END_MESSAGE)
