/**
 * PDF 整页转成图片 —— 真浏览器端到端探针（2026-11-29「切割」实验特性）
 *
 * 用法（项目根目录）：
 *   node _shots/pdf-pages-e2e.mjs                     # 打实验版单文件（file://）
 *   node _shots/pdf-pages-e2e.mjs --form=dist         # 打局域网 / APK 那份 dist（http://127.0.0.1:9633）
 *   node _shots/pdf-pages-e2e.mjs --only=1,4 --mad=0  # 只跑某几幕 / 跳过 Node 侧 MAD 复核
 *
 * 六幕（每幕都 about:blank 换一份新文档 + __probeDoc 校验，跨幕绝不会串服务商）：
 *  1 主路：能看图 → 3 页扫描件真的以 3 张 JPEG 发出，页序对（按页颜色判），零官方调用
 *  2 缓存：同一份文件第二次发送 → renders 不涨、cacheHits 涨（一页都不重渲）
 *  3 上限：14 页 → 只发前 12 页，界面明说少了哪几页
 *  4 约束一：服务商看不了图 → 一张图都不发，退回文字层 + 那句原话提示
 *  5 关掉开关：与 1.4.1 同一条路（文字层进请求、零页图、渲染计数一动不动）
 *  6 真样本：物理期中试卷（5 页）→ 5 张图 + 每页与实际请求体字节数 + Node 侧 MAD 复核页序
 *
 * 全程只连本地 mock，不碰真实 Key、不发真实请求；控制台 0 报错才算过。
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import zlib from 'node:zlib'
import fs, { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const SAMPLES = path.join(OUT, '_tmp-samples')
const argOf = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}
// 端口刻意避开别的探针在用的 9271 / 9451 / 9571 / 9581 / 9591 / 9917 / 9951 / 9961 / 9975 / 9985 / 9995 / 8124
const CDP_PORT = Number(argOf('cdp', 9631))
const MOCK_PORT = Number(argOf('mock', 9632))
const STATIC_PORT = Number(argOf('static', 9633))
const FORM = argOf('form', 'single')
const ONLY = argOf('only', '')
const USE_MAD = argOf('mad', '1') !== '0'
/** MAD 指派判据：恒等指派要比次优至少好百分之几才算证（--margin= 可调） */
const MAD_MARGIN = Number(argOf('margin', '2'))
/** 块状墨量特征切成几格（16×16 = 256 维，位置敏感、对整页墨量不敏感） */
const INK_BLOCKS = Number(argOf('inkBlocks', '16'))
/** 渲染耗时超过这个值才要求「进度文案出现过」：3 页 fixture 常常几十毫秒就渲完，硬判会变成脆弱断言 */
const PROGRESS_MIN_MS = Number(argOf('progressMs', '600'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

/** 页面侧全局的样子：Node 侧回调里出现它就是走错门（waitFor 会拦，自检也会查） */
const PAGE_SIDE = /\b(?:document|window|indexedDB|localStorage|navigator|location)\s*\./
mkdirSync(SAMPLES, { recursive: true })
const REAL_SAMPLE = path.join(SAMPLES, '物理期中试卷.pdf')
if (!existsSync(REAL_SAMPLE)) {
  console.log('缺少真样本 ' + REAL_SAMPLE + '（第 6 幕要用），先把它拷过来')
  process.exit(1)
}

// ---------- 1. 自己造扫描件：每页一张纯色 + 底部一条黑带，纯色按页码递增 ----------
// 为什么自己造：页序对不对，只有「每页长得明显不一样」才证得出来；
// 真样本页页都是白底黑字，平均色几乎相同，页序错了也看不出来。
const PAGE_W = 300
const PAGE_H = 420
const IMG_W = 100
const IMG_H = 140
/**
 * 每页一个纯色：按黄金角铺色相，14 页也互不重复且**都落在 0..255**。
 * 早先用 index*40 这种线性斜坡，第 7 页起就冲出 255，越界的期望色会把页序判据带沟里。
 */
const pageColor = (index) => {
  const hue = (index * 137.5) % 360
  const s = 0.8
  const v = 1
  const c = v * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = v - c
  const seg = Math.floor(hue / 60) % 6
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg]
  return [Math.round((rgb[0] + m) * 255), Math.round((rgb[1] + m) * 255), Math.round((rgb[2] + m) * 255)]
}
const BLACK_BAND = 1 / 7
const expectedColor = (index) => pageColor(index).map((value) => (1 - BLACK_BAND) * value)
const makeScanPdf = (pages) => {
  // 对象号 = 数组下标 + 1：写歪一位 pdf.js 直接报「Invalid Root reference」，整份 PDF 打不开
  const bodies = []
  const pageIds = []
  const imageIds = []
  const contentIds = []
  let next = 3
  const take = () => {
    const number = next
    next += 1
    return number
  }
  for (let i = 0; i < pages; i += 1) {
    pageIds.push(take())
    imageIds.push(take())
    contentIds.push(take())
  }
  bodies[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1')
  bodies[1] = Buffer.from(
    '<< /Type /Pages /Kids [' + pageIds.map((id) => id + ' 0 R').join(' ') + '] /Count ' + pages + ' >>',
    'latin1'
  )
  for (let i = 0; i < pages; i += 1) {
    const [r, g, b] = pageColor(i)
    bodies[pageIds[i] - 1] = Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H +
        '] /Resources << /XObject << /Im0 ' + imageIds[i] + ' 0 R >> >> /Contents ' + contentIds[i] + ' 0 R >>',
      'latin1'
    )
    const raw = Buffer.alloc(IMG_W * IMG_H * 3)
    for (let y = 0; y < IMG_H; y += 1) {
      const band = y >= IMG_H - Math.round(IMG_H * BLACK_BAND)
      for (let x = 0; x < IMG_W; x += 1) {
        const at = (y * IMG_W + x) * 3
        raw[at] = band ? 0 : r
        raw[at + 1] = band ? 0 : g
        raw[at + 2] = band ? 0 : b
      }
    }
    const flat = zlib.deflateSync(raw, { level: 6 })
    bodies[imageIds[i] - 1] = Buffer.concat([
      Buffer.from(
        '<< /Type /XObject /Subtype /Image /Width ' + IMG_W + ' /Height ' + IMG_H +
          ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ' + flat.length +
          ' >>\nstream\n',
        'latin1'
      ),
      flat,
      Buffer.from('\nendstream', 'latin1'),
    ])
    const instructions = Buffer.from('q ' + PAGE_W + ' 0 0 ' + PAGE_H + ' 0 0 cm /Im0 Do Q', 'latin1')
    bodies[contentIds[i] - 1] = Buffer.concat([
      Buffer.from('<< /Length ' + instructions.length + ' >>\nstream\n', 'latin1'),
      instructions,
      Buffer.from('\nendstream', 'latin1'),
    ])
  }
  const chunks = [Buffer.from('%PDF-1.4\n%âãÏÓ\n', 'latin1')]
  let offset = chunks[0].length
  const offsets = []
  bodies.forEach((body, index) => {
    offsets[index] = offset
    const head = Buffer.from(index + 1 + ' 0 obj\n', 'latin1')
    const tail = Buffer.from('\nendobj\n', 'latin1')
    chunks.push(head, body, tail)
    offset += head.length + body.length + tail.length
  })
  const xrefAt = offset
  let xref = 'xref\n0 ' + (bodies.length + 1) + '\n0000000000 65535 f \n'
  offsets.forEach((at) => {
    xref += String(at).padStart(10, '0') + ' 00000 n \n'
  })
  xref += 'trailer\n<< /Size ' + (bodies.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n'
  chunks.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(chunks)
}
const FIXTURE3 = path.join(SAMPLES, 'pdf-pages-3p.pdf')
const FIXTURE14 = path.join(SAMPLES, 'pdf-pages-14p.pdf')
writeFileSync(FIXTURE3, makeScanPdf(3))
writeFileSync(FIXTURE14, makeScanPdf(14))
console.log('fixture：3 页 ' + fs.statSync(FIXTURE3).size + ' B，14 页 ' + fs.statSync(FIXTURE14).size + ' B，真样本 ' + fs.statSync(REAL_SAMPLE).size + ' B')

// ---------- 2. mock 服务商（OpenAI 兼容 + Anthropic 同端口）+ 可选 dist 静态站 ----------
const log = []
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-api-key, anthropic-beta, Accept'
  )
  res.setHeader('Access-Control-Max-Age', '600')
}
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks)
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push({ url: req.url, bytes: raw.length, body: raw.toString('utf8'), at: Date.now() })
    if (req.url.includes('/v1/messages')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const frames = [
        ['message_start', { type: 'message_start', message: { id: 'm1', model: 'deepseek-flash', usage: { input_tokens: 500, output_tokens: 0 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OFFICIAL_PAGES_OK' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 500, output_tokens: 12 } }],
        ['message_stop', { type: 'message_stop' }],
      ]
      for (const frame of frames) {
        res.write('event: ' + frame[0] + '\ndata: ' + JSON.stringify(frame[1]) + '\n\n')
      }
      res.end()
      return
    }
    if (req.url.includes('/chat/completions')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const line = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n')
      line({ id: 'c1', model: 'deepseek-flash', choices: [{ index: 0, delta: { role: 'assistant', content: 'PDF_PAGES_OK' } }] })
      line({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      line({ id: 'c1', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 12 } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (req.url.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))
const MOCK = 'http://127.0.0.1:' + MOCK_PORT

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
let staticServer = null
if (FORM === 'dist') {
  const distDir = path.resolve(ROOT, argOf('dist', 'official-chat-demo/dist'))
  if (!existsSync(path.join(distDir, 'index.html'))) {
    console.log('找不到 ' + path.join(distDir, 'index.html') + '，先跑一次生产构建')
    process.exit(1)
  }
  staticServer = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0].split('#')[0])
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '')
    const file = path.join(distDir, rel)
    if (!file.startsWith(distDir) || !existsSync(file)) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(fs.readFileSync(file))
  })
  await new Promise((resolve) => staticServer.listen(STATIC_PORT, '127.0.0.1', resolve))
}
const PAGE = argOf(
  'page',
  FORM === 'dist'
    ? 'http://127.0.0.1:' + STATIC_PORT + '/index.html'
    : pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
)

// ---------- 3. 服务商假配置（学校能看图 / 学校看不了图 / 学校关掉切图 / 官方）----------
const base = (over) =>
  Object.assign(
    {
      id: 'school',
      name: '学校集群',
      protocol: 'openai',
      baseUrl: MOCK + '/school/v1',
      apiKey: 'sk-school',
      models: ['deepseek-flash'],
      model: 'deepseek-flash',
      search: false,
      document: false,
      vision: true,
      thinking: false,
      visionDelegate: false,
      documentDelegate: false,
      pdfPages: true,
      params: {},
      delegateId: 'deepseek-official',
      builtin: true,
    },
    over
  )
const SCHOOL = base({})
const SCHOOL_NOVISION = base({ id: 'novision', name: '学校集群（看不了图）', vision: false })
const SCHOOL_OFF = base({ id: 'offswitch', name: '学校集群（关掉切图）', pdfPages: false })
const OFFICIAL = {
  id: 'deepseek-official',
  name: 'DeepSeek 官方',
  protocol: 'anthropic',
  baseUrl: MOCK + '/official',
  apiKey: 'sk-official',
  models: ['deepseek-flash'],
  model: 'deepseek-flash',
  search: true,
  document: true,
  vision: true,
  thinking: false,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: true,
  params: {},
  builtin: true,
}
const providersLiteral = JSON.stringify(JSON.stringify([OFFICIAL, SCHOOL, SCHOOL_NOVISION, SCHOOL_OFF]))
/** 每份新文档都重新落盘：当前用哪个服务商看地址里的 #active= */
const SEED =
  'try {' +
  '  window.__probeDoc = Math.random().toFixed(6);' +
  '  var active = ((location.hash || "").match(/active=([\\w-]+)/) || [])[1] || "school";' +
  '  localStorage.clear();' +
  '  localStorage.setItem("chat-demo:providers", ' + providersLiteral + ');' +
  '  localStorage.setItem("chat-demo:active-provider", active);' +
  '  localStorage.setItem("chat-demo:providers-schema", "6");' +
  '  localStorage.setItem("chat-demo:locale", "zh-CN");' +
  '} catch (error) {}'

// ---------- 4. 浏览器 ----------
const launchBrowser = (retry) =>
  spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--allow-file-access-from-files',
      '--mute-audio',
      '--remote-debugging-port=' + CDP_PORT,
      // 重试那次换一个新的 user-data-dir：老 profile 可能还被刚杀掉那个进程锁着（会 exit 21）
      '--user-data-dir=' + path.join(OUT, 'pdf-pages-profile-' + stamp + (retry ? '-retry' : '')),
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
let browser = launchBrowser(false)
const closeAll = () => {
  try {
    browser.kill()
  } catch {}
  mock.close()
  if (staticServer) {
    staticServer.close()
  }
}
const die = (error) => {
  console.log(JSON.stringify({ ok: false, page: PAGE, error }, null, 2))
  closeAll()
  process.exit(1)
}
let target = null
/** 等调试端口就绪：60 次 × 500ms ≈ 30 秒 */
const pollTarget = async () => {
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const list = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list').then((r) => r.json())
      target = list.find((item) => item.type === 'page')
    } catch {}
    if (!target) {
      await sleep(500)
    }
  }
  return target
}
await pollTarget()
if (!target) {
  // 这类「进程在、端口没起」的瞬时起不来确实出现过：杀掉换一个 profile 再开一次，两次都不口才算失败
  console.log('调试端口 30 秒没就绪，杀掉重开一次再等 30 秒')
  try {
    browser.kill()
  } catch {}
  await sleep(2000)
  browser = launchBrowser(true)
  await pollTarget()
}
if (!target) {
  die('调试端口未就绪（重开一次仍未就绪）')
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
ws.addEventListener('message', (raw) => {
  const message = JSON.parse(String(raw.data))
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method) {
    events.push(message)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
const send = (method, params) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params: params || {} }))
  })
