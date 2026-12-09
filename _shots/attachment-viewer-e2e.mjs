/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：内置查看器在三种形态下真的能看图 / 看文档。
 *
 * APK 壳内是 http://127.0.0.1:17890，与局域网 http 用的是同一套 Web 代码；壳的两点差异
 * （UA 里的「; wv)」与 window.AndroidHost）这里用 UA 覆盖 + 假桥复刻，所以：
 *   形态 A = file:// 单文件（DeepSeek-API-网页版.html）
 *   形态 B = http://127.0.0.1:PORT/（局域网 / 壳内本地服务的等价物），B 又分普通浏览器与「壳内」两档
 * 每种形态跑 390×844 与 1280×800、深色与浅色；断言只看 DOM / 几何 / 调用计数，不读像素。
 *
 * 关键不变式：
 *  - 点附件不产生新窗口：window.open 调用数 = 0、附件链接里没有 target=_blank、CDP page 目标数不变
 *  - 查看器根节点覆盖整个视口；长图按原始比例铺满（没裁切）
 *  - 缩放 / 左右切换 / Esc / 点遮罩 各生效一次
 *  - PDF：能内嵌就内嵌 iframe；壳内走降级面板，且「用其他应用打开」「保存到本机」真的调到底
 *  - .docx / .zip 走降级面板（有名有大有类型有出口），.txt 内置读出内容
 *  - 全程界面上不出现那句「打不开」的死胡同提示
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
import { silenceDownloads } from './cdp-download-sink.mjs'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const FIX = path.join(OUT, 'viewer-fixtures')
const CDP_PORT = 9271
const SERVE_PORT = 9917
const PAGE_FILE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const PAGE_HTTP = 'http://127.0.0.1:' + SERVE_PORT + '/'
const DEAD_END = ['无法打开', '链接'].join('')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(FIX, { recursive: true })

// ---------- 造素材：真 PNG（含长图）、真 PDF、docx / zip 占位、纯文本 ----------
const crcTable = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c
  }
  return table
})()
const crc32 = (buf) => {
  let c = -1
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ -1) >>> 0
}
const pngChunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const name = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([length, name, data, crc])
}
/** 手绘 PNG：color(x, y) 返回 [r, g, b]，用来造可核对尺寸的图（长图 / 宽图各一张） */
const makePng = (width, height, color) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4)
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = color(x, y)
      const p = rowStart + 1 + x * 4
      raw[p] = r
      raw[p + 1] = g
      raw[p + 2] = b
      raw[p + 3] = 255
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
const makePdf = (title) => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = 'BT /F1 24 Tf 72 770 Td (' + title + ') Tj ET\n'
  objects[3] = '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'
  let body = '%PDF-1.4\n'
  const offsets = []
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(body.length)
    body += i + 1 + ' 0 obj\n' + objects[i] + '\nendobj\n'
  }
  const xrefAt = body.length
  body += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'
  for (const off of offsets) {
    body += String(off).padStart(10, '0') + ' 00000 n \n'
  }
  body += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n'
  return Buffer.from(body, 'latin1')
}
const fixtures = {
  '红色方块.png': makePng(600, 400, () => [214, 40, 40]),
  '很长的截图.png': makePng(320, 1400, (x, y) => [(x * 3) % 256, (y / 6) % 256, 128]),
  '季度报告.pdf': makePdf('DS VIEWER E2E PDF'),
  '季度方案.docx': Buffer.from('PK\x03\x04 这不是真的 docx，查看器只需要按类型分流，不解析正文', 'utf8'),
  '打包.zip': Buffer.from('PK\x03\x04 zip placeholder', 'utf8'),
  '说明.txt': Buffer.from('第一行：内置文本查看器要能读出这一句。\n第二行：' + '补'.repeat(400) + '\n', 'utf8'),
}
for (const [name, bytes] of Object.entries(fixtures)) {
  writeFileSync(path.join(FIX, name), bytes)
}

// ---------- 静态服务：形态 B 的页面 + 素材（Markdown 链接里的 http 资源）----------
// ---------- 浏览器 ----------
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
// Android APK 壳里的 WebView：与真机一致的标记是括号里的「; wv)」
const SHELL_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

