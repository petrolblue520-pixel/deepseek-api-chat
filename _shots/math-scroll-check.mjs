/**
 * 公式「横向溢出出口」的浏览器验收（一次性校验脚本，不属于交付物；套路照
 * _shots/katex-overlap-check.mjs + _shots/freeze-window-check.mjs + _shots/pointer-mode-check.mjs：
 * 真 Edge + CDP + 真产物（单文件 file://）+ 本地 mock SSE 服务商）。
 *
 * 用户口径：「发现它已经溢出屏幕外了，就在这一行 LaTeX 的下面给它加一条滑动条」。这里逐条量：
 *  1. 判定正确性：§26 那 13 组夹具逐个复算「自然宽 vs 可用宽」，与页面上 data-ds-math-overflow
 *     的实际显示态**逐条对齐**；不溢出 → 滑条节点数必须 0，溢出 → 必须恰好 1（不许多也不许少）；
 *  2. 滑条真能用：scrollLeft 前后读数、.katex 的 rect.left 跟着动、拖到最右**最后一个字形进视口**、
 *     鼠标拖滑条、方向键、focus 焦点环；
 *  3. 不抢手势：触屏在公式上横向拖内容 → 公式滚、抽屉 data-open / translateX 一律不变；
 *  4. 不破 §7.2：documentElement.scrollWidth === innerWidth（消息列表整体不许左右滑）；
 *  5. 不产生布局位移：把不溢出那条回答的外壳拆平（还原成改动前的 DOM）比高度，差必须 < 0.5px；
 *  6. 选中/复制：公式文字仍能被 range.selectNodeContents 选出来；
 *  7. 深浅色都看得清：滑条把手 / 槽 / 页面背景三个 computed color 两两不同；
 *  8. 打印：滑条与遮罩不印，溢出公式整条换成 LaTeX 原文（不出现半截渲染公式）；
 *  9. 四个组合（390x844 / 1280x800 × 浅 / 深）控制台报错一律 0。
 *
 * 一个组合一个 Edge 进程（§31.4 踩过：Edge 的 touch / 媒体模拟退不回去）。
 * 触屏两个组合额外跑「不抢手势」，鼠标四个组合额外跑「鼠标拖滑条」。
 *
 * 用法（PowerShell，路径一律正斜杠）：
 *   cd E:/work111/_________computer/code/deepseek手机版api版
 *   node _shots/math-scroll-check.mjs                    # 六个组合全跑
 *   node _shots/math-scroll-check.mjs --only=390-light   # 只跑一个（调试用）
 * 产物：_shots/math-scroll-report.json；有 FAIL 退出码 1。
 * CDP 端口从 9321 起按组合递增（避开 9223/9224/9231/9242/9245/9251/9261/9262/9271/9281/9282/
 * 9283/9291/9301-9305）；一次性 profile 用带时间戳的新目录，不删任何东西。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const OUT = path.join(ROOT, '_shots')
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const MOCK_PORT = 9942
const CDP_BASE = 9321
const STAMP = Date.now()
/** 判定阈值与实现同源（src/components/markdown/mathScroll.ts）：探针里独立复算一遍，不信任组件结论 */
const THRESHOLD = 2
const MARK_FIXTURES = 'MATHFIX-A'
const MARK_SIMPLE = 'MATHFIX-B'
const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const prefix = '--' + name + '='
  const hit = argv.find((item) => item.indexOf(prefix) === 0)
  return hit ? hit.slice(prefix.length) : fallback
}
const ONLY = argOf('only', '')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** §26 那 13 组夹具，一字不改地复用（行内 9 + 行间 4） */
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
/**
 * §26 的 13 组在 390 列宽下只有一条真溢出、1280 下一条都没有 —— 「行内出口」这条**新**路子
 * 就永远量不到正例。所以另加两条必然超宽的（行内 / 行间各一条，18~21 项展开，自然宽 1200px 往上）：
 * 两种视口都保证有得测。它们不算进「§26 那 13 组」，在表里单列成「加测」。
 */
const EXTRA_INLINE = '\\underbrace{a_1 x^1 + a_2 x^2 + a_3 x^3 + a_4 x^4 + a_5 x^5 + a_6 x^6 + a_7 x^7 + a_8 x^8 + \\cdots + a_{18} x^{18}}_{\\text{十八项展开}} + \\sum_{n=1}^{18} \\frac{\\partial^2 f}{\\partial x_n^2}'
const EXTRA_DISPLAY = 'y = a_0 + a_1 x + a_2 x^2 + a_3 x^3 + a_4 x^4 + a_5 x^5 + a_6 x^6 + a_7 x^7 + a_8 x^8 + a_9 x^9 + a_{10} x^{10} + \\cdots + a_{20} x^{20} = \\sum_{k=0}^{20} a_k x^k'

/** 只放必然不溢出的公式，用来量「加滑条逻辑前后 .ds-markdown 的高度差」 */
const SIMPLE_INLINE = ['\\frac{1}{2}', 'e^{i\\pi}+1=0', 'a_{i,j}^{(k)}']
const REPLY_EXTRA = '\n\n加测行内开始 \\(' + EXTRA_INLINE + '\\) 加测行内尾'
  + '\n\n$$\n' + EXTRA_DISPLAY + '\n$$'

const REPLY_FIXTURES = MARK_FIXTURES + '\n\n'
  + INLINE.map((item, index) => '行内' + (index + 1) + '开始 \\(' + item + '\\) 行内' + (index + 1) + '尾').join('\n\n')
  + '\n\n'
  + DISPLAY.map((item) => '$$\n' + item + '\n$$').join('\n\n')
  + REPLY_EXTRA
const REPLY_SIMPLE = MARK_SIMPLE
  + '\n\n正文 ' + SIMPLE_INLINE.map((item, index) => '\\(' + item + '\\)').join(' 与 ') + ' 结尾正文。'
  + '\n\n$$\n\\frac{1}{2}\n$$\n\n最后一行正文。'

const checks = []
const record = (name, pass, detail) => {
  const ok = pass === true
  checks.push({ name, ok: ok ? true : pass === 'skip' ? 'skip' : false, detail })
  console.log((ok ? '  ok  ' : pass === 'skip' ? ' SKIP ' : '  FAIL') + '  ' + name
    + (detail === undefined ? '' : '（' + JSON.stringify(detail) + '）'))
}

