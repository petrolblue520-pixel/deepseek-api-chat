/**
 * KaTeX「字形重叠」专项校验（一次性校验脚本，不属于交付物；套路照 _shots/single-file-e2e.mjs、
 * _shots/freeze-window-check.mjs：真 Edge + CDP + 真产物）。
 *
 * 对着真实产物（默认单文件版 file://，KATEX_TARGET 可指到 http://127.0.0.1:8099/ 或 APK 的
 * http origin）喂一组必重叠样例，量四件事：
 * 1. .katex 内部**叶子字形盒两两相交面积**（相交 >6px2 且 > 较小盒 35% 记一次相交）= 叠字；
 * 2. 字体真值：document.fonts.check('1em KaTeX_Main')、每个 KaTeX @font-face 的 status、
 *    CDP Network.loadingFailed（字体 404 / 被拦一律进 failures）；
 * 3. .base 的 computed white-space / overflow-wrap —— KaTeX 的排版不变式还在不在；
 * 4. 超宽行间公式的块内横滚出口 >0、文档整体不能左右滑（§7.2 不回退）。
 *
 * 用法（PowerShell，路径一律用正斜杠，省得反斜杠在 shell 里被吃掉）：
 *   cd E:/work111/_________computer/code/deepseek手机版api版
 *   node _shots/katex-overlap-check.mjs                     # 默认单文件版，390x844 + 1280x800 深浅色
 *   node _shots/katex-overlap-check.mjs --shot katex-before.png
 *   node _shots/katex-overlap-check.mjs --target http://127.0.0.1:8099/ --shot katex-after.png
 * 报告 _shots/katex-overlap-report.json（自己按 UTF-8 写，见 §13.2 第 11 条）；有 FAIL 退出码 1。
 *
 * 防假绿（§13.2 第 1 条）：failures 存字符串，聚合按 pass !== true && pass !== 'skip'；
 * 每轮还注入一个**人为构造的重叠**（两段绝对定位、坐标只差 1px 的文字），检测器必须报出它，
 * 报不出来本轮直接 FAIL —— 检测器不会红就等于没测。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const OUT = path.join(ROOT, '_shots')

const argv = process.argv.slice(2)
const flagOf = (name, dflt) => {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const EDGE_CANDIDATES = [
  process.env.KATEX_EDGE,
  flagOf('edge', ''),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)
const EDGE = path.normalize(EDGE_CANDIDATES.find((candidate) => existsSync(candidate)) || EDGE_CANDIDATES[0])
const PORT = Number(process.env.KATEX_CDP_PORT || flagOf('port', '9251'))
const TARGET = flagOf('target', process.env.KATEX_TARGET || pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href)
const SHOT = flagOf('shot', process.env.KATEX_SHOT || '')
const VIEWPORTS = (process.env.KATEX_VIEWPORTS || '390x844,1280x800').split(',').map((text) => text.split('x').map(Number))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** 必重叠样例：走 MathFormula.tsx 同一条「切掉外层再自己套壳」的路径 */
const INLINE = [
  '\\frac{1}{2}',
  '\\sum_{i=1}^{n} i^2 = \\frac{n(n+1)(2n+1)}{6}',
  '\\sqrt{x^2+y^2}',
  'e^{i\\pi}+1=0',
  'a_{i,j}^{(k)}',
  '\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1',
  '\\frac{\\partial \\mathcal{L}(\\theta)}{\\partial w_{ij}} = \\frac{1}{N} \\sum_{k=1}^{N} \\bigl( y_k - \\hat{y}_k \\bigr) x_{k,i} + \\lambda w_{ij}',
  '\\sqrt{\\frac{a+b}{c-d}} + \\int_0^{\\infty} e^{-x^2} \\, dx',
  'x^{-\\frac{1}{2}} \\quad \\overline{\\overline{A}} \\quad \\underbrace{a+b}_{\\text{和}}',
]
const DISPLAY = [
  '\\begin{cases} a & b \\\\ c & d \\end{cases}',
  '\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}',
  '\\mathrm{loss}(\\theta) = -\\frac{1}{N} \\sum_{k=1}^{N} \\Bigl[ y_k \\log \\sigma\\bigl(f_\\theta(x_k)\\bigr) + (1-y_k) \\log\\bigl(1-\\sigma\\bigl(f_\\theta(x_k)\\bigr)\\bigr) \\Bigr] + \\frac{\\lambda}{2} \\lVert \\theta \\rVert^2',
  '\\left\\{ \\begin{array}{l} x+y=1 \\\\ x-y=3 \\end{array} \\right.',
]
/** 零宽字符（.vlist-s 里的 U+200B 那些）不算字形，不参与相交判定；用 charCode 判，源码里不留转义 */
const ZERO_WIDTH = [0x200b, 0x200c, 0x200d, 0xfeff, 0x2063]

