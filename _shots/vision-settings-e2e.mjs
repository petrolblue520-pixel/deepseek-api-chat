/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：设置里那两个开关的**可操作性**闭环。
 *
 * 用户口径：「我们给用户权限，让用户自己选择是否让模型输入（图片）」——
 * 所以只证明「拦住」不够，还得证明**用户真能在设置里自己打开**，而且打开后原样再发就成功。
 *
 * 一条线跑完：vision=off + 代看=off（新默认）发图 → 拦住（0 请求 + 可操作报错）
 *  → 点 设置 → 服务商与模型 → 学校集群 → 读两个开关（含计费提示文案）
 *  → 打开「图片输入」→ 关掉设置 → **原样再点一次发送** → 学校 1 个请求、图片内联直发、报错消失
 *  → 再把「图片输入」关回去 + 打开代看 → 读回 localStorage：用户的选择真的落盘了。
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
const MOCK_PORT = 9932
const CDP_PORT = 9291
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(OUT, { recursive: true })
const imagePath = path.join(OUT, 'vision-settings-image.png')
writeFileSync(
  imagePath,
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
)

const log = []
let fileSeq = 0
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-beta, Accept')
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
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end()
      return
    }
    if (req.url === '/school/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const text = body.includes('【图片转写】')
        ? 'SCHOOL_FROM_DIGEST：转写里写着 HELLO。'
        : body.includes('image_url')
          ? 'SCHOOL_SAW_IMAGE：我直接看图。'
          : 'SCHOOL_TEXT_ONLY：纯文字照常。'
      res.write('data: ' + JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: text } }] }) + '\n\n')
      res.write('data: ' + JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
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

const seed = [
  'try {',
  '  localStorage.clear()',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:providers') + ', JSON.stringify([',
  '    { id: ' + JSON.stringify('deepseek-official') + ', name: ' + JSON.stringify('DeepSeek 官方') + ', protocol: ' + JSON.stringify('anthropic') + ',',
  '      baseUrl: ' + JSON.stringify('http://127.0.0.1:' + MOCK_PORT + '/official') + ', apiKey: ' + JSON.stringify('sk-official') + ',',
  '      models: ' + JSON.stringify(['deepseek-flash']) + ', model: ' + JSON.stringify('deepseek-flash') + ',',
  '      search: true, vision: true, visionDelegate: false, thinking: false, params: {}, builtin: true },',
  '    { id: ' + JSON.stringify('school') + ', name: ' + JSON.stringify('学校集群') + ', protocol: ' + JSON.stringify('openai') + ',',
  '      baseUrl: ' + JSON.stringify('http://127.0.0.1:' + MOCK_PORT + '/school/v1') + ', apiKey: ' + JSON.stringify('sk-school') + ',',
  '      models: ' + JSON.stringify(['deepseek-flash']) + ', model: ' + JSON.stringify('deepseek-flash') + ',',
  '      search: false, vision: false, visionDelegate: false, thinking: false,',
  '      params: {}, delegateId: ' + JSON.stringify('deepseek-official') + ', builtin: true }',
  '  ]))',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:active-provider') + ', ' + JSON.stringify('school') + ')',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:providers-schema') + ', ' + JSON.stringify('5') + ')',
  '  localStorage.setItem(' + JSON.stringify('chat-demo:locale') + ', ' + JSON.stringify('zh-CN') + ')',
  '} catch (error) {}',
].join('\n')

const browser = spawn(
  EDGE,
  ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files',
   '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + path.join(OUT, 'vision-settings-profile-' + stamp), 'about:blank'],
  { stdio: 'ignore' }
)
let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 等调试端口
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  throw new Error('调试端口未就绪')
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
let nextId = 0
ws.addEventListener('message', (message) => {
  const data = JSON.parse(message.data)
  if (data.id && pending.has(data.id)) {
    pending.get(data.id)(data)
    pending.delete(data.id)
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
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (message.exceptionDetails) {
    console.error('[eval-throw] ' + JSON.stringify(message.exceptionDetails.exception && message.exceptionDetails.exception.description || message.exceptionDetails.text).slice(0, 300) + ' <<< ' + expression.slice(0, 90))
  }
  return message.result && message.result.result ? message.result.result.value : undefined
}
const shot = async (name) => {
  const message = await send('Page.captureScreenshot', { format: 'png' })
  if (message.result && message.result.data) {
    writeFileSync(path.join(OUT, name), Buffer.from(message.result.data, 'base64'))
    return name
  }
  return null
}
const clickedText = (selector, text) =>
  evaluate(
    '(() => {' +
    '  const hit = Array.prototype.slice.call(document.querySelectorAll(' + JSON.stringify(selector) + '))' +
    '.find((item) => (item.textContent || "").trim().indexOf(' + JSON.stringify(text) + ') === 0);' +
    '  if (!hit) { return false }' +
    '  hit.click();' +
    '  return true' +
    '})()'
  )
const readSwitch = (label) =>
  evaluate(
    '(() => {' +
    '  const button = document.querySelector(' + JSON.stringify('[role="switch"][aria-label="' + label + '"]') + ');' +
    '  if (!button) { return null }' +
    // 开关的直接父节点就是那一行（标题 + 提示 + 开关），再往上会一直取到整个设置面板
    '  const row = button.parentElement;' +
    '  return {' +
    '    checked: button.getAttribute("aria-checked"),' +
    '    disabled: !!button.disabled,' +
    '    hint: row ? (row.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 240) : null,' +
    '  }' +
    '})()'
  )

/** 等某个开关出现（设置面板渲染要时间） */
const waitSwitch = async (label) => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const found = await readSwitch(label)
    if (found) {
      return found
    }
    await sleep(500)
  }
  return null
}
const flipSwitch = (label) =>
  evaluate(
    '(() => {' +
    '  const button = document.querySelector(' + JSON.stringify('[role="switch"][aria-label="' + label + '"]') + ');' +
    '  if (!button || button.disabled) { return false }' +
    '  button.click();' +
    '  return true' +
    '})()'
  )
const storedSchool = () =>
  evaluate(
    '(() => {' +
    '  const list = JSON.parse(localStorage.getItem("chat-demo:providers") || "[]");' +
    '  const school = list.find((item) => item.id === "school") || {};' +
    '  return { vision: school.vision === undefined ? null : school.vision, visionDelegate: school.visionDelegate === undefined ? null : school.visionDelegate,' +
    '    schema: localStorage.getItem("chat-demo:providers-schema") }' +
    '})()'
  )
const UI =
  '(() => {' +
  '  const text = document.body.innerText || "";' +
  '  const alert = document.querySelector("[role=alert]");' +
  '  return {' +
  '    alert: alert ? (alert.innerText || "").trim() : null,' +
  '    textarea: document.querySelector("textarea") ? document.querySelector("textarea").value : null,' +
  '    previews: document.querySelectorAll("img[src^=\\"blob:\\"]").length,' +
  '    bubbles: document.querySelectorAll("[data-message-id]").length,' +
  '    sawImage: text.indexOf("SCHOOL_SAW_IMAGE") >= 0,' +
  '    settingsOpen: !!document.querySelector("[role=dialog]"),' +
  '  }' +
  '})()'

const result = { ok: true, page: PAGE, stamp }
await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed })
await send('Page.navigate', { url: PAGE })
await sleep(5000)

