/**
 * 手机端抽屉手势 E2E（CDP 驱动 Edge，真触摸序列 Input.dispatchTouchEvent）。
 *
 * 视口 390x844 dpr2。口径（实现见 src/components/sider/swipeGesture.ts）：
 * - 拉开：起手点必须落在**左半屏**（x < 0.5*视口宽 = 195），向右滑；
 * - 收回：起手点必须落在**右半屏**（x >= 195），向左滑（左半屏左滑**不会**返回）；
 * - 两者都在松手时按横向位移**严格大于**视口宽度 1/3（130）提交，否则回弹。
 *
 * 覆盖：1 左半屏起手 x=58 右滑 240 开 / 1b 跟手（rAF 采样，未提交时 data-open 仍为 false）/ 1c 起手区几何
 *       / 4 右半屏左滑 195 关且对话窗可交互 / 2 右滑 120 回弹 / 3 分界线 x=195 与右半屏 x=250 右滑都不开
 *       / 5 右半屏左滑 120 保持打开 / 5b 左半屏 x=190 左滑 190（>130）仍保持打开
 *       / 6 竖向滑动不打开且列表照常滚 / 7 控制台 0 报错。
 * 夹具（进种子会话）失败时，依赖它的用例一律 SKIP，不把 null 当 PASS/FAIL。
 *
 * 用法：node _shots/gesture-check.mjs [--dist=目录] [--port=8097] [--cdp=9240] [--serve-only] [--allow-dist]
 * 产物：_shots/gesture-report.json、_shots/gesture-0*.png
 * 只读本地静态产物，不调用任何服务商 API、不需要 API Key。
 */
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
const SERVE_ONLY = argv.includes('--serve-only')
const ALLOW_DIST = argv.includes('--allow-dist')
const DIST = path.resolve(argValue('dist', path.join(HERE, 'gesture-dist')))
const PROFILE = path.join(HERE, 'gesture-e2e-profile')
const REPORT = path.join(HERE, 'gesture-report.json')
const EDGE = argValue('edge', path.join('C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
const PORT = Number(argValue('port', '8097'))
const CDP = Number(argValue('cdp', '9240'))
const URL = 'http://127.0.0.1:' + PORT + '/'
const SHARED_DIST = [path.join(ROOT, 'official-chat-demo', 'dist'), path.join(ROOT, 'android', 'assets', 'www')]

const TITLE = '手势自检会话'
const VW = 390
const VH = 844
/** 半屏分界（0.5 视口宽）与提交阈值（1/3 视口宽，严格大于） */
const START_LIMIT = VW * 0.5
const COMMIT = VW / 3
/** 起手点：左半屏正例、贴近分界线的左半屏反例、分界线本身、右半屏 */
const ZONE_IN = Math.round(VW * 0.15)
const ZONE_LEFT = Math.round(VW * 0.487)
const ZONE_OUT_NEAR = VW / 2
const ZONE_OUT_RIGHT = Math.round(VW * 0.64)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const log = (...parts) => console.log(...parts)

const checks = []
const consoleErrors = []
const edgeStderr = []

/** pass 可以是 true / false / 'skip'；SKIP 不计入失败，但要如实进报告 */
const record = (name, pass, detail) => {
  const status = pass === 'skip' ? 'skip' : pass === true ? 'pass' : 'fail'
  checks.push({ name, status, detail })
  log((status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL') + '  ' + name + ' :: ' + detail)
  return status
}
const skip = (name, reason) => record(name, 'skip', reason)

/* ---------------- 静态服务（只服务 --dist 指定目录） ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

let staticServer = null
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
        if (statSync(target).isDirectory()) {
          target = path.join(target, 'index.html')
        }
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

/* ---------------- CDP ---------------- */
let ws = null
let send = null
let browser = null

const connect = async () => {
  let target = null
  for (let attempt = 0; attempt < 40 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + CDP + '/json/list')
      const list = await response.json()
      target = list.find((item) => item.type === 'page')
    } catch (error) {
      // 端口还没起来
    }
    if (!target) {
      await sleep(400)
    }
  }
  if (!target) {
    throw new Error('CDP 端口未就绪：' + CDP + '（Edge 是否起来？看报告里的 edgeStderr）')
  }
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const pending = new Map()
  let nextId = 0
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      consoleErrors.push('exception: ' + details.text + ' ' + ((details.exception && details.exception.description) || ''))
      return
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const type = message.params.type
      const text = message.params.args.map((arg) => arg.value || arg.description || '').join(' ')
      if (type === 'error' || type === 'warning') {
        consoleErrors.push('console.' + type + ': ' + text)
      }
      return
    }
    if (message.method === 'Log.entryAdded') {
      const entry = message.params.entry
      if (entry.level === 'error') {
        consoleErrors.push('log.error: ' + entry.text + ' ' + (entry.url || ''))
      }
    }
  })
  send = (method, params) =>
    new Promise((resolve) => {
      const id = (nextId += 1)
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params: params || {} }))
    })
}

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  const exception = message.result && message.result.exceptionDetails
  if (exception) {
    return { __error: (exception.exception && exception.exception.description) || exception.text }
  }
  return message.result && message.result.result ? message.result.result.value : undefined
}