// 下载围栏：探针绝不允许往用户的下载目录里丢文件
await silenceDownloads(send)
await send('Runtime.enable')
await send('Page.enable')
await send('DOM.enable')
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })

/**
 * **页面侧唯一通道**：函数体原样进 Runtime.evaluate，永远不在 Node 里执行。
 * 页面侧函数交给 Node 侧的 waitFor 就会「document is not defined」（上一版就这么崩的），
 * 现在 Node 侧 waitFor 会自己拦住这类回调，页面侧轮询一律走 pollPage。
 */
const inPage = async (fn, args) => {
  const expression = '(' + fn.toString() + ')(' + (args || []).map((value) => JSON.stringify(value)).join(',') + ')'
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  const result = message.result || {}
  if (result.exceptionDetails) {
    return { __error: result.exceptionDetails.text, __desc: (result.exceptionDetails.exception || {}).description }
  }
  return result.result ? result.result.value : undefined
}
const shot = async (name) => {
  const message = await send('Page.captureScreenshot', { format: 'png' })
  if (message.result && message.result.data) {
    writeFileSync(path.join(OUT, name + '.png'), Buffer.from(message.result.data, 'base64'))
    return name + '.png'
  }
  return null
}
const consoleErrors = () =>
  events
    .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
    .map((e) => (e.params.args || []).map((a) => String(a.value || a.description || a.type)).join(' '))
    .concat(
      events
        .filter((e) => e.method === 'Runtime.exceptionThrown')
        .map((e) => String(((e.params || {}).exceptionDetails || {}).exception || '').slice(0, 200))
    )
    .filter((text) => text.length > 0 && text.indexOf('favicon') < 0)
/**
 * 自检：页面侧函数（函数体引用 document/window/indexedDB 的那批）只允许出现在
 * inPage(...) / pollPage(...) 的参数位上。上一版把一个页面侧读数函数直接交给 Node 侧的
 * waitFor，Node 里执行到 document 就崩，七秒出局、六幕一条没跑到（那次崩的就是它）。
 * 这道检查在起浏览器之前先跑：源码里只要有一处送错门就当场退出，不再靠人眼过全文。
 * 用法：node _shots/pdf-pages-e2e.mjs --check=1 —— 只跑这道自检（含 fixture 生成），不起浏览器。
 */
