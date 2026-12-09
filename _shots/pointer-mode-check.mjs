/**
 * 「侧滑手势只看输入设备，不看窗口宽度」的 2x2 真浏览器验收（一次性脚本，不属于交付物）。
 *
 * 用户口径：电脑版不要滑动 —— 鼠标把窗口拖窄 / 分屏 / 小窗时右滑**不许**拉出历史对话，
 * 历史对话走三条杠按钮；触屏（手机 / 平板）的侧滑手势与第 19.4 节的手感一字不改。
 *
 * 四组（每组一个**独立 Edge 进程 + 独立 profile**，互不污染）：
 *   T1 触屏 + 390x844   右滑达阈值必须打开；起手区与 1/3 阈值照旧；竖向滑动只滚列表
 *   T2 触屏 + 1280x800  右滑必须打开（证明不是按宽度关的）
 *   M1 鼠标 + 900x700   右滑不打开、全程没有半开跟手；三条杠可见可点、点完抽屉真的打开
 *   M2 鼠标 + 1280x800  右滑不打开；常驻侧栏 + 收起/展开按钮都可用
 *
 * 为什么一个组合一个浏览器（踩过）：Edge 的 CDP 里 Emulation.setTouchEmulationEnabled(false) 与
 * Emulation.setEmulatedMedia(hover:hover / pointer:fine) **都退不回非触屏状态**
 * （见 _shots/emu-reset-probe.mjs 的读数：关掉之后 (pointer:coarse) 仍命中、maxTouchPoints 仍是 5）。
 * 所以「触屏 → 鼠标」不能在同一会话里翻转，只能换新进程；组内仍显式设 hover / pointer，
 * 不把「窗口 390」当成「触屏」。
 *
 * 触屏用 Emulation.setTouchEmulationEnabled + setEmulatedMedia，鼠标用 CDP Input.dispatchMouseEvent
 * （真命中测试）。所有判定只读 DOM / 几何 / computed style / 请求计数，不看截图。
 *
 * 跑法：node _shots/pointer-mode-check.mjs [--cdp=9301] [--port=8137]
 * 产物：_shots/pointer-mode-report.json、_shots/pointer-mode-*.png
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const argv = process.argv.slice(2)
const argValue = (name, fallback) => {
  const prefix = '--' + name + '='
  const hit = argv.find((item) => item.indexOf(prefix) === 0)
  return hit ? hit.slice(prefix.length) : fallback
}
const DIST = path.resolve(argValue('dist', path.join(ROOT, 'official-chat-demo', 'dist')))
const PORT = Number(argValue('port', '8137'))
const CDP_BASE = Number(argValue('cdp', '9301'))
const URL = 'http://127.0.0.1:' + PORT + '/'
const EDGE = path.join('C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
const STAMP = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
const PROFILE_BASE = path.join(HERE, 'pointer-mode-profile-' + STAMP)
const REPORT = path.join(HERE, 'pointer-mode-report.json')
const TITLE = '指针形态自检会话'
const MOCK_PORT = Number(argValue('mock', '9936'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const log = (...parts) => console.log(...parts)
const checks = []
let consoleErrors = []
const edgeStderr = []
const profiles = []
const record = (name, pass, detail) => {
  const status = pass === 'skip' ? 'skip' : pass === true ? 'pass' : 'fail'
  checks.push({ name: name, status: status, detail: detail })
  log((status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL') + '  ' + name + ' :: ' + detail)
  return status
}
const summarize = () => ({
  passed: checks.filter((item) => item.status === 'pass').length,
  failed: checks.filter((item) => item.status === 'fail').length,
  skipped: checks.filter((item) => item.status === 'skip').length,
  total: checks.length,
})

/* ---------------- 静态服务（跑刚构建的 dist，顺带断言没跑陈旧产物） ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}
const serve = () =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
      let target = path.join(DIST, urlPath)
      if (target !== DIST && !target.startsWith(DIST + path.sep)) {
        res.writeHead(403).end('forbidden')
        return
      }
      try {
        if (statSync(target).isDirectory()) target = path.join(target, 'index.html')
      } catch (error) {
        target = path.join(DIST, 'index.html')
      }
      try {
        const body = readFileSync(target)
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        })
        res.end(body)
      } catch (error) {
        res.writeHead(404).end('not found')
      }
    })
    server.listen(PORT, '127.0.0.1', () => resolve(server))
  })

/* ---------------- mock 服务商（数请求用：滑动过程中不许偷偷发请求） ---------------- */
const requests = []
const mock = createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    requests.push(req.url)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

/* ---------------- 产物新鲜度：报告里写清楚跑的是哪个 bundle ---------------- */
const indexHtml = existsSync(path.join(DIST, 'index.html')) ? readFileSync(path.join(DIST, 'index.html'), 'utf8') : ''
const scriptMatch = indexHtml.match(/static\/js\/(main\.[0-9a-f]+\.js)/)
const EXPECTED_JS = scriptMatch ? scriptMatch[1] : null