/* ---------------- 本地 mock 服务商：按提问内容回不同的公式正文 ---------------- */
let mockRequests = 0
const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    mockRequests += 1
    const text = body.indexOf('SIMPLE') >= 0 ? REPLY_SIMPLE : REPLY_FIXTURES
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const events = []
    events.push(JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant' } }] }))
    events.push(JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: text } }] }))
    events.push(JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
    events.push(JSON.stringify({ id: 'c1', choices: [], usage: { prompt_tokens: 40, completion_tokens: 400 } }))
    res.write(events.map((item) => 'data: ' + item + '\n\n').join('') + 'data: [DONE]\n\n')
    res.end()
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const seedSource = (theme) => [
  'try {',
  '  localStorage.clear()',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:providers') + ', JSON.stringify([',
  '    { id: ' + JSON.stringify('mockp') + ', name: ' + JSON.stringify('本地 mock') + ', protocol: ' + JSON.stringify('openai') + ',',
  '      baseUrl: ' + JSON.stringify('http://127.0.0.1:' + MOCK_PORT + '/v1') + ', apiKey: ' + JSON.stringify('sk-mock') + ',',
  '      models: ' + JSON.stringify(['m1']) + ', model: ' + JSON.stringify('m1') + ',',
  '      search: false, vision: false, visionDelegate: false, thinking: false, params: {} }',
  '  ]))',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:active-provider') + ', ' + JSON.stringify('mockp') + ')',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:providers-schema') + ', ' + JSON.stringify('5') + ')',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:locale') + ', ' + JSON.stringify('zh-CN') + ')',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:theme-preference') + ', ' + JSON.stringify(theme) + ')',
  '} catch (error) {}',
].join('\n')

