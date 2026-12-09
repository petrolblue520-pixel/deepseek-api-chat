/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：附件卡片显示的那一态必须反映事实。
 *
 * 用户报的现象：上传图像一直转圈，不显示上传成功。
 * 根因（与平台无关）：草稿卡片以前查不到任务就当「正在上传」（缺省值是 uploading），
 * 而图片在能看图的服务商下根本不会创建上传任务，缩略图上那层转圈蒙层就再也摘不下来。
 *
 * 三幕 = 上传任务三种真实存在方式（判定见 services/chat/imagePolicy.ts + chat/drafts.ts upload）：
 *   幕一【无任务】学校集群（OpenAI 兼容 + 图片输入开着）
 *         planImage → inline → 发送时内联 data: 直发，压根不建任务 → 不许转圈、files 命中 0
 *   幕二【有任务且成功】官方协议服务商（protocol=anthropic，图片输入开着）
 *         imageHandlingProvider 返回它自己 → 选中即真上传（Files API）
 *         → 延迟响应期间蒙层必须在（不许提前成功），响应回来后必须摘掉，files 恰好命中 1 次
 *   幕三【有任务但失败】同上，files 口返回 401
 *         → 卡片必须是失败态 + 「查看错误详情」入口在（§20.4），不是转圈、更不是成功
 * 每一幕都真重启一个文档（about:blank → 目标地址），服务商由地址上的 #active= 决定，
 * 并把「当时生效的服务商 id」读回来核一眼——上一版就是没重启文档，幕二幕三跑的还是幕一的学校
 * 服务商（OpenAI 协议根本不建任务），断言断在了空气上。
 *
 * 页面侧的读数一律用 Runtime.callFunctionOn 传真函数（不再手拼字符串表达式，
 * 上一版双重转义把 img[src^="blob:"] 拼成语法错误，act1Ui 一直返回 Uncaught）。
 *
 * 形态由 --page 决定：默认 file:///…/DeepSeek-API-网页版.html；
 * --page=http://127.0.0.1:8124/ 打已发布 1.4 那份 main.93a91264.js。
 * 电脑 1280×800 与手机 390×844（hasTouch / isMobile）各跑一遍。退出码 0 = 全通过。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const argOf = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}
const CDP_PORT = Number(argOf('cdp', 9571))
const MOCK_PORT = Number(argOf('mock', 9975))
const PAGE = argOf('page', pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href)
const ONLY = argOf('only', '')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(OUT, { recursive: true })
const imagePath = path.join(OUT, 'image-status-image.png')
writeFileSync(
  imagePath,
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
)

