/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：证明「图片直发学校、零官方调用」。
 *
 * 用本地 mock 同时扮演 Anthropic 兼容的官方与 OpenAI 兼容的学校（CSU）网关，不需要真实 Key。
 * 场景 A：localStorage 里存的是**第三版配置**（学校 vision=false，即「拍照先让官方转写」那一版），
 *   打开页面 → 配置一路升到 5（第五版只是补显式 visionDelegate=false）且图片输入自动打开 → 发一张图 →
 *   要求：只打到学校、body 里是内联 image_url、**对官方的请求数 = 0**、界面不出现「正在识别图片」。
 *   最后切桌面宽度打开 设置 → 服务商与模型，截「图片输入」开关与说明文案。
 * 场景 B：第四版配置 + 用户自己关掉「图片输入」，**并显式打开「让 DeepSeek 官方代看一眼」**→ 发同一张图 →
 *   要求：先官方 Files 上传 + 官方 messages 转写（各 1 次），学校请求里只有【图片转写】、没有 image_url。
 *   （2026-11-28 口径：关掉「图片输入」不再自动转写，而是发送前报错停止、一条请求都不发；
 *   所以这条老路径改由「显式打开代看」覆盖，默认拦住那一幕见 _shots/vision-policy-e2e.mjs 幕一。）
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
const PORT = 9261
const MOCK_PORT = 9913
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(OUT, { recursive: true })
const imagePath = path.join(OUT, 'school-vision-image.png')
writeFileSync(
  imagePath,
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
)