const openBrowser = async (profileName, cdpPort, userAgent) => {
  const browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=OverscrollHistoryNavigation',
      '--allow-file-access-from-files',
      '--enable-precise-memory-info',
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--remote-debugging-port=' + cdpPort,
      '--user-data-dir=' + path.join(OUT, profileName),
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  let page = null
  for (let attempt = 0; attempt < 80 && !page; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + cdpPort + '/json/list')
      page = (await response.json()).find((item) => item.type === 'page')
    } catch {
      // 等调试端口
    }
    if (!page) {
      await sleep(500)
    }
  }
  if (!page) {
    throw new Error('调试端口未就绪：' + profileName)
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  const pending = new Map()
  const events = []
  let nextId = 0
  ws.addEventListener('message', (raw) => {
    const message = JSON.parse(raw.data)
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
  // 下载围栏：把可能发生的下载钉到 _shots/_download-sink（历史上探针曾把 42 个文件丢进用户的 D:\下载）
  await silenceDownloads(send)

  const evaluate = async (expression) => {
    const message = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (message.result && message.result.exceptionDetails) {
      return { __error: message.result.exceptionDetails.text }
    }
    return message.result && message.result.result ? message.result.result.value : undefined
  }
  const call = (fn, arg) =>
    evaluate('(' + fn.toString() + ')(' + JSON.stringify(arg === undefined ? null : arg) + ')')
  const shot = async (name) => {
    const message = await send('Page.captureScreenshot', { format: 'png' })
    if (message.result && message.result.data) {
      writeFileSync(path.join(OUT, name), Buffer.from(message.result.data, 'base64'))
      result.shots.push(name)
      return name
    }
    return null
  }
  const pageTargets = async () => {
    const response = await fetch('http://127.0.0.1:' + cdpPort + '/json/list')
    return (await response.json()).filter((item) => item.type === 'page').length
  }
  return { browser, ws, send, evaluate, call, shot, events, pageTargets, cdpPort }
}

/** 每次文档创建前注入：统计 window.open，壳内形态再挂一个假 AndroidHost（记录调用，不真弹系统框） */
const hookSource = (shell) => {
  const lines = [
    'window.__dsOpenCalls = 0;',
    'window.__dsBridgeCalls = [];',
    'window.open = function () { window.__dsOpenCalls += 1; return null; };',
  ]
  if (shell) {
    lines.push('window.AndroidHost = {')
    lines.push('  openWith: function (name, mime, base64) {')
    lines.push('    window.__dsBridgeCalls.push({ kind: "openWith", name: name, mime: mime, bytes: (base64 || "").length });')
    lines.push('  },')
    lines.push('  saveFile: function (name, mime, base64) {')
    lines.push('    window.__dsBridgeCalls.push({ kind: "saveFile", name: name, mime: mime, bytes: (base64 || "").length });')
    lines.push('  },')
    lines.push('  toast: function (message) {')
    lines.push('    window.__dsBridgeCalls.push({ kind: "toast", name: String(message) });')
    lines.push('  }')
    lines.push('};')
  }
  return lines.join(String.fromCharCode(10))
}

const storageSource = (theme) => {
  const providers = [
    {
      id: 'e2e-official',
      name: 'E2E 官方',
      protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1:' + SERVE_PORT + '/mock',
      apiKey: 'sk-e2e',
      models: ['deepseek-flash'],
      model: 'deepseek-flash',
      search: false,
      vision: true,
      thinking: false,
      // §33 之后：本机读不出正文的文档（这里是造素材用的假 docx / 假 pdf）不再自动整轮交官方，
      // 会在发送前拦住。这个检查测的是**附件渲染与查看器**，不是路由，所以按这家 mock 的真实形态
      // 声明「它自己能解析文档」（anthropic 协议 = 旧口径的整轮官方）—— **断言一条没改**。
      document: true,
      thinking: false,
      params: {},
      builtin: true,
    },
  ]
  const lines = [
    'try {',
    '  localStorage.setItem("chat-demo:providers", ' + JSON.stringify(JSON.stringify(providers)) + ');',
    '  localStorage.setItem("chat-demo:active-provider", "e2e-official");',
    '  localStorage.setItem("chat-demo:providers-schema", "4");',
    '  localStorage.setItem("chat-demo:locale", "zh-CN");',
    '  localStorage.setItem("chat-demo:theme-preference", ' + JSON.stringify(theme) + ');',
    '  localStorage.setItem("chat-demo:sider-collapsed", "false");',
    '} catch (error) {}',
  ]
  return lines.join(String.fromCharCode(10))
}

/** 清掉 IndexedDB（每个形态都从干净状态开始，避免上一轮残留的会话影响判定） */
async function clearIndexedDB(api) {
  await api.call(async () => {
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('chat-demo')
      req.onsuccess = resolve
      req.onerror = resolve
      req.onblocked = resolve
      setTimeout(resolve, 4000)
    })
    return true
  })
}

// ---------- 页面侧探针（都用 call() 注入运行，只看 DOM / 几何 / 调用计数）----------
async function probeViewer() {
  const root = document.querySelector('[data-viewer="root"]')
  if (!root) {
    return { open: false, openCalls: window.__dsOpenCalls, bridge: (window.__dsBridgeCalls || []).slice() }
  }
  const rect = root.getBoundingClientRect()
  const pane = root.querySelector('[data-viewer="pane"]')
  const img = root.querySelector('img[data-viewer="image"]')
  const frame = root.querySelector('[data-viewer="pdf"]')
  const textView = root.querySelector('[data-viewer="text"]')
  const fallback = root.querySelector('[data-viewer="fallback"]')
  const text = (sel) => {
    const node = root.querySelector(sel)
    return node ? String(node.textContent || '').trim() : null
  }
  const imgRect = img ? img.getBoundingClientRect() : null
  return {
    open: true,
    openCalls: window.__dsOpenCalls,
    bridge: (window.__dsBridgeCalls || []).slice(),
    viewport: { w: window.innerWidth, h: window.innerHeight },
    rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    barText: (root.querySelector('[data-viewer="bar"]') || {}).textContent || '',
    mode: pane
      ? pane.getAttribute('data-viewer-mode')
      : root.querySelector('[data-viewer="text"]')
        ? 'text'
        : root.querySelector('[data-viewer="fallback"]')
          ? 'fallback'
          : null,
    name: text('[data-viewer="name"]'),
    meta: text('[data-viewer="meta"]'),
    reason: text('[data-viewer="reason"]'),
    fallbackKind: fallback ? fallback.getAttribute('data-viewer-kind') : null,
    buttons: Array.from(root.querySelectorAll('button')).map((b) => String(b.textContent || '').trim() || b.getAttribute('data-viewer') || b.getAttribute('aria-label') || ''),
    img: img
      ? {
          srcHead: String(img.currentSrc || img.src).slice(0, 12),
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          scale: Number(img.getAttribute('data-scale')),
          offsetX: Number(img.getAttribute('data-offset-x')),
          offsetY: Number(img.getAttribute('data-offset-y')),
          x: imgRect.x,
          y: imgRect.y,
          w: imgRect.width,
          h: imgRect.height,
          complete: img.complete,
        }
      : null,
    frameSrc: frame ? String(frame.getAttribute('src')).slice(0, 14) : null,
    textHead: textView ? String(textView.textContent || '').slice(0, 24) : null,
    textLength: textView ? String(textView.textContent || '').length : 0,
  }
}