/* ---------------- 种子会话（竖向滚动那条要真有可滚内容） ---------------- */
const buildSeed = () => {
  const base = Date.now() - 600000
  const messages = []
  for (let index = 0; index < 40; index += 1) {
    messages.push({
      id: 'p-' + index + '-u',
      role: 'user',
      content: '第 ' + (index + 1) + ' 个问题：' + '问'.repeat(80),
      files: [],
      createdAt: base + index * 1000,
    })
    messages.push({
      id: 'p-' + index + '-a',
      role: 'assistant',
      createdAt: base + index * 1000 + 500,
      model: null,
      prefix: false,
      status: 'done',
      blocks: [{ type: 'text', text: '第 ' + (index + 1) + ' 个回答：' + '答'.repeat(160) }],
    })
  }
  return { id: 'pointer-mode-seed', title: TITLE, createdAt: base, updatedAt: base + 40000, messages }
}
const SEED = '(async () => { const session = ' + JSON.stringify(buildSeed()) +
  '; const open = () => new Promise((resolve, reject) => { const request = indexedDB.open("chat-demo"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error("blocked")) });' +
  ' try { const db = await open(); const tx = db.transaction(["sessions", "sessionSummaries"], "readwrite");' +
  ' tx.objectStore("sessions").put(session);' +
  ' tx.objectStore("sessionSummaries").put({ id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt });' +
  ' await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error) });' +
  ' db.close(); return true } catch (error) { return "seed-error: " + String(error) } })()'

const INJECT = 'try {' +
  " localStorage.setItem('chat-demo:providers', JSON.stringify([{ id: 'mock', name: '本地 mock', protocol: 'openai'," +
  " baseUrl: 'http://127.0.0.1:" + MOCK_PORT + "/v1', apiKey: 'sk-mock', models: ['m1'], model: 'm1'," +
  " search: false, vision: true, thinking: false, params: {} }]));" +
  " localStorage.setItem('chat-demo:active-provider', 'mock');" +
  " localStorage.setItem('chat-demo:locale', 'zh-CN');" +
  " localStorage.setItem('chat-demo:theme-preference', 'light');" +
  ' } catch (error) {}'

/* ---------------- CDP：一个组合一个进程 ---------------- */
let ws = null
let send = null
let browser = null

const openBrowser = async (label, cdpPort) => {
  const profile = PROFILE_BASE + '-' + label
  mkdirSync(profile, { recursive: true })
  profiles.push(profile)
  browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--disable-features=OverscrollHistoryNavigation,TouchpadOverscrollHistoryNavigation',
      '--overscroll-history-navigation=0',
      '--window-size=1280,900',
      '--remote-debugging-port=' + cdpPort,
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  if (browser.stderr) browser.stderr.on('data', (chunk) => edgeStderr.push(String(chunk)))
  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + cdpPort + '/json/list')
      const list = await response.json()
      target = list.find((item) => item.type === 'page')
    } catch (error) {
      await sleep(400)
    }
  }
  if (!target) throw new Error('CDP 端口未就绪：' + cdpPort + '（profile=' + label + '）')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const pending = new Map()
  let nextId = 0
  ws.addEventListener('message', (message) => {
    const data = JSON.parse(message.data)
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data)
      pending.delete(data.id)
      return
    }
    if (data.method === 'Runtime.exceptionThrown') {
      consoleErrors.push('exception: ' + data.params.exceptionDetails.text)
      return
    }
    if (data.method === 'Runtime.consoleAPICalled') {
      if (data.params.type === 'error' || data.params.type === 'warning') {
        consoleErrors.push('console.' + data.params.type + ': ' + data.params.args.map((a) => a.value || a.description || '').join(' '))
      }
      return
    }
    if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') {
      consoleErrors.push('log.error: ' + data.params.entry.text)
    }
  })
  send = (method, params) =>
    new Promise((resolve) => {
      const id = (nextId += 1)
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id: id, method: method, params: params || {} }))
    })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
}

const closeBrowser = async () => {
  try { ws && ws.close() } catch (error) {}
  try { browser && browser.kill() } catch (error) {}
  ws = null
  send = null
  browser = null
  await sleep(600)
}

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true })
  if (message.result && message.result.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
  return message.result && message.result.result ? message.result.result.value : undefined
}
const waitFor = async (expression, timeoutMs) => {
  const deadline = Date.now() + (timeoutMs || 8000)
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) return true
    await sleep(120)
  }
  return false
}
const shot = async (name) => {
  const message = await send('Page.captureScreenshot', { format: 'png' })
  const data = message.result && message.result.data
  if (!data) return null
  writeFileSync(path.join(HERE, name), Buffer.from(data, 'base64'))
  return name
}