/* ---------------- 页面内探针（只用 DOM / 几何 / computed style / scrollLeft 读数） ---------------- */
const HELPERS = [
  'window.__m = {}',
  'window.__m.r2 = (v) => Math.round(v * 100) / 100',
  // 按正文里的标记找那条回答的 .ds-markdown
  'window.__m.root = (marker) => Array.prototype.slice.call(document.querySelectorAll(".ds-markdown")).filter((node) => String(node.textContent || "").indexOf(marker) >= 0)[0] || null',
  // 外壳（行内 + 行间）按文档顺序
  'window.__m.hosts = (marker) => { const root = window.__m.root(marker); return root ? Array.prototype.slice.call(root.querySelectorAll(".ds-math-inline, .ds-math-figure")) : [] }',
  // 最近的可含块容器（公式可能在 p / li / td 里）
  'window.__m.block = (el) => { let node = el.parentElement; while (node && getComputedStyle(node).display === "inline") node = node.parentElement; return node }',
  'window.__m.pad = (cs) => (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)',
  // 单个外壳的完整读数
  'window.__m.info = (host, index) => {',
  '  const vp = host.querySelector(":scope > .ds-math-viewport")',
  '  const katex = vp ? vp.querySelector(":scope > .katex") : null',
  '  if (!vp || !katex) return { index: index, missing: true }',
  '  const cs = getComputedStyle(vp)',
  '  const padX = window.__m.pad(cs)',
  '  const shown = host.getAttribute("data-ds-math-overflow") === "1"',
  '  const container = window.__m.block(host)',
  '  const available = container ? container.clientWidth - window.__m.pad(getComputedStyle(container)) : 0',
  '  const isDisplay = host.className.indexOf("figure") >= 0',
  '  const katexBox = katex.getBoundingClientRect()',
  '  const vpBox = vp.getBoundingClientRect()',
  '  const base = katex.querySelector(".base")',
  '  const scanRoot = katex.querySelector(".katex-html") || katex',
  '  const leafs = Array.prototype.slice.call(scanRoot.querySelectorAll("*")).filter((node) => node.children.length === 0 && String(node.textContent || "").trim().length > 0)',
  '  let last = null',
  '  leafs.forEach((node) => { const box = node.getBoundingClientRect(); if (!last || box.right > last.right) last = { right: box.right, left: box.left, top: box.top, bottom: box.bottom, width: box.width } })',
  '  return {',
  '    index: index,',
  '    kind: host.className.indexOf("figure") >= 0 ? "display" : "inline",',
  '    shown: shown,',
  '    tracks: host.querySelectorAll(".ds-math-track").length,',
  '    fades: host.querySelectorAll(".ds-math-fade").length,',
  '    more: host.getAttribute("data-ds-math-more"),',
  '    natural: window.__m.r2(isDisplay || shown ? vp.scrollWidth - padX : katexBox.width),',
  '    available: window.__m.r2(isDisplay || shown ? vp.clientWidth - padX : available),',
  '    overflowPx: window.__m.r2((isDisplay || shown ? vp.scrollWidth - padX : katexBox.width) - (isDisplay || shown ? vp.clientWidth - padX : available)),',
  '    scrollWidth: vp.scrollWidth,',
  '    clientWidth: vp.clientWidth,',
  '    maxScroll: Math.round((vp.scrollWidth - vp.clientWidth) * 100) / 100,',
  '    scrollLeft: window.__m.r2(vp.scrollLeft),',
  '    tabIndex: vp.getAttribute("tabindex"),',
  '    role: vp.getAttribute("role"),',
  '    aria: vp.getAttribute("aria-label"),',
  '    overflowX: cs.overflowX,',
  '    whiteSpace: cs.whiteSpace,',
  '    baseWhiteSpace: base ? getComputedStyle(base).whiteSpace : null,',
  '    katexWhiteSpace: getComputedStyle(katex).whiteSpace,',
  '    baseWidth: base ? getComputedStyle(base).width : null,',
  '    katexLeft: window.__m.r2(katexBox.left),',
  '    // 竖向被裁检查：滚动容器 overflow-y 是被强制算成 hidden 的，公式零件不许被上下切',
  '    clippedTop: window.__m.r2(vpBox.top - katexBox.top),',
  '    clippedBottom: window.__m.r2(katexBox.bottom - vpBox.bottom),',
  '    lastRight: last ? window.__m.r2(last.right) : null,',
  '    lastWidth: last ? window.__m.r2(last.width) : null,',
  '    vpRight: window.__m.r2(vpBox.right),',
  '    lastVisible: last ? last.right <= vpBox.right + 1 && last.width > 0.5 : null,',
  '    katexWidth: window.__m.r2(katexBox.width),',
  '    baseWidth: base ? window.__m.r2(base.getBoundingClientRect().width) : null,',
  '    leafOver: last ? window.__m.r2(last.right - vpBox.left) : null,',
  '    sourceText: String((host.querySelector(":scope > .ds-math-source") || {}).textContent || ""),',
  '    fadeOpacity: (host.querySelector(":scope > .ds-math-fade") ? window.__m.r2(parseFloat(getComputedStyle(host.querySelector(":scope > .ds-math-fade")).opacity)) : null),',
  '  }',
  '}',
  'window.__m.all = (marker) => window.__m.hosts(marker).map((host, index) => window.__m.info(host, index))',
  'window.__m.setScroll = (marker, index, value) => { const host = window.__m.hosts(marker)[index]; if (!host) return null; const vp = host.querySelector(".ds-math-viewport"); vp.scrollLeft = value; vp.dispatchEvent(new Event("scroll")); return window.__m.r2(vp.scrollLeft) }',
  'window.__m.rect = (marker, index, which) => { const host = window.__m.hosts(marker)[index]; if (!host) return null; const el = which === "thumb" ? host.querySelector(".ds-math-thumb") : which === "track" ? host.querySelector(".ds-math-track") : which === "vp" ? host.querySelector(":scope > .ds-math-viewport") : host; const box = el.getBoundingClientRect(); return { left: window.__m.r2(box.left), top: window.__m.r2(box.top), right: window.__m.r2(box.right), bottom: window.__m.r2(box.bottom), width: window.__m.r2(box.width), height: window.__m.r2(box.height) } }',
  // 独立复算：不带外壳的裸 DOM（§26 探针同款宿主），给出「自然宽 / 可用宽」的第二个真值
  'window.__m.reference = (marker) => {',
  '  const root = window.__m.root(marker);',
  '  if (!root) return null',
  '  const old = document.getElementById("math-scroll-reference")',
  '  if (old) old.remove()',
  '  const width = window.__m.r2(root.getBoundingClientRect().width)',
  '  const host = document.createElement("div")',
  '  host.id = "math-scroll-reference"',
  '  host.className = "ds-markdown"',
  '  host.style.cssText = "position:fixed;left:-9999px;top:0;width:" + width + "px"',
  '  document.body.appendChild(host)',
  '  const items = window.__m.fixtures || []',
  '  const out = items.map((item) => {',
  '    let natural = 0',
  '    let available = 0',
  '    if (item.type === "inline") {',
  '      const p = document.createElement("p")',
  '      p.className = "ds-markdown-paragraph"',
  '      p.innerHTML = "<span>甲 </span>" + item.html + "<span> 乙</span>"',
  '      host.appendChild(p)',
  '      const box = p.querySelector(".katex").getBoundingClientRect()',
  '      natural = box.width',
  '      available = p.clientWidth',
  '    } else {',
  '      const box = document.createElement("span")',
  '      box.className = "katex-display ds-markdown-math"',
  '      box.innerHTML = item.html',
  '      host.appendChild(box)',
  '      available = box.clientWidth - window.__m.pad(getComputedStyle(box))',
  '      // 行间的 .katex 是 block：rect 宽 = 容器宽，量不出自然宽。照 §26 探针的做法另开一份',
  '      // max-content 副本，用可见层 .katex-html 的字形跨度当自然宽（跟滚动容器的取整无关）',
  '      const probe = document.createElement("span")',
  '      probe.className = "katex-display ds-markdown-math"',
  '      probe.style.cssText = "position:fixed;left:-99999px;top:0;width:max-content;max-width:none;overflow:visible"',
  '      probe.innerHTML = item.html',
  '      document.body.appendChild(probe)',
  '      const layer = probe.querySelector(".katex-html") || probe',
  '      let min = Infinity',
  '      let max = -Infinity',
  '      Array.prototype.slice.call(layer.querySelectorAll("*")).filter((node) => node.children.length === 0 && String(node.textContent || "").trim().length > 0).forEach((node) => { const b = node.getBoundingClientRect(); if (b.left < min) min = b.left; if (b.right > max) max = b.right })',
  '      natural = max - min',
  '      probe.remove()',
  '    }',
  '    return { type: item.type, natural: window.__m.r2(natural), available: window.__m.r2(available), overflowPx: window.__m.r2(natural - available), expected: natural > available + ' + String(THRESHOLD) + ' }',
  '  })',
  '  host.remove()',
  '  return { width: width, items: out }',
  '}',
  // 拆平外壳 = 还原成「加滑条逻辑之前」的 DOM，比 .ds-markdown 的高度
  'window.__m.flattenDiff = (marker) => {',
  '  const root = window.__m.root(marker);',
  '  if (!root) return null',
  '  const width = root.getBoundingClientRect().width',
  '  const live = root.getBoundingClientRect().height',
  '  const clone = root.cloneNode(true)',
  '  clone.style.cssText = "position:fixed;left:-9999px;top:0;margin:0;width:" + width + "px"',
  '  root.parentElement.appendChild(clone)',
  '  clone.querySelectorAll(".ds-math-inline").forEach((host) => {',
  '    const vp = host.querySelector(":scope > .ds-math-viewport")',
  '    host.replaceWith(vp.firstElementChild)',
  '  })',
  '  clone.querySelectorAll(".ds-math-figure").forEach((host) => {',
  '    host.replaceWith(host.querySelector(":scope > .ds-math-viewport"))',
  '  })',
  '  const flat = clone.getBoundingClientRect().height',
  '  const tracks = clone.querySelectorAll(".ds-math-track").length',
  '  clone.remove()',
  '  return { live: window.__m.r2(live), flat: window.__m.r2(flat), diff: window.__m.r2(live - flat), flatTracks: tracks }',
  '}',
  // 选中 / 复制：公式文字仍要能被选出来
  'window.__m.selectFormula = (marker, index) => {',
  '  const host = window.__m.hosts(marker)[index];',
  '  if (!host) return null',
  '  const katex = host.querySelector(".katex")',
  '  const range = document.createRange()',
  '  range.selectNodeContents(katex)',
  '  const selection = window.getSelection()',
  '  selection.removeAllRanges()',
  '  selection.addRange(range)',
  '  const text = String(selection.toString() || "")',
  '  selection.removeAllRanges()',
  '  return text.replace(/\\s+/g, "").slice(0, 24)',
  '}',
  // 深浅色都看得清：三个颜色两两不同即可
  'window.__m.colors = (marker) => {',
  '  const host = window.__m.hosts(marker).filter((item) => item.getAttribute("data-ds-math-overflow") === "1")[0];',
  '  if (!host) return null',
  '  const track = host.querySelector(".ds-math-track")',
  '  const thumb = host.querySelector(".ds-math-thumb")',
  '  return {',
  '    body: getComputedStyle(document.body).backgroundColor,',
  '    groove: getComputedStyle(track, "::before").backgroundColor,',
  '    thumb: getComputedStyle(thumb).backgroundColor,',
  '    trackHeight: window.__m.r2(track.getBoundingClientRect().height),',
  '    thumbHeight: window.__m.r2(thumb.getBoundingClientRect().height),',
  '    thumbWidth: window.__m.r2(thumb.getBoundingClientRect().width),',
  '    dark: document.body.hasAttribute("data-ds-dark-theme"),',
  '  }',
  '}',
  // 抽屉（照抄 gesture-check 的类名找法：drawer-xxxx，排除 mask）
  'window.__m.drawer = () => {',
  '  const nodes = Array.prototype.slice.call(document.querySelectorAll("div"))',
  '  const drawer = nodes.filter((node) => { const cls = String(node.className || ""); return cls.split(" ")[0].indexOf("drawer-") === 0 && cls.toLowerCase().indexOf("mask") === -1 })[0]',
  '  if (!drawer) return null',
  '  const text = getComputedStyle(drawer).transform',
  '  const values = text === "none" ? [] : text.slice(text.indexOf("(") + 1, -1).split(",").map(Number)',
  '  const x = values.length ? (values.length === 16 ? values[12] : values[4]) : 0',
  '  return { open: drawer.getAttribute("data-open"), x: window.__m.r2(x) }',
  '}',
  'window.__m.collect = (marker) => { window.__m.fixtures = window.__m.hosts(marker).map((host) => ({ type: host.className.indexOf("figure") >= 0 ? "display" : "inline", html: host.querySelector(".katex").outerHTML })); return window.__m.fixtures.length }',
  'window.__m.tail = (marker, index) => {',
  '  const host = window.__m.hosts(marker)[index]',
  '  const vp = host.querySelector(":scope > .ds-math-viewport")',
  '  const katex = vp.querySelector(":scope > .katex")',
  '  const scanRoot = katex.querySelector(".katex-html") || katex',
  '  const leafs = Array.prototype.slice.call(scanRoot.querySelectorAll("*")).filter((node) => node.children.length === 0 && String(node.textContent || "").trim().length > 0)',
  '  let last = null',
  '  leafs.forEach((node) => { const box = node.getBoundingClientRect(); if (!last || box.right > last.box) last = { node: node, box: box.right } })',
  '  const lastNode = last.node',
  '  const chain = []',
  '  let node = lastNode',
  '  while (node && node !== vp) { const cs = getComputedStyle(node); const box = node.getBoundingClientRect(); chain.push({ 类: String(node.className).slice(0, 22), 定位: cs.position, left: window.__m.r2(box.left), 宽: window.__m.r2(box.width), 变换: cs.transform === "none" ? null : cs.transform.slice(0, 20) }); node = node.parentElement }',
  '  const range = document.createRange()',
  '  range.selectNodeContents(lastNode)',
  '  const rangeBox = range.getBoundingClientRect()',
  '  const vpBox = vp.getBoundingClientRect()',
  '  const hit = document.elementsFromPoint(Math.round(vpBox.right - 3), Math.round((vpBox.top + vpBox.bottom) / 2)).slice(0, 4).map((el) => String(el.className || el.tagName).slice(0, 24) + "|" + String(el.textContent || "").slice(0, 8))',
  '  return { scrollLeft: window.__m.r2(vp.scrollLeft), 最后字形: String(lastNode.textContent).slice(0, 4), 元素矩形右: window.__m.r2(lastNode.getBoundingClientRect().right), Range矩形右: window.__m.r2(rangeBox.right), vp右: window.__m.r2(vpBox.right), 右缘命中: hit, 祖先链: chain }',
  '}',
  'window.__m.leaves = (marker, index) => {',
  '  const host = window.__m.hosts(marker)[index]',
  '  if (!host) return null',
  '  const vp = host.querySelector(":scope > .ds-math-viewport")',
  '  const katex = vp.querySelector(":scope > .katex")',
  '  const rows = Array.prototype.slice.call((katex.querySelector(".katex-html") || katex).querySelectorAll("*")).filter((node) => node.children.length === 0 && String(node.textContent || "").trim().length > 0).map((node) => {',
  '    const box = node.getBoundingClientRect()',
  '    const cs = getComputedStyle(node)',
  '    return { 文本: String(node.textContent).slice(0, 4), 类: String(node.className).slice(0, 26), left: window.__m.r2(box.left), right: window.__m.r2(box.right), 定位: cs.position, 变换: cs.transform === "none" ? null : cs.transform.slice(0, 22) }',
  '  })',
  '  rows.sort((a, b) => b.right - a.right)',
  '  return { scrollLeft: window.__m.r2(vp.scrollLeft), katexLeft: window.__m.r2(katex.getBoundingClientRect().left), 最右五个: rows.slice(0, 5) }',
  '}',
  'window.__m.widthExperiment = (marker, index) => {',
  '  const host = window.__m.hosts(marker)[index]',
  '  if (!host) return null',
  '  const vp = host.querySelector(":scope > .ds-math-viewport")',
  '  const katex = vp.querySelector(":scope > .katex")',
  '  const cs = getComputedStyle(vp)',
  '  const padLeft = parseFloat(cs.paddingLeft) || 0',
  '  const rightOf = () => { let max = 0; Array.prototype.slice.call((katex.querySelector(".katex-html") || katex).querySelectorAll("*")).filter((node) => node.children.length === 0 && String(node.textContent || "").trim().length > 0).forEach((node) => { const box = node.getBoundingClientRect(); if (box.right > max) max = box.right }); return max }',
  '  const read = () => {',
  '    const vpBox = vp.getBoundingClientRect()',
  '    vp.scrollLeft = 999999',
  '    const reach = window.__m.r2(vp.scrollLeft)',
  '    const gap = window.__m.r2(rightOf() - vpBox.right)',
  '    vp.scrollLeft = 0',
  '    return { scrollWidth: vp.scrollWidth, clientWidth: vp.clientWidth, maxScroll: window.__m.r2(vp.scrollWidth - vp.clientWidth), 实际滚到位: reach, 滚到底字形超出右缘: gap, katex宽: window.__m.r2(katex.getBoundingClientRect().width) }',
  '  }',
  '  const before = read()',
  '  katex.style.width = "max-content"',
  '  const after = read()',
  '  katex.style.width = ""',
  '  return { 现状: before, 加上katex宽max_content: after }',
  '}',
  'window.__m.focus = (marker, index) => { const host = window.__m.hosts(marker)[index]; if (!host) return false; const vp = host.querySelector(":scope > .ds-math-viewport"); vp.focus(); return document.activeElement === vp }',
  'window.__m.active = () => { const el = document.activeElement; return el ? { tag: el.tagName, cls: String(el.className || "").slice(0, 40), outlineWidth: getComputedStyle(el).outlineWidth, outlineStyle: getComputedStyle(el).outlineStyle, focusVisible: el.matches(":focus-visible") } : null }',
  'window.__m.doc = () => ({ docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, innerWidth: window.innerWidth })',
  // 打印：只读 computed display / 可见性，不看截图
  'window.__m.printState = (marker) => {',
  '  const hosts = window.__m.hosts(marker);',
  '  const host = hosts.filter((item) => item.getAttribute("data-ds-math-overflow") === "1")[0] || hosts[0];',
  '  if (!host) return null',
  '  const vp = host.querySelector(":scope > .ds-math-viewport")',
  '  const track = host.querySelector(".ds-math-track")',
  '  const fade = host.querySelector(".ds-math-fade")',
  '  const source = host.querySelector(":scope > .ds-math-source")',
  '  const katex = host.querySelector(".katex")',
  '  return {',
  '    shown: host.getAttribute("data-ds-math-overflow") === "1",',
  '    viewportDisplay: getComputedStyle(vp).display,',
  '    trackDisplay: track ? getComputedStyle(track).display : null,',
  '    fadeDisplay: fade ? getComputedStyle(fade).display : null,',
  '    sourceDisplay: getComputedStyle(source).display,',
  '    sourceText: String(source.textContent || "").slice(0, 24),',
  '    sourceWhite: getComputedStyle(source).whiteSpace,',
  '    katexVisible: katex.getBoundingClientRect().width > 0 && katex.getClientRects().length > 0,',
  '  }',
  '}',
].join('\n')