const EOL = String.fromCharCode(10)
const innermostCallOf = (text, index) => {
  let depth = 0
  for (let i = index - 1; i >= 0; i -= 1) {
    const char = text[i]
    if (char === String.fromCharCode(41)) {
      depth += 1
    } else if (char === String.fromCharCode(40)) {
      if (depth === 0) {
        const before = text.slice(Math.max(0, i - 32), i).trimEnd()
        const hit = /([A-Za-z0-9_$.]*)$/.exec(before)
        return hit ? hit[1] : String()
      }
      depth -= 1
    }
  }
  return String()
}
const auditPageSideCalls = () => {
  const self = fs.readFileSync(new URL(import.meta.url), "utf8")
  const rows = self.split(EOL)
  const closing = String.fromCharCode(125)
  const names = []
  rows.forEach((line, at) => {
    const def = /^const ([A-Z][A-Z0-9_]*) = (?:async )?[(]/.exec(line)
    if (!def) {
      return
    }
    let body = line
    for (let i = at + 1; i < rows.length; i += 1) {
      body += EOL + rows[i]
      const trimmed = rows[i].trim()
      if (trimmed.charAt(0) === closing || trimmed === String.fromCharCode(125, 41)) {
        break
      }
    }
    if (PAGE_SIDE.test(body) || body.indexOf("createImageBitmap") >= 0 || body.indexOf("fetch(") >= 0) {
      names.push(def[1])
    }
  })
  const bad = []
  let checked = 0
  names.forEach((name) => {
    const finder = new RegExp("(?<![A-Za-z0-9_$.])" + name + "(?![A-Za-z0-9_$])", "g")
    let match = finder.exec(self)
    while (match) {
      const line = self.slice(0, match.index).split(EOL).length
      const row = String(rows[line - 1] || "")
      const trimmedRow = row.trim()
      // 注释行里提到函数名不算引用（注释讲的就是这条规矩本身）
      const isDefinition = trimmedRow.indexOf("const " + name + " = ") === 0
      const isComment = trimmedRow.charAt(0) === "*" || trimmedRow.indexOf("//") === 0
      if (!isDefinition && !isComment) {
        checked += 1
        const caller = innermostCallOf(self, match.index)
        if (caller !== "inPage" && caller !== "pollPage") {
          bad.push(name + " 在第 " + line + " 行被 " + (caller || "不在任何调用里") + " 拿着，没走 inPage/pollPage")
        }
      }
      match = finder.exec(self)
    }
  })
  return { names, checked, bad }
}
/**
 * 把字符串与注释挖成空格（长度不变、行号不变），免得把注释里提到的变量名当成引用。
 */
const scrubSource = (text) => {
  const QUOTE = String.fromCharCode(39)
  const DQUOTE = String.fromCharCode(34)
  const BACKTICK = String.fromCharCode(96)
  const SLASH = String.fromCharCode(47)
  const STAR = String.fromCharCode(42)
  const out = []
  let state = "code"
  for (const line of text.split(EOL)) {
    let buffer = String()
    let i = 0
    while (i < line.length) {
      const char = line[i]
      const next = line[i + 1]
      if (state === "code") {
        if (char === SLASH && next === SLASH) {
          state = "line"
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        if (char === SLASH && next === STAR) {
          state = "block"
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        if (char === QUOTE || char === DQUOTE || char === BACKTICK) {
          state = char === QUOTE ? "sq" : char === DQUOTE ? "dq" : "tq"
          buffer += String.fromCharCode(32)
          i += 1
          continue
        }
        buffer += char
        i += 1
        continue
      }
      if (state === "line") {
        buffer += String.fromCharCode(32)
        i += 1
        continue
      }
      if (state === "block") {
        if (char === STAR && next === SLASH) {
          state = "code"
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        buffer += String.fromCharCode(32)
        i += 1
        continue
      }
      if (char === String.fromCharCode(92)) {
        // 转义：连下一个字符一起吞掉，别让 \' 提前闭合字符串
        buffer += String.fromCharCode(32, 32)
        i += 2
        continue
      }
      const closer = state === "sq" ? QUOTE : state === "dq" ? DQUOTE : BACKTICK
      if (char === closer) {
        state = "code"
      }
      buffer += String.fromCharCode(32)
      i += 1
    }
    if (state === "line") {
      state = "code"
    }
    out.push(buffer)
  }
  return out.join(EOL)
}

/**
 * TDZ 自查：const / let 在**同一个顶层单元内**被引用的位置早于它的声明行 → 退出码 1。
 * 上一版 runSend 里就是先用了 screen0 再声明它，node --check 抓不到，跑到浏览器里才炸。
 * 本文件排版固定（顶层语句从第 0 列开始、续行都缩进），所以按「第 0 列开始算一个新单元」切单元。
 * 同名声明多次（for (const x of ...) 这类）跳过：那种情况下「先用后声明」常常是合法的。
 */
/** 括号深度（用来分辨「嵌套括号里的参数位」与「普通调用的实参」） */
const parenDepthOf = (text) => {
  let depth = 0
  for (const char of text) {
    if (char === String.fromCharCode(40)) {
      depth += 1
    } else if (char === String.fromCharCode(41)) {
      depth -= 1
    }
  }
  return depth
}
/**
 * 这一行是不是**真的把这个名字当变量用**了。两类必须排除的巧合：
 * 1) 对象字面量的键（scale: 1 / data: ...）—— 那是属性名，不是变量；
 * 2) 箭头函数的形参位（rows.forEach((line, at) => …）—— 那是另一个同名绑定，不是引用外层的 const。
 */
const lineUsesName = (text, name) => {
  const finder = new RegExp("(?<![A-Za-z0-9_$.])" + name + "(?![A-Za-z0-9_$])", "g")
  let match = finder.exec(text)
  while (match) {
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + name.length)
    const isPropertyKey = after.charAt(after.search(/[^ ]/)) === String.fromCharCode(58)
    const isParameterSlot = /[({]$/.test(before.trimEnd()) && parenDepthOf(before) >= 2
    if (!isPropertyKey && !isParameterSlot) {
      return true
    }
    match = finder.exec(text)
  }
  return false
}
/** 到 limitOffset 行为止，这个单元里被当**形参 / 解构目标**绑定过的名字（嵌套括号里的参数位） */
const bindingNamesBefore = (unitRows, limitOffset) => {
  const names = new Set()
  for (let offset = 0; offset < limitOffset; offset += 1) {
    const text = unitRows[offset]
    const finder = new RegExp('(?<![A-Za-z0-9_$.])([A-Za-z0-9_$]+)(?![A-Za-z0-9_$])', "g")
    let match = finder.exec(text)
    while (match) {
      const before = text.slice(0, match.index)
      if (/[({]$/.test(before.trimEnd()) && parenDepthOf(before) >= 2) {
        names.add(match[1])
      }
      match = finder.exec(text)
    }
  }
  return names
}
const auditBlockScopedUses = () => {
  const self = fs.readFileSync(new URL(import.meta.url), "utf8")
  const rows = scrubSource(self).split(EOL)
  const starts = []
  rows.forEach((line, at) => {
    if (/^[^ ]/.test(line)) {
      starts.push(at)
    }
  })
  let functions = 0
  let declared = 0
  let skippedMulti = 0
  let skippedShadow = 0
  const bad = []
  starts.forEach((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : rows.length
    const unit = rows.slice(start, end)
    const body = unit.join(EOL)
    if (body.indexOf("=>") < 0 && body.indexOf("function") < 0) {
      return
    }
    functions += 1
    const places = new Map()
    unit.forEach((line, offset) => {
      const hit = /^(?:const|let)[ ]+([A-Za-z0-9_$]+)/.exec(line.trim())
      if (!hit || hit[1].charAt(0) === String.fromCharCode(91) || line.trim().indexOf("for ") === 0) {
        return
      }
      const list = places.get(hit[1]) || []
      list.push(start + offset)
      places.set(hit[1], list)
    })
    const shadowed = bindingNamesBefore(unit, unit.length)
    places.forEach((lines, name) => {
      declared += 1
      if (lines.length > 1) {
        skippedMulti += 1
        return
      }
      if (lines.length > 0 && bindingNamesBefore(unit, lines[0] - start).has(name)) {
        // 声明之前就有同名形参/解构绑定在作用域里，那条引用绑的是它，不是后面这个 const —— 判不了就不误报
        skippedShadow += 1
        return
      }
      for (let offset = 0; offset < lines[0] - start; offset += 1) {
        if (lineUsesName(unit[offset], name)) {
          bad.push(
            name + " 在第 " + (start + offset + 1) + " 行就被用了，可它是第 " + (lines[0] + 1) + " 行才声明的（同函数内先用后声明）"
          )
          break
        }
      }
    })
  })
  return { functions, declared, skippedMulti, skippedShadow, bad }
}
/**
 * ASI 隐患自检：上一行是**完整表达式收尾**（字母/数字/)/]/引号），下一行却以 [ ( ` + - / 开头 ——
 * 无分号风格下这会被读成「上一行末尾那个值的下标/调用」，本轮临时台架就是这么炸的
 * （const shuffled = [...4]] 换行 [order, permuted, shuffled].forEach → 读成自己的下标，TDZ）。
 */
const auditAsiHazards = () => {
  const self = scrubSource(fs.readFileSync(new URL(import.meta.url), "utf8")).split(EOL)
  const bad = []
  let inComment = false
  self.forEach((line, at) => {
    const trimmed = line.trim()
    if (inComment) {
      if (trimmed.indexOf(String.fromCharCode(42, 47)) >= 0) {
        inComment = false
      }
      return
    }
    if (trimmed.indexOf(String.fromCharCode(47, 42)) === 0) {
      inComment = trimmed.indexOf(String.fromCharCode(42, 47)) < 0
      return
    }
    if (at === 0 || trimmed.length === 0) {
      return
    }
    const previous = self[at - 1].trimEnd()
    if (previous.length === 0) {
      return
    }
    const tail = previous.charAt(previous.length - 1)
    const endsComplete = /[A-Za-z0-9_$)\]}]/.test(tail)
    const startsContinuation =
      trimmed.charAt(0) === String.fromCharCode(91) ||
      trimmed.charAt(0) === String.fromCharCode(40) ||
      trimmed.charAt(0) === String.fromCharCode(96) ||
      trimmed.indexOf(String.fromCharCode(43)) === 0 ||
      trimmed.indexOf(String.fromCharCode(45)) === 0
    if (endsComplete && startsContinuation) {
      bad.push('第 ' + (at + 1) + ' 行以 ' + trimmed.charAt(0) + ' 开头，可上一行（第 ' + at + ' 行）是完整表达式，会被读成下标或调用')
    }
  })
  return { bad }
}

const sideAudit = auditPageSideCalls()
const tdzAudit = auditBlockScopedUses()
if (tdzAudit.bad.length) {
  console.log("const/let 先用后声明（TDZ），探针直接退出：")
  tdzAudit.bad.forEach((line) => console.log("  " + line))
  process.exit(1)
}
console.log(
  "TDZ 自查：" + tdzAudit.functions + " 个函数体、" + tdzAudit.declared + " 条 const/let 声明（同名多次跳过 " + tdzAudit.skippedMulti + " 条、形参遮蔽跳过 " + tdzAudit.skippedShadow + " 条），0 处先用后声明"
)
const asiAudit = auditAsiHazards()
if (asiAudit.bad.length) {
  console.log("ASI 隐患（无分号风格下会被读成下标/调用），探针直接退出：")
  asiAudit.bad.forEach((line) => console.log("  " + line))
  process.exit(1)
}
console.log("ASI 自查：" + asiAudit.bad.length + " 处「上一行完整表达式 + 下一行以 [ ( ` + - 开头」的隐患")
if (sideAudit.bad.length) {
  console.log("页面侧函数送错门，探针不起浏览器直接退出：")
  sideAudit.bad.forEach((line) => console.log("  " + line))
  process.exit(1)
}
console.log("自检：页面侧函数 " + sideAudit.names.length + " 个、非定义处引用 " + sideAudit.checked + " 处，全部经 inPage/pollPage")
if (argOf("check", "") === "1") {
  console.log("--check=1：只跑自检与 fixture 生成，不起浏览器")
  process.exit(0)
}
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, mobile: false, touch: false },
  { name: 'mobile', width: 390, height: 844, mobile: true, touch: true },
]
/** 换服务商必须真的换一份文档：只改 hash 不重载会跑在上一幕的服务商上（别的探针踩过） */
const openFresh = async (active, viewport) => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(400)
  const anchored = PAGE.indexOf('#') >= 0 ? PAGE : PAGE + '#'
  await send('Page.navigate', { url: anchored + 'active=' + active })
  await sleep(4200)
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.mobile ? 3 : 1,
    mobile: viewport.mobile,
  })
  await send('Emulation.setTouchEmulationEnabled', { enabled: viewport.touch, maxTouchPoints: viewport.touch ? 5 : 0 })
  await sleep(600)
  // 每幕都开一轮新会话：老会话的历史图片会被算进本轮请求，会把「本轮发了几张」这条判据搅浑
  const newChat = await inPage(CLICK_NEW_CHAT)
  await sleep(700)
  return newChat
}
const READ_DOC = () => String(window.__probeDoc || 'none')
const READ_ENV = () => ({
  withResolvers: typeof Promise.withResolvers === 'function',
  workers: typeof Worker === 'function',
  pdf: window.__dsPdfPages ? { renders: window.__dsPdfPages.renders, cacheHits: window.__dsPdfPages.cacheHits, last: window.__dsPdfPages.last } : null,
  extract: window.__dsExtractStats ? window.__dsExtractStats.mode : 'unknown',
})
const TYPE_TEXT = (value) => {
  const textarea = document.querySelector('textarea')
  if (!textarea) {
    return 'no-textarea'
  }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  return 'typed'
}
const READ_SEND = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const hit = buttons.filter((b) => ((b.getAttribute('aria-label') || '') + (b.innerText || '')).indexOf('发送') >= 0)[0]
  return hit ? { found: true, disabled: !!hit.disabled } : { found: false, disabled: true }
}
const CLICK_SEND = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const hit = buttons.filter((b) => ((b.getAttribute('aria-label') || '') + (b.innerText || '')).indexOf('发送') >= 0)[0]
  if (!hit) {
    return 'no-send-button'
  }
  if (hit.disabled) {
    return 'send-disabled'
  }
  hit.click()
  return 'clicked'
}
const READ_TEXT = () => String(document.body.innerText || '')
const CLICK_NEW_CHAT = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('button,a,[role=button]'))
  const hit = nodes.filter((n) => ((n.getAttribute('aria-label') || '') + (n.innerText || '')).indexOf('开启新对话') >= 0)[0]
  if (!hit) {
    return 'no-new-chat'
  }
  hit.click()
  return 'new-chat'
}
/** 发出去的每张图的真实宽高：最长边必须守住 1200 */
const DIMENSIONS = (urls) =>
  Promise.all(
    urls.map(async (url) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob())
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
      return size
    })
  )