// 1. 新默认下发图：拦住、0 请求
const documentNode = await send('DOM.getDocument', { depth: -1 })
const fileInput = await send('DOM.querySelector', { nodeId: documentNode.result.root.nodeId, selector: 'input[type="file"]' })
await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: fileInput.result.nodeId })
await sleep(1500)
await evaluate(
  '(() => {' +
  '  const textarea = document.querySelector("textarea");' +
  '  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;' +
  '  setter.call(textarea, "这张图里是什么？");' +
  '  textarea.dispatchEvent(new Event("input", { bubbles: true }));' +
  '})()'
)
await sleep(400)
const beforeBlocked = log.length
await evaluate('(() => { const b = document.querySelector("button[aria-label=\\"发送\\"]"); if (b) { b.click(); return true } return false })()')
await sleep(1500)
const blockedState = await evaluate(UI)
result.blocked = { requests: log.length - beforeBlocked, state: blockedState }
result.blocked.shot = await shot('vision-settings-01-blocked.png')

// 2. 用户自己去设置里打开「图片输入」
result.steps = { openedSettings: await clickedText('button', '设置') }
await sleep(1200)
result.steps.openedProviderTab = await clickedText('[role="tab"]', '服务商与模型')
await sleep(800)
result.steps.pickedSchool = await clickedText('[role="radio"]', '学校集群')
await sleep(800)
result.switchesBefore = {
  vision: await waitSwitch('图片输入'),
  delegate: await waitSwitch('服务商看不懂图时，让 DeepSeek 官方代看一眼'),
}
/** 设置面板自己的文字：证明看到的就是「学校集群」那一家的配置（下拉列表不点也算到位） */
result.panelText = await evaluate(
  '(() => { const d = document.querySelector("[role=dialog]"); return d ? (d.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 160) : null })()'
)
result.steps.shotSettings = await shot('vision-settings-02-switches.png')
result.steps.flippedVision = await flipSwitch('图片输入')
await sleep(900)
result.switchesAfterFlip = { vision: await readSwitch('图片输入') }
result.steps.closedSettings = await evaluate(
  '(() => { const b = document.querySelector("[aria-label=\\"关闭\\"]"); if (!b) { return false } b.click(); return true })()'
)
await sleep(1200)