/* ---------------- 页面内探针（只看 DOM / 几何 / computed style） ---------------- */
const HELPERS = [
  'window.__p = {}',
  'window.__p.readX = (text) => { if (!text || text === "none") return null; const v = text.slice(text.indexOf("(") + 1, -1).split(",").map(Number); const x = v.length === 16 ? v[12] : v[4]; return typeof x === "number" && isFinite(x) ? Math.round(x * 100) / 100 : null }',
  'window.__p.divs = () => Array.prototype.slice.call(document.querySelectorAll("div"))',
  // 抽屉 = 首个类名 token 形如 drawer-xxxx；遮罩 drawerMask-xxxx 必须排除
  'window.__p.drawer = () => window.__p.divs().filter((n) => { const c = String(n.className || ""); return c.split(" ")[0].indexOf("drawer-") === 0 && c.toLowerCase().indexOf("mask") === -1 })[0] || null',
  'window.__p.mask = () => window.__p.divs().filter((n) => String(n.className || "").split(" ")[0].toLowerCase().indexOf("drawermask-") === 0)[0] || null',
  // 常驻侧栏（宽屏鼠标形态才有）
  'window.__p.sider = () => window.__p.divs().filter((n) => { const c = String(n.className || ""); const box = n.getBoundingClientRect(); return c.split(" ")[0].indexOf("sider-") === 0 && box.width > 150 && box.height > 200 && n.offsetParent !== null })[0] || null',
  'window.__p.list = () => { const found = window.__p.divs().filter((n) => String(n.className || "").split(" ")[0].indexOf("scroll-") === 0); const room = found.filter((n) => n.scrollHeight > n.clientHeight + 4); return (room.length ? room : found)[0] || null }',
  'window.__p.button = (label) => { const all = Array.prototype.slice.call(document.querySelectorAll("button")); const hit = all.filter((n) => (n.getAttribute("aria-label") || "") === label && n.offsetParent !== null)[0]; if (!hit) return { found: false }; const box = hit.getBoundingClientRect(); return { found: true, left: Math.round(box.left), top: Math.round(box.top), cx: Math.round(box.left + box.width / 2), cy: Math.round(box.top + box.height / 2), width: Math.round(box.width), height: Math.round(box.height), visible: box.width > 8 && box.height > 8, disabled: hit.disabled === true } }',
  'window.__p.state = () => { const d = window.__p.drawer(); const m = window.__p.mask(); const box = d ? d.getBoundingClientRect() : null; const computed = d ? getComputedStyle(d).transform : null; return { drawerExists: !!d, dataOpen: d ? d.getAttribute("data-open") : null, x: window.__p.readX(computed), inline: d ? d.style.transform : null, rectLeft: box ? Math.round(box.left * 100) / 100 : null, width: box ? Math.round(box.width) : null, visibility: d ? getComputedStyle(d).visibility : null, touchAction: d ? getComputedStyle(d).touchAction : null, classes: d ? Array.prototype.slice.call(d.classList).map((c) => String(c).split("-")[0]) : [], maskOpacity: m ? getComputedStyle(m).opacity : null, maskPointerEvents: m ? getComputedStyle(m).pointerEvents : null, maskTouchAction: m ? getComputedStyle(m).touchAction : null, bodyUserSelect: getComputedStyle(document.body).userSelect, siderVisible: !!window.__p.sider(), selectionLength: String(document.getSelection ? document.getSelection().toString() : "").length } }',
  'window.__p.flags = () => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, mobileLayout: window.matchMedia("not all and (min-width: 768px)").matches, touchInput: window.matchMedia("(hover: none) and (pointer: coarse)").matches, maxTouchPoints: navigator.maxTouchPoints, script: (document.querySelector("script[src]") || {}).src || null })',
  // 拖动落点：消息列表正文中间（避开顶栏与输入区），拿不到就退回屏幕中部
  'window.__p.dragTarget = () => { const list = window.__p.list(); if (!list) return { x: Math.round(window.innerWidth * 0.5), y: Math.round(window.innerHeight * 0.5) }; const box = list.getBoundingClientRect(); const x = Math.round(box.left + box.width * 0.55); const y = Math.round(Math.max(160, box.top + 120)); return { x: x, y: Math.min(y, window.innerHeight - 160) } }',
  'window.__p.startRec = () => { window.__rec = { samples: [], raf: 0, stopped: false }; const tick = () => { if (!window.__rec || window.__rec.stopped) return; const s = window.__p.state(); window.__rec.samples.push({ x: s.x, dataOpen: s.dataOpen, left: s.rectLeft, maskOpacity: s.maskOpacity, classes: s.classes.join("+") }); window.__rec.raf = requestAnimationFrame(tick) }; window.__rec.raf = requestAnimationFrame(tick); return true }',
  'window.__p.stopRec = () => { if (!window.__rec) return []; window.__rec.stopped = true; cancelAnimationFrame(window.__rec.raf); const out = window.__rec.samples; window.__rec = null; return out }',
  'window.__p.clickItem = (title) => { const hit = window.__p.divs().filter((n) => String(n.className || "").split(" ")[0].indexOf("item-") === 0 && String(n.textContent || "").indexOf(title) >= 0)[0]; if (!hit) return false; hit.click(); return true }',
].join(';')

/* ---------------- 真触摸 / 真鼠标 ---------------- */
const touchPoint = (x, y) => [{ x: x, y: y, radiusX: 12, radiusY: 12, force: 1, id: 1 }]
const touchStart = (x, y) => send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoint(x, y) })
const touchMove = (x, y) => send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoint(x, y) })
const touchEnd = () => send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