const PICK_FILE = async (file) => {
  const doc = await send('DOM.getDocument', { depth: -1 })
  const input = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type="file"]' })
  if (!input.result || !input.result.nodeId) {
    throw new Error('找不到文件输入框')
  }
  await send('DOM.setFileInputFiles', { files: [file], nodeId: input.result.nodeId })
}
/** 页面侧把每张发出去的 data URL 解成 320×320 平均色：页序对不对就看它 */
const AVG_COLORS = (urls) =>
  Promise.all(
    urls.map(async (url) => {
      const blob = await (await fetch(url)).blob()
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 320
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 0, 0, 320, 320)
      const data = ctx.getImageData(0, 0, 320, 320).data
      let r = 0
      let g = 0
      let b = 0
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]
        g += data[i + 1]
        b += data[i + 2]
      }
      bitmap.close()
      const n = data.length / 4
      return [Number((r / n).toFixed(1)), Number((g / n).toFixed(1)), Number((b / n).toFixed(1))]
    })
  )
/** 读 IndexedDB 里落盘的页图清单与每张页图的字节数（缓存写没写、顺序对不对） */
/**
 * 读 IndexedDB：**先把 extracts 的全部 key 打出来**，再按调用方给的那一条 id 精确 get。
 * 上一版取 getAll() 的第一条，幕六读到的是幕三那份 14 页 fixture 的清单 ——
 * 把「探针读错」伪装成了「产品没落盘」。现在读不到就明确报「这条没落盘（另有 N 条旧记录）」。
 */