/** 轮询一个返回布尔值的表达式 */
const waitFor = async (expression, timeoutMs) => {
  const deadline = Date.now() + (timeoutMs || 8000)
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) {
      return true
    }
    await sleep(120)
  }
  return false
}

const shot = async (name) => {
  const message = await send('Page.captureScreenshot', { format: 'png' })
  const data = message.result && message.result.data
  if (!data) {
    return null
  }
  writeFileSync(path.join(HERE, name), Buffer.from(data, 'base64'))
  return name
}

/* ---------------- 真触摸序列 ---------------- */
const touchPoint = (x, y) => [
  { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, radiusX: 12, radiusY: 12, force: 1, id: 1 },
]
const touchStart = (x, y) => send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoint(x, y) })
const touchMove = (x, y) => send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoint(x, y) })
const touchEnd = () => send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

/** 横滑：分段派发；onMid 在到达 stopAt 进度时回调（此时手指还没抬起） */
const swipe = async (x0, x1, y, options) => {
  const opts = options || {}
  const steps = opts.steps || 14
  const stepMs = opts.stepMs || 16
  const stopAt = opts.stopAt || 1
  await touchStart(x0, y)
  await sleep(stepMs)
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps
    if (progress > stopAt) {
      break
    }
    await touchMove(x0 + (x1 - x0) * progress, y)
    await sleep(stepMs)
  }
  if (opts.onMid) {
    await opts.onMid()
  }
  await touchEnd()
}

/** 竖滑：起点仍在中间横向区间内 */
const verticalSwipe = async (x0, y0, dy, dx, options) => {
  const opts = options || {}
  const steps = opts.steps || 12
  const stepMs = opts.stepMs || 16
  await touchStart(x0, y0)
  await sleep(stepMs)
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps
    await touchMove(x0 + dx * progress, y0 + dy * progress)
    await sleep(stepMs)
  }
  await touchEnd()
}

/* ---------------- 页面内探针（按类名前缀找元素，哈希后缀无所谓） ---------------- */
const HELPERS = [
  'window.__g = {}',
  // 'matrix(...)' / 'matrix3d(...)' 都取 x 平移
  'window.__g.readX = (text) => { if (!text || text === "none") return null; const values = text.slice(text.indexOf("(") + 1, -1).split(",").map(Number); const x = values.length === 16 ? values[12] : values[4]; return typeof x === "number" && isFinite(x) ? Math.round(x * 100) / 100 : null }',
  // 抽屉：类名首个 token 形如 drawer-xxxxxx；遮罩是 drawerMask-xxxxxx（含 mask），必须排除
  'window.__g.drawer = () => { const nodes = Array.prototype.slice.call(document.querySelectorAll("div")); return nodes.filter((node) => { const cls = String(node.className || ""); const first = cls.split(" ")[0]; return first.indexOf("drawer-") === 0 && cls.toLowerCase().indexOf("mask") === -1 })[0] || null }',
  // 遮罩：首个 token 形如 drawerMask-xxxxxx
  'window.__g.mask = () => { const nodes = Array.prototype.slice.call(document.querySelectorAll("div")); return nodes.filter((node) => { const cls = String(node.className || ""); const first = cls.split(" ")[0].toLowerCase(); return first.indexOf("drawermask-") === 0 || (first.indexOf("drawer") === 0 && first.indexOf("mask") > 0) })[0] || null }',
  // 消息列表滚动容器：MessageList 的 .scroll-xxxxxx（取可滚动的那个）
  'window.__g.list = () => { const nodes = Array.prototype.slice.call(document.querySelectorAll("div")); const found = nodes.filter((node) => { const first = String(node.className || "").split(" ")[0]; return first.indexOf("scroll-") === 0 || first.indexOf("scroll_") === 0 }); const room = found.filter((node) => node.scrollHeight > node.clientHeight + 4); return (room.length ? room : found)[0] || null }',
  'window.__g.listClass = () => { const list = window.__g.list(); return list ? String(list.className).split(" ")[0] : null }',
  // 侧栏会话行：SessionItem 的 .item-xxxxxx（注意它是 div，不是 button）
  'window.__g.sideItems = () => { const nodes = Array.prototype.slice.call(document.querySelectorAll("div")); return nodes.filter((node) => String(node.className || "").split(" ")[0].indexOf("item-") === 0).map((node) => { const box = node.getBoundingClientRect(); return { text: String(node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40), left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) } }) }',
  'window.__g.clickItem = (title) => { const nodes = Array.prototype.slice.call(document.querySelectorAll("div")); const hit = nodes.filter((node) => { const first = String(node.className || "").split(" ")[0]; return first.indexOf("item-") === 0 && String(node.textContent || "").indexOf(title) >= 0 })[0]; if (!hit) return false; hit.click(); return true }',
  // 起手区：从屏幕中心点往上找到第一个「不满高」的祖先，它的宽度就是手势可用宽度
  'window.__g.centerBox = () => { const hit = document.elementFromPoint(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2)); if (!hit) return null; let node = hit; let best = null; while (node && node !== document.body) { const box = node.getBoundingClientRect(); const full = box.top <= 2 && box.bottom >= window.innerHeight - 2; if (!full && box.width > 40) { best = { width: Math.round(box.width), left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) }; break } node = node.parentElement } return best }',
  'window.__g.state = () => { const drawer = window.__g.drawer(); const mask = window.__g.mask(); const list = window.__g.list(); const computed = drawer ? getComputedStyle(drawer).transform : null; const box = drawer ? drawer.getBoundingClientRect() : null; return { dataOpen: drawer ? drawer.getAttribute("data-open") : null, x: window.__g.readX(computed), inline: drawer ? drawer.style.transform : null, computed: computed, rectLeft: box ? Math.round(box.left * 100) / 100 : null, rectRight: box ? Math.round(box.right * 100) / 100 : null, width: box ? Math.round(box.width) : null, classes: drawer ? Array.prototype.slice.call(drawer.classList) : [], transition: drawer ? getComputedStyle(drawer).transitionDuration : null, visibility: drawer ? getComputedStyle(drawer).visibility : null, maskOpacity: mask ? getComputedStyle(mask).opacity : null, maskPointerEvents: mask ? getComputedStyle(mask).pointerEvents : null, listClass: list ? String(list.className).split(" ")[0] : null, listTop: list ? Math.round(list.scrollTop) : null, listRoom: list ? Math.round(list.scrollHeight - list.clientHeight) : null, textarea: !!document.querySelector("textarea") } }',
  // rAF 采样器：拖动途中每帧快照一次（跟手位移写在 rAF 里，必须异步采）
  'window.__g.startRec = () => { window.__rec = { samples: [], raf: 0, stopped: false }; const tick = () => { if (!window.__rec || window.__rec.stopped) return; const snap = window.__g.state(); window.__rec.samples.push({ t: Math.round(performance.now()), x: snap.x, left: snap.rectLeft, dataOpen: snap.dataOpen, transition: snap.transition }); window.__rec.raf = requestAnimationFrame(tick) }; window.__rec.raf = requestAnimationFrame(tick); return true }',
  'window.__g.stopRec = () => { if (!window.__rec) return []; window.__rec.stopped = true; cancelAnimationFrame(window.__rec.raf); const out = window.__rec.samples; window.__rec = null; return out }',
  'window.__ev = { touchstart: 0, touchmove: 0, touchend: 0, pointerdown: 0, click: 0 }',
  'window.__g.reset = () => { window.__ev = { touchstart: 0, touchmove: 0, touchend: 0, pointerdown: 0, click: 0 }; return true }',
  '["touchstart", "touchmove", "touchend", "pointerdown", "click"].forEach((type) => { document.addEventListener(type, () => { window.__ev[type] += 1 }, true) })',
].join(';')