const swipe = async (x0, x1, y, options) => {
  const opts = options || {}
  const steps = opts.steps || 14
  const stepMs = opts.stepMs || 16
  await touchStart(x0, y)
  await sleep(stepMs)
  for (let index = 1; index <= steps; index += 1) {
    await touchMove(x0 + (x1 - x0) * (index / steps), y)
    await sleep(stepMs)
  }
  if (opts.onMid) await opts.onMid()
  await touchEnd()
}
const verticalSwipe = async (x0, y0, dy, dx) => {
  const steps = 12
  await touchStart(x0, y0)
  await sleep(16)
  for (let index = 1; index <= steps; index += 1) {
    await touchMove(x0 + dx * (index / steps), y0 + dy * (index / steps))
    await sleep(16)
  }
  await touchEnd()
}
const mouseDown = (x, y) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x, y: y, button: 'left', buttons: 1, clickCount: 1 })
const mouseUp = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x, y: y, button: 'left', buttons: 0, clickCount: 1 })
const mouseMove = (x, y, held) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y, button: held ? 'left' : 'none', buttons: held ? 1 : 0 })
const mouseClick = async (x, y) => {
  await mouseMove(x, y, false)
  await mouseDown(x, y)
  await sleep(50)
  await mouseUp(x, y)
  await sleep(420)
}
const mouseDrag = async (x0, x1, y, options) => {
  const opts = options || {}
  const steps = opts.steps || 12
  const stepMs = opts.stepMs || 22
  await mouseMove(x0, y, false)
  await mouseDown(x0, y)
  await sleep(stepMs)
  for (let index = 1; index <= steps; index += 1) {
    await mouseMove(x0 + (x1 - x0) * (index / steps), y, true)
    await sleep(stepMs)
    if (opts.onMid && index === Math.round(steps / 2)) await opts.onMid()
  }
  await mouseUp(x1, y)
  await sleep(700)
}

const settled = async (ms) => {
  await sleep(ms || 520)
  return evaluate('window.__p.state()')
}
const roundedDiff = (a, b) => (a === null || b === null ? null : Math.abs(a - b))
const cleanErrors = () => consoleErrors.filter((line) => !/favicon/i.test(line))

/** 起一个属于该组合的浏览器：视口 + 输入设备口径 + 种子会话 */
const openCombo = async (combo, index) => {
  await openBrowser(combo.key, CDP_BASE + index)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT })
  await send('Emulation.setDeviceMetricsOverride', {
    width: combo.width,
    height: combo.height,
    deviceScaleFactor: combo.dsf,
    mobile: combo.mobile,
  })
  // 「手机」不是「窗口窄」：hover / pointer 必须显式给值（触屏模拟器 + 媒体特性一起设）
  if (combo.touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await send('Emulation.setEmulatedMedia', {
    features: combo.touch
      ? [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }]
      : [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }],
  })
  await send('Page.navigate', { url: URL + '?mode=' + combo.key })
  await sleep(3600)
  const seeded = await evaluate(SEED)
  if (seeded !== true) throw new Error(combo.key + ' IndexedDB 种子写入失败：' + JSON.stringify(seeded))
  await send('Page.navigate', { url: URL + '?mode=' + combo.key + 'b' })
  await sleep(3600)
  await evaluate(HELPERS)
  consoleErrors = []
  let inSession = await waitFor('!!window.__p.list()', 5000)
  if (!inSession) {
    await evaluate('window.__p.clickItem(' + JSON.stringify(TITLE) + ')')
    inSession = await waitFor('!!window.__p.list()', 6000)
  }
  return { inSession: inSession, combo: combo }
}

/* ================= 四个组合 ================= */
const T1 = { key: 'T1', label: '触屏 + 390x844（手机）', width: 390, height: 844, dsf: 2, mobile: true, touch: true }
const T2 = { key: 'T2', label: '触屏 + 1280x800（平板 / 触屏宽窗）', width: 1280, height: 800, dsf: 1, mobile: false, touch: true }
// 700x640：真正走「抽屉 + 三条杠」形态的窄窗（<768），本次红线组
const M1 = { key: 'M1', label: '鼠标 + 700x640（抽屉形态 + 鼠标：本次报的 bug）', width: 700, height: 640, dsf: 1, mobile: false, touch: false }
// 900x700：窗口不最大化但仍 ≥768，走常驻侧栏 —— 右滑同样不该有任何反应
const M1W = { key: 'M1W', label: '鼠标 + 900x700（桌面布局 + 鼠标）', width: 900, height: 700, dsf: 1, mobile: false, touch: false }
const M2 = { key: 'M2', label: '鼠标 + 1280x800（桌面）', width: 1280, height: 800, dsf: 1, mobile: false, touch: false }
const COMBOS = [T1, T2, M1, M1W, M2]