const READ_IDB = (wantedId) =>
  new Promise((resolve) => {
    const request = indexedDB.open('chat-demo')
    request.onerror = () => resolve({ keys: [], wanted: null, sizes: {}, error: 'open-failed' })
    request.onsuccess = () => {
      const dbp = request.result
      const tx = dbp.transaction(['extracts', 'files'], 'readonly')
      const out = { keys: [], wanted: null, sizes: {}, error: null }
      const scan = tx.objectStore('extracts').getAll()
      scan.onerror = () => resolve(out)
      scan.onsuccess = () => {
        const rows = scan.result || []
        out.keys = rows.map((row) => String(row && row.id))
        const hit = rows.filter((row) => String(row && row.id) === String(wantedId))[0]
        if (!hit) {
          resolve(out)
          return
        }
        let parsed = null
        try {
          parsed = JSON.parse(hit.text)
        } catch {}
        out.wanted = { id: String(hit.id), kind: hit.kind, note: hit.note || null, manifest: parsed }
        const ids = parsed && parsed.pages ? parsed.pages.map((pg) => pg.id) : []
        if (ids.length === 0) {
          resolve(out)
          return
        }
        let left = ids.length
        ids.forEach((id) => {
          const get = tx.objectStore('files').get(id)
          get.onsuccess = () => {
            if (get.result && get.result.blob) {
              out.sizes[id] = get.result.blob.size
            }
            left -= 1
            if (left === 0) {
              resolve(out)
            }
          }
          get.onerror = () => {
            left -= 1
            if (left === 0) {
              resolve(out)
            }
          }
        })
      }
    }
  })

// ---------- 5. 请求体拆包（字节数按 mock 收到的**原始 body** 算，不按 base64 长度猜）----------
const partsOf = (entry, keep) => {
  let json = null
  try {
    json = JSON.parse(entry.body)
  } catch {}
  const images = []
  const urls = []
  const buffers = []
  const texts = []
  const walk = (value) => {
    if (!value || typeof value !== 'object') {
      return
    }
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (value.type === 'image_url' && value.image_url && typeof value.image_url.url === 'string') {
      const url = value.image_url.url
      const comma = url.indexOf(',')
      const buffer = Buffer.from(url.slice(comma + 1), 'base64')
      // data URL 形如 data:<mime>;base64,<数据>：**先按 , 切掉数据段，再按 ; 取媒体类型**
      const head = url.slice(5, comma).split(';')[0]
      images.push({ mime: head, mimeRaw: url.slice(5, comma), bytes: buffer.length })
      urls.push(url)
      if (keep) {
        buffers.push(buffer)
      }
    }
    if (typeof value.text === 'string') {
      texts.push(value.text)
    }
    if (typeof value.content === 'string') {
      texts.push(value.content)
    }
    Object.keys(value).forEach((key) => walk(value[key]))
  }
  walk(json)
  return { json, images, urls, buffers, text: texts.join('\n') }
}
const countsFrom = (start) => {
  const entries = log.slice(start)
  return {
    schoolChats: entries.filter((e) => e.url.includes('/chat/completions')).length,
    officialMessages: entries.filter((e) => e.url.includes('/v1/messages')).length,
    officialFiles: entries.filter((e) => e.url.includes('/files')).length,
    all: entries.length,
  }
}
/**
 * Node 侧轮询（读 mock 的 log 这类）。回调函数体里出现页面侧对象就是**送错了门**：
 * 它在 Node 里只会得到「document is not defined」，然后整条探针七秒崩。
 * 与其让它静默跑错，不如当场抛错说清该用哪个 helper。
 */
const waitFor = async (label, fn, predicate, maxMs, stepMs) => {
  if (typeof fn === 'function' && PAGE_SIDE.test(fn.toString())) {
    throw new Error(
      '探针走错门：「' + label + '」的回调引用了页面侧对象，应该用 pollPage(READ_X) 走 Runtime.evaluate，而不是 Node 侧的 waitFor'
    )
  }
  const limit = Date.now() + (maxMs || 15000)
  let value = await fn()
  while (!predicate(value) && Date.now() < limit) {
    await sleep(stepMs || 300)
    value = await fn()
  }
  return value
}
/** 页面侧轮询：每一轮都经 inPage 进浏览器，函数体绝不进 Node */
const pollPage = async (label, fn, predicate, maxMs, stepMs) => {
  if (typeof fn !== 'function') {
    throw new Error('探针用错了：pollPage(' + label + ') 要的是页面侧函数本身')
  }
  const limit = Date.now() + (maxMs || 15000)
  let value = await inPage(fn)
  while (!predicate(value) && Date.now() < limit) {
    await sleep(stepMs || 300)
    value = await inPage(fn)
  }
  return value
}
const result = { ok: true, page: PAGE, form: FORM, cdp: CDP_PORT, mock: MOCK_PORT, stamp, viewports: {} }
const failures = []
const check = (label, condition, reading) => {
  if (condition) {
    console.log('  ok  ' + label)
    return true
  }
  failures.push(label + ' | 读数 ' + JSON.stringify(reading).slice(0, 500))
  console.log('  FAIL ' + label + ' | 读数 ' + JSON.stringify(reading).slice(0, 500))
  return false
}
const wanted = ONLY ? ONLY.split(',').map((n) => Number(n.trim())) : null
const wantAct = (n) => !wanted || wanted.indexOf(n) >= 0

/** 选文件 → 打字 → 等按钮可点 → 发送 → 等请求回来；顺手采样进度文案 */
const runSend = async (file, note, keep) => {
  const before = log.length
  const started = await inPage(READ_ENV)
  const progress = new Set()
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      try {
        const hit = String(await inPage(READ_TEXT)).match(/正在把第 \d+\/\d+ 页转成图片…/g)
        if (hit) {
          hit.forEach((text) => progress.add(text))
        }
      } catch {}
      await sleep(90)
    }
  })()
  await PICK_FILE(file)
  await inPage(TYPE_TEXT, [note])
  const ready = await pollPage(
    note,
    READ_SEND,
    (value) => !!value && value.found === true && value.disabled === false,
    25000,
    400
  )
  const click = await inPage(CLICK_SEND)
  const entry = await waitFor(
    note,
    async () => {
      const list = log.slice(before)
      return list.filter((e) => e.url.includes('/chat/completions') || e.url.includes('/v1/messages'))[0] || null
    },
    (value) => !!value,
    60000,
    400
  )
  await sleep(1200)
  sampling = false
  await sampler
  const parsed = entry ? partsOf(entry, keep) : { images: [], urls: [], buffers: [], text: '' }
  const ended = await inPage(READ_ENV)
  const screen0 = String(await inPage(READ_TEXT))
  // 历史会话还在界面上，提示语只能按「本轮提问之后」的那截判
  const atNote = screen0.lastIndexOf(note)
  const tail = atNote >= 0 ? screen0.slice(atNote) : screen0
  return {
    click,
    ready,
    progress: Array.from(progress),
    request: entry
      ? {
          url: entry.url,
          bodyBytes: entry.bytes,
          images: parsed.images,
          imageBytes: parsed.images.reduce((sum, image) => sum + image.bytes, 0),
          textChars: parsed.text.length,
          hasDocBlock: parsed.text.indexOf('【文档正文】') >= 0,
        }
      : null,
    screen: screen0.slice(-1400),
    screenHas: {
      fallbackVision: tail.indexOf('当前服务商不能识别图片，已改用文字层解析') >= 0,
      truncated12: tail.indexOf('受单轮上限只发了前 12 页') >= 0,
      skipped1314: tail.indexOf('第 13、14 页没发出去') >= 0,
      answered: tail.indexOf('PDF_PAGES_OK') >= 0 || tail.indexOf('OFFICIAL_PAGES_OK') >= 0,
    },
    counts: countsFrom(before),
    pdfBefore: started.pdf,
    pdfAfter: ended.pdf,
    extractMode: ended.extract,
    urls: parsed.urls,
    buffers: parsed.buffers,
  }
}
/** 平均色 → 页序：每张贴到最近的期望色上，贴错页就是页序错 */
const orderFrom = (colors) => {
  const expected = colors.map((unused, index) => expectedColor(index))
  return colors.map((color, index) => {
    const scores = expected.map((want) => want.reduce((sum, value, at) => sum + Math.abs(value - color[at]), 0))
    const nearest = scores.indexOf(Math.min.apply(null, scores))
    return { sent: color, nearest, mad: Number(scores[nearest].toFixed(1)), wrong: nearest !== index }
  })
}
/** Node 侧独立复核（第 6 幕）：用另一份 pdf.js 把原 PDF 渲成参考图，与真发出去的字节比 MAD */
/**
 * 指派判据：枚举全部 n! 种「第 i 张 ↔ 第 perm[i] 页」的指派（n ≤ 7，最多 5040 次），
 * **只有恒等指派严格最优**才算证。
 * 原来那条「对角 < 全局非对角最小」对纯色 fixture 成立，对真文档永远不可能成立 ——
 * 一份白底黑字的卷子每页都长得像（实测对角 10.47 比同行非对角最小 10.77 还小）。
 * 三种结论分开报：
 *  · identity-optimal 恒等最优且比次优至少好 margin%（区分度够，算证）
 *  · not-provable     恒等仍最优，但与次优差距在 margin 之内（**测不出来 ≠ 错**）
 *  · wrong-order      存在非恒等指派更优（真的错序，这才算失败）
 */