/** 页面里执行的测量函数：必须自包含（靠 toString 送进页面，不能引用外层闭包） */
const measureInPage = async (items, zeroWidth) => {
  const stale = document.getElementById('katex-probe-root')
  if (stale) stale.remove()
  const cs = getComputedStyle(document.documentElement)
  const maxW = parseFloat(cs.getPropertyValue('--message-list-max-width')) || 840
  const padH = parseFloat(cs.getPropertyValue('--message-list-padding-horizontal')) || 44
  const column = Math.round(Math.min(maxW - 2 * padH, window.innerWidth - 40))
  const fill = (el) => {
    for (const item of items) {
      const p = document.createElement('p')
      p.className = 'ds-markdown-paragraph'
      p.innerHTML = item.html
      el.appendChild(p)
    }
    return el
  }
  const host = fill(Object.assign(document.createElement('div'), { id: 'katex-probe-root', className: 'ds-markdown' }))
  host.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;width:' + column + 'px;background:' +
    getComputedStyle(document.body).backgroundColor
  document.body.appendChild(host)
  /* 参照宿主：同一份 DOM，但强制按 KaTeX 本意的原子盒排版（max-content + nowrap）。
     \frac 的分子分母、\sum 的上下限、cases 的行这些 span 包围盒**本来就会互相压到**
     （.vlist>span 是 height:0 的行），那是合法排版、不是叠字。真正的叠字 = 窄列里
     比这份参照**多出来**的相交。没有这层参照，检测器会把 1280 宽屏的正常公式也判成叠字。 */
  const hostRef = fill(Object.assign(document.createElement('div'), { id: 'katex-probe-ref', className: 'ds-markdown' }))
  hostRef.style.cssText = 'position:fixed;left:0;top:100000px;width:max-content;overflow:visible;opacity:0;pointer-events:none'
  document.body.appendChild(hostRef)
  /* 参照宿主必须把不变式写在**每个 .base 自己的行内样式**上：宿主上的行内样式只能靠继承，
     而 app 的 .ds-markdown .katex .base 规则是直接命中 .base 的，特异性压得过继承——
     写在祖先上参照会跟着一起折行，基线就等于现场，多出来的相交会被自己减没。 */
  Array.prototype.slice.call(hostRef.querySelectorAll('.katex, .base')).forEach((el) => {
    el.style.whiteSpace = 'nowrap'
    el.style.overflowWrap = 'normal'
    el.style.wordBreak = 'normal'
  })
  const control = document.createElement('div')
  control.id = 'katex-probe-control'
  control.style.cssText = 'position:relative;height:24px'
  control.innerHTML = '<span style="position:absolute;left:0;top:0">重叠</span><span style="position:absolute;left:1px;top:1px">重叠</span>'
  host.appendChild(control)
  // 先逼一次布局让 KaTeX 字体请求真的发起，再等字体，再稳一帧：
  // document.fonts.ready 只等「当前已发起」的加载，插完 DOM 立刻 await 会提前兑现 → 字体真值假红
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await document.fonts.ready
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))

  const visibleText = (el) => Array.prototype.slice
    .call(el.childNodes)
    .filter((node) => node.nodeType === 3)
    .map((node) => node.nodeValue)
    .join('')
    .split('')
    .filter((ch) => ch.trim() !== '' && zeroWidth.indexOf(ch.charCodeAt(0)) < 0)
    .join('')

  const pairsOf = (rootEl) => {
    const leaves = []
    const walk = (el) => {
      if (el.classList.contains('katex-mathml')) return
      const own = visibleText(el)
      const rect = el.getBoundingClientRect()
      if (own && rect.width > 0.5 && rect.height > 0.5) {
        leaves.push({ el, rect, cls: String(el.className), text: own.slice(0, 10) })
        return
      }
      Array.prototype.slice.call(el.children).forEach(walk)
    }
    Array.prototype.slice.call(rootEl.children).forEach(walk)
    const pairs = []
    for (let a = 0; a < leaves.length; a += 1) {
      for (let b = a + 1; b < leaves.length; b += 1) {
        const A = leaves[a]
        const B = leaves[b]
        if (A.el.contains(B.el) || B.el.contains(A.el)) continue
        const w = Math.min(A.rect.right, B.rect.right) - Math.max(A.rect.left, B.rect.left)
        const h = Math.min(A.rect.bottom, B.rect.bottom) - Math.max(A.rect.top, B.rect.top)
        const area = w > 0 && h > 0 ? w * h : 0
        const small = Math.min(A.rect.width * A.rect.height, B.rect.width * B.rect.height)
        if (area > 6 && small > 0 && area / small > 0.35) {
          pairs.push({ a: A.cls + ':' + A.text, b: B.cls + ':' + B.text, area: Math.round(area), ratio: Math.round((area / small) * 100) / 100 })
        }
      }
    }
    const rows = new Set(leaves.map((leaf) => Math.round(leaf.rect.bottom / 3)))
    return { leaves: leaves.length, pairCount: pairs.length, pairs: pairs, rows: rows.size }
  }

  const roots = Array.prototype.slice.call(host.querySelectorAll('.katex'))
  const refRoots = Array.prototype.slice.call(hostRef.querySelectorAll('.katex'))
  // 参照基线：每个 .katex 在「KaTeX 本意排版」（max-content + nowrap）下的外形。
  // 真窄屏排版只要**变矮不了、反而变高变窄**，就说明公式被从中间折行了。
  const refBox = refRoots.map((root) => {
    const rect = root.getBoundingClientRect()
    return { width: Math.round(rect.width), height: Math.round(rect.height) }
  })
  const keyOf = (pair) => pair.a + '||' + pair.b
  const perItem = items.map((item, index) => {
    const root = roots[index]
    const base = root ? root.querySelector('.base') : null
    const read = root ? pairsOf(root) : { leaves: 0, pairCount: 0, pairs: [], rows: 0 }
    const refRead = refRoots[index] ? pairsOf(refRoots[index]) : { leaves: 0, pairCount: 0, pairs: [], rows: 0 }
    // 面积比对而不是按键相减：同一对盒子在参照里也可能贴得很近，
    // 只有**现场面积明显更大**才是折行造成的新压字，否则会把真叠字自己减没。
    const legalArea = new Map(refRead.pairs.map((pair) => [keyOf(pair), pair.area]))
    const extra = read.pairs.filter((pair) => pair.area > (legalArea.get(keyOf(pair)) || 0) + 6)
    const box = root ? root.getBoundingClientRect() : null
    const ref = refBox[index] || { width: 0, height: 0 }
    const wrapped = !!box && box.height > ref.height + 2 && box.width < ref.width
    const style = base ? getComputedStyle(base) : null
    const shell = root ? root.closest('.katex-display') : null
    return {
      id: item.id,
      kind: item.kind,
      tex: item.tex.slice(0, 70),
      katex: !!root,
      leaves: read.leaves,
      legalPairs: refRead.pairCount,
      rawPairs: read.pairCount,
      overlapPairs: extra.length,
      worstPairs: extra.slice(0, 4),
      wrapped,
      refWidth: ref.width,
      refHeight: ref.height,
      boxHeight: box ? Math.round(box.height) : 0,
      baselineRows: read.rows,
      baseWhiteSpace: style ? style.whiteSpace : null,
      baseOverflowWrap: style ? style.overflowWrap : null,
      boxWidth: root ? Math.round(root.getBoundingClientRect().width) : 0,
      column,
      displayScrollX: shell ? shell.scrollWidth - shell.clientWidth : 0,
    }
  })
  const kaFonts = Array.from(document.fonts).filter((f) => String(f.family).indexOf('KaTeX') === 0)
  return {
    perItem,
    control: pairsOf(control),
    fonts: {
      checkMain: document.fonts.check('1em KaTeX_Main', String.fromCharCode(0x2211) + 'x2'),
      checkSize4: document.fonts.check('1em KaTeX_Size4', '('),
      total: kaFonts.length,
      loaded: kaFonts.filter((f) => f.status === 'loaded').length,
    },
    doc: {
      innerWidth: window.innerWidth,
      docScrollWidth: document.scrollingElement ? document.scrollingElement.scrollWidth : 0,
      bodyScrollWidth: document.body.scrollWidth,
    },
  }
}

