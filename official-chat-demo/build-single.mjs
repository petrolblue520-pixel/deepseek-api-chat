/**
 * 打包「单文件网页版」：`node build-single.mjs`
 *
 * 步骤：
 * 1. 用 rspack.single.config.ts 构建到 `dist-single/`（JS / CSS / 字体都在这里）；
 * 2. 把主脚本、所有异步 chunk、样式、字体全部内联进一个 HTML；
 * 3. 输出到项目根目录 `DeepSeek-API-网页版.html` —— 双击即可打开，不需要服务器、不需要 Node。
 *
 * 为什么要内联异步 chunk：应用里有 `import('katex')` / `import('mermaid')` 这类按需加载，
 * 常规构建会给它们生成 `static/js/async/*.js`。单文件里没有这些文件，所以把每个 chunk
 * 原样内联成一个 `<script>`。rspack 运行时的 jsonp push 是「先入数组、运行时再回放」的语义，
 * 因此内联的 chunk 在主脚本之前执行也完全正确（主脚本启动时会把它们登记为已加载，
 * `import()` 立刻命中，不会再发网络请求）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, 'dist-single')
const defaultTarget = path.resolve(root, '..', 'DeepSeek-API-网页版.html')

/**
 * 带 --out=<路径> 时把单文件写到别的地方去；**不带这个参数时行为一字不变**
 * （仍然写根目录那份 DeepSeek-API-网页版.html）。
 *
 * 为什么要开这个口子：PDF 整页转图（2026-11-29）是实验特性，用户明确要求「实验产物不许碰基线交付物」
 * —— 实验版写 DeepSeek-API-网页版-扫描件实验.html，基线那份只由不带参数的默认调用产生，
 * 两份可以同时存在、互相覆盖不了。相对路径按项目根目录的上一级解析（和默认目标同一个目录）。
 */
const outArg = process.argv.slice(2).find((arg) => arg.startsWith('--out='))
const outRaw = outArg ? outArg.slice(6).trim() : ''
if (outArg && !outRaw) {
  console.error('[single] --out= 后面要给一个文件路径（例：--out=DeepSeek-API-网页版-扫描件实验.html）')
  process.exit(1)
}
const target = outRaw ? path.resolve(root, '..', outRaw) : defaultTarget
if (/\.apk$/i.test(target)) {
  // 交付物里有两份 APK，任何「顺手覆盖」都是不可逆的事故
  console.error('[single] 拒绝把单文件网页版写到 APK：' + target)
  process.exit(1)
}
if (target !== defaultTarget) {
  console.log('[single] 输出目标改为 ' + target + '（默认那份不动）')
}

// ---------- 1. 构建 ----------
const rspackBin = path.join(root, 'node_modules', '@rspack', 'cli', 'bin', 'rspack.js')
const build = spawnSync(process.execPath, [rspackBin, 'build', '-c', 'rspack.single.config.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'production' },
})
if (build.status !== 0) {
  console.error(`[single] rspack 构建失败，退出码 ${build.status}`)
  process.exit(build.status ?? 1)
}

// ---------- 2. 收集产物 ----------
const html = readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainJsTag = /<script[^>]*src="([^"]+\.js)"[^>]*><\/script>/.exec(html)
const mainCssTag = /<link[^>]*href="([^"]+\.css)"[^>]*>/.exec(html)
if (!mainJsTag || !mainCssTag) {
  console.error('[single] 在 dist-single/index.html 里找不到主脚本或主样式，构建产物不符合预期')
  process.exit(1)
}
const mainJsPath = mainJsTag[1]
const mainCssPath = mainCssTag[1]

const asyncDir = path.join(dist, 'static', 'js', 'async')
/**
 * 文档抽取的 worker 与真正的异步 chunk 混在同一个目录里（rspack 的 Output 没有 workerChunkFilename
 * 选项，落盘位置改不了），所以按**内容**分家：worker 产物自带 __ds_extract_worker__ 标记
 * （见 src/services/extract/extract.worker.ts）。它是自执行的一段代码，不是往 rspackChunk 数组
 * 里 push 的 jsonp chunk —— 当普通 chunk 内联进页面跑是错的，必须当**字符串**内联，
 * 运行时由 extractRunner 造 blob worker：file:// 页面的 origin 是 null，从磁盘 URL 起 worker
 * 会被 CORS 挡掉，blob 是唯一可能的路子（起不起得来由真浏览器实测；起不来就退回主线程分片，
 * 两条路都在断言覆盖范围内）。
 */