const installHelpers = async () => evaluate(HELPERS)

/* ---------------- 种子数据 ---------------- */
const PROVIDER = {
  id: 'deepseek-official',
  name: 'DeepSeek 官方',
  protocol: 'anthropic',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'sk-gesture-e2e-not-a-real-key',
  models: ['deepseek-flash', 'deepseek-v4-pro'],
  model: 'deepseek-flash',
  search: true,
  vision: true,
  thinking: false,
  params: {},
  builtin: true,
}

const seedLocalStorage =
  'try { localStorage.setItem("chat-demo:providers", ' +
  JSON.stringify(JSON.stringify([PROVIDER])) +
  '); localStorage.setItem("chat-demo:providers-schema", "3"); localStorage.setItem("chat-demo:active-provider", "deepseek-official"); localStorage.setItem("chat-demo:theme-preference", "light"); localStorage.removeItem("chat-demo:api-key") } catch (error) {}'

const buildSeed = () => {
  const base = Date.now() - 600000
  const messages = []
  for (let index = 0; index < 40; index += 1) {
    messages.push({
      id: 'g-' + index + '-u',
      role: 'user',
      content: '第 ' + (index + 1) + ' 个问题：' + '问'.repeat(80),
      files: [],
      createdAt: base + index * 1000,
    })
    messages.push({
      id: 'g-' + index + '-a',
      role: 'assistant',
      createdAt: base + index * 1000 + 500,
      model: null,
      prefix: false,
      status: 'done',
      blocks: [{ type: 'text', text: '第 ' + (index + 1) + ' 个回答：' + '答'.repeat(160) }],
    })
  }
  return { id: 'gesture-seed', title: TITLE, createdAt: base, updatedAt: base + 40000, messages }
}

const seedExpression = (() => {
  const session = JSON.stringify(buildSeed())
  return (
    '(async () => { const session = ' + session + ';' +
    ' const open = () => new Promise((resolve, reject) => { const request = indexedDB.open("chat-demo"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error("blocked")) });' +
    ' try { const db = await open(); const tx = db.transaction(["sessions", "sessionSummaries"], "readwrite");' +
    ' tx.objectStore("sessions").put(session);' +
    ' tx.objectStore("sessionSummaries").put({ id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt });' +
    ' await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error) });' +
    ' db.close(); return true } catch (error) { return "seed-error: " + String(error) } })()'
  )
})()

/** 读回种子，确认应用启动时没有把空列表写回去 */
const readBackExpression =
  '(async () => { try { const db = await new Promise((resolve, reject) => { const request = indexedDB.open("chat-demo"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) });' +
  ' const tx = db.transaction(["sessionSummaries"], "readonly"); const all = await new Promise((resolve, reject) => { const request = tx.objectStore("sessionSummaries").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) });' +
  ' db.close(); return { count: all.length, titles: all.map((item) => item.title) } } catch (error) { return { error: String(error) } } })()'