const buildItems = async () => {
  const katexModule = await import(pathToFileURL(path.join(ROOT, 'official-chat-demo', 'node_modules', 'katex', 'dist', 'katex.mjs')).href)
  const katex = katexModule.default
  const one = (kind, tex, index) => {
    const prefix = kind === 'display' ? '<span class="katex-display"><span class="katex">' : '<span class="katex">'
    const suffix = kind === 'display' ? '</span></span>' : '</span>'
    const rendered = katex.renderToString(tex, { throwOnError: true, strict: false, displayMode: kind === 'display' })
    const inner = rendered.slice(prefix.length, -suffix.length)
    const html = kind === 'display'
      ? '<span class="katex-display ds-markdown-math"><span class="katex">' + inner + '</span></span>'
      : '前置文字与后继文字之间<span class="katex">' + inner + '</span>的行内公式与后续说明文字。'
    return { id: kind + '-' + (index + 1), kind, tex, html, renderedLength: rendered.length }
  }
  return INLINE.map((tex, i) => one('inline', tex, i)).concat(DISPLAY.map((tex, i) => one('display', tex, i)))
}

const themeScript = (theme) =>
  '(async () => { const dark = ' + JSON.stringify(theme) + ' === "dark";' +
  'document.body.classList.toggle("dark", dark); document.body.classList.toggle("light", !dark);' +
  'if (dark) { document.body.setAttribute("data-ds-dark-theme", "dark") } else { document.body.removeAttribute("data-ds-dark-theme") }' +
  'document.documentElement.style.colorScheme = dark ? "dark" : "light"; await document.fonts.ready })()'

