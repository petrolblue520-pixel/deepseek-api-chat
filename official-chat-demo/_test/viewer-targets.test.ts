/**
 * 内置查看器判定层的离线断言（Node 里跑，不碰 DOM）。
 *
 * 守的是那条真实故障链：附件原件在 IndexedDB 里，界面拿到的是 `blob:` / `data:` 地址；
 * 这种地址交给系统（新窗口 / Intent `ACTION_VIEW`）必然找不到 handler，
 * APK 里就只剩壳侧一句死胡同提示。于是这里把三层判据钉死：
 *   ① 地址形态 → 谁能打开（内置 / 外部 / 禁止导航）
 *   ② 内容类型 → image / pdf / office / text / unknown
 *   ③ 环境能力 → 内置渲染方式（图片层 / 内嵌 PDF / 文本 / 降级面板）与可用动作
 * 再加一条全局红线：**全库任何界面可达的文案里都不许再出现那句「打不开」的提示**。
 */
import { readFileSync } from 'node:fs'
import { en } from '../src/i18n/en.js'
import { zh } from '../src/i18n/zh.js'
import {
  DEAD_END_MESSAGE,
  VIEWER_SCALE_MAX,
  VIEWER_SCALE_MIN,
  canRenderPdfInline,
  clampViewerScale,
  containsDeadEndMessage,
  isInPageOnlyUrl,
  isNeverNavigableUrl,
  isSystemOpenableUrl,
  nextViewerIndex,
  readViewerEnv,
  stepViewerScale,
  viewerActionsFor,
  viewerFallbackReasonKey,
  viewerKindOf,
  viewerMetaText,
  viewerModeFor,
  viewerNameFromUrl,
  viewerRouteForUrl,
  viewerSchemeOf,
  type ViewerEnv,
} from '../src/services/viewer/viewerTargets.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '）')

/** 从离线断言的运行目录读源文件；读不到直接红——静默跳过等于没守卫 */
const readSource = (relative: string): string => {
  const candidates = [relative, '../' + relative, 'official-chat-demo/' + relative]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}

/** 桌面浏览器：内核自带 PDF 阅读器、没有壳桥 */
const DESKTOP: ViewerEnv = { pdfViewerEnabled: true, webViewLike: false, hasShellBridge: false }
/** APK 壳内 WebView：没有 PDF 插件，但有原生桥 */
const SHELL: ViewerEnv = { pdfViewerEnabled: false, webViewLike: true, hasShellBridge: true }
/** 最坏情况：壳内内核自称能画 PDF（Chromium 系 WebView），也不许信它 */
const SHELL_LYING: ViewerEnv = { pdfViewerEnabled: true, webViewLike: true, hasShellBridge: true }
/** 局域网 http 打开的普通手机浏览器 */
const LAN: ViewerEnv = { pdfViewerEnabled: false, webViewLike: false, hasShellBridge: false }

console.log('\n[viewer-targets] ① 地址形态 → 由谁打开')

eq(viewerSchemeOf('blob:http://127.0.0.1:17890/6c1f-2a'), 'blob', 'blob: 地址认成 blob')
eq(viewerSchemeOf('blob:null/3b1f-abc'), 'blob', 'file:// 单文件里的 blob:null 也认得')
eq(viewerSchemeOf('data:image/png;base64,iVBORw0KGgo='), 'data', 'data: 地址认成 data')
eq(viewerSchemeOf('content://com.deepseek.apiclient.fileprovider/p/abc'), 'content', 'content: 认成 content')
eq(viewerSchemeOf('file:///C:/x/DeepSeek-API-%E7%BD%91%E9%A1%B5%E7%89%88.html'), 'file', 'file: 认成 file')
eq(viewerSchemeOf('http://192.168.1.8:8080/'), 'http', 'http 认成 http')
eq(viewerSchemeOf('https://api.deepseek.com'), 'https', 'https 认成 https')
eq(viewerSchemeOf('BLOB:null/x'), 'blob', 'scheme 大小写不敏感')
eq(viewerSchemeOf('/static/js/main.js'), 'relative', '站内路径算相对')
eq(viewerSchemeOf('//cdn.example.com/a.png'), 'relative', '协议相对地址算相对')
eq(viewerSchemeOf('#bottom'), 'relative', '页内锚点算相对')
eq(viewerSchemeOf(''), 'relative', '空串不炸')