// ---------- mock：官方（Anthropic Files + messages）与学校（OpenAI 兼容）同端口 ----------
const log = []
let fileSeq = 0
let filesMode = 'ok'
let filesDelayMs = 3000
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-beta, Accept')
  res.setHeader('Access-Control-Max-Age', '600')
}
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push({ url: req.url, body, at: Date.now() })
    if (req.url.includes('/anthropic/v1/files')) {
      fileSeq += 1
      const reply = () => {
        if (filesMode === 'fail') {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Invalid API Key' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'file-' + fileSeq, type: 'file', bytes: 70 }))
      }
      if (filesMode === 'delay') {
        setTimeout(reply, filesDelayMs)
        return
      }
      reply()
      return
    }
    if (req.url.includes('/anthropic/v1/messages')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const usage = { input_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }
      const frames = [
        ['message_start', { type: 'message_start', message: { id: 'msg-o', model: 'deepseek-flash', usage: Object.assign({}, usage, { output_tokens: 0 }) } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OFFICIAL_SAW_IT' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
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
      line({ id: 'c1', model: 'deepseek-flash', choices: [{ index: 0, delta: { role: 'assistant', content: 'SCHOOL_SAW_IT' } }] })
      line({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      line({ id: 'c1', choices: [], usage: { prompt_tokens: 300, completion_tokens: 10 } })
      line({ choices: [] })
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

/** 真 id：hash 里传的就是它，写错了 getActiveProvider() 会退回默认服务商（上一轮的幕二幕三等于没测） */
const OFFICIAL_ID = 'deepseek-official'
const SCHOOL_ID = 'school'
const OFFICIAL = {
  id: 'deepseek-official',
  name: 'DeepSeek 官方',
  protocol: 'anthropic',
  baseUrl: MOCK + '/official',
  apiKey: 'sk-official',
  models: ['deepseek-flash'],
  model: 'deepseek-flash',
  search: true,
  vision: true,
  document: true,
  thinking: false,
  visionDelegate: false,
  documentDelegate: false,
  params: {},
  builtin: true,
}
const SCHOOL = {
  id: 'school',
  name: '学校集群',
  protocol: 'openai',
  baseUrl: MOCK + '/school/v1',
  apiKey: 'sk-school',
  models: ['deepseek-flash'],
  model: 'deepseek-flash',
  search: false,
  vision: true,
  document: false,
  thinking: false,
  visionDelegate: false,
  documentDelegate: false,
  params: {},
  delegateId: 'deepseek-official',
  builtin: true,
}
/** 注入用的假配置：当前生效哪个服务商看地址上的 #active=（每次新文档都重新落盘） */
const providersLiteral = JSON.stringify(JSON.stringify([OFFICIAL, SCHOOL]))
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
/** 页面侧自己记一遍 fetch 去向（与 mock 侧的 log 相互独立，两边都对得上才算数） */
const HOOK =
  'window.__probeHits = [];' +
  'try {' +
  '  var realFetch = window.fetch;' +
  '  window.fetch = function (input, init) {' +
  '    try { window.__probeHits.push(String(typeof input === "string" ? input : (input && input.url))) } catch (error) {}' +
  '    return realFetch.apply(this, arguments);' +
  '  };' +
  '} catch (error) {}'

// ---------- 浏览器 ----------
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--allow-file-access-from-files',
    '--mute-audio',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + path.join(OUT, 'image-status-profile-' + stamp),
    'about:blank',
  ],
  { stdio: 'ignore' }
)
const die = (error) => {
  console.log(JSON.stringify({ ok: false, page: PAGE, error }, null, 2))
  try {
    browser.kill()
  } catch {}
  mock.close()
  process.exit(1)
}
let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {}
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  die('调试端口未就绪')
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
// 下载围栏：把可能发生的下载钉到 _shots/_download-sink（历史上探针曾把 42 个文件丢进用户的 D:\下载）
await silenceDownloads(send)

/**
 * 把**真函数**送到页面里跑：函数体原样进 Runtime.evaluate，不再有手拼字符串那层转义。
 * （上一版把 img[src^="blob:"] 双重转义成了语法错误，act1Ui 一直返回 {__error:"Uncaught"}）
 */
const page = async (fn, args) => {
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
    writeFileSync(path.join(OUT, name), Buffer.from(message.result.data, 'base64'))
    return name
  }
  return null
}

// ---------- 页面侧读数（全部是真函数）----------
/** 草稿附件卡片：转圈蒙层 / 失败描边 / 「查看错误详情」入口 / 「上传中」文案 */
const READ_CARD = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('div,span,button'))
  const byClass = (needle) => nodes.filter((n) => String(n.className || '').indexOf(needle) >= 0)
  const card = byClass('attachment-')[0]
  const fileCards = byClass('fileCard-')
  const text = document.body.innerText || ''
  const detailButtons = Array.prototype.slice
    .call(document.querySelectorAll('button'))
    .filter((n) => ((n.getAttribute('aria-label') || '') + (n.innerText || '')).indexOf('详情') >= 0)
  return {
    hasCard: !!card || fileCards.length > 0,
    spinning: byClass('uploading-').length > 0,
    failed: byClass('attachmentFailed-').length > 0,
    detailEntry: detailButtons.length,
    detailLabels: detailButtons.map((n) => n.getAttribute('aria-label') || (n.innerText || '').trim()),
    uploadingText: text.indexOf('上传中') >= 0,
    failedText: text.indexOf('上传失败') >= 0,
    cardClass: card ? String(card.className).slice(0, 140) : null,
    body: text.replace(/\s+/g, ' ').slice(0, 300),
  }
}
/** 界面事实：blob 预览数、当前生效的服务商名、有没有答完 */
const READ_UI = () => {
  const imgs = Array.prototype.slice.call(document.querySelectorAll('img'))
  const text = document.body.innerText || ''
  const alert = document.querySelector('[role=alert]')
  return {
    blobPreviews: imgs.filter((n) => String(n.getAttribute('src') || '').indexOf('blob:') === 0).length,
    alertText: alert ? (alert.innerText || '').replace(/\s+/g, ' ').trim() : null,
    activeStored: (() => {
      try {
        return localStorage.getItem('chat-demo:active-provider')
      } catch (error) {
        return null
      }
    })(),
    seesOfficialName: text.indexOf('DeepSeek 官方') >= 0,
    sawSchool: text.indexOf('SCHOOL_SAW_IT') >= 0,
    sawOfficial: text.indexOf('OFFICIAL_SAW_IT') >= 0,
    body: text.replace(/\s+/g, ' ').slice(0, 300),
  }
}
const READ_ENV = () =>
  JSON.stringify({
    w: window.innerWidth,
    h: window.innerHeight,
    touch: navigator.maxTouchPoints,
    coarse: window.matchMedia('(pointer: coarse)').matches,
    mobile: window.matchMedia('(max-width: 640px)').matches,
  })
/** 页面侧自己记的 fetch 去向，和 mock 侧的 log 是两个独立来源 */
const READ_HITS = () => (window.__probeHits || []).slice()
/** 当前文档的随机号（种子脚本在每个新文档上重新发一次） */
const READ_DOC = () => String(window.__probeDoc || 'none')
/** waitFor 需要一个能自己跑一轮的取数函数：包一层，别把页面函数直接当 Node 函数调 */
const READ_CARD_CARD = () => page(READ_CARD)
const READ_NOTE_NOTE = () => page(READ_NOTE)
const TYPE_TEXT = (value) => {
  const textarea = document.querySelector('textarea')
  if (!textarea) {
    return false
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}
const CLICK_SEND = () => {
  const button = Array.prototype.slice
    .call(document.querySelectorAll('button'))
    .find((n) => (n.getAttribute('aria-label') || '').indexOf('发送') >= 0)
  if (!button || button.disabled) {
    return false
  }
  button.click()
  return true
}
/** 点「查看错误详情」与读展开行必须分两次往返：展开是 React 状态，同一次求值里读不到 */
const CLICK_DETAIL = () => {
  const button = Array.prototype.slice
    .call(document.querySelectorAll('button'))
    .find((n) => ((n.getAttribute('aria-label') || '') + (n.innerText || '')).indexOf('详情') >= 0)
  if (!button) {
    return false
  }
  button.click()
  return true
}
const READ_NOTE = () => {
  const note = document.querySelector('[role=note]')
  return note ? (note.innerText || '').replace(/\s+/g, ' ').trim() : null
}
/**
 * 页面侧读数一旦抛异常，page() 会返回 {__error:...}：那样下面所有断言都只是在判一个错误对象，
 * 全线假绿（上一版 act1Ui 就是 {__error:"Uncaught"}，把两条有用断言吞了整整两轮）。
 * 所以每幕先过这道闸：读数必须是个不含 __error 的对象。
 */
const isReading = (value) => !!value && typeof value === 'object' && value.__error === undefined
const consoleErrors = () =>
  events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        (event.method === 'Runtime.consoleAPICalled' && event.params && event.params.type === 'error')
    )
    .map((event) =>
      event.method === 'Runtime.exceptionThrown'
        ? 'exception: ' + ((event.params.exceptionDetails && event.params.exceptionDetails.text) || '')
        : (event.params.args || [])
            .map((arg) => (arg.value === undefined ? arg.description || arg.type : arg.value))
            .join(' ')
            .slice(0, 200)
    )
/** 逐条数这一批里的请求（log.some 那种「历史任意一条命中就算过」是假绿源） */
const countsFrom = (start) => {
  const entries = log.slice(start)
  return {
    files: entries.filter((e) => e.url.includes('/anthropic/v1/files')).length,
    officialMessages: entries.filter((e) => e.url.includes('/anthropic/v1/messages')).length,
    schoolChats: entries.filter((e) => e.url.includes('/chat/completions')).length,
    all: entries.length,
  }
}
/** 真重启一个文档：只改 hash 不会重载，上一版幕二幕三就是这么跑在幕一的学校服务商上的 */
const openFresh = async (active, viewport) => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(500)
  await send('Page.navigate', { url: PAGE + (PAGE.indexOf('#') >= 0 ? '' : '#') + 'active=' + active })
  await sleep(4500)
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.mobile ? 3 : 1,
    mobile: viewport.mobile,
  })
  await send('Emulation.setUserAgentOverride', { userAgent: viewport.userAgent })
  await send('Emulation.setTouchEmulationEnabled', { enabled: viewport.touch, maxTouchPoints: viewport.touch ? 5 : 0 })
  await sleep(700)
}
/** 挂一张真 PNG 到输入框（DOM.setFileInputFiles，不靠系统文件对话框） */
const pickImage = async () => {
  const doc = await send('DOM.getDocument', { depth: -1 })
  const input = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type="file"]' })
  if (!input.result || !input.result.nodeId) {
    throw new Error('找不到文件输入框')
  }
  await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: input.result.nodeId })
  await sleep(1200)
  return page(READ_UI)
}