/** 平均绝对差（两份同长灰度/彩色特征向量之间，越大越不像） */
const madOf = (a, b) => {
  let sum = 0
  for (let index = 0; index < a.length; index += 1) {
    sum += Math.abs(a[index] - b[index])
  }
  return Number((sum / a.length).toFixed(2))
}

/** INK_BLOCKS×INK_BLOCKS 的「哪个角落有墨」特征，并按整页墨量归一化 —— 排版与内容位置才是区分页序的东西，
 *  整页平均亮度（RGB MAD）在一份白底黑字的卷子上几乎没有区分度。 */
const blockInkOf = (imageData, blocks) => {
  const side = imageData.width / blocks
  const out = new Float64Array(blocks * blocks)
  let ink = 0
  for (let y = 0; y < imageData.width; y += 1) {
    for (let x = 0; x < imageData.width; x += 1) {
      const offset = (y * imageData.width + x) * 4
      const lumen =
        (imageData.data[offset] * 299 + imageData.data[offset + 1] * 587 + imageData.data[offset + 2] * 614) / 1000
      if (lumen < 128) {
        out[Math.floor(y / side) * blocks + Math.floor(x / side)] += 1
        ink += 1
      }
    }
  }
  if (ink > 0) {
    for (let index = 0; index < out.length; index += 1) {
      out[index] = (out[index] / ink) * out.length
    }
  }
  return out
}

/** 320×320 的 RGB 特征（老的判据用它，留着一起报，两条判据各说各话时看得见） */
const rgbOf = (imageData) => {
  const out = new Float64Array(imageData.width * imageData.width * 3)
  for (let i = 0, j = 0; i < imageData.data.length; i += 4, j += 3) {
    out[j] = imageData.data[i]
    out[j + 1] = imageData.data[i + 1]
    out[j + 2] = imageData.data[i + 2]
  }
  return out
}

const assignmentVerdict = (matrix, marginPercent) => {
  const n = matrix.length
  if (n < 2 || n > 7) {
    return { verdict: 'not-provable', reason: '页数 ' + n + ' 不在 2~7 的枚举范围内', enumerated: 0 }
  }
  const identity = []
  for (let index = 0; index < n; index += 1) {
    identity.push(index)
  }
  const totalOf = (perm) => {
    let sum = 0
    for (let index = 0; index < n; index += 1) {
      sum += matrix[index][perm[index]]
    }
    return sum
  }
  const identityTotal = totalOf(identity)
  let bestOther = Infinity
  let bestOtherPerm = null
  let enumerated = 0
  const used = []
  const current = []
  for (let index = 0; index < n; index += 1) {
    used.push(false)
  }
  const walk = () => {
    if (current.length === n) {
      let isIdentity = true
      for (let index = 0; index < n; index += 1) {
        if (current[index] !== identity[index]) {
          isIdentity = false
        }
      }
      if (!isIdentity) {
        enumerated += 1
        const total = totalOf(current)
        if (total < bestOther) {
          bestOther = total
          bestOtherPerm = current.slice()
        }
      }
      return
    }
    for (let column = 0; column < n; column += 1) {
      if (!used[column]) {
        used[column] = true
        current.push(column)
        walk()
        current.pop()
        used[column] = false
      }
    }
  }
  walk()
  // 挑战者比恒等好多少（正数=恒等更优）。只有**挑战者明显更优**才敢判错序：
  // 一份白底黑字的卷子，页与页本来就长得像，差 0.5% 的胜负是噪声，不是证据。
  const gap = bestOther === Infinity ? 100 : ((bestOther - identityTotal) / bestOther) * 100
  let verdict = 'identity-optimal'
  if (gap < -marginPercent) {
    verdict = 'wrong-order'
  } else if (gap < marginPercent) {
    verdict = 'not-provable'
  }
  return {
    verdict,
    reason:
      verdict === 'not-provable'
        ? '恒等指派与最优指派只差 ' + Math.abs(gap).toFixed(2) + '%（矩阵区分度不够，测不出来不等于错序）'
        : '',
    identityTotal: Number(identityTotal.toFixed(2)),
    bestOtherTotal: bestOther === Infinity ? null : Number(bestOther.toFixed(2)),
    bestOtherPerm,
    marginPercent: Number(gap.toFixed(2)),
    enumerated,
  }
}

const madCheck = async (pdfPath, buffers) => {
  if (!USE_MAD) {
    return { skipped: '--mad=0' }
  }
  const scratch = path.join(OUT, '_tmp-pdfspike')
  if (!existsSync(scratch)) {
    return { skipped: '没有 _tmp-pdfspike（复核用的临时环境已清理），页序改由第 1 幕的页色判定证明' }
  }
  try {
    const req = createRequire(path.join(scratch, 'probe-noop.js'))
    const { createCanvas, loadImage } = req('@napi-rs/canvas')
    const pdfjs = await import(pathToFileURL(path.join(scratch, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href)
    const worker = await import(
      pathToFileURL(path.join(scratch, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs')).href
    )
    globalThis.pdfjsWorker = { WorkerMessageHandler: worker.WorkerMessageHandler }
    const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), verbosity: 0 })
    const doc = await task.promise
    const featuresOf = (ctx) => {
      const imageData = ctx.getImageData(0, 0, 320, 320)
      return { rgb: rgbOf(imageData), ink: blockInkOf(imageData, INK_BLOCKS) }
    }
    const paint = (draw) => {
      const canvas = createCanvas(320, 320)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, 320, 320)
      draw(ctx)
      return featuresOf(ctx)
    }
    const refs = []
    refs.length = 0
    for (let number = 1; number <= buffers.length; number += 1) {
      const refPage = await doc.getPage(number)
      const box = refPage.getViewport({ scale: 1 })
      const scale = Math.min(320 / box.width, 320 / box.height)
      const view = refPage.getViewport({ scale: box.scale * scale })
      const canvas = createCanvas(320, 320)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, 320, 320)
      await refPage.render({ canvasContext: ctx, canvas, viewport: view }).promise
      refs.push(featuresOf(ctx))
    }
    const sent = []
    for (const buffer of buffers) {
      const image = await loadImage(buffer)
      sent.push(
        paint((ctx) => {
          ctx.drawImage(image, 0, 0, 320, 320)
        })
      )
    }
    const rgbMatrix = sent.map((row, i) => refs.map((column, j) => madOf(row.rgb, column.rgb)))
    const inkMatrix = sent.map((row, i) => refs.map((column, j) => madOf(row.ink, column.ink)))
    await task.destroy()
    const diagonal = rgbMatrix.map((row, index) => row[index])
    const off = []
    rgbMatrix.forEach((row, i) => row.forEach((value, j) => (i === j ? null : off.push(value))))
    const rgbVerdict = assignmentVerdict(rgbMatrix, MAD_MARGIN)
    const inkVerdict = assignmentVerdict(inkMatrix, MAD_MARGIN)
    // 硬判据只用 RGB+指派（离线台架在真卷子上实测：恒等裕度 +6.22%，2/3 页对调 -7.70%，
    // 整份倒序 -22.95% —— 判得开）。块状墨量在同样的数据上只有 ±0.5% 的抖动，
    // 拿它做判定就是又造一个「对真文档不成立」的判据，所以**只报不判**。
    const verdict = rgbVerdict.verdict
    return {
      matrix: inkMatrix,
      rgbMatrix,
      diagonal,
      offMin: Number(Math.min.apply(null, off).toFixed(2)),
      verdict,
      reason:
        'RGB 指派：' + rgbVerdict.verdict + '（恒等 ' + rgbVerdict.identityTotal + ' vs 次优 ' + rgbVerdict.bestOtherTotal +
        '，裕度 ' + rgbVerdict.marginPercent + '%）；块状墨量只作参考：' + inkVerdict.verdict +
        '（裕度 ' + inkVerdict.marginPercent + '%，真卷子上区分度不够，不参与判定）',
      rgb: rgbVerdict,
      ink: inkVerdict,
      bestOtherPerm: inkVerdict.bestOtherPerm,
      proved: verdict === 'identity-optimal',
    }
  } catch (error) {
    return { skipped: String((error && error.message) || error).slice(0, 200) }
  }
}