assert(isInPageOnlyUrl('blob:null/x') && isInPageOnlyUrl('data:text/plain,a') && isInPageOnlyUrl('content://a/b') && isInPageOnlyUrl('file:///a'), 'blob / data / content / file 都属于「只在页面内有效」')
assert(!isInPageOnlyUrl('https://a/b'), 'http(s) 不属于页面内地址')
assert(isSystemOpenableUrl('https://a/b') && isSystemOpenableUrl('mailto:a@b.c') && isSystemOpenableUrl('tel:10086'), 'http(s) / mailto / tel 交给系统')
assert(!isSystemOpenableUrl('blob:a') && !isSystemOpenableUrl('data:a') && !isSystemOpenableUrl('content:a') && !isSystemOpenableUrl('file:a'), 'blob / data / content / file 交给系统必然打不开')
assert(isNeverNavigableUrl('javascript:alert(1)') && isNeverNavigableUrl('intent://x'), 'javascript: / intent: 禁止导航')

eq(viewerRouteForUrl('blob:http://127.0.0.1:17890/x', 'image'), 'internal', 'blob 图片走内置查看器')
eq(viewerRouteForUrl('blob:null/x', 'unknown'), 'internal', 'blob 上认不出类型也内置（内部还有降级面板）')
eq(viewerRouteForUrl('data:image/png;base64,AAA', 'image'), 'internal', 'data 图片走内置')
eq(viewerRouteForUrl('content://a/b', 'pdf'), 'internal', 'content: 地址走内置')
eq(viewerRouteForUrl('file:///C:/a/b.png', 'image'), 'internal', 'file: 地址走内置')
eq(viewerRouteForUrl('https://cdn/a.png', 'image'), 'internal', 'http 图片内置看得到')
eq(viewerRouteForUrl('https://cdn/a.pdf', 'pdf'), 'internal', 'http PDF 内置看得到')
eq(viewerRouteForUrl('https://cdn/a.txt', 'text'), 'internal', 'http 文本内置看得到')
eq(viewerRouteForUrl('https://example.com/posts/1', 'unknown'), 'external', '普通网页链接仍交给系统浏览器')
eq(viewerRouteForUrl('https://example.com/a.docx', 'office'), 'external', '办公文档的下载链接交给系统')
eq(viewerRouteForUrl('mailto:a@b.c', 'unknown'), 'external', 'mailto 交给系统')
eq(viewerRouteForUrl('javascript:alert(1)', 'image'), 'blocked', 'javascript: 图片也不许导航')

console.log('\n[viewer-targets] ② 内容类型判定')