/* ---------------- 一个组合 = 一个 Edge 进程（touch / 媒体模拟不可逆） ---------------- */
const ALL_COMBOS = [
  { key: '390-light', label: '390x844 浅色（鼠标）', width: 390, height: 844, dsf: 1, mobile: false, touch: false, theme: 'light' },
  { key: '390-dark', label: '390x844 深色（鼠标）', width: 390, height: 844, dsf: 1, mobile: false, touch: false, theme: 'dark' },
  { key: '1280-light', label: '1280x800 浅色（鼠标）', width: 1280, height: 800, dsf: 1, mobile: false, touch: false, theme: 'light' },
  { key: '1280-dark', label: '1280x800 深色（鼠标）', width: 1280, height: 800, dsf: 1, mobile: false, touch: false, theme: 'dark' },
  { key: '390-light-touch', label: '390x844 浅色（真触摸：验不抢手势）', width: 390, height: 844, dsf: 2, mobile: true, touch: true, theme: 'light' },
  { key: '390-dark-touch', label: '390x844 深色（真触摸：验不抢手势）', width: 390, height: 844, dsf: 2, mobile: true, touch: true, theme: 'dark' },
]
/** --only 先精确匹配，其次前缀匹配（只跑一组调试用） */
const EXACT = ONLY ? ALL_COMBOS.filter((combo) => combo.key === ONLY) : ALL_COMBOS
const COMBOS = EXACT.length ? EXACT : ALL_COMBOS.filter((combo) => combo.key.indexOf(ONLY) === 0)