async function openByName(name) {
  const byTitle = document.querySelector('a[title="' + name + '"], [title="' + name + '"]')
  let hit = byTitle
  if (!hit) {
    const all = Array.from(document.querySelectorAll('a, button, div, span'))
    const exact = all.filter((el) => String(el.textContent || '').trim() === name)
    hit = exact[exact.length - 1] || null
  }
  if (!hit) {
    return {
      found: false,
      blanks: document.querySelectorAll('a[target="_blank"]').length,
      sample: Array.from(document.querySelectorAll('a[title]')).map((a) => a.getAttribute('title')).slice(0, 8),
    }
  }
  const tag = hit.tagName.toLowerCase()
  const blank = hit.closest('a') ? hit.closest('a').getAttribute('target') : null
  hit.click()
  return { found: true, tag, blank }
}

async function fireOn(args) {
  if (args.type === 'key') {
    // 键盘监听挂在 window 上：文本档 / 降级面板里没有 pane，不能因为找不到 pane 就漏发按键
    window.dispatchEvent(new KeyboardEvent('keydown', { key: args.key, bubbles: true, cancelable: true }))
    return { ok: true, key: args.key }
  }
  const host = document.querySelector(args.root ? '[data-viewer="root"]' : '[data-viewer="pane"]')
  if (!host) {
    return { ok: false, why: 'no host' }
  }
  const target2 = args.on ? host.querySelector(args.on) : host
  const node = target2 || host
  const rect = node.getBoundingClientRect()
  const x = args.x === undefined ? Math.round(rect.x + rect.width / 2) : args.x
  const y = args.y === undefined ? Math.round(rect.y + rect.height / 2) : args.y
  const common = { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }
  if (args.type === 'wheel') {
    node.dispatchEvent(new WheelEvent('wheel', Object.assign({}, common, { deltaY: args.deltaY || -120 })))
  } else if (args.type === 'dblclick') {
    node.dispatchEvent(new MouseEvent('dblclick', common))
  } else if (args.type === 'click') {
    node.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, common, { pointerId: 1 })))
    node.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, common, { pointerId: 1 })))
    node.dispatchEvent(new MouseEvent('click', common))
  } else if (args.type === 'pinch') {
    const pane = host.querySelector('[data-viewer="pane"]') || host
    const cx = Math.round(rect.x + rect.width / 2)
    const cy = Math.round(rect.y + rect.height / 2)
    const mk = (type, id, px, py) =>
      pane.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, clientX: px, clientY: py, buttons: 1 }))
    mk('pointerdown', 11, cx - 40, cy)
    mk('pointerdown', 12, cx + 40, cy)
    mk('pointermove', 11, cx - 90, cy)
    mk('pointermove', 12, cx + 90, cy)
    mk('pointerup', 11, cx - 90, cy)
    mk('pointerup', 12, cx + 90, cy)
  } else if (args.type === 'key') {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: args.key, bubbles: true, cancelable: true }))
  }
  return { ok: true, at: [x, y] }
}

async function pageFacts() {
  return {
    openCalls: window.__dsOpenCalls || 0,
    bridge: (window.__dsBridgeCalls || []).slice(),
    blankAnchors: document.querySelectorAll('a[target="_blank"]').length,
    deadEnd: document.body.innerText.indexOf('无法打开' + '链接') >= 0,
    bodyLength: document.body.innerText.length,
    theme: document.documentElement.getAttribute('data-theme') || document.documentElement.className || '',
    blobsInPage: document.querySelectorAll('img[src^="blob:"]').length,
  }
}

async function clickSession(title) {
  const all = Array.from(document.querySelectorAll('div, span, button'))
  const hit = all.filter((el) => String(el.textContent || '').trim() === title).pop()
  if (!hit) {
    return false
  }
  hit.click()
  return true
}

async function attachDraft(files) {
  // files: [{ name, base64, mime }] → 直接喂给输入框的 file input（等价于用户选图）
  const input = document.querySelector('input[type="file"]')
  if (!input) {
    return { ok: false, why: 'no file input' }
  }
  const bytes = (base64) => {
    const binary = atob(base64)
    const buffer = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      buffer[i] = binary.charCodeAt(i)
    }
    return buffer
  }
  const list = []
  for (const file of files) {
    list.push(new File([bytes(file.base64)], file.name, { type: file.mime }))
  }
  const store = new DataTransfer()
  for (const file of list) {
    store.items.add(file)
  }
  Object.defineProperty(input, 'files', { value: store.files, configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, count: list.length }
}

async function clickDraftThumb(index) {
  const imgs = Array.from(document.querySelectorAll('img[src^="blob:"]'))
  const img = imgs[index || 0]
  if (!img) {
    return { found: false, count: imgs.length }
  }
  const clickable = img.closest('[class]')
  ;(clickable || img).click()
  return { found: true, count: imgs.length }
}

async function attachmentAnchors() {
  const anchors = Array.from(document.querySelectorAll('a[href]'))
  return anchors
    .filter((a) => /^(blob:|data:|content:|file:)/.test(a.getAttribute('href') || ''))
    .map((a) => ({ head: String(a.getAttribute('href')).slice(0, 10), target: a.getAttribute('target'), label: String(a.getAttribute('title') || a.getAttribute('aria-label') || '').slice(0, 20) }))
}