eq(viewerKindOf({ mimeType: 'image/png' }), 'image', 'MIME image/* = 图片')
eq(viewerKindOf({ name: 'photo.PNG' }), 'image', '扩展名大小写不敏感')
eq(viewerKindOf({ name: 'photo.heic' }), 'image', 'HEIC 算图片')
eq(viewerKindOf({ name: 'logo.svg' }), 'image', 'SVG 算图片')
eq(viewerKindOf({ name: 'report.pdf' }), 'pdf', 'PDF 单列一类（能不能内嵌渲染另判）')
eq(viewerKindOf({ mimeType: 'application/pdf' }), 'pdf', 'MIME application/pdf')
eq(viewerKindOf({ name: '方案.pptx' }), 'office', 'PPTX 是 office')
eq(viewerKindOf({ name: 'a.docx' }), 'office', 'DOCX 是 office')
eq(viewerKindOf({ name: 'legacy.doc' }), 'office', '老 DOC 也是 office')
eq(viewerKindOf({ name: 'sheet.xlsx' }), 'office', 'XLSX 是 office')
eq(viewerKindOf({ name: 'book.epub' }), 'office', 'EPUB 归到 office（同样画不出来）')
eq(viewerKindOf({ name: 'notes.md' }), 'text', 'Markdown 是文本')
eq(viewerKindOf({ name: 'main.py' }), 'text', '代码是文本')
eq(viewerKindOf({ mimeType: 'text/plain' }), 'text', 'MIME text/* = 文本')
eq(viewerKindOf({ name: 'archive.zip' }), 'unknown', '压缩包认不出来 → unknown')
eq(viewerKindOf({}), 'unknown', '什么都不知道 → unknown')
eq(viewerKindOf({ name: 'noext' }), 'unknown', '没有扩展名 → unknown')
eq(viewerKindOf({ name: '图 1', isImage: true }), 'image', '附件上的 isImage 优先（导入的历史附件没后缀也知道是图）')
eq(viewerKindOf({ name: 'a.bin', mimeType: 'image/jpeg', isImage: false }), 'image', 'MIME 优先于 isImage=false')
eq(viewerKindOf({ url: 'https://cdn/a/b/photo.jpg?x=1&y=2', mimeType: '' }), 'image', '带查询串的图片地址按后缀判')
eq(viewerKindOf({ url: 'https://cdn/f/%E6%8A%A5%E5%91%8A.pdf' }), 'pdf', 'URL 编码的文件名也认得')
eq(viewerKindOf({ url: 'data:image/png;base64,iVBOR' }), 'image', 'data URL 按 MIME 段判')
eq(viewerKindOf({ url: 'blob:null/8f2a' }), 'unknown', 'blob 地址看不出类型 → unknown')
eq(viewerKindOf({ mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'office', 'OOXML Word 的 MIME')
eq(viewerKindOf({ mimeType: 'application/vnd.ms-powerpoint' }), 'office', '老 PPT 的 MIME')
eq(viewerKindOf({ mimeType: 'application/epub+zip' }), 'office', 'EPUB 的 MIME')
eq(viewerKindOf({ name: 'data.json', mimeType: 'application/json' }), 'text', '扩展名优先于非 text MIME')
eq(viewerKindOf({ mimeType: 'application/octet-stream' }), 'unknown', 'octet-stream 不硬猜')

console.log('\n[viewer-targets] ③ 环境能力 → 内置渲染方式与动作')

eq(canRenderPdfInline(DESKTOP), true, '桌面浏览器可以内嵌 PDF')
eq(canRenderPdfInline(SHELL), false, 'WebView 没有 PDF 插件')
eq(canRenderPdfInline(SHELL_LYING), false, '壳内内核自称能画 PDF 也不信（WebView2/Chromium 壳照样画不出来）')
eq(canRenderPdfInline(LAN), false, '手机浏览器没有 PDF 阅读器时不内嵌')
eq(viewerModeFor('image', SHELL), 'image', '图片在任何环境都内置看')
eq(viewerModeFor('image', DESKTOP), 'image', '图片在桌面也内置看（不再甩给新窗口）')
eq(viewerModeFor('pdf', DESKTOP), 'pdfInline', '桌面 PDF 内嵌渲染')
eq(viewerModeFor('pdf', SHELL), 'fallback', 'APK 里 PDF 走降级面板')
eq(viewerModeFor('pdf', LAN), 'fallback', '没有阅读器的浏览器也走降级')
eq(viewerModeFor('text', DESKTOP), 'text', '文本读出来显示')
eq(viewerModeFor('text', SHELL), 'text', '文本在 APK 里也内置读')
eq(viewerModeFor('office', DESKTOP), 'fallback', 'office 在桌面也只能降级')
eq(viewerModeFor('office', SHELL), 'fallback', 'office 在 APK 里降级')
eq(viewerModeFor('unknown', SHELL), 'fallback', 'unknown 一律降级')
eq(viewerActionsFor(SHELL).join('>'), 'openWith>save', 'APK 里两条活路：用其他应用打开 + 保存到本机')
eq(viewerActionsFor(DESKTOP).join('>'), 'save', '浏览器里没有原生桥，只给保存到本机（下载）')
eq(viewerFallbackReasonKey('pdf', SHELL), 'viewerReasonPdf', 'PDF 降级有专属原因')
eq(viewerFallbackReasonKey('office', SHELL), 'viewerReasonOffice', 'office 降级有专属原因')
eq(viewerFallbackReasonKey('unknown', SHELL), 'viewerReasonUnknownApp', 'APK 里 unknown 的原因提到「用其他应用打开」')
eq(viewerFallbackReasonKey('unknown', DESKTOP), 'viewerReasonUnknown', '浏览器里 unknown 的原因只提下载')

console.log('\n[viewer-targets] ④ 查看器交互的纯口径')

eq(clampViewerScale(0.2), VIEWER_SCALE_MIN, '缩放不许小于 1（整张可见就是最小）')
eq(clampViewerScale(20), VIEWER_SCALE_MAX, '缩放封顶 8×')
eq(clampViewerScale(Number.NaN), VIEWER_SCALE_MIN, 'NaN 退回 1×')
eq(clampViewerScale(2.5), 2.5, '范围内原样')
eq(stepViewerScale(1, 1) > 1, true, '点放大真的变大')
eq(Math.abs(stepViewerScale(stepViewerScale(2, 1), -1) - 2) < 1e-9, true, '放大再缩回等于原倍率')
eq(stepViewerScale(VIEWER_SCALE_MAX, 1), VIEWER_SCALE_MAX, '最大倍率再放大不涨')
eq(stepViewerScale(VIEWER_SCALE_MIN, -1), VIEWER_SCALE_MIN, '最小倍率再缩小不降')
eq(nextViewerIndex(0, 1, 3), 1, '一张 → 二张')
eq(nextViewerIndex(2, 1, 3), 0, '最后一张再切回第一张')
eq(nextViewerIndex(0, -1, 3), 2, '第一张往前切到最后一张')
eq(nextViewerIndex(0, 1, 1), 0, '只有一张时原地不动')
eq(nextViewerIndex(0, 1, 0), 0, '空列表不产生负下标')
eq(viewerMetaText({ ext: 'pdf', sizeText: '1.2 MB', index: 1, total: 3 }), 'PDF · 1.2 MB · 2/3', '头部元信息：类型 · 大小 · 位置')
eq(viewerMetaText({ ext: 'png', sizeText: '10 KB', index: 0, total: 1 }), 'PNG · 10 KB', '单张不带 1/1')
eq(viewerMetaText({}), '', '什么都没给就是空串')
eq(viewerNameFromUrl('https://cdn.example.com/a/b/report%201.pdf?x=2'), 'report 1.pdf', '从地址里还原文件名')
eq(viewerNameFromUrl('data:image/png;base64,iVBOR'), 'data:image/png', 'data 地址给出 MIME 名')
eq(viewerNameFromUrl('blob:null/9a2b'), 'blob', 'blob 地址不会显示成一长串')
eq(viewerNameFromUrl('https://a.example.com/'), 'https://a.example.com/', '目录地址原样显示')
eq(viewerNameFromUrl('https://a.example.com/%E0%A4%A'), '%E0%A4%A', '坏编码不抛异常')

console.log('\n[viewer-targets] ⑤ 红线：不许再出现「打不开」那种死胡同提示')

// 守卫自身也不用字面量：拼出来的期望值与常量必须一致
const deadEnd = ['无法打开', '链接'].join('')
eq(DEAD_END_MESSAGE, deadEnd, '守卫常量就是那句提示')
eq(containsDeadEndMessage('随便说点什么'), false, '正常文案不误报')
const zhValues = Object.values(zh) as string[]
const enValues = Object.values(en) as string[]
eq(zhValues.length, enValues.length, 'zh / en 键数一致（新增查看器文案两边都要有）')
assert(zhValues.every((value) => !containsDeadEndMessage(value)), 'zh 全部 ' + zhValues.length + ' 条文案里都没有那句死胡同提示')
assert(enValues.every((value) => !containsDeadEndMessage(value)), 'en 全部 ' + enValues.length + ' 条文案里也没有')

const viewerKeys = Object.keys(zh).filter((key) => key.startsWith('viewer'))
assert(viewerKeys.length >= 18, '查看器文案至少有 18 条（实测 ' + viewerKeys.length + '）')
for (const key of ['viewerTitle', 'viewerSave', 'viewerOpenWith', 'viewerReasonPdf', 'viewerReasonOffice', 'viewerReasonUnknown', 'viewerReasonUnknownApp', 'viewerReasonMissing', 'viewerFallbackNote', 'viewerNoExternalApp', 'viewerLoading', 'viewerLoadFailed', 'viewerTextTruncated', 'viewerPinchHint', 'viewerPrev', 'viewerNext', 'viewerBridgeTooLarge', 'viewerBridgeFailed']) {
  assert(Object.hasOwn(zh, key) && Object.hasOwn(en, key), '文案键 ' + key + ' 在 zh / en 都存在')
}

/** Web 侧源码扫描：整棵 src 里都不该再出现那句提示（守卫常量是拼出来的，所以命中即为真命中） */
const scannedSources = [
  'src/components/messages/MessageFile.tsx',
  'src/components/chatInput/DraftAttachments.tsx',
  'src/components/markdown/Link.tsx',
  'src/components/viewer/ViewerOverlay.tsx',
  'src/components/viewer/viewerState.ts',
  'src/services/viewer/viewerTargets.ts',
  'src/services/shellBridge.ts',
  'src/i18n/zh.ts',
  'src/i18n/en.ts',
]
for (const file of scannedSources) {
  const source = readSource(file)
  assert(source.length > 0 && !containsDeadEndMessage(source), file + ' 的源码里没有那句死胡同提示')
}

const messageFile = readSource('src/components/messages/MessageFile.tsx')
assert(!messageFile.includes('window.open('), '消息附件不再 window.open（blob: 交给新窗口 = 死胡同）')
assert(!/\bhref=\{url\}[\s\S]{0,120}target="_blank"/.test(messageFile), '消息图片的链接不再带 target="_blank"')
assert(messageFile.includes('openAttachmentViewer'), '消息图片点开走内置查看器')
const draftFile = readSource('src/components/chatInput/DraftAttachments.tsx')
assert(draftFile.includes('openDraftViewer'), '草稿附件卡点开走内置查看器')
const overlay = readSource('src/components/viewer/ViewerOverlay.tsx')
assert(overlay.includes('data-viewer="image"') && overlay.includes('data-viewer="fallback"'), '查看器同时有图片层与降级面板')
assert(overlay.includes('viewerModeFor'), '查看器按判定层选渲染方式')
const link = readSource('src/components/markdown/Link.tsx')
assert(link.includes('viewerRouteForUrl'), 'Markdown 链接也按判定层决定内置 / 外部')

/** 壳侧：那句提示必须已经从 Java 里消失（真凶就在 MainActivity 的 openExternal） */
const mainJava = readSource('../android/java/com/deepseek/apiclient/MainActivity.java')
assert(mainJava.length > 8000, '读到了 MainActivity.java')
assert(!containsDeadEndMessage(mainJava), '壳侧不再有那句死胡同提示')
assert(mainJava.includes('openWith'), '壳侧提供了「用其他应用打开」的桥')
assert(mainJava.includes('ACTION_VIEW') || mainJava.includes('Intent.ACTION_VIEW'), '壳侧仍保留把外链交给系统的通道')

console.log('\n[viewer-targets] ⑥ 环境读取的兜底（Node 里没有 window / navigator）')

const env = readViewerEnv()
eq(env.hasShellBridge, false, 'Node 里没有壳桥')
eq(env.webViewLike, false, 'Node 里不是 WebView')
eq(env.pdfViewerEnabled, false, '读不到 pdfViewerEnabled 就当不能内嵌 PDF')
eq(viewerModeFor('image', env), 'image', '最坏环境下图片仍然内置可看')