/* ---------------- 报告 ---------------- */
const reportPayload = (ok, error) => ({
  ok,
  error: error === undefined ? null : error,
  generatedAt: new Date().toISOString(),
  dist: DIST,
  url: URL,
  cdpPort: CDP,
  viewport: { width: VW, height: VH, deviceScaleFactor: 2, mobile: true, touch: true },
  thresholds: { startZone: 'open: left half (x < 0.5 * innerWidth); close: right half (x >= 0.5 * innerWidth)', startLimitPx: START_LIMIT, commitPx: COMMIT, commitRule: 'strictly greater than 1/3 * innerWidth', starts: { in: ZONE_IN, leftNearBoundary: ZONE_LEFT, boundary: ZONE_OUT_NEAR, outRight: ZONE_OUT_RIGHT } },
  checks,
  consoleErrors,
  edgeStderr: edgeStderr.join(''),
})

const fail = (error) => {
  log('RESULT ' + JSON.stringify({ ok: false, error: String(error), checks: checks.length }))
  try {
    writeFileSync(REPORT, JSON.stringify(reportPayload(false, String(error)), null, 2))
  } catch (writeError) {
    // 报告写不进去也不能掩盖原始错误
  }
  try { ws && ws.close() } catch (error) {}
  try { browser && browser.kill() } catch (error) {}
  try { staticServer && staticServer.close() } catch (error) {}
  process.exit(1)
}

/** 不依赖浏览器的自检 */
const serveOnly = async () => {
  if (!existsSync(DIST)) {
    fail('产物目录不存在：' + DIST + '（用 --dist= 指定）')
    return
  }
  staticServer = await serve()
  const pick = (target) =>
    new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: PORT, path: target, method: 'GET' }, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { body += chunk })
        response.on('end', () => resolve({ status: response.statusCode || 0, body }))
      })
      request.on('error', reject)
      request.end()
    })
  const index = await pick('/')
  record('S1 静态服务返回 index.html', index.status === 200 && index.body.indexOf('<div id="root">') >= 0, 'GET / → ' + index.status)
  const refs = []
  const matcher = /(?:src|href)="([^"]+)"/g
  let match = matcher.exec(index.body)
  while (match) {
    if (/\.(js|css)$/.test(match[1])) {
      refs.push(match[1])
    }
    match = matcher.exec(index.body)
  }
  for (const ref of refs) {
    const asset = await pick('/' + ref)
    record('S2 资源可加载 ' + ref, asset.status === 200 && asset.body.length > 100, 'GET /' + ref + ' → ' + asset.status + ' ' + asset.body.length + 'B')
  }
  const traversal = await pick('/%2e%2e/package.json')
  record('S3 目录穿越被挡', traversal.status === 403, 'GET /%2e%2e/package.json → ' + traversal.status)
  const counts = summarize()
  writeFileSync(REPORT, JSON.stringify(reportPayload(counts.failed === 0, null), null, 2))
  log('RESULT ' + JSON.stringify({ mode: 'serve-only', ok: counts.failed === 0, passed: counts.passed, failed: counts.failed, skipped: counts.skipped, total: counts.total, report: REPORT }))
  staticServer.closeAllConnections && staticServer.closeAllConnections()
  staticServer.close()
  process.exit(counts.failed === 0 ? 0 : 1)
}

const summarize = () => ({
  passed: checks.filter((item) => item.status === 'pass').length,
  failed: checks.filter((item) => item.status === 'fail').length,
  skipped: checks.filter((item) => item.status === 'skip').length,
  total: checks.length,
})

/* ---------------- 主流程 ---------------- */
const ensureDrawerClosed = async () => {
  const state = await evaluate('window.__g.state()')
  if (state && state.dataOpen === 'true') {
    await evaluate('(() => { const mask = window.__g.mask(); if (mask) mask.click(); return true })()')
    await sleep(450)
  }
  return evaluate('window.__g.state()')
}