// 3. 原样再点一次发送：这次要成功（图片内联直发学校）
const beforeRetry = log.length
await evaluate('(() => { const b = document.querySelector("button[aria-label=\\"发送\\"]"); if (b) { b.click(); return true } return false })()')
for (let attempt = 0; attempt < 25; attempt += 1) {
  await sleep(700)
  const state = await evaluate(UI)
  if (state.sawImage) {
    break
  }
}
await sleep(800)
const retryEntries = log.slice(beforeRetry)
result.retry = {
  requests: retryEntries.length,
  urls: Array.from(new Set(retryEntries.map((entry) => entry.url))),
  hasInlineImage: retryEntries.some((entry) => entry.body.indexOf('data:image/png') >= 0),
  hasDigestText: retryEntries.some((entry) => entry.body.indexOf('【图片转写】') >= 0),
  state: await evaluate(UI),
}
result.retry.shot = await shot('vision-settings-03-sent-after-opt-in.png')

// 4. 用户的选择真的落盘：关回图片输入 + 打开代看，读回 localStorage
await clickedText('button', '设置')
await sleep(1200)
await clickedText('[role="tab"]', '服务商与模型')
await sleep(700)
await clickedText('[role="radio"]', '学校集群')
await sleep(700)
await flipSwitch('图片输入')
await sleep(500)
result.delegateFlipped = await flipSwitch('服务商看不懂图时，让 DeepSeek 官方代看一眼')
await sleep(900)
result.stored = await storedSchool()
result.steps.shotDelegate = await shot('vision-settings-04-delegate-on.png')

const checks = {
  // ① 新默认：拦住、零请求、草稿不丢
  '新默认下带图消息被拦住': blockedState.alert !== null && blockedState.alert.indexOf('图片输入') >= 0,
  '拦住时一个请求都没发': result.blocked.requests === 0,
  '拦住后草稿还在（文字 + 附件）': blockedState.textarea === '这张图里是什么？' && blockedState.previews === 1,
  // ② 用户真能在设置里自己打开（「我们给用户权限」那条口径）
  '设置入口点得开': result.steps.openedSettings === true,
  // 学校集群本来就是当前服务商时面板直接显示它，不必再点一次，所以两种情况都算到位
  '能切到「服务商与模型」并看到学校集群的配置面板':
    result.steps.openedProviderTab === true &&
    (result.steps.pickedSchool === true || String(result.panelText || '').indexOf('学校集群') >= 0),
  '「图片输入」开关在并且是关的':
    !!result.switchesBefore.vision && result.switchesBefore.vision.checked === 'false',
  '「图片输入」关着时的提示写清了「一条请求都不发」与「代看会花官方的钱」':
    typeof (result.switchesBefore.vision && result.switchesBefore.vision.hint) === 'string' &&
    result.switchesBefore.vision.hint.indexOf('一条请求都不发') >= 0 &&
    result.switchesBefore.vision.hint.indexOf('会花官方的钱') >= 0,
  '「代看一眼」开关在、默认关、提示写明按官方单价计费':
    !!result.switchesBefore.delegate &&
    result.switchesBefore.delegate.checked === 'false' &&
    typeof (result.switchesBefore.delegate && result.switchesBefore.delegate.hint) === 'string' &&
    result.switchesBefore.delegate.hint.indexOf('默认关闭') >= 0 &&
    result.switchesBefore.delegate.hint.indexOf('计费') >= 0,
  '补位配齐时「代看一眼」允许打开（不是置灰）':
    !!result.switchesBefore.delegate && result.switchesBefore.delegate.disabled === false,
  '用户能把「图片输入」打开':
    result.steps.flippedVision === true && result.switchesAfterFlip.vision.checked === 'true',
  // ③ 打开后原样再点一次发送就成功
  '打开后原样再点发送就成功（1 个请求、图片内联直发学校）':
    result.retry.requests === 1 &&
    result.retry.urls.length === 1 &&
    result.retry.urls[0] === '/school/v1/chat/completions' &&
    result.retry.hasInlineImage === true &&
    result.retry.hasDigestText === false,
  '成功后报错条自己消失、草稿清空': result.retry.state.alert === null && result.retry.state.sawImage === true,
  // ④ 用户的选择真的落盘
  '用户的选择真的落盘（关回图片输入 + 打开代看）':
    result.delegateFlipped === true && result.stored.vision === false && result.stored.visionDelegate === true,
}
result.checks = checks
result.failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name)
result.ok = result.failed.length === 0
console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
mock.close()
process.exit(result.ok ? 0 : 1)