const runT1 = async (ctx) => {
  const loadedJs = await evaluate('(document.querySelector("script[src]") || {}).src || null')
  record(
    'T1 产物新鲜度：页面加载的就是刚构建的 ' + EXPECTED_JS,
    typeof loadedJs === 'string' && loadedJs.indexOf(EXPECTED_JS) >= 0,
    '页面 script=' + JSON.stringify(loadedJs) + '；dist/index.html 引用=' + EXPECTED_JS
  )
  record('T1 夹具：进到种子会话（消息列表可滚）', ctx.inSession === true, '列表容器=' + JSON.stringify(await evaluate('!!window.__p.list()')))
  const flags = await evaluate('window.__p.flags()')
  const closed = await evaluate('window.__p.state()')
  record(
    'T1 读数：窄窗 + 触屏（mobileLayout=true / touchInput=true / 抽屉已挂载）',
    flags.innerWidth === 390 && flags.mobileLayout === true && flags.touchInput === true && closed.drawerExists === true,
    JSON.stringify(flags)
  )
  record(
    'T1 初始为关闭位（translateX = -抽屉宽、visibility hidden）',
    closed.dataOpen === 'false' && roundedDiff(closed.x, -(closed.width || 300)) <= 2 && closed.visibility === 'hidden',
    'data-open=' + closed.dataOpen + ' translateX=' + closed.x + ' 抽屉宽=' + closed.width + ' visibility=' + closed.visibility
  )
  const mid = {}
  await evaluate('window.__p.startRec()')
  await swipe(59, 299, 420, {
    onMid: async () => {
      mid.state = await evaluate('window.__p.state()')
      mid.samples = await evaluate('window.__p.stopRec()')
    },
  })
  const open = await settled(560)
  const samples = (mid.samples || []).filter((item) => item && item.x !== null)
  const xs = samples.map((item) => item.x)
  const monotonic = xs.every((value, index) => index === 0 || value >= xs[index - 1] - 0.01)
  const moved = xs.length ? xs[xs.length - 1] - xs[0] : 0
  record(
    'T1 左半屏起手 x=59 右滑 240(>130) → 抽屉打开（data-open=true / translateX=0）',
    open.dataOpen === 'true' && Math.abs(open.x) <= 2 && Math.abs(open.rectLeft) <= 2 && open.visibility === 'visible',
    'data-open=' + open.dataOpen + ' translateX=' + open.x + ' rectLeft=' + open.rectLeft + ' visibility=' + open.visibility + ' maskOpacity=' + open.maskOpacity
  )
  record(
    'T1 跟手没回退：' + samples.length + ' 帧 rAF 单调跟手、未提交时 data-open 全为 false',
    samples.length >= 5 && monotonic && moved > 80 && samples.every((item) => item.dataOpen === 'false') && mid.state && mid.state.dataOpen === 'false',
    'x:' + (xs[0] === undefined ? 'null' : xs[0]) + '→' + (xs.length ? xs[xs.length - 1] : 'null') + '（跟手 ' + Math.round(moved) + 'px）单调=' + monotonic + ' 中途 data-open=' + (mid.state ? mid.state.dataOpen : 'null') + ' 中途 translateX=' + (mid.state ? mid.state.x : 'null')
  )
  await shot('pointer-mode-T1-open.png')
  await swipe(200, 5, 420)
  const closedAgain = await settled(560)
  const focus = await evaluate('(() => { const area = document.querySelector("textarea"); if (!area) return { ok: false }; area.focus(); return { ok: document.activeElement === area, maskPointerEvents: window.__p.state().maskPointerEvents } })()')
  record(
    'T1 右半屏起手 x=200 左滑 195(>130) → 关闭且对话窗可交互',
    closedAgain.dataOpen === 'false' && roundedDiff(closedAgain.x, -(closedAgain.width || 300)) <= 2 && closedAgain.visibility === 'hidden' && closedAgain.maskPointerEvents === 'none' && focus.ok === true,
    'data-open=' + closedAgain.dataOpen + ' translateX=' + closedAgain.x + ' visibility=' + closedAgain.visibility + ' 遮罩 pointer-events=' + closedAgain.maskPointerEvents + ' textarea 可聚焦=' + JSON.stringify(focus)
  )
  await swipe(59, 179, 420)
  const short = await settled(560)
  record(
    'T1 右滑 120(<130) → 保持关闭并回弹',
    short.dataOpen === 'false' && roundedDiff(short.x, -(short.width || 300)) <= 2 && short.visibility === 'hidden',
    'data-open=' + short.dataOpen + ' translateX=' + short.x + ' visibility=' + short.visibility
  )
  await swipe(195, 345, 420)
  const edge = await settled(520)
  await swipe(250, 388, 420)
  const right = await settled(520)
  record(
    'T1 起手区边界照旧：x=195（正好半屏，不算左半屏）右滑 150 与 x=250 右滑 138 → 都不打开',
    edge.dataOpen === 'false' && right.dataOpen === 'false' && edge.visibility === 'hidden' && right.visibility === 'hidden',
    'x=195 → data-open=' + edge.dataOpen + '/translateX=' + edge.x + '；x=250 → data-open=' + right.dataOpen + '/translateX=' + right.x + '（两段位移都 > 130，只可能被起手区挡住）'
  )
  await swipe(59, 299, 420)
  const reopened = await settled(520)
  await swipe(190, 0, 420)
  const leftZone = await settled(520)
  record(
    'T1 抽屉打开时左半屏 x=190 左滑 190(>130) → 起手区不符，仍保持打开',
    reopened.dataOpen === 'true' && leftZone.dataOpen === 'true' && Math.abs(leftZone.x) <= 2,
    '划开=' + reopened.dataOpen + ' → 左滑后 data-open=' + leftZone.dataOpen + ' translateX=' + leftZone.x + ' visibility=' + leftZone.visibility
  )
  await swipe(200, 5, 420)
  const final = await settled(520)
  record(
    'T1 收尾：右半屏左滑再次关闭 + touch-action 不回退（抽屉 pan-y / 遮罩 none）',
    final.dataOpen === 'false' && roundedDiff(final.x, -(final.width || 300)) <= 2 && final.touchAction === 'pan-y' && final.maskTouchAction === 'none',
    'data-open=' + final.dataOpen + ' translateX=' + final.x + ' drawer touch-action=' + final.touchAction + ' mask touch-action=' + final.maskTouchAction
  )
  if (!ctx.inSession) {
    record('T1 竖向滑动只滚列表', 'skip', '夹具没进到种子会话，拿不到可滚的消息列表')
  } else {
    const ready = await evaluate('(() => { const list = window.__p.list(); if (!list) return null; const room = list.scrollHeight - list.clientHeight; list.scrollTop = Math.round(room / 2); return { top: Math.round(list.scrollTop), room: Math.round(room) } })()')
    await sleep(400)
    await verticalSwipe(195, 620, -300, 20)
    const vertical = await settled(450)
    const after = await evaluate('(() => { const list = window.__p.list(); return list ? Math.round(list.scrollTop) : null })()')
    const scrolled = ready && after !== null ? after - ready.top : 0
    record(
      'T1 竖向滑动 dy=-300/dx=+20 → 抽屉不打开、消息列表照常滚（+' + scrolled + 'px）',
      vertical.dataOpen === 'false' && vertical.visibility === 'hidden' && roundedDiff(vertical.x, -(vertical.width || 300)) <= 2 && scrolled >= 100,
      'data-open=' + vertical.dataOpen + ' translateX=' + vertical.x + ' scrollTop ' + (ready ? ready.top : 'null') + '→' + after + '（可滚 ' + (ready ? ready.room : 'null') + 'px）'
    )
  }
  const errors = cleanErrors()
  record('T1 控制台 0 报错', errors.length === 0, errors.length ? errors.join(' | ') : '无 error / warning')
}

