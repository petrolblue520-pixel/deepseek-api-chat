/**
 * file:// 双击打开能力探测（一次性校验脚本，不属于交付物）。
 *
 * 用 Edge 直接打开 file:// 下的 dist/index.html，检查：
 * 1. 主包能否加载、React 能否渲染（子资源同源 file:// 是否被拦）；
 * 2. 异步 chunk（脚本 / 样式）能否按相对路径加载；
 * 3. KaTeX 字体（woff2）能否加载；
 * 4. IndexedDB / localStorage 在 file:// 源下是否可用；
 * 5. 向 https API 发请求时，Origin: null 会不会被 CORS 拦掉。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const DIST = path.join(ROOT, 'official-chat-demo', 'dist')
const PORT = 9241
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

mkdirSync(OUT, { recursive: true })

const indexHtml = readFileSync(path.join(DIST, 'index.html'), 'utf8')
const mainJs = /src="([^"]+\.js)"/.exec(indexHtml)?.[1]
const mainCss = /href="([^"]+\.css)"/.exec(indexHtml)?.[1]
const asyncJs = 'static/js/async/1136.30cf11bc.js'
const asyncCss = 'static/css/async/8193.1382f613.css'
const fontFile = 'static/media/KaTeX_AMS-Regular.a79f1c31.woff2'
const pageUrl = pathToFileURL(path.join(DIST, 'index.html')).href

const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(OUT, 'file-proto-profile')}`,
    '--window-size=390,844',
    'about:blank',
  ],
  { stdio: 'ignore' }
)

const fail = (error) => {
  console.log(JSON.stringify({ ok: false, error }, null, 2))
  browser.kill()
  process.exit(1)
}

let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 端口还没起来
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  fail('调试端口未就绪（可能是沙箱不允许 Edge 起进程）')
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method) {
    events.push(message)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (message.result?.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})

const result = { ok: true, pageUrl, mainJs, mainCss, probes: {} }

await send('Page.navigate', { url: pageUrl })
await sleep(6000)

result.probes.app = await evaluate(`(() => {
  const root = document.getElementById('root')
  return {
    title: document.title,
    origin: location.origin,
    protocol: location.protocol,
    isSecureContext: window.isSecureContext,
    rootChildren: root ? root.children.length : -1,
    text: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 200),
    bodyClass: document.body.className,
    styleSheets: document.styleSheets.length,
    cssRules: (() => { try { return [...document.styleSheets].reduce((sum, s) => sum + (s.cssRules ? s.cssRules.length : -1), 0) } catch (e) { return 'ERR ' + e.message } })(),
    scriptCount: document.scripts.length,
  }
})()`)

result.probes.subresources = await evaluate(`(async () => {
  const load = (tag, attrs) => new Promise((resolve) => {
    const el = document.createElement(tag)
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v))
    el.onload = () => resolve('ok')
    el.onerror = () => resolve('error')
    document.head.appendChild(el)
  })
  const font = await new Promise((resolve) => {
    try {
      const face = new FontFace('ProbeFont', 'url("${fontFile}")')
      face.load().then(() => resolve('ok'), (error) => resolve('error: ' + error.message))
    } catch (error) { resolve('throw: ' + error.message) }
  })
  return {
    asyncScript: await load('script', { src: '${asyncJs}' }),
    asyncCss: await load('link', { rel: 'stylesheet', href: '${asyncCss}' }),
    font,
  }
})()`)

result.probes.storage = await evaluate(`(async () => {
  const out = {}
  try {
    localStorage.setItem('probe:key', 'v')
    out.localStorage = localStorage.getItem('probe:key') === 'v' ? 'ok' : 'mismatch'
    localStorage.removeItem('probe:key')
  } catch (error) { out.localStorage = 'error: ' + error.message }
  out.indexedDBType = typeof indexedDB
  out.hasIDB = await new Promise((resolve) => {
    try {
      const request = indexedDB.open('probe-db', 1)
      request.onsuccess = () => { request.result.close(); indexedDB.deleteDatabase('probe-db'); resolve('ok') }
      request.onerror = () => resolve('error: ' + (request.error && request.error.message))
      request.onblocked = () => resolve('blocked')
      setTimeout(() => resolve('timeout'), 5000)
    } catch (error) { resolve('throw: ' + error.message) }
  })
  out.appDB = await new Promise((resolve) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => { request.result.close(); resolve('ok v' + request.result.version) }
    request.onerror = () => resolve('error: ' + (request.error && request.error.message))
    request.onblocked = () => resolve('blocked')
    setTimeout(() => resolve('timeout'), 5000)
  })
  out.caches = typeof caches
  out.serviceWorker = typeof navigator.serviceWorker
  return out
})()`)

result.probes.cors = await evaluate(`(async () => {
  const probe = async (url, init) => {
    try {
      const response = await fetch(url, init)
      return { reached: true, status: response.status }
    } catch (error) {
      return { reached: false, error: String(error && error.message) }
    }
  }
  return {
    deepseekModels: await probe('https://api.deepseek.com/models', {
      headers: { Authorization: 'Bearer sk-probe-invalid' },
    }),
    deepseekChat: await probe('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk-probe-invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }] }),
    }),
    exampleCom: await probe('https://example.com/', {}),
  }
})()`)

result.network = events
  .filter((event) => event.method === 'Network.loadingFailed')
  .map((event) => ({ url: null, error: event.params.errorText, type: event.params.type, cors: event.params.corsErrorStatus ?? null }))
  .slice(0, 40)

result.console = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      (event.method === 'Runtime.consoleAPICalled' && !['log', 'info', 'debug'].includes(event.params.type)) ||
      event.method === 'Log.entryAdded'
  )
  .map((event) => {
    if (event.method === 'Log.entryAdded') {
      return `${event.params.entry.level}: ${event.params.entry.text} ${event.params.entry.url ?? ''}`
    }
    if (event.method === 'Runtime.exceptionThrown') {
      return `exception: ${event.params.exceptionDetails.text} ${event.params.exceptionDetails.exception?.description ?? ''}`.slice(0, 400)
    }
    return `console.${event.params.type}: ${event.params.args.map((a) => a.value ?? a.description).join(' ')}`.slice(0, 400)
  })
  .slice(0, 40)

const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'file-proto-01.png'), Buffer.from(shot.result.data, 'base64'))
  result.screenshot = 'file-proto-01.png'
}

console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