/** 夹具：确认进到种子会话（消息列表容器出现）。失败时返回 ok:false + 诊断 */
const prepareSession = async () => {
  const routeNames = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (await evaluate('!!window.__g.list()')) {
      return { ok: true, detail: '已在会话页（启动即选中）；列表容器=' + (await evaluate('window.__g.listClass()')) }
    }
    // 1) 直接点会话行（SessionItem 是 div，程序化 click 不需要抽屉可见）
    const direct = await evaluate('window.__g.clickItem(' + JSON.stringify(TITLE) + ')')
    if (direct === true && (await waitFor('!!window.__g.list()', 6000))) {
      routeNames.push('直接点会话行')
      return { ok: true, detail: '路径=' + routeNames.join('→') + '；列表容器=' + (await evaluate('window.__g.listClass()')) + '；可滚=' + (await evaluate('window.__g.state().listRoom')) + 'px' }
    }
    // 2) 顶栏菜单按钮开抽屉再点
    const byButton = await evaluate('(() => { const button = document.querySelector(\'[class^="header-"] button\'); if (!button) return false; button.click(); return true })()')
    if (byButton === true) {
      await sleep(500)
      routeNames.push('顶栏菜单开抽屉')
      if ((await evaluate('window.__g.clickItem(' + JSON.stringify(TITLE) + ')')) === true && (await waitFor('!!window.__g.list()', 6000))) {
        return { ok: true, detail: '路径=' + routeNames.join('→') + '；列表容器=' + (await evaluate('window.__g.listClass()')) + '；可滚=' + (await evaluate('window.__g.state().listRoom')) + 'px' }
      }
    }
    // 3) 左半屏起手右滑开抽屉（顺便验证手势本身）
    await swipe(ZONE_IN, ZONE_IN + 240, 420)
    await sleep(500)
    routeNames.push('左半屏右滑开抽屉')
    if ((await evaluate('window.__g.clickItem(' + JSON.stringify(TITLE) + ')')) === true && (await waitFor('!!window.__g.list()', 6000))) {
      return { ok: true, detail: '路径=' + routeNames.join('→') + '；列表容器=' + (await evaluate('window.__g.listClass()')) + '；可滚=' + (await evaluate('window.__g.state().listRoom')) + 'px' }
    }
    const diag = await evaluate('JSON.stringify({ items: window.__g.sideItems(), listClass: window.__g.listClass(), sideTokens: Array.prototype.slice.call(document.querySelectorAll("div")).map((n) => String(n.className || "").split(" ")[0]).filter((t) => t.indexOf("item-") === 0 || t.indexOf("scroll-") === 0 || t.indexOf("drawer") === 0).slice(0, 12), text: String(document.body.innerText || "").slice(0, 160) })')
    log('夹具诊断（第 ' + (attempt + 1) + ' 次）：' + diag)
    if (attempt === 0) {
      await send('Page.navigate', { url: URL + '?gesture=retry' })
      await sleep(3500)
      await installHelpers()
    }
  }
  const diag = await evaluate('JSON.stringify({ items: window.__g.sideItems(), listClass: window.__g.listClass(), text: String(document.body.innerText || "").slice(0, 160) })')
  return { ok: false, detail: '进不到种子会话 / 消息列表容器缺失；诊断=' + diag }
}