const runT2 = async (ctx) => {
  const flags = await evaluate('window.__p.flags()')
  const closed = await evaluate('window.__p.state()')
  record(
    'T2 读数：宽窗 1280 + 触屏（mobileLayout=false / touchInput=true / 抽屉仍挂载）',
    flags.innerWidth === 1280 && flags.mobileLayout === false && flags.touchInput === true && closed.drawerExists === true,
    JSON.stringify(flags) + ' 初始抽屉=' + JSON.stringify({ dataOpen: closed.dataOpen, x: closed.x, width: closed.width })
  )
  await swipe(100, 600, 400)
  const open = await settled(560)
  record(
    'T2 右滑 500(>1/3 视口宽=' + Math.round(1280 / 3) + ') → 抽屉打开（证明不是按宽度关的）',
    open.dataOpen === 'true' && Math.abs(open.x) <= 2 && Math.abs(open.rectLeft) <= 2,
    'data-open=' + open.dataOpen + ' translateX=' + open.x + ' rectLeft=' + open.rectLeft + ' 抽屉宽=' + open.width + ' maskOpacity=' + open.maskOpacity
  )
  await shot('pointer-mode-T2-wide-touch-open.png')
  await swipe(900, 400, 400)
  const closedAgain = await settled(560)
  record(
    'T2 右半屏左滑 500 → 关闭（宽屏触屏的关闭方向同样有效）',
    closedAgain.dataOpen === 'false' && roundedDiff(closedAgain.x, -(closedAgain.width || 300)) <= 2 && closedAgain.visibility === 'hidden',
    'data-open=' + closedAgain.dataOpen + ' translateX=' + closedAgain.x + ' visibility=' + closedAgain.visibility
  )
  const entry = await evaluate('window.__p.button("打开边栏")')
  if (entry && entry.found) await (async () => { await touchStart(entry.cx, entry.cy); await sleep(70); await touchEnd(); await sleep(520) })()
  const byButton = await settled(560)
  record(
    'T2 三条杠在触屏宽窗下同样可见可点（点完抽屉真的打开）',
    !!entry && entry.found === true && entry.visible === true && byButton.dataOpen === 'true',
    '按钮=' + JSON.stringify(entry) + ' 点完 data-open=' + byButton.dataOpen + ' translateX=' + byButton.x
  )
  const errors = cleanErrors()
  record('T2 控制台 0 报错', errors.length === 0, errors.length ? errors.join(' | ') : '无 error / warning')
}