async function openByHrefFragment(fragment) {
  const hit = Array.from(document.querySelectorAll('a[href]')).find((a) =>
    String(a.getAttribute('href')).includes(fragment)
  )
  if (!hit) {
    return { found: false, hrefs: Array.from(document.querySelectorAll('a[href]')).map((a) => String(a.getAttribute('href')).slice(0, 30)).slice(0, 10) }
  }
  const blank = hit.getAttribute('target')
  hit.click()
  return { found: true, blank, href: String(hit.getAttribute('href')).slice(0, 40) }
}

// ---------- 静态服务 + mock 服务商 ----------
// 附件要「以真实形态出现在消息里」，就得真的发一次消息：所以这里同时扮演
// 1) 形态 B 的页面宿主与素材源；2) Anthropic 兼容的服务商（SSE 回复 + Files 上传）。
const served = []
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.zip': 'application/zip',
  '.js': 'text/javascript; charset=utf-8',
}
const REPLY_MARKDOWN =
  'E2E 内置回复：外链也走内置 → ![E2E 外链图](http://127.0.0.1:' + SERVE_PORT + '/fixtures/' +
  encodeURIComponent('红色方块.png') + ')，以及 [E2E 外链PDF](http://127.0.0.1:' + SERVE_PORT +
  '/fixtures/' + encodeURIComponent('季度报告.pdf') + ')'
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const url = decodeURIComponent(req.url.split('?')[0])
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-beta, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    served.push({ url, body: Buffer.concat(chunks).toString('utf8') })
    if (url.endsWith('/v1/messages')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }
      const events = [
        ['message_start', { type: 'message_start', message: { id: 'msg-e2e', model: 'deepseek-flash', usage: Object.assign({}, usage, { output_tokens: 0 }) } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY_MARKDOWN } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
        ['message_stop', { type: 'message_stop' }],
      ]
      for (const pair of events) {
        res.write('event: ' + pair[0] + String.fromCharCode(10) + 'data: ' + JSON.stringify(pair[1]) + String.fromCharCode(10) + String.fromCharCode(10))
      }
      res.end()
      return
    }
    if (url.endsWith('/v1/files')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'file-e2e', type: 'file', bytes: 1024 }))
      return
    }
    if (url.endsWith('/models') || url.endsWith('/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
      return
    }
    if (url === '/' || url.endsWith('.html')) {
      const file = path.join(ROOT, 'DeepSeek-API-网页版.html')
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' })
      res.end(readFileSync(file))
      return
    }
    if (url === '/sw.js') {
      // 与 APK 的 LocalServer / 局域网静态部署一致：dist 里就带 sw.js，测试宿主也得给
      const worker = path.join(ROOT, 'official-chat-demo', 'dist', 'sw.js')
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(readFileSync(worker))
      return
    }
    if (url.startsWith('/fixtures/')) {
      const file = path.join(FIX, url.slice('/fixtures/'.length))
      if (!existsSync(file)) {
        res.writeHead(404)
        res.end('no fixture')
        return
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
      res.end(readFileSync(file))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => server.listen(SERVE_PORT, '127.0.0.1', resolve))

const result = { ok: true, startedAt: stamp, checks: [], shots: [], forms: {}, notes: [] }
const check = (name, pass, detail) => {
  result.checks.push({ name: name, pass: pass === true, detail: detail === undefined ? null : detail })
}
const near = (value, expect, ratio) => Math.abs(value - expect) <= Math.abs(expect) * ratio

// ---------- 页面侧探针（补）----------


/** 壳侧回抛入口：把只有页面内有效的地址（这里造一个 .zip 的 blob:）交给内置查看器 */
async function openViaShellHook(args) {
  const binary = atob(args.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: args.mime }))
  if (typeof window.__dsOpenFromShell !== 'function') {
    return { hook: false }
  }
  window.__dsOpenFromShell(url, args.name, args.mime)
  return { hook: true, urlHead: url.slice(0, 10) }
}

const consoleErrors = (api) =>
  api.events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        (event.method === 'Log.entryAdded' && event.params.entry.level === 'error')
    )
    .map((event) =>
      event.method === 'Log.entryAdded'
        ? event.params.entry.text
        : event.params.exceptionDetails.exception
          ? String(event.params.exceptionDetails.exception.description || '').slice(0, 200)
          : event.params.exceptionDetails.text
    )
    .filter((text) => !/favicon/i.test(text))

// ---------- 驱动 ----------
let portOffset = 0