const WORKER_MARKER = '__ds_extract_worker__'
const asyncAll = readdirSync(asyncDir)
  .filter((name) => name.endsWith('.js'))
  .sort()
  .map((name) => ({ name, code: readFileSync(path.join(asyncDir, name), 'utf8') }))
const workerChunks = asyncAll.filter((chunk) => chunk.code.includes(WORKER_MARKER))
const asyncChunks = asyncAll.filter((chunk) => !chunk.code.includes(WORKER_MARKER))
const asyncCssDir = path.join(dist, 'static', 'css', 'async')
const asyncCss = existsSync(asyncCssDir)
  ? readdirSync(asyncCssDir).filter((name) => name.endsWith('.css'))
  : []
if (asyncCss.length > 0) {
  // 异步 CSS 在单文件里无法加载（见 rspack.single.config.ts 的说明），必须为零
  console.error(
    `[single] 仍然生成了异步 CSS chunk：${asyncCss.join(', ')}；` +
      '请把它改成入口静态引入后再打包'
  )
  process.exit(1)
}
if (workerChunks.length > 1) {
  console.error(
    `[single] 带 ${WORKER_MARKER} 标记的产物有多个：${workerChunks.map((chunk) => chunk.name).join(', ')}；单文件版只内联一个 worker 源，请分开处理`
  )
  process.exit(1)
}
const workerSource = workerChunks.length > 0 ? workerChunks[0].code : ''
if (!workerSource) {
  // 少了 worker 不会让单文件坏掉：抽取会退回主线程分片（同样在断言覆盖范围内），
  // 但这是一次降级，必须吵一句，别等「单文件版为什么卡」再回头查。
  console.warn(
    `[single] 警告：async 目录里没有带 ${WORKER_MARKER} 标记的 worker 产物，单文件版将退回主线程分片抽取`
  )
}

/**
 * worker 源码内联成一个 JS 字符串字面量：JSON.stringify 负责引号与反斜杠，
 * 再把所有 `<` 换成 `\\u003c`（JSON 里合法、解析回来还是 `<`），
 * 这样字面的 `<script` / `</script` 就不可能出现在 HTML 里。
 */
const workerLiteral = (code) => JSON.stringify(code).replace(/</g, '\\u003c')

/**
 * 去掉 woff / ttf / opentype 三种老格式，只留 woff2 —— 单文件体积能省下约 400 KB。
 * 按 `format(...)` 判断而不是看 MIME：产物里 woff 的 MIME 是 `application/font-woff`，
 * 曾经按 `data:font/woff` 匹配，结果一个都没删掉。
 */
const stripLegacyFonts = (css) =>
  css.replace(
    /,\s*url\(["']?data:[^)]*\)\s*format\(["']?(?:woff|truetype|opentype)["']?\)/gi,
    ''
  )

const css = stripLegacyFonts(readFileSync(path.join(dist, mainCssPath), 'utf8'))
const js = readFileSync(path.join(dist, mainJsPath), 'utf8')
const chunks = asyncChunks

if (/url\(["']?data:[^)]*\)\s*format\(["']?(?:woff|truetype|opentype)["']?\)/i.test(css)) {
  console.error('[single] 老格式字体内联没清干净（woff / ttf / opentype），请检查 stripLegacyFonts')
  process.exit(1)
}

/**
 * JS 内联转义：HTML 解析器只认字面的 `<script` / `</script`，用等价的 `\x3C` 把它们打断。
 *
 * - `"\x3Cscript"` 与 `"<script"` 在 JS 里是同一个字符串，正则里 `\x3C` 同样等于 `<`，
 *   所以不改语义；产物里真实存在一例（React DOM 的 `innerHTML="<script><\/script>"`）。
 * - **不要**顺手把 `<!--` 转成 `<\!--`：`<!--` 常出现在代码自身的字符串/正则里（Prism 的 HTML 注释规则就是），
 *   而 `\!` 在 JS 里是非法转义，会直接把脚本改坏。只要字面 `<script` 不存在，
 *   单有个 `<!--` 也不会进 double-escaped 状态，`</script>` 照样能收尾。
 */
const safeJs = (code) =>
  code.replace(/<\/script/gi, '\\x3C/script').replace(/<script/gi, '\\x3Cscript')

/** CSS 内联转义：CSS 里 `\x3C` 是无效转义（会被当成 `x3C`），要用 `\/`；实测产物里不含 `</style`，这里只是兜底 */
const safeCss = (css) => css.replace(/<\/style/gi, '<\\/style')