const tables = {}
let send = null
let evaluate = null
let TOUCH_RUN = false
let closeBrowser = async () => {}

const openBrowser = async (combo, index) => {
  const profile = path.join(OUT, 'math-scroll-profile-' + STAMP + '-' + combo.key)
  mkdirSync(profile, { recursive: true })
  const port = CDP_BASE + index
  const browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--allow-file-access-from-files',
      // 触摸横滑到边缘会触发浏览器的「滑动前进/后退」，把页面导航掉（§31 的 gesture-check 也关了它）
      '--overscroll-history-navigation=0',
      '--disable-features=OverscrollHistoryNavigation',
      '--window-size=' + combo.width + ',' + combo.height,
      '--remote-debugging-port=' + port,
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  closeBrowser = async () => {
    try { browser.kill() } catch (error) {}
  }
  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list')
      target = (await response.json()).find((item) => item.type === 'page')
    } catch (error) {
      // 等端口
    }
    if (!target) await sleep(500)
  }
  if (!target) throw new Error(combo.key + '：Edge 调试端口未就绪')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  const pending = new Map()
  const errors = []
  let nextId = 0
  send = (method, params, timeoutMs) =>
    new Promise((resolve) => {
      const id = (nextId += 1)
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ __timeout: true, method })
      }, timeoutMs || 25000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      ws.send(JSON.stringify({ id, method, params: params || {} }))
    })
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params.exceptionDetails
      const text = (detail.exception && detail.exception.description) || detail.text || ''
      if (!/favicon|Failed to fetch|net::ERR_/i.test(text)) errors.push('exception: ' + String(text).slice(0, 200))
    } else if (message.method === 'Log.entryAdded') {
      const entry = message.params.entry
      if (entry.level === 'error' && !/favicon|404|Failed to load resource|net::ERR_/i.test(entry.text || '')) {
        errors.push('log.error: ' + String(entry.text).slice(0, 200))
      }
    }
  })
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
  evaluate = async (expression, timeoutMs) => {
    const message = await send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true }, timeoutMs)
    if (message.__timeout) return { __timeout: true }
    const detail = message.result && message.result.exceptionDetails
    if (detail) return { __error: ((detail.exception && detail.exception.description) || detail.text || '').slice(0, 300) }
    return message.result && message.result.result ? message.result.result.value : undefined
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: combo.width,
    height: combo.height,
    deviceScaleFactor: combo.dsf,
    mobile: combo.mobile,
  })
  if (combo.touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await send('Emulation.setEmulatedMedia', {
    features: combo.touch
      ? [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }]
      : [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }],
  })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: seedSource(combo.theme) })
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  return { errors: errors, port: port }
}

const waitFor = async (expression, timeoutMs) => {
  const deadline = Date.now() + (timeoutMs || 15000)
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) return true
    await sleep(250)
  }
  return false
}

const clickAt = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x, y: y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x, y: y, button: 'left', clickCount: 1 })
  await sleep(150)
}

const touchPoint = (x, y) => [{ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, radiusX: 12, radiusY: 12, force: 1, id: 1 }]

const typeAndSend = async (text) => {
  const box = await evaluate('(() => { const area = document.querySelector("textarea"); if (!area) return null; const box = area.getBoundingClientRect(); return { x: Math.round(box.left + Math.min(60, box.width / 2)), y: Math.round((box.top + box.bottom) / 2) } })()')
  if (!box) throw new Error('找不到输入框')
  await clickAt(box.x, box.y)
  await send('Input.insertText', { text: text })
  await sleep(150)
  // 触屏口径（第 23 节）：回车只换行，必须点发送按钮；鼠标口径：回车直接发送
  if (TOUCH_RUN) {
    const hit = await evaluate('(() => { const button = document.querySelector(\'button[aria-label="发送"]\'); if (!button) return null; const box = button.getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } })()')
    if (!hit) throw new Error('找不到发送按钮')
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoint(hit.x, hit.y) })
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  }
  await sleep(200)
}

const pressKey = async (key, code, keyCode) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: key, code: code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: key, code: code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  await sleep(120)
}

const mouseDrag = async (x0, y0, x1, steps) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 })
  const count = steps || 8
  for (let index = 1; index <= count; index += 1) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * (index / count), y: y0, button: 'left', clickCount: 0 })
    await sleep(16)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y0, button: 'left', clickCount: 1 })
  await sleep(120)
}

const touchSwipe = async (x0, x1, y, steps) => {
  const count = steps || 14
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoint(x0, y) })
  await sleep(16)
  for (let index = 1; index <= count; index += 1) {
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoint(x0 + (x1 - x0) * (index / count), y) })
    await sleep(16)
  }
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(250)
}