const setFilesViaCdp = async (api, files) => {
  const documentNode = await api.send('DOM.getDocument', { depth: -1 })
  const input = await api.send('DOM.querySelector', {
    nodeId: documentNode.result.root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!input.result || !input.result.nodeId) {
    return { ok: false, why: '找不到 input[type=file]' }
  }
  await api.send('DOM.setFileInputFiles', { files, nodeId: input.result.nodeId })
  await sleep(400)
  await api.evaluate('document.querySelector(\'input[type="file"]\').dispatchEvent(new Event(\'change\', { bubbles: true }))')
  return { ok: true, files: files.length }
}

const typeAndSend = async (api, text) => {
  await api.evaluate(
    '(() => { const t = document.querySelector(\'textarea\');' +
      ' const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, \'value\').set;' +
      ' set.call(t, ' + JSON.stringify(text) + ');' +
      ' t.dispatchEvent(new Event(\'input\', { bubbles: true })); })()'
  )
  await sleep(500)
  const clicked = await api.evaluate('(() => { const b = document.querySelector(\'button[aria-label="发送"]\'); if (!b) return false; b.click(); return true; })()')
  return clicked
}

const waitForText = async (api, marker, rounds) => {
  for (let i = 0; i < (rounds || 40); i += 1) {
    await sleep(1000)
    const body = await api.evaluate('document.body.innerText')
    if (typeof body === 'string' && body.includes(marker)) {
      return { seen: true, waited: i + 1 }
    }
  }
  return { seen: false }
}

async function clickByText(text) {
  const all = Array.from(document.querySelectorAll('button, div, span, [role="menuitem"], [role="option"]'))
  const hit = all.filter((el) => String(el.textContent || '').trim() === text).pop()
  if (!hit) {
    return { found: false }
  }
  hit.click()
  return { found: true, tag: hit.tagName.toLowerCase() }
}

const scaleOf = async (api) => {
  const probe = await api.call(probeViewer)
  return { probe: probe, scale: probe.img ? probe.img.scale : null }
}

/**
 * 一个形态的完整流程。shell=true 复刻 APK 壳的两点差异：
 * UA 里的「; wv)」（判定成 WebView，PDF 不许假装内嵌）与 window.AndroidHost（降级面板因此有两条活路）。
 */
const runForm = async ({ label, pageUrl, shell, combos, full }) => {
  const cdpPort = CDP_PORT + portOffset
  portOffset += 1
  const api = await openBrowser('attachment-viewer-' + label + '-' + stamp, cdpPort, shell ? SHELL_UA : DESKTOP_UA)
  const { send, evaluate, call, shot } = api
  const F = { page: pageUrl, shell: shell, cdpPort: cdpPort, combos: {} }
  try {
    await send('Page.enable')
    await send('Runtime.enable')
    await send('DOM.enable')
    await send('Log.enable')
    await send('Emulation.setDeviceMetricsOverride', Object.assign({}, combos[0].metrics, { mobile: combos[0].mobile, deviceScaleFactor: combos[0].dsf }))
    if (shell) {
      await send('Emulation.setUserAgentOverride', { userAgent: SHELL_UA, acceptLanguage: 'zh-CN', platform: 'Linux armv8l' })
    }
    await send('Page.addScriptToEvaluateOnNewDocument', { source: hookSource(shell) })
    const targetsBefore = await api.pageTargets()
    const targetsBeforeList = (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json())
      .filter((item) => item.type === 'page')
      .map((item) => String(item.url).slice(0, 170))
    F.targetsBeforeList = targetsBeforeList

    await send('Page.navigate', { url: pageUrl })
    await sleep(5000)
    await clearIndexedDB(api)
    await send('Page.navigate', { url: pageUrl })
    await sleep(3500)
    await evaluate(storageSource(combos[0].theme))
    await send('Page.navigate', { url: pageUrl })
    await sleep(4200)

    // 一次挂 5 个附件：两张图 + PDF + docx + txt（真走完发送流程，附件以真实形态落进消息）
    const paths = ['红色方块.png', '很长的截图.png', '季度报告.pdf', '季度方案.docx', '说明.txt'].map((name) => path.join(FIX, name))
    F.attach = await setFilesViaCdp(api, paths)
    await sleep(2600)

    // ---------- 入口 1：输入框草稿卡（含正在上传 / 上传失败的卡片）----------
    F.draftThumb = await call(clickDraftThumb, 0)
    await sleep(1400)
    const draft = await call(probeViewer)
    check(label + ' 草稿附件点开能进查看器', draft.open === true, { open: draft.open, mode: draft.mode })
    check(label + ' 草稿图片解码出像素', !!draft.img && draft.img.naturalWidth > 0, draft.img)
    check(label + ' 草稿查看器覆盖视口', draft.open && draft.rect.w >= draft.viewport.w - 1 && draft.rect.h >= draft.viewport.h - 1, { rect: draft.rect, viewport: draft.viewport })
    await shot('viewer-' + label + '-01-draft-image.png')
    await call(fireOn, { type: 'key', key: 'Escape' })
    await sleep(700)
    check(label + ' 草稿查看器 Esc 能关', (await call(probeViewer)).open === false, 'closed')

    // ---------- 发一次消息：附件落进消息，走 MessageFile 的真实渲染 ----------
    F.sendClicked = await typeAndSend(api, '这些附件我都要在应用里看')
    F.reply = await waitForText(api, 'E2E 内置回复', 45)
    await sleep(2500)
    let anchors = await call(attachmentAnchors)
    if (anchors.length === 0) {
      F.safetyNet = await call(clickByText, '打开边栏')
      await sleep(1200)
      F.safetyNet2 = await call(clickByText, 'E2E')
      await sleep(2000)
      anchors = await call(attachmentAnchors)
    }
    F.attachmentAnchors = anchors
    check(label + ' 消息里的图片附件带 blob: 地址', anchors.length >= 2, anchors)
    check(label + ' 消息图片链接不带 target=_blank', anchors.length > 0 && anchors.every((a) => a.target !== '_blank'), anchors)

    let currentTheme = combos[0].theme
    for (const [comboIndex, combo] of combos.entries()) {
      const tag = label + '/' + combo.tag
      const C = {}
      await send('Emulation.setDeviceMetricsOverride', Object.assign({}, combo.metrics, { mobile: combo.mobile, deviceScaleFactor: combo.dsf }))
      await sleep(900)
      if (combo.theme !== currentTheme) {
        C.themeSwitch = await call(clickByText, currentTheme === 'light' ? '设置' : '设置')
        await sleep(1400)
        C.themeOption = await call(clickByText, combo.theme === 'dark' ? '深色' : '浅色')
        await sleep(900)
        await call(fireOn, { type: 'key', key: 'Escape' })
        await sleep(900)
        C.applied = await evaluate('localStorage.getItem("chat-demo:theme-preference")')
        currentTheme = combo.theme
        check(tag + ' 换肤走设置面板生效', C.applied === combo.theme, C)
      }
      const anchorsNow = await call(attachmentAnchors)
      check(tag + ' 附件在页面上', anchorsNow.length >= 2, anchorsNow.length)

      // 图片：打开 / 覆盖视口 / 解码 / 多图元信息
      await call(openByName, '红色方块.png')
      await sleep(1700)
      const red = await call(probeViewer)
      C.image = red
      check(tag + ' 点图片进内置查看器（不是新窗口）', red.open === true && red.mode === 'image', { open: red.open, mode: red.mode })
      check(tag + ' 查看器根节点覆盖整个视口', red.open && Math.round(red.rect.x) === 0 && Math.round(red.rect.y) === 0 && red.rect.w >= red.viewport.w - 1 && red.rect.h >= red.viewport.h - 1, { rect: red.rect, viewport: red.viewport })
      check(tag + ' 图片真的解码出来（600×400）', !!red.img && red.img.naturalWidth === 600 && red.img.naturalHeight === 400, red.img)
      check(tag + ' 图片地址是页面内地址', !!red.img && /^(blob:|data:)/.test(red.img.srcHead), red.img && red.img.srcHead)
      check(tag + ' 整批附件都能切换（位置 1/5）', red.open && String(red.barText).indexOf('1/5') >= 0, { bar: String(red.barText).slice(0, 60) })
      await shot('viewer-' + tag.replace('/', '-') + '-02-image.png')

      await call(openByName, '很长的截图.png')
      await sleep(1800)
      const long = await call(probeViewer)
      C.long = long
      check(tag + ' 长图按原尺寸解码（320×1400）', !!long.img && long.img.naturalWidth === 320 && long.img.naturalHeight === 1400, long.img)
      const naturalRatio = 320 / 1400
      check(tag + ' 长图等比铺放没被裁切', !!long.img && near(long.img.w / long.img.h, naturalRatio, 0.03), long.img && { w: long.img.w, h: long.img.h })
      check(tag + ' 长图完整落在视口内', !!long.img && long.img.y >= -1 && long.img.y + long.img.h <= long.viewport.h + 2, long.img && { y: long.img.y, h: long.img.h, vh: long.viewport.h })
      await shot('viewer-' + tag.replace('/', '-') + '-03-long-image.png')

      if (full && comboIndex === 0) {
        // 缩放：滚轮放大 / 缩小、双击、数字键复位、双指捏合
        const z0 = await scaleOf(api)
        await call(fireOn, { type: 'wheel', on: 'img[data-viewer="image"]', deltaY: -120 })
        await sleep(500)
        const z1 = await scaleOf(api)
        await call(fireOn, { type: 'wheel', on: 'img[data-viewer="image"]', deltaY: 240 })
        await sleep(500)
        const z2 = await scaleOf(api)
        await call(fireOn, { type: 'dblclick', on: 'img[data-viewer="image"]' })
        await sleep(500)
        const z3 = await scaleOf(api)
        await call(fireOn, { type: 'key', key: '0' })
        await sleep(500)
        const z4 = await scaleOf(api)
        C.zoom = [z0.scale, z1.scale, z2.scale, z3.scale, z4.scale]
        check(tag + ' 滚轮放大生效一次', z1.scale !== null && z0.scale !== null && z1.scale > z0.scale, C.zoom)
        check(tag + ' 滚轮缩小生效一次', z2.scale !== null && z1.scale !== null && z2.scale < z1.scale, C.zoom)
        check(tag + ' 双击放大生效一次', z3.scale !== null && z3.scale > 1, C.zoom)
        check(tag + ' 数字键回到 1×', z4.scale !== null && Math.abs(z4.scale - 1) < 0.001, C.zoom)
        await call(fireOn, { type: 'pinch' })
        await sleep(700)
        const pinched = await scaleOf(api)
        C.pinch = pinched.scale
        check(tag + ' 双指捏合能放大图片', pinched.scale !== null && pinched.scale > 1, pinched.scale)
        await call(fireOn, { type: 'key', key: '0' })
        await sleep(400)

        // 切换：整批附件（2 图 + PDF + docx + txt）按顺序轮转，首尾环绕
        const order = []
        await call(openByName, '红色方块.png')
        await sleep(1600)
        order.push((await call(probeViewer)).name)
        for (let step = 0; step < 5; step += 1) {
          await call(fireOn, { type: 'click', root: true, on: '[data-viewer="next"]' })
          await sleep(1300)
          order.push((await call(probeViewer)).name)
        }
        C.order = order
        check(tag + ' 点下一张按顺序切换', order[1] === '很长的截图.png' && order[2] === '季度报告.pdf' && order[3] === '季度方案.docx' && order[4] === '说明.txt', order)
        check(tag + ' 最后一张再切回第一张（循环）', order[5] === '红色方块.png', order)
        await call(fireOn, { type: 'click', root: true, on: '[data-viewer="prev"]' })
        await sleep(1400)
        const back = (await call(probeViewer)).name
        check(tag + ' 点上一张切回最后一张（反向循环）', back === '说明.txt', { back: back })
        await call(fireOn, { type: 'key', key: 'ArrowRight' })
        await sleep(1400)
        const keyNext = (await call(probeViewer)).name
        check(tag + ' 方向键也能切换', keyNext === '红色方块.png', { keyNext: keyNext })

        await call(fireOn, { type: 'key', key: 'Escape' })
        await sleep(900)
        check(tag + ' Esc 关闭查看器', (await call(probeViewer)).open === false, 'closed')

        await call(openByName, '红色方块.png')
        await sleep(1600)
        await call(fireOn, { type: 'click', x: 4, y: Math.round((await call(probeViewer)).viewport.h * 0.55) })
        await sleep(900)
        const closedByBackdrop = (await call(probeViewer)).open === false
        check(tag + ' 点图片外的遮罩关闭', closedByBackdrop === true, closedByBackdrop)
      } else {
        await call(fireOn, { type: 'key', key: 'Escape' })
        await sleep(800)
        check(tag + ' Esc 关闭查看器', (await call(probeViewer)).open === false, 'closed')
      }

      // PDF：能内嵌就内嵌；壳内走降级面板
      await call(openByName, '季度报告.pdf')
      await sleep(2000)
      const pdf = await call(probeViewer)
      C.pdf = pdf
      await shot('viewer-' + tag.replace('/', '-') + '-04-pdf.png')
      if (shell) {
        check(tag + ' 壳内 PDF 走降级面板（不假装内嵌）', pdf.open === true && pdf.mode === 'fallback' && pdf.fallbackKind === 'pdf', { mode: pdf.mode, kind: pdf.fallbackKind })
        check(tag + ' 降级面板说得出原因', typeof pdf.reason === 'string' && pdf.reason.length > 6, pdf.reason)
        check(tag + ' 降级面板有保存到本机', pdf.buttons.some((b) => String(b).indexOf('保存') >= 0 || String(b) === 'save'), pdf.buttons)
      } else {
        check(tag + ' 浏览器里 PDF 内嵌渲染', pdf.open === true && pdf.mode === 'pdfInline' && !!pdf.frameSrc, { mode: pdf.mode, frameSrc: pdf.frameSrc })
      }
      await call(fireOn, { type: 'key', key: 'Escape' })
      await sleep(800)

      // Word / PPT：降级面板 + 名字 / 类型 / 大小 + 出口
      await call(openByName, '季度方案.docx')
      await sleep(1800)
      const docx = await call(probeViewer)
      C.docx = docx
      await shot('viewer-' + tag.replace('/', '-') + '-05-docx.png')
      check(tag + ' .docx 走降级面板', docx.open === true && docx.mode === 'fallback' && docx.fallbackKind === 'office', { mode: docx.mode, kind: docx.fallbackKind })
      check(tag + ' 降级面板显示文件名', String(docx.name).indexOf('季度方案') >= 0, docx.name)
      check(tag + ' 降级面板显示类型与大小', /DOCX/.test(String(docx.meta)) && /KB|MB| B/.test(String(docx.meta)), docx.meta)
      const bridgeBefore = docx.bridge.length
      const hasOpenWith = docx.buttons.some((b) => String(b) === 'open-with' || String(b).indexOf('其他应用') >= 0)
      check(tag + ' 「用其他应用打开」只在有原生桥时出现', hasOpenWith === !!shell, { hasOpenWith: hasOpenWith, shell: shell, buttons: docx.buttons })
      if (shell && hasOpenWith) {
        await call(fireOn, { type: 'click', root: true, on: '[data-viewer="open-with"]' })
        await sleep(2000)
        const afterOpen = await call(probeViewer)
        const openCall = afterOpen.bridge.slice(bridgeBefore).find((item) => item.kind === 'openWith')
        C.openWith = openCall || null
        check(tag + ' 「用其他应用打开」把原件交给原生桥', !!openCall && openCall.bytes > 100 && String(openCall.name).indexOf('季度方案') >= 0, openCall || afterOpen.bridge)
      }
      const saveBefore = (await call(probeViewer)).bridge.length
      await call(fireOn, { type: 'click', root: true, on: '[data-viewer="save"]' })
      await sleep(2000)
      const afterSave = await call(probeViewer)
      if (shell) {
        const saveCall = afterSave.bridge.slice(saveBefore).find((item) => item.kind === 'saveFile')
        C.saveFile = saveCall || null
        check(tag + ' 「保存到本机」把原件交给系统保存框', !!saveCall && saveCall.bytes > 100, saveCall || afterSave.bridge)
      } else {
        check(tag + ' 浏览器里的下载出口不报错（下载已触发）', afterSave.open === true, afterSave.open)
      }
      await call(fireOn, { type: 'key', key: 'Escape' })
      await sleep(800)

      // 认不出的格式（走壳侧回抛入口，顺带覆盖 __dsOpenFromShell）
      const zipBytes = readFileSync(path.join(FIX, '打包.zip')).toString('base64')
      const hook = await call(openViaShellHook, { base64: zipBytes, name: '打包.zip', mime: 'application/zip' })
      await sleep(1700)
      const zip = await call(probeViewer)
      C.zip = { hook: hook, mode: zip.mode, kind: zip.fallbackKind }
      await shot('viewer-' + tag.replace('/', '-') + '-06-unknown.png')
      check(tag + ' 壳侧回抛的地址由内置查看器吃下', hook.hook === true && zip.open === true, hook)
      check(tag + ' 认不出的格式也有降级面板', zip.open === true && zip.mode === 'fallback' && zip.fallbackKind === 'unknown', { mode: zip.mode, kind: zip.fallbackKind })
      check(tag + ' 认不出的格式也说得出原因', typeof zip.reason === 'string' && zip.reason.length > 6, zip.reason)
      check(tag + ' 认不出的格式也能保存', zip.buttons.some((b) => String(b).indexOf('保存') >= 0 || String(b) === 'save'), zip.buttons)
      await call(fireOn, { type: 'key', key: 'Escape' })
      await sleep(800)

      // 文本：内置读出来
      await call(openByName, '说明.txt')
      await sleep(2000)
      const txt = await call(probeViewer)
      C.text = txt
      await shot('viewer-' + tag.replace('/', '-') + '-07-text.png')
      check(tag + ' 文本附件内置读出来', txt.open === true && txt.mode === 'text' && String(txt.textHead).indexOf('第一行') >= 0, { mode: txt.mode, head: txt.textHead, length: txt.textLength })
      await call(fireOn, { type: 'key', key: 'Escape' })
      await sleep(800)

      // Markdown 外链图片 / PDF：内置看，不开新窗口
      if (pageUrl === PAGE_HTTP) {
        const md = await call(openByHrefFragment, encodeURIComponent('红色方块.png'))
        await sleep(1800)
        const mdProbe = await call(probeViewer)
        C.markdown = { md: md, mode: mdProbe.mode, src: mdProbe.img && mdProbe.img.srcHead }
        check(tag + ' Markdown 外链图片也内置看', md.found === true && mdProbe.open === true && mdProbe.mode === 'image', C.markdown)
        check(tag + ' Markdown 外链没开新窗口', (await call(pageFacts)).openCalls === 0, (await call(pageFacts)).openCalls)
        await call(fireOn, { type: 'key', key: 'Escape' })
        await sleep(800)
      }

      const facts = await call(pageFacts)
      C.facts = facts
      check(tag + ' 全程没有「打不开」那种死胡同提示', facts.deadEnd === false, facts.deadEnd)
      check(tag + ' 没有任何 window.open 调用', facts.openCalls === 0, facts.openCalls)
      F.combos[combo.tag] = C
    }

    F.finalFacts = await call(pageFacts)
    F.targetsAfter = await api.pageTargets()
    try {
      const list = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()
      F.targets = list.map((item) => ({ type: item.type, url: String(item.url).slice(0, 170), title: String(item.title || '').slice(0, 30) }))
      F.escapedTargets = F.targets.filter((item) => /^(blob:|data:|content:)/.test(item.url))
      F.extraPages = F.targets.filter(
        (item) =>
          item.type === 'page' &&
          item.url.indexOf('about:blank') < 0 &&
          // 浏览器自己的界面页（登录 / 同步提示 / 内置 PDF 插件帧）不算应用开出的窗口
          !/^(edge:|chrome:|chrome-extension:|devtools:|voice:)/.test(item.url) &&
          item.url.slice(0, 40) !== pageUrl.slice(0, 40)
      )
    } catch (error) {
      F.targets = [{ error: String(error) }]
      F.escapedTargets = []
    }
    F.consoleErrors = consoleErrors(api)
    F.mockRequests = served.map((item) => item.url)
    check(label + ' 没有把 blob:/data:/content: 地址交给系统开新窗口', F.escapedTargets.length === 0, F.escapedTargets)
    check(label + ' 没有多出第二个应用窗口', F.extraPages.length === 0, { extra: F.extraPages, before: F.targetsBeforeList })
    result.notes.push(label + ' CDP 目标：前 ' + targetsBefore + ' 后 ' + F.targetsAfter + ' ' + JSON.stringify(F.targets).slice(0, 240))
    check(label + ' 控制台 0 报错', F.consoleErrors.length === 0, F.consoleErrors.slice(0, 4))
  } catch (error) {
    F.crashed = String(error && error.message ? error.message : error)
    check(label + ' 流程没崩', false, F.crashed)
  } finally {
    api.ws.close()
    api.browser.kill()
    await sleep(1500)
  }
  result.forms[label] = F
}

// 只想快速跑一个形态时：DSH_E2E_ONLY=A / B / C（可组合），DSH_E2E_SMOKE=1 只跑第一个视口×配色
const ONLY = process.env.DSH_E2E_ONLY || 'ABC'
const trim = (combos) => (process.env.DSH_E2E_SMOKE ? combos.slice(0, 1) : combos)
const MOBILE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 800 }
const comboSet = (themePairs) =>
  trim(
    themePairs.map((pair) => ({
      tag: pair[0] + '-' + pair[1],
      metrics: pair[0] === 'mobile' ? MOBILE : DESKTOP,
      mobile: pair[0] === 'mobile',
      dsf: pair[0] === 'mobile' ? 3 : 1,
      theme: pair[1],
    }))
  )