// ---------- 3. 拼单文件 ----------
const icon = readFileSync(path.join(root, 'public', 'icons', 'icon-192.png')).toString('base64')
const size = (file) => (statSync(file).size / 1024).toFixed(1)
const banner = [
  '<!--',
  '  单文件网页版：双击此文件即可使用，不需要服务器 / Node / 安装。',
  '  全部 JS、CSS 与字体都已内联；会话数据存在本浏览器的 file:// 源下。',
  `  内置构建：main = ${mainJsPath}（${size(path.join(dist, mainJsPath))} KB），` +
    `样式 ${size(path.join(dist, mainCssPath))} KB，异步模块 ${chunks.length} 个，` +
    `文档抽取 worker ${(Buffer.byteLength(workerSource) / 1024).toFixed(1)} KB（内联为字符串）。`,
  '  由 official-chat-demo/build-single.mjs 生成，请勿手工编辑。',
  '-->',
].join('\n')

/**
 * 注意：所有 replace 的第二个参数都必须写成**函数**。
 * 内联的代码里带 `$&`、`` $` ``、`$'` 这类序列，一旦作为字符串替换模式传入，
 * 就会被展开成「匹配前的整段文档」，把 HTML 复制进脚本里（实测能把文件撑到 10 MB）。
 */
const inlineScripts = [
  // worker 源码排在最前：主脚本一启动就可能排队抽文档，不能等它
  ...(workerSource ? [`<script>window.__dsExtractWorkerSource=${workerLiteral(workerSource)};</script>`] : []),
  ...chunks.map((chunk) => `<script>${safeJs(chunk.code)}</script>`),
  `<script>${safeJs(js)}</script>`,
  '</body>',
].join('\n    ')

const inlined = html
  .replace(/<link rel="manifest"[^>]*>/g, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>/g, '')
  .replace(/<link rel="icon"[^>]*>/g, () => `<link rel="icon" href="data:image/png;base64,${icon}">`)
  .replace(mainCssTag[0], () => `<style>${safeCss(css)}</style>`)
  .replace(mainJsTag[0], '')
  .replace('</body>', () => inlineScripts)
  .replace('<head>', () => `<head>\n    ${banner}`)

// 自检：转义后脚本里不能再有字面的 `<script` / `</script`，否则 HTML 解析器会提前收尾
for (const source of [js, ...chunks.map((chunk) => chunk.code)]) {
  if (/<\/?script/i.test(safeJs(source))) {
    console.error('[single] 转义后仍存在字面的 script 标签序列，内联会破坏页面，已放弃写出文件')
    process.exit(1)
  }
}

// 自检：内联的 worker 源码必须能原样还原（转义写坏了就是「单文件版抽不出文档」这种查半天的坑）
if (workerSource) {
  const literal = workerLiteral(workerSource)
  if (/<\/?script/i.test(literal)) {
    console.error('[single] worker 源码转义后仍含字面 script 序列，已放弃写出文件')
    process.exit(1)
  }
  let restored = ''
  try {
    restored = JSON.parse(literal)
  } catch {
    console.error('[single] worker 源码内联后的字符串字面量不是合法 JS，已放弃写出文件')
    process.exit(1)
  }
  if (restored.length !== workerSource.length) {
    console.error(
      `[single] worker 源码内联往返后长度变了：${workerSource.length} → ${restored.length}，已放弃写出文件`
    )
    process.exit(1)
  }
}

// 自检：拼好的长度应当只比「各部分之和」多出一点包装开销
const budget =
  Buffer.byteLength(html) +
  Buffer.byteLength(css) +
  Buffer.byteLength(js) +
  Buffer.byteLength(workerSource) +
  chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.code), 0) +
  Buffer.byteLength(banner) +
  icon.length
if (Buffer.byteLength(inlined) > budget * 1.05) {
  console.error('[single] 内联结果异常膨胀，多半又是 $ 展开问题；已放弃写出文件')
  process.exit(1)
}

writeFileSync(target, inlined, 'utf8')
console.log(
  `[single] 完成：${target}\n` +
    `         主脚本 ${size(path.join(dist, mainJsPath))} KB + ${chunks.length} 个异步模块 + ` +
    `文档抽取 worker ${(Buffer.byteLength(workerSource) / 1024).toFixed(1)} KB（blob 内联）+ ` +
    `样式与字体 ${(Buffer.byteLength(css) / 1024).toFixed(1)} KB（已内联 woff2）\n` +
    `         单文件合计 ${(Buffer.byteLength(inlined) / 1024 / 1024).toFixed(2)} MB`
)