const main = async () => {
  if (SERVE_ONLY) {
    await serveOnly()
    return
  }
  if (!existsSync(DIST)) {
    fail('产物目录不存在：' + DIST + '（用 --dist=<目录> 指定；默认 _shots/gesture-dist）')
    return
  }
  const shared = SHARED_DIST.find((item) => path.resolve(item) === DIST)
  if (shared && !ALLOW_DIST) {
    fail('拒绝服务共享产物目录 ' + shared + '：这是别人在维护的构建产物；换 --dist=<自己的目录>，确需覆盖再加 --allow-dist')
    return
  }
  try {
    rmSync(PROFILE, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    // 旧 profile 删不掉不影响
  }
  staticServer = await serve()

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
      '--disable-features=OverscrollHistoryNavigation,TouchpadOverscrollHistoryNavigation',
      '--overscroll-history-navigation=0',
      '--window-size=' + VW + ',' + VH,
      '--remote-debugging-port=' + CDP,
      '--user-data-dir=' + PROFILE,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  if (browser.stderr) {
    browser.stderr.on('data', (chunk) => { edgeStderr.push(String(chunk)) })
  }

  await connect()
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 2, mobile: true })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

  await send('Page.addScriptToEvaluateOnNewDocument', { source: seedLocalStorage })
  await send('Page.navigate', { url: URL })
  await sleep(2500)
  const seeded = await evaluate(seedExpression)
  if (seeded !== true) {
    fail('IndexedDB 种子写入失败：' + JSON.stringify(seeded))
    return
  }
  log('种子读回：' + JSON.stringify(await evaluate(readBackExpression)))
  await send('Page.navigate', { url: URL + '?gesture=1' })
  await sleep(3500)
  await installHelpers()
  log('消息列表容器：' + JSON.stringify(await evaluate('window.__g.listClass()')))
  log('侧栏会话行：' + JSON.stringify(await evaluate('JSON.stringify(window.__g.sideItems())')))

  // ---------- 夹具：进种子会话 ----------
  const prep = await prepareSession()
  record('准备：会话页可进入', prep.ok === true, prep.detail)
  const fixtureReady = prep.ok === true
  await sleep(300)
  const initial = await ensureDrawerClosed()
  await evaluate('window.__g.reset()')
  const shotChat = await shot('gesture-01-chat.png')
  log('初始状态：' + JSON.stringify(initial) + ' 截图=' + shotChat)
  // 几何必须在**抽屉关着**时量：开着量到的是抽屉自己的列表
  const geom = await evaluate('(function () { const box = window.__g.centerBox(); const list = window.__g.list(); const listBox = list ? list.getBoundingClientRect() : null; return { vw: window.innerWidth, vh: window.innerHeight, surface: box, listBox: listBox ? { top: Math.round(listBox.top), bottom: Math.round(listBox.bottom), width: Math.round(listBox.width) } : null, zoneLimitPx: window.innerWidth * 0.5, drawerOpen: window.__g.state().dataOpen } })()')
  log('几何（抽屉关着时）：' + JSON.stringify(geom))

  // ---------- 1 对话窗内右滑 240 → 打开 ----------
  const mid = {}
  await evaluate('window.__g.startRec()')
  await swipe(ZONE_IN, ZONE_IN + 240, 420, {
    onMid: async () => {
      mid.state = await evaluate('window.__g.state()')
      mid.samples = await evaluate('window.__g.stopRec()')
      mid.shot = await shot('gesture-02-drawer-mid.png')
      await evaluate('window.__g.startRec()')
    },
  })
  const midTail = await evaluate('window.__g.stopRec()')
  const afterOpen = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const settledOpen = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); return window.__g.state() })()')
  const events1 = await evaluate('window.__ev')
  const shotOpen = await shot('gesture-03-drawer-open.png')
  record(
    '1 抽屉关闭、起手点在左半屏内（x=' + ZONE_IN + ' < ' + START_LIMIT + '）右滑 240(>' + Math.round(COMMIT) + ') 松手 → 抽屉打开',
    afterOpen.dataOpen === 'true' && afterOpen.x !== null && Math.abs(afterOpen.x) <= 2 && settledOpen.x === afterOpen.x && afterOpen.rectLeft !== null && Math.abs(afterOpen.rectLeft) <= 2,
    'data-open=' + afterOpen.dataOpen + ' translateX=' + afterOpen.x + '(inline=' + afterOpen.inline + ') rectLeft=' + afterOpen.rectLeft + ' rectRight=' + afterOpen.rectRight + ' width=' + afterOpen.width + ' maskOpacity=' + afterOpen.maskOpacity + ' 稳定后x=' + settledOpen.x
  )

  // 跟手采样：要求单调跟手、且未提交时 data-open 仍是 false
  // 只用抬起前的采样帧做断言：抬起后的帧 data-open 会合法地变成 true
  const samples = (mid.samples || []).filter((item) => item && item.x !== null)
  const xs = samples.map((item) => item.x)
  const monotonic = xs.every((value, index) => index === 0 || value >= xs[index - 1] - 0.01)
  const moved = xs.length > 0 ? xs[xs.length - 1] - xs[0] : 0
  const midOpen = samples.filter((item) => item.x > -(mid.state && mid.state.width ? mid.state.width : 300) + 5)
  const allNotOpen = samples.every((item) => item.dataOpen === 'false')
  record(
    '1b 跟手半开：rAF 采样到 translateX 单调跟手，未提交时 data-open 仍为 false',
    samples.length >= 5 && monotonic && moved > 80 && midOpen.length >= 3 && allNotOpen && mid.state && mid.state.dataOpen === 'false' && mid.state.x !== null && mid.state.x > -(mid.state.width || 300) + 5,
    '抬起前采样 ' + samples.length + ' 帧（抬起后另 ' + (midTail || []).length + ' 帧）x:' + (xs.length ? xs[0] : 'null') + '→' + (xs.length ? xs[xs.length - 1] : 'null') + '（跟手 ' + Math.round(moved) + 'px）单调=' + monotonic + ' 中途 data-open 全为 false=' + allNotOpen + ' 半开帧=' + midOpen.length + ' 中途读数 x=' + (mid.state ? mid.state.x : null) + ' left=' + (mid.state ? mid.state.rectLeft : null) + ' transition=' + (mid.state ? mid.state.transition : null) + ' classes=' + JSON.stringify(mid.state ? mid.state.classes : null) + ' 截图=' + mid.shot
  )

  // 起手区口径：起手点必须落在左半屏（x < 0.5*视口宽）；几何在抽屉关着时量
  const liveVw = geom && geom.vw ? geom.vw : VW
  const zoneLimit = liveVw * 0.5
  const surface = geom ? geom.surface : null
  const surfaceRatio = surface ? Math.round((surface.width / liveVw) * 100) / 100 : null
  record(
    '1c 起手区口径：左半屏起手 x=' + ZONE_IN + ' < 0.5*视口宽（' + zoneLimit + '），且右滑真触摸序列跟手',
    ZONE_IN < zoneLimit && events1.touchstart >= 1 && events1.touchmove >= 5 && events1.touchend >= 1 && moved > 80 && surface !== null && surfaceRatio >= 0.8 && surfaceRatio <= 1.01,
    '视口宽=' + liveVw + ' 起手限=' + zoneLimit + ' 实际起手=' + ZONE_IN + '（区内=' + (ZONE_IN < zoneLimit) + '）抽屉关着时手势面=' + JSON.stringify(surface) + '（' + surfaceRatio + '×视口）消息列表=' + JSON.stringify(geom ? geom.listBox : null) + ' 事件 touchstart=' + events1.touchstart + '/move=' + events1.touchmove + '/end=' + events1.touchend + ' 跟手=' + Math.round(moved) + 'px'
  )

  // ---------- 4 抽屉打开时左滑 240 → 关闭且对话窗可交互 ----------
  await evaluate('window.__g.reset()')
  await swipe(200, 5, 420)
  const afterClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const settledClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); return window.__g.state() })()')
  const events4 = await evaluate('window.__ev')
  const canType = await evaluate('(function () { const area = document.querySelector("textarea"); if (!area) return { ok: false, why: "no textarea" }; area.focus(); const mask = window.__g.mask(); return { ok: document.activeElement === area, active: document.activeElement === area, maskPointerEvents: mask ? getComputedStyle(mask).pointerEvents : null } })()')
  const shotClosed = await shot('gesture-04-closed-back-to-chat.png')
  record(
    '4 抽屉打开时从右半屏起手左滑 195(>' + Math.round(COMMIT) + ') 松手 → 关闭且对话窗重新可见可交互',
    afterClose.dataOpen === 'false' && afterClose.x !== null && Math.abs(afterClose.x + (afterClose.width || 300)) <= 2 && settledClose.x === afterClose.x && afterClose.visibility === 'hidden' && afterClose.maskPointerEvents === 'none' && canType.ok === true && afterClose.rectLeft !== null && afterClose.rectLeft <= -(afterClose.width || 300) + 2,
    'data-open=' + afterClose.dataOpen + ' translateX=' + afterClose.x + '(-宽度=-' + afterClose.width + ') rectLeft=' + afterClose.rectLeft + ' visibility=' + afterClose.visibility + ' maskPointerEvents=' + afterClose.maskPointerEvents + ' textarea 可聚焦=' + canType.active + ' 稳定后x=' + settledClose.x + ' 截图=' + shotClosed
  )
  record(
    '4b 事件路径：关闭手势触摸序列被派发',
    events4.touchstart >= 1 && events4.touchmove >= 5 && events4.touchend >= 1,
    'touchstart=' + events4.touchstart + ' touchmove=' + events4.touchmove + ' touchend=' + events4.touchend
  )

  // ---------- 2 右滑 120（< 1/3 视口宽 = 130）→ 保持关闭并回弹 ----------
  await evaluate('window.__g.reset()')
  await swipe(ZONE_IN, ZONE_IN + 120, 420)
  const afterShort = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const settledShort = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); return window.__g.state() })()')
  record(
    '2 右滑 120(<' + Math.round(COMMIT) + ') 松手 → 保持关闭并回弹归位',
    afterShort.dataOpen === 'false' && afterShort.x !== null && Math.abs(afterShort.x + (afterShort.width || 300)) <= 2 && settledShort.x === afterShort.x && afterShort.visibility === 'hidden',
    'data-open=' + afterShort.dataOpen + ' translateX=' + afterShort.x + '(-宽度=-' + afterShort.width + ') visibility=' + afterShort.visibility + ' 稳定后x=' + settledShort.x
  )

  // ---------- 3 起手区边界：分界线 x=195 与右半屏 x=250 右滑 → 都不打开 ----------
  // 两段的位移都**超过** 1/3 视口宽（150 与 138 > 130），唯一挡住它们的是起手区：
  // x=195 正好落在 0.5*视口宽 上，按严格小于不算左半屏。
  await evaluate('window.__g.reset()')
  await swipe(ZONE_OUT_NEAR, ZONE_OUT_NEAR + 150, 420)
  const afterOutNear = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const events3a = await evaluate('window.__ev')
  const closedNear = afterOutNear.dataOpen === 'false' && afterOutNear.visibility === 'hidden' && Math.abs(afterOutNear.x + (afterOutNear.width || 300)) <= 2
  await evaluate('window.__g.reset()')
  await swipe(ZONE_OUT_RIGHT, VW - 2, 420)
  const afterOutRight = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const events3b = await evaluate('window.__ev')
  const closedRight = afterOutRight.dataOpen === 'false' && afterOutRight.visibility === 'hidden' && Math.abs(afterOutRight.x + (afterOutRight.width || 300)) <= 2
  record(
    '3 起手区边界：x=' + ZONE_OUT_NEAR + '（正好 0.5*视口宽，不算左半屏）右滑 150、x=' + ZONE_OUT_RIGHT + '（右半屏）右滑 ' + (VW - 2 - ZONE_OUT_RIGHT) + ' → 抽屉都不打开',
    closedNear && closedRight,
    '左半屏阈值 x < ' + zoneLimit + '；两段位移都 > 1/3 视口宽（' + Math.round(COMMIT) + '）：x=' + ZONE_OUT_NEAR + ' 位移 150→translateX=' + afterOutNear.x + '/data-open=' + afterOutNear.dataOpen + '/touchstart=' + events3a.touchstart + '；x=' + ZONE_OUT_RIGHT + ' 位移 ' + (VW - 2 - ZONE_OUT_RIGHT) + '→translateX=' + afterOutRight.x + '/data-open=' + afterOutRight.dataOpen + '/touchstart=' + events3b.touchstart + '（位移达标但起手区不符，属强断言）'
  )

  // ---------- 5 抽屉打开时从右半屏左滑 120（< 130）→ 保持打开 ----------
  await swipe(ZONE_IN, ZONE_IN + 240, 420)
  const reopened = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  await evaluate('window.__g.reset()')
  await swipe(200, 80, 420)
  const afterShortClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const settledShortClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); return window.__g.state() })()')
  record(
    '5 抽屉打开时从右半屏左滑 120(<' + Math.round(COMMIT) + ') 松手 → 保持打开（没到阈值不返回）',
    reopened.dataOpen === 'true' && afterShortClose.dataOpen === 'true' && afterShortClose.x !== null && Math.abs(afterShortClose.x) <= 2 && settledShortClose.x === afterShortClose.x,
    '划开=' + reopened.dataOpen + ' 左滑 120 后 data-open=' + afterShortClose.dataOpen + ' translateX=' + afterShortClose.x + ' 稳定后x=' + settledShortClose.x
  )

  // ---------- 5b 抽屉打开时从**左半屏**起手左滑（位移 > 1/3）→ 仍然保持打开 ----------
  // 位移本身够长（190 > 130），唯一挡住它的是起手区：x=190 还在左半屏，没有返回资格。
  const beforeLeftClose = await evaluate('window.__g.state()')
  await swipe(ZONE_LEFT, 0, 420)
  const afterLeftClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); return window.__g.state() })()')
  const settledLeftClose = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); return window.__g.state() })()')
  const events5b = await evaluate('window.__ev')
  record(
    '5b 抽屉打开时从左半屏起手 x=' + ZONE_LEFT + '（<' + START_LIMIT + '）左滑 ' + ZONE_LEFT + '(>' + Math.round(COMMIT) + ') → 起手区不符，仍然保持打开',
    beforeLeftClose.dataOpen === 'true' && afterLeftClose.dataOpen === 'true' && afterLeftClose.x !== null && Math.abs(afterLeftClose.x) <= 2 && settledLeftClose.x === afterLeftClose.x && events5b.touchmove >= 5 && afterLeftClose.visibility === 'visible',
    '起手=' + ZONE_LEFT + '（左半屏 <' + START_LIMIT + '）位移=' + ZONE_LEFT + '(>' + Math.round(COMMIT) + ') 左滑后 data-open=' + afterLeftClose.dataOpen + ' translateX=' + afterLeftClose.x + ' visibility=' + afterLeftClose.visibility + ' 稳定后x=' + settledLeftClose.x + ' touchmove=' + events5b.touchmove
  )

  // 归零（用顶栏菜单按钮，不依赖手势）
  await ensureDrawerClosed()
  await sleep(300)

  // ---------- 6 竖向滑动 → 抽屉不打开、列表照常滚 ----------
  if (!fixtureReady) {
    skip('6 竖向滑动 dy=-300/dx=+20（起点在中间）→ 抽屉不打开、消息列表照常滚', '夹具未就绪（没进到种子会话，拿不到消息列表容器）：' + prep.detail)
    await shot('gesture-05-skip-no-session.png')
  } else {
    // 先滚到**中间**（不能停在底部，否则向上滑没有可滚空间；也不能停在顶部，否则向下滑没空间）
    const listBefore = await evaluate('(function () { const list = window.__g.list(); if (!list) return { listTop: null, listRoom: null }; const room = list.scrollHeight - list.clientHeight; list.scrollTop = Math.round(room / 2); return { listTop: Math.round(list.scrollTop), listRoom: Math.round(room) } })()')
    await sleep(400)
    const stateBefore = await evaluate('window.__g.state()')
    const listReady = await evaluate('(function () { const list = window.__g.list(); return list ? { top: Math.round(list.scrollTop), room: Math.round(list.scrollHeight - list.clientHeight) } : null })()')
    await evaluate('window.__g.reset()')
    await verticalSwipe(Math.round(VW / 2), 620, -300, 20)
    const afterVertical = await evaluate('(async () => { await new Promise((resolve) => setTimeout(resolve, 420)); return window.__g.state() })()')
    const events6 = await evaluate('window.__ev')
    const startTop = listReady ? listReady.top : listBefore.listTop
    // 手指向上滑 300 → 内容上移 → scrollTop 变大（正值才是「真的滚了」）
    const movedScroll = startTop !== null && afterVertical.listTop !== null ? afterVertical.listTop - startTop : 0
    record(
      '6 竖向滑动 dy=-300/dx=+20（起点在屏幕中间）→ 抽屉不打开、消息列表照常滚',
      afterVertical.dataOpen === 'false' && afterVertical.visibility === 'hidden' && afterVertical.x !== null && Math.abs(afterVertical.x + (afterVertical.width || 300)) <= 2 && movedScroll >= 100 && (afterVertical.listRoom || 0) > 100,
      'data-open=' + afterVertical.dataOpen + ' translateX=' + afterVertical.x + ' 列表=' + stateBefore.listClass + ' 起手前 scrollTop=' + startTop + '（先滚到中间，可滚 ' + (listReady ? listReady.room : listBefore.listRoom) + 'px）→ 向上滑 300 后 ' + afterVertical.listTop + '（scrollTop 增加 ' + movedScroll + 'px，要求 >=100）事件 touchmove=' + events6.touchmove
    )
    await shot('gesture-05-vertical-scroll.png')
  }

  // ---------- 7 控制台 0 报错 ----------
  const errors = consoleErrors.filter((line) => !/favicon/i.test(line))
  record('7 控制台 0 报错', errors.length === 0, errors.length ? errors.join(' | ') : '无 error / warning')

  const counts = summarize()
  const screenshots = ['gesture-01-chat.png', 'gesture-02-drawer-mid.png', 'gesture-03-drawer-open.png', 'gesture-04-closed-back-to-chat.png']
  writeFileSync(REPORT, JSON.stringify(Object.assign(reportPayload(counts.failed === 0, null), { profile: PROFILE, screenshots, fixture: prep }), null, 2))
  log('RESULT ' + JSON.stringify({ ok: counts.failed === 0, passed: counts.passed, failed: counts.failed, skipped: counts.skipped, total: counts.total, failedNames: checks.filter((item) => item.status === 'fail').map((item) => item.name), skippedNames: checks.filter((item) => item.status === 'skip').map((item) => item.name), report: REPORT }))
  try { ws.close() } catch (error) {}
  browser.kill()
  staticServer.closeAllConnections && staticServer.closeAllConnections()
  staticServer.close()
  process.exit(counts.failed === 0 ? 0 : 1)
}

main().catch((error) => fail(error && error.stack ? error.stack : error))