// ---------- mock：官方（Anthropic 协议）+ 学校（OpenAI 协议）----------
const log = []
let fileSeq = 0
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
    const body = Buffer.concat(chunks).toString('utf8')
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push({ url: req.url, body })
    if (req.url === '/official/anthropic/v1/files') {
      fileSeq += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'file-' + fileSeq, type: 'file', bytes: 1 }))
      return
    }
    if (req.url === '/official/anthropic/v1/messages') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const usage = {
        input_tokens: 900,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 60,
      }
      const events = [
        ['message_start', { type: 'message_start', message: { id: 'msg-o', model: 'deepseek-flash', usage: { ...usage, output_tokens: 0 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OFFICIAL_DIGEST：图 1：白底黑字写着 HELLO。' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
        ['message_stop', { type: 'message_stop' }],
      ]
      for (const [event, payload] of events) {
        res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n')
      }
      res.end()
      return
    }
    if (req.url === '/school/v1/chat/completions') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const text = log
        .filter((entry) => entry.url === '/school/v1/chat/completions')
        .some((entry) => entry.body.includes('【图片转写】'))
        ? 'SCHOOL_FROM_DIGEST：转写里写着 HELLO。'
        : 'SCHOOL_SAW_IMAGE：我直接看图，图里写着 HELLO。'
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'c1',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: { role: 'assistant', content: text } }],
          }) +
          '\n\n'
      )
      res.write(
        'data: ' +
          JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
          '\n\n'
      )
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'c1',
            choices: [],
            usage: { prompt_tokens: 1200, completion_tokens: 20 },
          }) +
          '\n\n'
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (req.url === '/school/v1/models' || req.url === '/official/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const providerSeed = (schema, vision, visionDelegate) => `
try {
  localStorage.clear()
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/official', apiKey: 'sk-official',
      models: ['deepseek-flash'], model: 'deepseek-flash',
      search: true, vision: true, thinking: false, params: {}, builtin: true },
    { id: 'school', name: '学校集群', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/school/v1', apiKey: 'sk-school',
      models: ['deepseek-flash', 'DeepSeek-V4.1-Flash-1017'], model: 'deepseek-flash',
      search: false, vision: ${vision}, visionDelegate: ${visionDelegate === true}, thinking: false,
      params: {}, delegateId: 'deepseek-official', builtin: true }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'school')
  localStorage.setItem('chat-demo:providers-schema', '${schema}')
  localStorage.setItem('chat-demo:locale', 'zh-CN')
} catch (error) {}
`

// ---------- 浏览器 ----------
const openBrowser = async (profileName, cdpPort) => {
  const browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=OverscrollHistoryNavigation',
      '--allow-file-access-from-files',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${path.join(OUT, profileName)}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      target = (await response.json()).find((item) => item.type === 'page')
    } catch {
      // 等调试端口
    }
    if (!target) {
      await sleep(500)
    }
  }
  if (!target) {
    throw new Error('调试端口未就绪：' + profileName)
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
  // 下载围栏：把可能发生的下载钉到 _shots/_download-sink（历史上探针曾把 42 个文件丢进用户的 D:\下载）
  await silenceDownloads(send)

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
  const shot = async (name) => {
    const message = await send('Page.captureScreenshot', { format: 'png' })
    if (message.result?.data) {
      writeFileSync(path.join(OUT, name), Buffer.from(message.result.data, 'base64'))
      return name
    }
    return null
  }
  return { browser, ws, send, evaluate, shot, events }
}

/** 选图 → 填问题 → 发送 → 等回复 */
const sendImage = async (api) => {
  const { send, evaluate } = api
  const documentNode = await send('DOM.getDocument', { depth: -1 })
  const fileInput = await send('DOM.querySelector', {
    nodeId: documentNode.result.root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!fileInput.result?.nodeId) {
    throw new Error('找不到文件输入框')
  }
  await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: fileInput.result.nodeId })
  await sleep(1200)
  let previews = await evaluate('document.querySelectorAll(\'img[src^="blob:"]\').length')
  if (previews === 0) {
    await evaluate(
      'document.querySelector(\'input[type="file"]\').dispatchEvent(new Event(\'change\', { bubbles: true }))'
    )
    await sleep(1200)
    previews = await evaluate('document.querySelectorAll(\'img[src^="blob:"]\').length')
  }
  await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(textarea, '这张图里是什么？')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(400)
  await evaluate('document.querySelector(\'button[aria-label="发送"]\')?.click()')
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await sleep(1000)
    const text = await evaluate('document.body.innerText')
    if (typeof text === 'string' && (text.includes('SCHOOL_SAW_IMAGE') || text.includes('SCHOOL_FROM_DIGEST'))) {
      break
    }
  }
  await sleep(1500)
  return previews
}

const readProviders = (api) =>
  api.evaluate(`(() => {
    const list = JSON.parse(localStorage.getItem('chat-demo:providers') || '[]')
    const school = list.find((item) => item.id === 'school') || null
    return {
      schema: localStorage.getItem('chat-demo:providers-schema'),
      schoolVision: school ? school.vision : null,
      schoolVisionDelegate: school ? (school.visionDelegate === undefined ? 'absent' : school.visionDelegate) : null,
      schoolDelegate: school ? school.delegateId ?? null : null,
      schoolModel: school ? school.model : null,
    }
  })()`)

const requestsFrom = (start) => log.slice(start)
const summarize = (entries) => ({
  school: entries.filter((entry) => entry.url === '/school/v1/chat/completions').length,
  officialMessages: entries.filter((entry) => entry.url === '/official/anthropic/v1/messages').length,
  officialFiles: entries.filter((entry) => entry.url === '/official/anthropic/v1/files').length,
  urls: [...new Set(entries.map((entry) => entry.url))],
})

const result = { ok: true, page: PAGE, mock: MOCK_PORT }

// ================= 场景 A：第三版老配置 → 升级到 4 → 图片直发学校 =================
{
  const api = await openBrowser('school-vision-profile-A-' + stamp, PORT)
  const { send, evaluate, shot } = api
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: providerSeed('3', false) })
  const before = log.length
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  result.A = { migratedConfig: await readProviders(api) }
  result.A.storageRightAfterLoad = await evaluate(
    'localStorage.getItem(\'chat-demo:providers-schema\')'
  )
  const previews = await sendImage(api)
  const entries = requestsFrom(before)
  const schoolCall = entries.find((entry) => entry.url === '/school/v1/chat/completions')
  const schoolBody = schoolCall ? JSON.parse(schoolCall.body) : null
  const lastUser = schoolBody?.messages?.filter((message) => message.role === 'user').at(-1)
  const blocks = Array.isArray(lastUser?.content) ? lastUser.content : []
  const imageBlock = blocks.find((block) => block.type === 'image_url')
  const bodyText = await evaluate('document.body.innerText.replace(/\\n+/g, \' | \')')
  result.A.previews = previews
  result.A.requests = summarize(entries)
  result.A.requestUrl = schoolCall ? 'http://127.0.0.1:' + MOCK_PORT + schoolCall.url : null
  result.A.schoolModel = schoolBody?.model ?? null
  result.A.authHeaderNote = 'Authorization 由学校 Key 发出（详见 raw 日志）'
  result.A.imageBlockType = imageBlock ? imageBlock.type : null
  result.A.imageBlockUrlPrefix = imageBlock ? String(imageBlock.image_url.url).slice(0, 24) : null
  result.A.contentBlockTypes = blocks.map((block) => block.type)
  result.A.bodyHasDigestText = schoolCall ? schoolCall.body.includes('【图片转写】') : null
  result.A.uiHasSchoolAnswer = String(bodyText).includes('SCHOOL_SAW_IMAGE')
  result.A.uiHasOfficialDigest = String(bodyText).includes('OFFICIAL_DIGEST')
  result.A.uiDigestNote = String(bodyText).includes('正在识别图片')
  result.A.uiCostShown = /￥/.test(String(bodyText))
  result.A.uiText = String(bodyText).slice(0, 260)
  await shot('school-vision-01-inline.png')

  // 桌面宽度打开设置，截「图片输入」开关与说明
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await sleep(800)
  result.A.settingsOpened = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')]
    const settings = buttons.find((item) => /^(设置|Settings)$/.test((item.textContent || '').trim()))
    if (!settings) return false
    settings.click()
    return true
  })()`)
  await sleep(1200)
  await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('button, [role="tab"], div, span')]
    const tab = nodes.find((item) => (item.textContent || '').trim() === '服务商与模型')
    if (tab) tab.click()
  })()`)
  await sleep(1500)
  result.A.visionSwitch = await evaluate(`(() => {
    const dialog = document.querySelector('[role="dialog"]') || document
    const sw = [...dialog.querySelectorAll('[role="switch"]')]
    const target = sw.find((item) => (item.getAttribute('aria-label') || '').includes('图片输入'))
    const text = dialog.innerText || ''
    return {
      found: !!target,
      checked: target ? target.getAttribute('aria-checked') : null,
      inlineHintShown: text.includes('图片原样内联发给这个服务商'),
      schoolModelHintShown: text.includes('CSU 这类网关通常是带视觉的千问'),
    }
  })()`)
  await shot('school-vision-02-settings.png')
  result.A.consoleErrors = api.events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        (event.method === 'Log.entryAdded' && event.params.entry.level === 'error')
    )
    .map((event) =>
      event.method === 'Log.entryAdded'
        ? event.params.entry.text
        : event.params.exceptionDetails.text
    )
    .slice(0, 6)
  api.ws.close()
  api.browser.kill()
  await sleep(1200)
}

// ===== 场景 B：用户关掉「图片输入」**并显式打开代看**→ 才退回官方转写（2026-11-28 口径）=====
{
  const api = await openBrowser('school-vision-profile-B-' + stamp, PORT + 1)
  const { send, evaluate, shot } = api
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  })
  // 第三个参数 = 「让 DeepSeek 官方代看一眼」：2026-11-28 起老路径是显式 opt-in，默认关闭
  await send('Page.addScriptToEvaluateOnNewDocument', { source: providerSeed('4', false, true) })
  const before = log.length
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  result.B = { config: await readProviders(api) }
  await sendImage(api)
  const entries = requestsFrom(before)
  const schoolCall = entries.find((entry) => entry.url === '/school/v1/chat/completions')
  const bodyText = await evaluate('document.body.innerText.replace(/\\n+/g, \' | \')')
  result.B.requests = summarize(entries)
  result.B.schoolHasDigestText = schoolCall ? schoolCall.body.includes('【图片转写】') : null
  result.B.schoolHasImageUrl = schoolCall ? schoolCall.body.includes('image_url') : null
  result.B.schoolAnswerFromDigest = String(bodyText).includes('SCHOOL_FROM_DIGEST')
  result.B.digestSavedIntoQuestion = schoolCall
    ? String(schoolCall.body).includes('白底黑字')
    : null
  await shot('school-vision-03-digest.png')
  api.ws.close()
  api.browser.kill()
}

// ================= 判定 =================
const A = result.A
const B = result.B
const checks = {
  // 2026-11-28 加了第五版（新增「代看一眼」字段），同日 §32 又加了第六版（新增「代读文档」字段）：
  // 第三版配置一路升到 **6**，仍会顺带把图片输入打开（用户改过的值一条都不覆盖）
  'A 配置一路升到 6': A.storageRightAfterLoad === '6' && A.migratedConfig.schema === '6',
  'A 学校图片输入自动打开': A.migratedConfig.schoolVision === true,
  'A 补位服务商保留': A.migratedConfig.schoolDelegate === 'deepseek-official',
  'A 只发学校一个请求': A.requests.school === 1 && A.requests.officialMessages === 0 && A.requests.officialFiles === 0,
  'A URL 指向学校': /\/school\/v1\/chat\/completions$/.test(String(A.requestUrl)),
  'A 图片内联直发': A.imageBlockType === 'image_url' && String(A.imageBlockUrlPrefix).startsWith('data:image/png'),
  'A 请求体无转写文本': A.bodyHasDigestText === false,
  'A 界面显示学校回答': A.uiHasSchoolAnswer === true,
  'A 界面没有转写提示': A.uiDigestNote === false && A.uiHasOfficialDigest === false,
  'A 学校轮次不显示费用': A.uiCostShown === false,
  'A 设置里开关是开的': A.visionSwitch?.found === true && A.visionSwitch?.checked === 'true',
  'A 设置里新文案已生效':
    A.visionSwitch?.inlineHintShown === true && A.visionSwitch?.schoolModelHintShown === true,
  'A 无控制台报错': Array.isArray(A.consoleErrors) && A.consoleErrors.length === 0,
  // 第四版种子配置打开页面会一路升到 **6**（五补显式 visionDelegate、六补显式 documentDelegate，都是 false，
  // vision 这种用户值一条不动）
  'B 配置升到 6 且 vision 仍关': B.config.schema === '6' && B.config.schoolVision === false,
  'B 代看开关是显式打开的': B.config.schoolVisionDelegate === true,
  'B 官方各调一次': B.requests.officialMessages === 1 && B.requests.officialFiles === 1,
  'B 学校请求只有转写文本': B.schoolHasDigestText === true && B.schoolHasImageUrl === false,
  'B 学校按转写作答': B.schoolAnswerFromDigest === true,
}
result.checks = checks
result.failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name)
result.ok = result.failed.length === 0
console.log(JSON.stringify(result, null, 2))
mock.close()
process.exit(result.ok ? 0 : 1)