/* ---------------- 单个组合的完整验收 ---------------- */
const runCombo = async (combo, index) => {
  const tag = '[' + combo.key + '] '
  console.log('\n=== ' + combo.key + '（' + combo.label + '）===')
  TOUCH_RUN = combo.touch === true
  const session = await openBrowser(combo, index)
  const markA = JSON.stringify(MARK_FIXTURES)
  const markB = JSON.stringify(MARK_SIMPLE)
  try {
    await typeAndSend('公式自检')
    const rendered = await waitFor('document.querySelectorAll(".ds-markdown .ds-math-inline").length >= 9', 30000)
    record(tag + '13 组公式夹具渲染出来（KaTeX 异步包到位）', rendered)
    if (!rendered) return
    await waitFor('document.body.innerText.indexOf(' + markA + ') >= 0', 8000)
    await typeAndSend('SIMPLE 简版自检')
    const simple = await waitFor('document.body.innerText.indexOf(' + markB + ') >= 0', 20000)
    record(tag + '简版回答（只有不溢出公式）渲染出来', simple)
    await evaluate('new Promise((resolve) => setTimeout(resolve, 2500))')
    await evaluate(HELPERS)

    const collected = await evaluate('window.__m.collect(' + markA + ')')
    const ref = await evaluate('window.__m.reference(' + markA + ')')
    const infos = await evaluate('window.__m.all(' + markA + ')')
    if (!ref || !ref.items || !Array.isArray(infos)) {
      record(tag + '页面内探针跑通', false, { collected: collected, ref: ref, infos: infos })
      return
    }
    const table = infos.map((item, position) => ({
      i: position,
      夹具: position < 9 ? '行内' + (position + 1) : position < 13 ? '行间' + (position - 8) : position === 13 ? '加测行内' : '加测行间',
      kind: item.kind,
      natural: item.natural,
      available: item.available,
      overflowPx: item.overflowPx,
      refNatural: ref.items[position] ? ref.items[position].natural : null,
      refAvailable: ref.items[position] ? ref.items[position].available : null,
      refOverflowPx: ref.items[position] ? ref.items[position].overflowPx : null,
      expected: ref.items[position] ? ref.items[position].expected : null,
      shown: item.shown,
      tracks: item.tracks,
      maxScroll: item.maxScroll,
    }))
    tables[combo.key] = { column: ref.width, items: table }

    const mismatches = table.filter((row) => row.shown !== row.expected)
    record(tag + '溢出判定 ' + table.length + '/' + table.length + ' 与独立复算一致（裸 DOM 复算自然宽 vs 可用宽）', mismatches.length === 0 && table.length === 15,
      mismatches.length ? mismatches : { 条数: table.length, 溢出: table.filter((row) => row.shown).map((row) => row.夹具) })
    // 两条链路只在**行内**可直接对表：行内的 .katex 是 block（rect 宽 = 容器宽），现场只能用
    // scrollWidth（它被夹到 ≥ clientWidth，装得下时恒等于 0），复算那侧量的是字形跨度（能给出负数）
    const drift = table.filter((row) => row.kind === 'inline' && row.refOverflowPx !== null && Math.abs(row.overflowPx - row.refOverflowPx) > 3)
    record(tag + '行内公式两条测量链路互差 ≤ 3px（页面外壳没有把宽度算歪）', drift.length === 0,
      drift.map((row) => ({ i: row.i, 页面: row.overflowPx, 复算: row.refOverflowPx })))
    record(tag + '行间公式两条链路读数（信息项：scrollWidth 取整 vs 字形跨度）', 'skip',
      table.filter((row) => row.kind === 'display').map((row) => ({ i: row.i, 现场溢出: row.overflowPx, 复算溢出: row.refOverflowPx, 判定: row.shown === row.expected })))

    const quiet = table.filter((row) => !row.shown)
    record(tag + '不溢出的公式下面滑条 / 渐隐节点数都 = 0（' + quiet.length + ' 条）',
      quiet.every((row) => row.tracks === 0) && infos.filter((row) => !row.shown).every((row) => row.fades === 0),
      { 不溢出: quiet.length, 槽数: quiet.reduce((sum, row) => sum + row.tracks, 0), 渐隐: infos.filter((row) => !row.shown).reduce((sum, row) => sum + row.fades, 0) })
    const loud = table.filter((row) => row.shown)
    record(tag + '溢出的公式下面滑条节点数恰好 = 1（' + loud.length + ' 条）',
      loud.length > 0 && loud.every((row) => row.tracks === 1))
    record(tag + '不溢出的行内公式没被提升成滚动容器；行间那条 §7.2 的块内横滚出口照旧在',
      infos.filter((row) => !row.shown && row.kind === 'inline').every((row) => row.overflowX === 'visible')
      && infos.filter((row) => row.kind === 'display').every((row) => row.overflowX === 'auto'),
      { 行内: infos.filter((row) => row.kind === 'inline').map((row) => row.overflowX).slice(0, 3), 行间: infos.filter((row) => row.kind === 'display').map((row) => row.overflowX) })
    record(tag + '§26 不变式仍在：每个 .base 计算样式都是 nowrap', infos.every((row) => row.baseWhiteSpace === 'nowrap'),
      infos.map((row) => row.baseWhiteSpace).filter((value, position, list) => list.indexOf(value) === position))
    record(tag + '出口只有横向一个方向（overflow-x:auto，内容侧 .katex / .base 仍然 nowrap）',
      infos.filter((row) => row.shown).every((row) => row.overflowX === 'auto' && row.katexWhiteSpace === 'nowrap' && row.baseWhiteSpace === 'nowrap'),
      infos.filter((row) => row.shown).map((row) => ({ 容器: row.whiteSpace, katex: row.katexWhiteSpace, base: row.baseWhiteSpace })))

    const first = infos.findIndex((row) => row.shown)
    if (first < 0) {
      record(tag + '现场至少有一条真溢出的公式可测', false, table)
      return
    }
    const start = infos[first]
    const widthExperiment = await evaluate('window.__m.widthExperiment(' + markA + ', ' + first + ')')
    record(tag + '测宽实验（信息项：scrollWidth 是否等于内容右缘）', 'skip', widthExperiment)
    record(tag + '溢出公式几何明细（信息项）', 'skip', { 第几条: first, 种类: start.kind, scrollWidth: start.scrollWidth, clientWidth: start.clientWidth, katex宽: start.katexWidth, base宽: start.baseWidth, 最后字形相对左缘: start.leafOver, maxScroll: start.maxScroll })
    record(tag + '起点：最后字形确实在可视区外（这就是原本被裁掉的那部分）', start.lastVisible === false,
      { index: first, kind: start.kind, lastRight: start.lastRight, vpRight: start.vpRight })
    const atEnd = await evaluate('(() => { window.__m.setScroll(' + markA + ', ' + first + ', 99999); return window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ') })()')
    record(tag + '滑条能用①：滚到最右 scrollLeft 到达 maxScroll', atEnd.scrollLeft >= atEnd.maxScroll - 0.6,
      { scrollLeft: atEnd.scrollLeft, maxScroll: atEnd.maxScroll, tabIndex: start.tabIndex, role: start.role })
    record(tag + '滑条能用②：内容真的跟着动（.katex 的 rect.left 位移 = -maxScroll）',
      Math.abs((atEnd.katexLeft - start.katexLeft) + atEnd.maxScroll) <= 1.5,
      { 起点left: start.katexLeft, 终点left: atEnd.katexLeft, maxScroll: atEnd.maxScroll })
    record(tag + '滑条能用③：最后一个字形进了可视区（原来永远读不到的尾巴露出来了）', atEnd.lastVisible === true,
      { lastRight: atEnd.lastRight, vpRight: atEnd.vpRight, lastWidth: atEnd.lastWidth })
    record(tag + '右侧渐隐随位置开关：起点亮 / 到底灭', start.more === '1' && atEnd.more === '0',
      { 起点: start.more, 终点: atEnd.more, 起点渐隐: start.fadeOpacity, 终点渐隐: atEnd.fadeOpacity })
    record(tag + '滚到底时尾巴到底在不在（信息项：元素矩形 / Range 矩形 / 命中测试 / 祖先链）', 'skip', await evaluate('window.__m.tail(' + markA + ', ' + first + ')'))
    record(tag + '滚到底时最右五个字形的位置（信息项）', 'skip', await evaluate('window.__m.leaves(' + markA + ', ' + first + ')'))
    const thumb = await evaluate('(() => { const t = window.__m.rect(' + markA + ', ' + first + ', "thumb"); const k = window.__m.rect(' + markA + ', ' + first + ', "track"); return { thumb: t, track: k } })()')
    const thumbAtEnd = (await evaluate('window.__m.rect(' + markA + ', ' + first + ', "thumb")'))
    const trackBox = (await evaluate('window.__m.rect(' + markA + ', ' + first + ', "track")'))
    record(tag + '把手与滑槽同步：到底时把手右缘贴住滑槽右缘（≤ 2px）',
      Math.abs(thumbAtEnd.right - trackBox.right) <= 2, { 把手右: thumbAtEnd.right, 滑槽右: trackBox.right, 起点: thumb.thumb })
    const restored = await evaluate('(() => { window.__m.setScroll(' + markA + ', ' + first + ', 0); return window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ') })()')
    record(tag + '渐隐能回到亮（可反复滑动）', restored.scrollLeft === 0 && restored.more === '1')
    record(tag + '竖向没有被裁（overflow-y 被 overflow-x 顶成 hidden 的代价可控）',
      infos.filter((row) => row.shown).every((row) => row.clippedTop <= 0.5 && row.clippedBottom <= 0.5),
      infos.filter((row) => row.shown).map((row) => [row.clippedTop, row.clippedBottom]).slice(0, 4))

    const doc = await evaluate('window.__m.doc()')
    record(tag + '§7.2 没破：documentElement.scrollWidth === innerWidth（整页不许左右滑）',
      doc.docScrollWidth === doc.innerWidth, doc)

    const shift = await evaluate('window.__m.flattenDiff(' + markB + ')')
    record(tag + '零布局位移：拆平外壳（= 改动前 DOM）与现网高度差 < 0.5px',
      shift && Math.abs(shift.diff) < 0.5 && shift.flatTracks === 0, shift)

    const selected = await evaluate('window.__m.selectFormula(' + markA + ', ' + first + ')')
    record(tag + '公式仍可选中/复制（range 选得出文字）', typeof selected === 'string' && selected.replace(/\s/g, '').length > 3, selected)

    const color = await evaluate('window.__m.colors(' + markA + ')')
    record(tag + (combo.theme === 'dark' ? '深色' : '浅色') + '下滑条看得清：把手 / 槽 / 页面背景三色互不相同',
      !!color && color.body !== color.groove && color.body !== color.thumb && color.groove !== color.thumb, color)
    record(tag + '滑条常驻尺寸够手按（槽 ≥ 12px、把手 ≥ 8px 高且 ≥ 28px 宽）',
      !!color && color.trackHeight >= 12 && color.thumbHeight >= 8 && color.thumbWidth >= 28, color)

    const focused = await evaluate('window.__m.focus(' + markA + ', ' + first + ')')
    await pressKey('ArrowRight', 'ArrowRight', 39)
    await pressKey('ArrowRight', 'ArrowRight', 39)
    const afterKey = await evaluate('(() => ({ info: window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + '), active: window.__m.active() }))()')
    record(tag + '键盘可达：Tab 落点可读 + 方向键推着公式走',
      focused === true && start.tabIndex === '0' && afterKey.info.scrollLeft > 0,
      { 聚焦成功: focused, tabIndex: start.tabIndex, 方向键后scrollLeft: afterKey.info.scrollLeft, aria: start.aria })
    record(tag + '焦点环可见（focus-visible 拿到 2px 描边）',
      afterKey.active && afterKey.active.focusVisible === true && afterKey.active.outlineWidth === '2px', afterKey.active)
    await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 0)')

    if (!combo.touch) {
      const trackBox2 = await evaluate('window.__m.rect(' + markA + ', ' + first + ', "track")')
      const y = Math.round((trackBox2.top + trackBox2.bottom) / 2)
      await mouseDrag(trackBox2.left + 2, y, trackBox2.right - 2, 10)
      const dragged = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ')')
      record(tag + '鼠标拖滑条：从最左拖到最右，scrollLeft 跟着到最右',
        dragged.scrollLeft >= dragged.maxScroll - 1.5, { scrollLeft: dragged.scrollLeft, maxScroll: dragged.maxScroll })
      const trackBox3 = await evaluate('window.__m.rect(' + markA + ', ' + first + ', "track")')
      await mouseDrag(trackBox3.right - 2, Math.round((trackBox3.top + trackBox3.bottom) / 2), trackBox3.left + trackBox3.width * 0.4, 10)
      const back = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ')')
      record(tag + '往回拖也管用（双向同步，不只是能拖出去）', back.scrollLeft < dragged.scrollLeft - 10,
        { 拖回后: back.scrollLeft, 之前: dragged.scrollLeft })
      await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 0)')
      const vpBox = await evaluate('window.__m.rect(' + markA + ', ' + first + ', "vp")')
      const midY = Math.round((vpBox.top + Math.min(12, (vpBox.bottom - vpBox.top) / 2)) + 4)
      await mouseDrag(vpBox.left + vpBox.width - 12, midY, vpBox.left + 12, 10)
      const mouseDragContent = await evaluate('(() => ({ info: window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + '), sel: String(window.getSelection ? window.getSelection().toString() : "").replace(/\\s+/g, "").slice(0, 16) }))()')
      record(tag + '鼠标在公式上按住拖 = 选字（不把横向滚动抢走，选中结果还在）',
        mouseDragContent.info.scrollLeft === 0 && mouseDragContent.sel.length > 2,
        { scrollLeft: mouseDragContent.info.scrollLeft, 选中: mouseDragContent.sel })
      await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 0)')
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(vpBox.left + 40), y: midY, deltaX: 120, deltaY: 0 })
      await sleep(200)
      const wheeled = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ')')
      record(tag + '滚轮横向滚动能推着公式走（触控板横扫同一条路）', wheeled.scrollLeft > 0, { scrollLeft: wheeled.scrollLeft })
      await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 0)')
    }

    if (combo.touch) {
      const errorsBefore = session.errors.length
      const beforeDrawer = await evaluate('window.__m.drawer()')
      const maxed = await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 99999)')
      const vpBox = await evaluate('window.__m.rect(' + markA + ', ' + first + ', "vp")')
      const y = Math.round((vpBox.top + vpBox.bottom) / 2)
      const x0 = Math.round(vpBox.left + 14)
      await touchSwipe(x0, x0 + 240, y)
      const afterTouch = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + ')')
      const afterDrawer = await evaluate('window.__m.drawer()')
      // 关着的抽屉 translateX 本来就停在 -300，判据是「与起手前一模一样」，不是「等于 0」
      record(tag + '不抢手势：手指在溢出公式上右滑 240px，公式自己滚、抽屉 data-open/translateX 一动不动',
        maxed > 0 && afterTouch.scrollLeft < maxed - 20
        && String(afterDrawer.open) === 'false'
        && Math.abs(afterDrawer.x - beforeDrawer.x) < 0.5 && afterDrawer.open === beforeDrawer.open,
        { 起手scrollLeft: maxed, 拖后scrollLeft: afterTouch.scrollLeft, 起手x: x0, 抽屉前: beforeDrawer, 抽屉后: afterDrawer })
      record(tag + '公式上的触摸拖拽期间 0 报错（这条只统计手指压在公式上那一段）',
        session.errors.length === errorsBefore, session.errors.slice(errorsBefore, errorsBefore + 3))
      await evaluate('window.__m.setScroll(' + markA + ', ' + first + ', 0)')
      const vpBox2 = await evaluate('window.__m.rect(' + markA + ', ' + first + ', "vp")')
      await touchSwipe(Math.round(vpBox2.left + vpBox2.width - 14), Math.round(vpBox2.left + 14), Math.round((vpBox2.top + vpBox2.bottom) / 2))
      const leftDrag = await evaluate('(() => ({ info: window.__m.info(window.__m.hosts(' + markA + ')[' + first + '], ' + first + '), drawer: window.__m.drawer() }))()')
      record(tag + '不抢手势②：左滑（揭示右半内容）同样只滚公式',
        leftDrag.info.scrollLeft > 20 && String(leftDrag.drawer.open) === 'false', leftDrag)
      // 对照组：同一进程里在普通正文上右滑 240，抽屉必须真的能拉开（证明手势确实挂着，只是让路给了横滚容器）
      const plain = await evaluate('(() => { const p = Array.prototype.slice.call(document.querySelectorAll(".ds-markdown-paragraph")).filter((node) => node.getBoundingClientRect().width > 40 && !node.querySelector(".katex"))[0]; if (!p) return null; const box = p.getBoundingClientRect(); return { x: Math.round(box.left + 14), y: Math.round(box.top + Math.min(10, box.height / 2)) } })()')
      if (plain) {
        await touchSwipe(plain.x, plain.x + 240, plain.y)
        const control = await evaluate('window.__m.drawer()')
        record(tag + '对照组：同一进程在普通正文上右滑照样拉开抽屉（差别只在横滚容器）',
          String(control.open) === 'true', control)
      } else {
        record(tag + '对照组：找不到普通正文', 'skip')
      }
    }

    if (combo.width === 1280) {
      // ResizeObserver 这条链路得真的在尺寸变化时复测（不靠重新渲染）：同一条 681px 的加测行内
      // 公式，1280 视口下不该有滑条，把窗口收到 390 就该长出滑条，再放回 1280 又该收回去
      const wide = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[13], 13)')
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: combo.dsf, mobile: false })
      await sleep(1200)
      const narrow = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[13], 13)')
      await send('Emulation.setDeviceMetricsOverride', { width: combo.width, height: combo.height, deviceScaleFactor: combo.dsf, mobile: false })
      await sleep(1200)
      const restored = await evaluate('window.__m.info(window.__m.hosts(' + markA + ')[13], 13)')
      record(tag + '尺寸变了要复测：同一条公式 1280 无滑条 → 收成 390 长出滑条 → 放回 1280 又收回（ResizeObserver）',
        wide.shown === false && wide.tracks === 0 && narrow.shown === true && narrow.tracks === 1 && restored.shown === false && restored.tracks === 0,
        { 宽: { shown: wide.shown, 槽: wide.tracks, 溢出: wide.overflowPx }, 窄: { shown: narrow.shown, 槽: narrow.tracks, 溢出: narrow.overflowPx }, 复原: { shown: restored.shown, 槽: restored.tracks, 溢出: restored.overflowPx } })
    }

    await send('Emulation.setEmulatedMedia', {
      media: 'print',
      features: combo.touch
        ? [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }]
        : [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }],
    })
    await sleep(400)
    const printed = await evaluate('window.__m.printState(' + markA + ')')
    record(tag + '打印：滑条与渐隐不印，溢出公式换成 LaTeX 原文（不出现半截）',
      !!printed && printed.trackDisplay === 'none' && printed.fadeDisplay === 'none'
      && printed.sourceDisplay !== 'none' && printed.viewportDisplay === 'none' && printed.katexVisible === false, printed)
    await send('Emulation.setEmulatedMedia', { media: 'screen' })
    await sleep(200)

    // 抽屉自己接管手势时会在 touchmove 里 preventDefault，消息列正在滚时 Chromium 会提示
    // 「cancel a touchmove event with cancelable=false」——那是 §19/§31 既有实现在可滚动长列表上的
    // 老行为（对照组 = 普通正文上拉开抽屉），与本次加的横滚出口无关，单列成信息项不计入红线。
    const drawerNoise = session.errors.filter((line) => /cancelable=false/.test(line))
    const realErrors = session.errors.filter((line) => !/cancelable=false/.test(line))
    record(tag + '控制台 0 报错（抽屉接管手势时那条既有提示单列，见下一条）', realErrors.length === 0, realErrors.slice(0, 4))
    record(tag + '抽屉接管手势的既有提示条数（信息项：只在对照组那一段出现）', 'skip',
      { 条数: drawerNoise.length, 样例: drawerNoise.slice(0, 1) })
    record(tag + 'mock 服务商调用计数（信息项：应用自己的后台请求也算在内）', 'skip', { 累计: mockRequests })
  } catch (error) {
    record(tag + '组合跑完不抛异常', false, String(error && error.message ? error.message : error))
  } finally {
    await closeBrowser()
  }
}