const runM1 = async (ctx) => {
  const combo = ctx.combo
  const flags = await evaluate('window.__p.flags()')
  const closed = await evaluate('window.__p.state()')
  const entry0 = await evaluate('window.__p.button("打开边栏")')
  record(
    'M1 读数：窄窗 700（<768 走抽屉形态）+ 鼠标（touchInput=false）',
    // 宿主可能是带触摸屏的笔记本：只认 (hover:none) and (pointer:coarse) 这个应用真正读的口径
    flags.innerWidth === 700 && flags.mobileLayout === true && flags.touchInput === false,
    JSON.stringify(flags)
  )
  record(
    'M1 抽屉形态仍在：抽屉元素挂载 + 三条杠存在（关手势没把入口一起关掉）',
    closed.drawerExists === true && entry0.found === true && entry0.visible === true,
    'drawerExists=' + closed.drawerExists + ' data-open=' + closed.dataOpen + ' translateX=' + closed.x + ' 三条杠=' + JSON.stringify(entry0)
  )
  const reqBefore = requests.length
  const spot = await evaluate('window.__p.dragTarget()')
  const dragFrom = Math.max(60, spot.x - 220)
  const dragTo = dragFrom + 400
  const closedX = -(closed.width || 300)
  const mid = {}
  await evaluate('window.__p.startRec()')
  await mouseDrag(dragFrom, dragTo, spot.y, { onMid: async () => { mid.state = await evaluate('window.__p.state()') } })
  const samples = await evaluate('window.__p.stopRec()')
  const after = await settled(420)
  const frames = (samples || []).filter((item) => item && item.x !== null)
  const stuckAtClosed = frames.every((item) => Math.abs(item.x - closedX) <= 0.5)
  const noDragging = frames.every((item) => String(item.classes || '').indexOf('dragging') === -1)
  record(
    'M1 鼠标右滑 ' + (dragTo - dragFrom) + '(>1/3 视口宽=' + Math.round((combo ? combo.width : 700) / 3) + ') → 抽屉不打开',
    after.dataOpen === 'false' && after.visibility === 'hidden' && roundedDiff(after.x, closedX) <= 2,
    '起手 (' + dragFrom + ',' + spot.y + ') → (' + dragTo + ',' + spot.y + ')；data-open=' + after.dataOpen + ' translateX=' + after.x + '（关闭位=' + closedX + '）visibility=' + after.visibility
  )
  record(
    'M1 全程没有半开跟手：' + frames.length + ' 帧 translateX 全停在关闭位、无 dragging 类、遮罩 opacity=0',
    frames.length >= 3 && stuckAtClosed && noDragging && after.maskOpacity === '0' && mid.state && Math.abs(mid.state.x - closedX) <= 0.5,
    '帧数=' + frames.length + ' 全停关闭位=' + stuckAtClosed + ' 无 dragging 类=' + noDragging + ' 遮罩 opacity=' + after.maskOpacity + ' 中途读数=' + JSON.stringify(mid.state && { x: mid.state.x, dataOpen: mid.state.dataOpen, classes: mid.state.classes, maskOpacity: mid.state.maskOpacity })
  )
  record(
    'M1 鼠标拖动没有副作用：body.user-select 未被改写，正文照常能被选中',
    after.bodyUserSelect !== 'none' && after.selectionLength > 0,
    'user-select=' + after.bodyUserSelect + ' 选中字符数=' + after.selectionLength
  )
  await evaluate('(() => { document.getSelection && document.getSelection().removeAllRanges(); return true })()')
  record('M1 鼠标拖动期间零请求（没有偷偷发消息）', requests.length === reqBefore, '请求数 ' + reqBefore + '→' + requests.length)
  const entry = await evaluate('window.__p.button("打开边栏")')
  if (entry && entry.found) await mouseClick(entry.cx, entry.cy)
  const opened = await settled(560)
  record(
    'M1 三条杠可见可点：真鼠标点击 → 抽屉真的打开（translateX=0）',
    entry.found === true && entry.visible === true && entry.disabled === false && entry.width >= 24 && opened.dataOpen === 'true' && Math.abs(opened.x) <= 2 && opened.maskPointerEvents === 'auto',
    '按钮=' + JSON.stringify(entry) + ' 点完 data-open=' + opened.dataOpen + ' translateX=' + opened.x + ' visibility=' + opened.visibility + ' 遮罩 pointer-events=' + opened.maskPointerEvents
  )
  await shot('pointer-mode-M1-hamburger-open.png')
  await mouseClick((combo ? combo.width : 700) - 40, 320)
  const closedByMask = await settled(560)
  record(
    'M1 点遮罩仍能关闭（鼠标）+ touch-action 不回退（抽屉 pan-y / 遮罩 none）',
    closedByMask.dataOpen === 'false' && roundedDiff(closedByMask.x, closedX) <= 2 && closedByMask.visibility === 'hidden' && closedByMask.touchAction === 'pan-y' && closedByMask.maskTouchAction === 'none',
    'data-open=' + closedByMask.dataOpen + ' translateX=' + closedByMask.x + ' visibility=' + closedByMask.visibility + ' drawer=' + closedByMask.touchAction + ' mask=' + closedByMask.maskTouchAction
  )
  const entry2 = await evaluate('window.__p.button("打开边栏")')
  if (entry2 && entry2.found) {
    await mouseClick(entry2.cx, entry2.cy)
    await settled(400)
    const collapse = await evaluate('window.__p.button("收起边栏")')
    if (collapse && collapse.found) await mouseClick(collapse.cx, collapse.cy)
  }
  const collapsedByButton = await settled(560)
  record(
    'M1 抽屉内的收起按钮也能关（第二条不用手势的退路）',
    collapsedByButton.dataOpen === 'false' && roundedDiff(collapsedByButton.x, closedX) <= 2,
    'data-open=' + collapsedByButton.dataOpen + ' translateX=' + collapsedByButton.x + ' visibility=' + collapsedByButton.visibility
  )
  const errors = cleanErrors()
  record('M1 控制台 0 报错', errors.length === 0, errors.length ? errors.join(' | ') : '无 error / warning')
}