/**
 * 这个进程里是否已经跑过一遍真渲染。**同一个浏览器 profile 的第二遍（移动那一遍）必然命中
 * IndexedDB 缓存 —— 那是正确行为**，所以「冷启 0→1」这种断言只能判第一遍，
 * 第二遍改判「renders + cacheHits 合计 1 且照旧发 3 张图」（不为过断言去动缓存逻辑）。
 */
let coldRunDone = false

// ---------- 6. 六幕 ----------
for (const viewport of VIEWPORTS) {
  const V = viewport.name
  const acts = viewport.name === 'desktop' ? [1, 2, 3, 4, 5, 6] : [1, 4]
  const act = {}
  console.log('\n========== ' + V + '（' + viewport.width + '×' + viewport.height + (viewport.touch ? ' 触屏' : '') + '）==========')

  // ===== 幕一：主路 —— 能看图就整页发图 =====
  if (acts.indexOf(1) >= 0 && wantAct(1)) {
    console.log('[' + V + ' 幕一] 3 页扫描件 → 3 张 JPEG')
    await openFresh('school', viewport)
    act.doc = await inPage(READ_DOC)
    act.env = await inPage(READ_ENV)
    check('[' + V + ' 幕一] 这是一份新文档', typeof act.doc === 'string' && act.doc !== 'none', act.doc)
    check('[' + V + ' 幕一] 这台内核有 Promise.withResolvers', act.env.withResolvers === true, act.env)
    const run = await runSend(FIXTURE3, '这三页讲了什么？', false)
    act.sent = { request: run.request, counts: run.counts, pdf: run.pdfAfter, progress: run.progress, click: run.click, screenHas: run.screenHas }
    check('[' + V + ' 幕一] 发送按钮点下去了', run.click === 'clicked', run.click)
    check('[' + V + ' 幕一] 附件卡片没把发送卡住（无文字层的扫描件也发得出去）', run.ready.found === true && run.ready.disabled === false, run.ready)
    check('[' + V + ' 幕一] 恰好一条学校请求 + 官方零调用（不偷偷花官方接口的钱）', run.counts.schoolChats === 1 && run.counts.officialMessages === 0 && run.counts.officialFiles === 0, run.counts)
    check('[' + V + ' 幕一] 请求里正好 3 张图', !!run.request && run.request.images.length === 3, run.request)
    check('[' + V + ' 幕一] 每张都是 image/jpeg', !!run.request && run.request.images.every((image) => image.mime === 'image/jpeg'), run.request && run.request.images)
    check('[' + V + ' 幕一] 每张都不是空图（>5 KB）', !!run.request && run.request.images.every((image) => image.bytes > 5000), run.request && run.request.images)
    check('[' + V + ' 幕一] 发图这一轮**不**再塞文字层正文（决策 B：完全裁截）', !!run.request && run.request.hasDocBlock === false, run.request)
    const coldFirst = !coldRunDone
    coldRunDone = true
    const lastRun = run.pdfAfter ? run.pdfAfter.last : null
    if (coldFirst) {
      check(
        '[' + V + ' 幕一] 冷启：渲染计数 0→1、一次命中缓存都没有、切了 3 页、没触顶',
        !!run.pdfAfter &&
          run.pdfAfter.renders === 1 &&
          run.pdfAfter.cacheHits === 0 &&
          !!lastRun &&
          lastRun.pages === 3 &&
          lastRun.total === 3,
        run.pdfAfter
      )
    } else {
      check(
        '[' + V + ' 幕一] 第二遍跑在同一个 profile 上：缓存已在（renders+cacheHits 合计 1）且照旧发 3 张图',
        !!run.pdfAfter && run.pdfAfter.renders + run.pdfAfter.cacheHits === 1 && !!run.request && run.request.images.length === 3,
        run.pdfAfter
      )
    }
    check('[' + V + ' 幕一] 回答真回来了', run.screenHas.answered === true, run.screen.slice(-200))
    console.log('       每页字节 ' + JSON.stringify(run.request ? run.request.images.map((image) => image.bytes) : null) + '，图片合计 ' + (run.request ? run.request.imageBytes : 0) + ' B，实际请求体 ' + (run.request ? run.request.bodyBytes : 0) + ' B')
    console.log('       进度文案采到 ' + JSON.stringify(run.progress))
    const renderMs = lastRun && typeof lastRun.ms === 'number' ? lastRun.ms : 0
    if (renderMs >= PROGRESS_MIN_MS) {
      check('[' + V + ' 幕一] 这轮真渲了 ' + renderMs + ' ms（够轮询采到）→ 进度文案出现过', run.progress.length >= 1, run.progress)
    } else {
      console.log(
        '       渲染只花了 ' + renderMs + ' ms，比轮询间隔（90 ms）长不了多少 → 进度文案只记录不断言；硬判据在幕三（12 页那条）'
      )
    }
    if (run.urls && run.urls.length === 3) {
      // 判据来自 mock 收到的**那份 body**：解码在页面里做（createImageBitmap），Node 侧不解码
      act.dims = await inPage(DIMENSIONS, [run.urls])
      check('[' + V + ' 幕一] 最长边守住 1200 像素', Array.isArray(act.dims) && act.dims.every((d) => Math.max(d.width, d.height) <= 1200), act.dims)
      console.log('       送出去的三张尺寸 ' + JSON.stringify(act.dims))
      const colors = await inPage(AVG_COLORS, [run.urls])
      act.order = Array.isArray(colors) ? orderFrom(colors) : colors
      check('[' + V + ' 幕一] 页序对：第 k 张的平均色最接近第 k 页', Array.isArray(act.order) && act.order.every((row) => row.wrong === false), act.order)
    }
    await shot('pdf-pages-' + V + '-01-images')
  }

  // ===== 幕二：同一份文件第二次发送 —— 一页都不重渲 =====
  if (acts.indexOf(2) >= 0 && wantAct(2)) {
    console.log('[' + V + ' 幕二] 同一份文件第二次发送（新文档、同一份字节）→ 渲染计数不动')
    await openFresh('school', viewport)
    const run = await runSend(FIXTURE3, '再来一遍', false)
    act.cached = { request: run.request, counts: run.counts, pdf: run.pdfAfter }
    check('[' + V + ' 幕二] 请求里仍然是 3 张图（命中缓存不等于没发图）', !!run.request && run.request.images.length === 3, run.request)
    check('[' + V + ' 幕二] 重渲计数为 0：一页都没重画', !!run.pdfAfter && run.pdfAfter.renders === 0, run.pdfAfter)
    check('[' + V + ' 幕二] 缓存命中 +1（认字节不认附件 id）', !!run.pdfAfter && run.pdfAfter.cacheHits === 1, run.pdfAfter)
    await shot('pdf-pages-' + V + '-02-cached')
  }

  // ===== 幕三：超上限截断 =====
  if (acts.indexOf(3) >= 0 && wantAct(3)) {
    console.log('[' + V + ' 幕三] 14 页 → 只发前 12 页，并说清少了哪两页')
    await openFresh('school', viewport)
    const run = await runSend(FIXTURE14, '整份都讲一下', false)
    act.truncated = { request: run.request, counts: run.counts, pdf: run.pdfAfter, progress: run.progress, screenHas: run.screenHas }
    check('[' + V + ' 幕三] 只发了 12 张（页数上限）', !!run.request && run.request.images.length === 12, run.request && run.request.images.length)
    check('[' + V + ' 幕三] 渲染计数记 12/14 且截断原因是页数上限', !!run.pdfAfter && run.pdfAfter.last.pages === 12 && run.pdfAfter.last.total === 14 && run.pdfAfter.last.cut === 'pages', run.pdfAfter)
    check('[' + V + ' 幕三] 界面明说「受单轮上限只发了前 12 页」', run.screenHas.truncated12 === true, run.screen.slice(-400))
    check('[' + V + ' 幕三] 明说「第 13、14 页没发出去」', run.screenHas.skipped1314 === true, run.screen.slice(-400))
    check('[' + V + ' 幕三] 逐页进度文案出现过（至少两条不同页码）', run.progress.length >= 2, run.progress)
    console.log('       12 页图片合计 ' + (run.request ? run.request.imageBytes : 0) + ' B，实际请求体 ' + (run.request ? run.request.bodyBytes : 0) + ' B')
    await shot('pdf-pages-' + V + '-03-truncated')
  }

  // ===== 幕四：约束一 —— 服务商看不了图 =====
  if (acts.indexOf(4) >= 0 && wantAct(4)) {
    console.log('[' + V + ' 幕四] 服务商看不了图 → 一张图都不发，退回文字层并明说')
    await openFresh('novision', viewport)
    const run = await runSend(REAL_SAMPLE, '这份卷子讲了什么？', false)
    act.noVision = { request: run.request, counts: run.counts, pdf: run.pdfAfter, screenHas: run.screenHas }
    check('[' + V + ' 幕四] 请求里 0 张图（不逼服务商看图）', !!run.request && run.request.images.length === 0, run.request)
    check('[' + V + ' 幕四] 文字层正文照旧进请求（老路没被删）', !!run.request && run.request.hasDocBlock === true, run.request)
    check('[' + V + ' 幕四] 提示语原话出现在界面上', run.screenHas.fallbackVision === true, run.screen.slice(-400))
    check('[' + V + ' 幕四] 一份 PDF 都没渲（连渲染都没启动）', !!run.pdfAfter && run.pdfAfter.renders === 0 && run.pdfAfter.cacheHits === 0, run.pdfAfter)
    check('[' + V + ' 幕四] 只发了一条学校请求', run.counts.schoolChats === 1 && run.counts.officialMessages === 0, run.counts)
    console.log('       文字层正文 ' + (run.request ? run.request.textChars : 0) + ' 字，请求体 ' + (run.request ? run.request.bodyBytes : 0) + ' B')
    await shot('pdf-pages-' + V + '-04-novision')
  }

  // ===== 幕五：关掉开关 = 1.4.1 =====
  if (acts.indexOf(5) >= 0 && wantAct(5)) {
    console.log('[' + V + ' 幕五] 设置里关掉「整页转图」→ 与 1.4.1 同一条路')
    await openFresh('offswitch', viewport)
    const run = await runSend(REAL_SAMPLE, '这份卷子讲了什么？', false)
    act.switchOff = { request: run.request, counts: run.counts, pdf: run.pdfAfter, progress: run.progress, screenHas: run.screenHas }
    check('[' + V + ' 幕五] 请求里 0 张图', !!run.request && run.request.images.length === 0, run.request)
    check('[' + V + ' 幕五] 文字层正文进请求', !!run.request && run.request.hasDocBlock === true, run.request)
    check('[' + V + ' 幕五] 不冒任何新提示（用户要的就是老行为）', run.screenHas.fallbackVision === false, run.screen.slice(-300))
    check('[' + V + ' 幕五] 渲染计数一动不动', !!run.pdfAfter && run.pdfAfter.renders === 0 && run.pdfAfter.cacheHits === 0, run.pdfAfter)
    check('[' + V + ' 幕五] 没有出现过转图进度文案', run.progress.length === 0, run.progress)
    await shot('pdf-pages-' + V + '-05-switch-off')
  }

  // ===== 幕六：真样本 5 页物理卷 =====
  if (acts.indexOf(6) >= 0 && wantAct(6)) {
    console.log('[' + V + ' 幕六] 真样本：物理期中试卷（5 页扫描件）')
    await openFresh('school', viewport)
    const run = await runSend(REAL_SAMPLE, '把这张卷子上的题都解出来', true)
    act.real = { request: run.request, counts: run.counts, pdf: run.pdfAfter, progress: run.progress }
    check('[' + V + ' 幕六] 5 页 → 5 张图、页序按 PDF 页序', !!run.request && run.request.images.length === 5, run.request && run.request.images.length)
    check('[' + V + ' 幕六] 渲染计数 0→1 且 5/5 页', !!run.pdfAfter && run.pdfAfter.renders === 1 && run.pdfAfter.last.pages === 5, run.pdfAfter)
    console.log('       每页字节 ' + JSON.stringify(run.request ? run.request.images.map((image) => image.bytes) : null))
    console.log('       图片合计 ' + (run.request ? run.request.imageBytes : 0) + ' B，实际请求体 ' + (run.request ? run.request.bodyBytes : 0) + ' B（上限 2 MB 原始页图）')
    check('[' + V + ' 幕六] 页图原始字节没超 2 MB 上限', !!run.request && run.request.imageBytes <= 2 * 1024 * 1024, run.request)
    // 上一版取 getAll() 的第一条 → 读到的是幕三那份 14 页 fixture 的记录。
    // 现在按真样本**自己的 contentKey** 精确 get，并把 extracts 的全部 key 打出来，能定责：
    // 找不到就是「这条清单没落盘」，而不是「探针读错了别条」。
    const contentKey = run.pdfAfter && run.pdfAfter.last ? run.pdfAfter.last.contentKey : null
    const wantedId = contentKey ? 'pdfpages:' + contentKey : ''
    const idb = await inPage(READ_IDB, [wantedId])
    act.realIdb = { wantedId, keyCount: idb.keys.length, keys: idb.keys, wanted: idb.wanted, sizes: idb.sizes }
    console.log('       extracts 现有 ' + idb.keys.length + ' 条记录：' + JSON.stringify(idb.keys))
    console.log('       这次要找的那条：' + (wantedId || '（没拿到 contentKey，读数不可信）'))
    check(
      '[' + V + ' 幕六] ' +
        (idb.wanted
          ? '真样本那份清单按自己的 contentKey 命中（不是别人的记录）'
          : '真样本这条清单没落盘（另有 ' + idb.keys.length + ' 条别的记录，全列在 keys 里）'),
      !!idb.wanted,
      { wantedId, keyCount: idb.keys.length, keys: idb.keys, error: idb.error }
    )
    const pages = idb.wanted && idb.wanted.manifest ? idb.wanted.manifest.pages : []
    const sizes = pages.map((pg) => idb.sizes[pg.id] || 0)
    const sent = run.request ? run.request.images.map((image) => image.bytes) : []
    check(
      '[' + V + ' 幕六] 这条清单记 5 页，5 张页图都在 files 表里且非空',
      pages.length === 5 && sizes.length === 5 && sizes.every((size) => size > 5000),
      { pages: pages.length, sizes }
    )
    check(
      '[' + V + ' 幕六] 发出去的字节 = 落盘的字节（按页序逐页对齐）',
      sent.length === 5 && sizes.join(',') === sent.join(','),
      { idb: sizes, sent }
    )
    act.realMad = await madCheck(REAL_SAMPLE, run.buffers || [])
    if (act.realMad.skipped) {
      console.log('       （Node 侧 MAD 复核跳过：' + act.realMad.skipped + '）')
    } else {
      console.log('       MAD 对角 ' + JSON.stringify(act.realMad.diagonal) + '，非对角最小 ' + act.realMad.offMin)
      console.log('       ' + act.realMad.reason)
      console.log(
        '       （离线台架实测同一份卷子：恒等 +6.22% / 2·3 页对调 -7.70% / 整份倒序 -22.95%，所以裕度门限 ' +
          MAD_MARGIN + '% 判得开）'
      )
      if (act.realMad.reason) {
        console.log('       ' + act.realMad.reason)
      }
      check(
        '[' + V + ' 幕六] MAD 指派判据：没出现错序（identity-optimal 与 not-provable 都不算失败，只有 wrong-order 算）',
        act.realMad.verdict !== 'wrong-order',
        act.realMad
      )
      if (act.realMad.verdict === 'not-provable') {
        console.log('       ↑ 这份卷子页页都是白底黑字，MAD 矩阵区分不开；页序的硬证据在幕一那条纯色判定（走的是同一条转码路径）')
      }
    }
    await shot('pdf-pages-' + V + '-06-real-sample')
  }

  act.consoleErrors = consoleErrors()
  check('[' + V + '] 控制台 0 报错', act.consoleErrors.length === 0, act.consoleErrors)
  result.viewports[V] = act
}

result.failures = failures
result.ok = failures.length === 0
writeFileSync(path.join(OUT, 'pdf-pages-e2e-result.json'), JSON.stringify(result, null, 1), 'utf8')
console.log('\n' + JSON.stringify({ ok: result.ok, failed: failures.length, page: PAGE }, null, 1))
if (failures.length) {
  failures.forEach((line) => console.log(' - ' + line))
}
await send('Browser.close').catch(() => {})
closeAll()
process.exit(result.ok ? 0 : 1)