for (let index = 0; index < COMBOS.length; index += 1) {
  await runCombo(COMBOS[index], index)
}

const failed = checks.filter((item) => item.ok === false)
const passed = checks.filter((item) => item.ok === true).length
const skipped = checks.filter((item) => item.ok === 'skip').length
const report = {
  stamp: STAMP,
  page: PAGE,
  combos: COMBOS.map((combo) => combo.key),
  passed: passed,
  failed: failed.length,
  skipped: skipped,
  tables: tables,
  checks: checks,
}
writeFileSync(path.join(OUT, 'math-scroll-report.json'), JSON.stringify(report, null, 2), 'utf8')
console.log('\n判定：' + JSON.stringify(tableSummary()))
function tableSummary() {
  const out = {}
  Object.keys(tables).forEach((key) => {
    out[key] = {
    column: tables[key].column,
    溢出条数: tables[key].items.filter((row) => row.shown).length,
    rows: tables[key].items.map((row) => row.夹具 + (row.shown ? '[滑条]' : '[无]') + (row.shown === row.expected ? '' : '[判定不一致]')),
  }
  })
  return out
}
console.log('\n通过 ' + passed + ' / 失败 ' + failed.length + ' / 跳过 ' + skipped)
failed.forEach((item) => console.log('FAIL ' + item.name + ' ' + JSON.stringify(item.detail)))
console.log('报告：_shots/math-scroll-report.json')
mock.close()
process.exit(failed.length ? 1 : 0)