if (ONLY.includes('A')) {
  await runForm({
    label: 'A-file',
    pageUrl: PAGE_FILE,
    shell: false,
    full: true,
    combos: comboSet([['mobile', 'light'], ['mobile', 'dark'], ['desktop', 'light'], ['desktop', 'dark']]),
  })
}

if (ONLY.includes('B')) {
  await runForm({
    label: 'B-http',
    pageUrl: PAGE_HTTP,
    shell: false,
    full: true,
    combos: comboSet([['mobile', 'light'], ['desktop', 'dark']]),
  })
}

if (ONLY.includes('C')) {
  await runForm({
    label: 'C-shell',
    pageUrl: PAGE_HTTP,
    shell: true,
    full: false,
    combos: comboSet([['mobile', 'light'], ['desktop', 'dark']]),
  })
}

server.close()

const failed = result.checks.filter((item) => item.pass !== true)
result.summary = {
  total: result.checks.length,
  passed: result.checks.length - failed.length,
  failed: failed.map((item) => ({ name: item.name, detail: item.detail })),
  shots: result.shots.length,
}
result.ok = failed.length === 0
writeFileSync(path.join(OUT, 'attachment-viewer-e2e.json'), JSON.stringify(result, null, 2), 'utf8')
console.log('查看器端到端：' + result.summary.passed + '/' + result.summary.total + ' 通过，截图 ' + result.summary.shots + ' 张')
for (const item of failed) {
  console.log('FAIL  ' + item.name + '  ' + JSON.stringify(item.detail === undefined ? null : item.detail).slice(0, 260))
}
console.log('截图：' + result.shots.join(', '))
process.exit(result.ok ? 0 : 1)