/** 只有直接 node 跑这个文件才执行；被 import 时不动作（方便单独做语法检查） */
const isDirectRun = !process.argv[1] || import.meta.url === pathToFileURL(process.argv[1]).href
const main = async () => {
  mkdirSync(OUT, { recursive: true })
  // 一次性 profile 用带时间戳的新目录，脚本**不删任何东西**（用户口径：什么都不许删）
  const profile = path.join(OUT, 'katex-overlap-profile-' + Date.now())
  const items = await buildItems()
  const report = { ok: false, startedAt: new Date().toISOString(), target: TARGET, edge: EDGE, fixtures: items.length, runs: [], failures: [] }
  const browser = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank'],
    { stdio: 'ignore' })
  const bail = async (error) => {
    report.error = String(error)
    writeFileSync(path.join(OUT, 'katex-overlap-report.json'), JSON.stringify(report, null, 2), 'utf8')
    console.log(JSON.stringify({ ok: false, error: String(error), failures: report.failures }, null, 2))
    browser.kill()
    process.exit(1)
  }
  try {
    let target = null
    for (let i = 0; i < 60 && !target; i += 1) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json()
        target = list.find((entry) => entry.type === 'page')
      } catch { /* 等调试端口 */ }
      if (!target) await sleep(500)
    }
    if (!target) throw new Error('CDP 端口未就绪（Edge 起不来：检查 --headless=new 与 profile 可写）')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    const pending = new Map()
    const events = []
    let nextId = 0
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) } else if (message.method) { events.push(message) }
    })
    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
    const send = (method, params) => new Promise((resolve) => { const id = (nextId += 1); pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params: params || {} })) })
    const evaluate = async (expression) => {
      const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (message.result && message.result.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(message.result.exceptionDetails).slice(0, 300))
      return message.result && message.result.result ? message.result.result.value : null
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.navigate', { url: TARGET })
    await sleep(6000)
    for (const viewport of VIEWPORTS) {
      const width = viewport[0]
      const height = viewport[1]
      for (const theme of ['light', 'dark']) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 768 })
        await send('Emulation.setTouchEmulationEnabled', { enabled: width < 768, maxTouchPoints: 5 })
        await evaluate(themeScript(theme))
        const measured = await evaluate('(' + measureInPage.toString() + ')(' + JSON.stringify(items) + ',' + JSON.stringify(ZERO_WIDTH) + ')')
        const failedRequests = events.filter((event) => event.method === 'Network.loadingFailed')
          .map((event) => event.params.type + ': ' + event.params.errorText)
        const run = Object.assign({ viewport: width + 'x' + height, theme }, measured, { failedRequests })
        const record = (name, pass, detail) => {
          if (pass === true || pass === 'skip') return
          report.failures.push(run.viewport + '/' + run.theme + ' ' + name + (detail ? ' :: ' + detail : ''))
        }
        record('探针自检：构造的重叠必须被测出', measured.control.pairCount >= 1, JSON.stringify(measured.control))
        record('字体真值 fonts.check(KaTeX_Main)', measured.fonts.checkMain, JSON.stringify(measured.fonts))
        record('无失败/404 请求', failedRequests.length === 0, failedRequests.slice(0, 3).join(' ; '))
        const broken = measured.perItem.filter((item) => !item.katex)
        record('每条样例都渲染成 KaTeX', broken.length === 0, broken.map((item) => item.id).join(','))
        const overlapped = measured.perItem.filter((item) => item.overlapPairs > 0)
        record('公式内部 0 相交（无叠字）', overlapped.length === 0,
          overlapped.map((item) => item.id + ':' + item.overlapPairs + '对/基线' + item.baselineRows + '行/ws=' + item.baseWhiteSpace).join(' ; '))
        const notNowrap = measured.perItem.filter((item) => item.baseWhiteSpace && item.baseWhiteSpace !== 'nowrap')
        record('.base 的 white-space 仍是 nowrap', notNowrap.length === 0, notNowrap.map((item) => item.id + '=' + item.baseWhiteSpace).join(','))
        const folded = measured.perItem.filter((item) => item.wrapped)
        record('公式没有被折行（与 KaTeX 本意排版同形：高不大于参照）', folded.length === 0,
          folded.map((item) => item.id + ':' + item.boxWidth + 'x' + item.boxHeight + ' vs 参照' + item.refWidth + 'x' + item.refHeight).join(' ; '))
        const wide = measured.perItem.filter((item) => item.kind === 'display' && item.boxWidth > item.column)
        record('超宽行间公式有块内横滚出口（§7.2）', wide.length === 0 || wide.every((item) => item.displayScrollX > 0),
          wide.map((item) => item.id + ':scrollX=' + item.displayScrollX).join(' ; ') || '本组无超宽行间公式')
        record('文档整体不能左右滑（§7.2）', measured.doc.docScrollWidth <= measured.doc.innerWidth, JSON.stringify(measured.doc))
        if (SHOT && report.runs.length === 0) {
          const shot = await send('Page.captureScreenshot', { format: 'png' })
          if (shot.result && shot.result.data) { writeFileSync(path.join(OUT, SHOT), Buffer.from(shot.result.data, 'base64')); run.screenshot = SHOT }
        }
        report.runs.push(run)
      }
    }
    ws.close()
    report.ok = report.failures.length === 0
    report.finishedAt = new Date().toISOString()
    writeFileSync(path.join(OUT, 'katex-overlap-report.json'), JSON.stringify(report, null, 2), 'utf8')
    const brief = report.runs.map((run) => ({
      run: run.viewport + '/' + run.theme,
      overlapPairs: run.perItem.reduce((sum, item) => sum + item.overlapPairs, 0),
      multiBaseline: run.perItem.filter((item) => item.baselineRows > 1).map((item) => item.id),
      controlPairs: run.control.pairCount,
      fonts: run.fonts,
      failedRequests: run.failedRequests.length,
      docScroll: run.doc.docScrollWidth + '/' + run.doc.innerWidth,
      screenshot: run.screenshot || null,
    }))
    console.log((report.ok ? 'RESULT ok' : 'RESULT fail') + ' | ' + JSON.stringify(brief, null, 2))
    console.log(JSON.stringify({ failures: report.failures }, null, 2))
    browser.kill()
    process.exit(report.ok ? 0 : 1)
  } catch (error) {
    await bail(error)
  }
}

if (isDirectRun) {
  await main()
}