const VIEWPORTS = [
  {
    name: 'desktop',
    width: 1280,
    height: 800,
    mobile: false,
    touch: false,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  },
  {
    name: 'mobile',
    width: 390,
    height: 844,
    mobile: true,
    touch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
]

const result = { ok: true, page: PAGE, cdp: CDP_PORT, mock: MOCK_PORT, stamp, viewports: {} }
const failures = []
const check = (label, condition, reading) => {
  if (condition) {
    console.log('  ok  ' + label)
    return
  }
  failures.push(label + ' | 读数 ' + JSON.stringify(reading))
  console.log('  FAIL ' + label + ' | 读数 ' + JSON.stringify(reading))
}
/** 轮询到条件成立，最多等 maxMs；返回最终读数（拿最终读数判，不按等待时长猜） */
const waitFor = async (fn, predicate, maxMs, stepMs) => {
  const limit = Date.now() + (maxMs || 12000)
  let value = await fn()
  while (!predicate(value) && Date.now() < limit) {
    await sleep(stepMs || 300)
    value = await fn()
  }
  return value
}

await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Log.enable').catch(() => {})
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })
await send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK })

for (const viewport of VIEWPORTS) {
  if (ONLY && ONLY !== viewport.name) {
    continue
  }
  const reading = { viewport: viewport.name + ' ' + viewport.width + 'x' + viewport.height }
  console.log('\n=== ' + reading.viewport + ' ===')

  // ===== 幕一：无任务（学校集群 + 图片输入开着 → 内联直发，压根不建上传任务）=====
  filesMode = 'ok'
  await openFresh(SCHOOL_ID, viewport)
  reading.env = await page(READ_ENV)
  reading.act1Doc = await page(READ_DOC)
  const before1 = log.length
  reading.act1Picked = await pickImage()
  reading.act1Card = await page(READ_CARD)
  reading.act1Counts = countsFrom(before1)
  reading.act1Ui0 = await page(READ_UI)
  check('[' + viewport.name + ' 幕一] 页面读数没抛异常', isReading(reading.act1Ui0) && isReading(reading.act1Card), { ui: reading.act1Ui0, card: reading.act1Card })
  check('[' + viewport.name + ' 幕一] 生效的是学校集群', reading.act1Ui0.activeStored === 'school', reading.act1Ui0)
  check('[' + viewport.name + ' 幕一] 图片预览出来了', reading.act1Picked.blobPreviews >= 1, reading.act1Picked)
  check('[' + viewport.name + ' 幕一] 缩略图上没有转圈蒙层（无任务 ≠ 上传中）', reading.act1Card.spinning === false, reading.act1Card)
  check('[' + viewport.name + ' 幕一] 界面上没有「上传中」文案', reading.act1Card.uploadingText === false, reading.act1Card)
  check('[' + viewport.name + ' 幕一] 没有失败描边', reading.act1Card.failed === false, reading.act1Card)
  check('[' + viewport.name + ' 幕一] mock 的 files 口命中 0 次（真没上传）', reading.act1Counts.files === 0, reading.act1Counts)
  await shot('image-status-' + viewport.name + '-01-no-task')

  await page(TYPE_TEXT, ['这张图里是什么？'])
  await sleep(400)
  reading.act1SendClicked = await page(CLICK_SEND)
  await sleep(4500)
  reading.act1Ui = await page(READ_UI)
  reading.act1CountsAfterSend = countsFrom(before1)
  reading.act1Hits = (await page(READ_HITS)).filter((u) => u.includes('/files') || u.includes('chat/completions'))
  check('[' + viewport.name + ' 幕一] 发送后的读数没抛异常', isReading(reading.act1Ui), reading.act1Ui)
  check('[' + viewport.name + ' 幕一] 点到了发送', reading.act1SendClicked === true, reading)
  check('[' + viewport.name + ' 幕一] 学校答了这轮（图片没被闸拦住）', reading.act1Ui.sawSchool === true, reading.act1Ui)
  const schoolBody = String((log.filter((e) => e.url.includes('/chat/completions')).at(-1) || {}).body || '')
  reading.act1ImageInRequest = {
    hasImageType: schoolBody.indexOf('image_url') >= 0,
    hasDataUrl: schoolBody.indexOf('data:image/png;base64,') >= 0,
  }
  check(
    '[' + viewport.name + ' 幕一] 请求体真带了图（image_url + data URL）',
    reading.act1ImageInRequest.hasImageType && reading.act1ImageInRequest.hasDataUrl,
    reading.act1ImageInRequest
  )
  check('[' + viewport.name + ' 幕一] 全程零官方 files 调用', reading.act1CountsAfterSend.files === 0, reading.act1CountsAfterSend)
  await shot('image-status-' + viewport.name + '-02-sent')

  // ===== 幕二：真有一条上传任务（官方协议 + 图片 → 选中即真上传 Files）=====
  filesMode = 'delay'
  filesDelayMs = 3500
  await openFresh(OFFICIAL_ID, viewport)
  reading.act2Doc = await page(READ_DOC)
  check(
    '[' + viewport.name + ' 幕二] 这是一个**新文档**（幕一没被复用，服务商才真的换掉了）',
    reading.act2Doc !== reading.act1Doc,
    { act1Doc: reading.act1Doc, act2Doc: reading.act2Doc }
  )
  reading.act2Ui0 = await page(READ_UI)
  check('[' + viewport.name + ' 幕二] 页面读数没抛异常', isReading(reading.act2Ui0), reading.act2Ui0)
  check(
    '[' + viewport.name + ' 幕二] 生效的确实是官方（protocol=anthropic 才会建上传任务）',
    reading.act2Ui0.activeStored === 'deepseek-official',
    reading.act2Ui0
  )
  const before2 = log.length
  await pickImage()
  await sleep(700)
  reading.act2During = await page(READ_CARD)
  check('[' + viewport.name + ' 幕二] 真在传时蒙层在（不许提前显示成功）', reading.act2During.spinning === true, reading.act2During)
  reading.act2After = await waitFor(READ_CARD_CARD, (value) => value.spinning === false || value.failed === true, 15000)
  await sleep(500)
  reading.act2After = await page(READ_CARD)
  reading.act2Counts = countsFrom(before2)
  reading.act2Hits = (await page(READ_HITS)).filter((u) => u.includes('/files'))
  check('[' + viewport.name + ' 幕二] 请求回来之后蒙层摘掉（不再转圈）', reading.act2After.spinning === false, reading.act2After)
  check('[' + viewport.name + ' 幕二] files 口命中 >= 1（这一条证明幕二真的建了上传任务）', reading.act2Counts.files >= 1, reading.act2Counts)
  check('[' + viewport.name + ' 幕二] 页面侧也记到了那次 files 请求', reading.act2Hits.length >= 1, reading.act2Hits)
  check('[' + viewport.name + ' 幕二] 成功态没有失败描边', reading.act2After.failed === false, reading.act2After)
  await shot('image-status-' + viewport.name + '-03-uploaded')

  // ===== 幕三：任务真失败（files 返回 401）=====
  filesMode = 'fail'
  await openFresh(OFFICIAL_ID, viewport)
  reading.act3Doc = await page(READ_DOC)
  check(
    '[' + viewport.name + ' 幕三] 这是一个**新文档**（不是接着幕二那个草稿跑的）',
    reading.act3Doc !== reading.act2Doc,
    { act2Doc: reading.act2Doc, act3Doc: reading.act3Doc }
  )
  const before3 = log.length
  await pickImage()
  reading.act3Card = await waitFor(READ_CARD_CARD, (value) => value.failed === true, 15000)
  await sleep(600)
  reading.act3Card = await page(READ_CARD)
  reading.act3Counts = countsFrom(before3)
  check('[' + viewport.name + ' 幕三] 页面读数没抛异常', isReading(reading.act3Card), reading.act3Card)
  check('[' + viewport.name + ' 幕三] files 口命中 >= 1（失败也得是真发过请求）', reading.act3Counts.files >= 1, reading.act3Counts)
  check('[' + viewport.name + ' 幕三] 401 之后卡片是失败态', reading.act3Card.failed === true, reading.act3Card)
  check('[' + viewport.name + ' 幕三] 失败态不是转圈', reading.act3Card.spinning === false, reading.act3Card)
  check('[' + viewport.name + ' 幕三] 「查看错误详情」入口在', reading.act3Card.detailEntry >= 1, reading.act3Card)
  reading.act3DetailClicked = await page(CLICK_DETAIL)
  reading.act3DetailText = await waitFor(READ_NOTE_NOTE, (value) => typeof value === 'string' && value.length > 0, 6000)
  check(
    '[' + viewport.name + ' 幕三] 展开的详情里能看到 401 原文（§20.4 有料）',
    typeof reading.act3DetailText === 'string' && reading.act3DetailText.indexOf('401') >= 0,
    reading.act3DetailText
  )
  await shot('image-status-' + viewport.name + '-04-failed')

  reading.consoleErrors = consoleErrors()
  check('[' + viewport.name + '] 控制台 0 报错', reading.consoleErrors.length === 0, reading.consoleErrors)
  result.viewports[viewport.name] = reading
}

result.failures = failures
result.ok = failures.length === 0
writeFileSync(path.join(OUT, 'image-status-e2e-result.json'), JSON.stringify(result, null, 1), 'utf8')
console.log('\n' + JSON.stringify({ ok: result.ok, page: PAGE, failed: failures.length, filesHits: fileSeq }, null, 1))
await send('Browser.close').catch(() => {})
mock.close()
process.exit(result.ok ? 0 : 1)