/** 桌面布局（≥768）+ 鼠标：右滑必须毫无反应，入口是常驻侧栏 / 收起后的展开按钮 */
const runWideMouse = async (ctx) => {
  const combo = ctx.combo
  const tag = combo.key
  const flags = await evaluate('window.__p.flags()')
  const state = await evaluate('window.__p.state()')
  record(
    tag + ' 读数：宽窗 ' + combo.width + ' + 鼠标 → 无常驻抽屉元素、侧栏可见（历史对话一直看得见）',
    flags.innerWidth === combo.width && flags.mobileLayout === false && flags.touchInput === false && state.drawerExists === false && state.siderVisible === true,
    JSON.stringify(flags) + ' drawerExists=' + state.drawerExists + ' 侧栏可见=' + state.siderVisible
  )
  await mouseDrag(100, 100 + (combo.width - 300), Math.round(combo.height * 0.5))
  const after = await evaluate('window.__p.state()')
  const openAnywhere = await evaluate('Array.prototype.slice.call(document.querySelectorAll("[data-open]")).filter((n) => n.getAttribute("data-open") === "true").length')
  record(
    tag + ' 鼠标右滑 ' + (combo.width - 300) + ' → 状态完全不变（无抽屉元素、也没有任何 data-open=true）',
    after.drawerExists === false && after.siderVisible === true && openAnywhere === 0,
    'drawerExists=' + after.drawerExists + ' 侧栏可见=' + after.siderVisible + ' data-open=true 元素数=' + JSON.stringify(openAnywhere)
  )
  const collapseBtn = await evaluate('window.__p.button("收起边栏")')
  if (collapseBtn && collapseBtn.found) await mouseClick(collapseBtn.cx, collapseBtn.cy)
  const afterCollapse = await evaluate('window.__p.state()')
  const expandBtn = await evaluate('window.__p.button("打开边栏")')
  if (expandBtn && expandBtn.found) await mouseClick(expandBtn.cx, expandBtn.cy)
  const afterExpand = await evaluate('window.__p.state()')
  record(
    tag + ' 宽窗鼠标入口可用：收起边栏 → 展开边栏 往返后侧栏仍在（历史对话永远点得开）',
    collapseBtn.found === true && afterCollapse.siderVisible === false && expandBtn.found === true && expandBtn.visible === true && afterExpand.siderVisible === true,
    '收起按钮=' + JSON.stringify(collapseBtn) + ' 收起后侧栏可见=' + afterCollapse.siderVisible + ' 展开按钮=' + JSON.stringify(expandBtn) + ' 展开后侧栏可见=' + afterExpand.siderVisible
  )
  const errors = cleanErrors()
  record(tag + ' 控制台 0 报错', errors.length === 0, errors.length ? errors.join(' | ') : '无 error / warning')
}

const RUNNERS = { T1: runT1, T2: runT2, M1: runM1, M1W: runWideMouse, M2: runWideMouse }

const reportPayload = (ok, error) => ({
  ok: ok,
  error: error === undefined ? null : String(error),
  generatedAt: new Date().toISOString(),
  dist: DIST,
  expectedBundle: EXPECTED_JS,
  url: URL,
  cdpBase: CDP_BASE,
  profiles: profiles,
  mockRequests: requests.length,
  combos: COMBOS.map((combo) => ({ key: combo.key, label: combo.label, width: combo.width, height: combo.height, touch: combo.touch })),
  checks: checks,
  consoleErrors: consoleErrors,
  edgeStderr: edgeStderr.join('').slice(-2000),
})
const fail = (error) => {
  log('RESULT ' + JSON.stringify({ ok: false, error: String(error), checks: checks.length }))
  try { writeFileSync(REPORT, JSON.stringify(reportPayload(false, error), null, 2)) } catch (e) {}
  try { ws && ws.close() } catch (e) {}
  try { browser && browser.kill() } catch (e) {}
  try { mock.close() } catch (e) {}
  process.exit(1)
}

let staticServer = null
const main = async () => {
  if (!existsSync(DIST)) fail('产物目录不存在：' + DIST)
  if (!EXPECTED_JS) fail('dist/index.html 里找不到 main.*.js，无法断言产物新鲜度')
  staticServer = await serve()
  for (let index = 0; index < COMBOS.length; index += 1) {
    const combo = COMBOS[index]
    log('\n========== ' + combo.key + ' ' + combo.label + ' ==========')
    const ctx = await openCombo(combo, index)
    try {
      await RUNNERS[combo.key](ctx)
    } finally {
      await closeBrowser()
    }
  }
  const counts = summarize()
  writeFileSync(REPORT, JSON.stringify(reportPayload(counts.failed === 0, null), null, 2))
  log('RESULT ' + JSON.stringify({ ok: counts.failed === 0, passed: counts.passed, failed: counts.failed, skipped: counts.skipped, total: counts.total, bundle: EXPECTED_JS, failedNames: checks.filter((item) => item.status === 'fail').map((item) => item.name), report: REPORT }))
  try { staticServer.closeAllConnections && staticServer.closeAllConnections() } catch (error) {}
  try { staticServer.close() } catch (error) {}
  try { mock.close() } catch (error) {}
  process.exit(counts.failed === 0 ? 0 : 1)
}

main().catch((error) => fail(error && error.stack ? error.stack : error))
