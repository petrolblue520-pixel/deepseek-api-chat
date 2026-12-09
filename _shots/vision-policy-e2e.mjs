/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：2026-11-28 图片能力口径的三幕。
 *
 * 用户口径：上传图片时先查设置里当前这个 API 是否支持；支持才发图；**不支持就报错停止思考**，
 * 官方转写降级成用户显式打开的开关（默认关）。
 *
 * 幕一  vision=false + 代看关（新默认）：**先发一条纯文字（1 个请求，证明图片策略只管带图片的消息）**,
 *       再发一张图 → 图片那次 mock **收到 0 个新增请求**（连上传与 OPTIONS 预检都没有）、
 *       界面无流式、无「正在识别图片」、出现可操作错误（点名服务商与「设置 → 服务商与模型 → 图片输入」）、
 *       输入框文字与附件都还在、消息列表一条都没多。
 * 幕二  vision=false + 代看开：官方 files 1 次 + 官方 messages 1 次 + 学校 1 次，
 *       学校请求体里只有【图片转写】、没有 image_url，界面出现 ￥ 费用行（这才允许花钱）；
 *       再点「重新生成」→ 复用已存转写：学校 +1，官方**不再增加**（老会话不被新策略堵住）。
 * 幕三  vision=true（内置学校默认）：仍然只有 1 个请求 POST /school/v1/chat/completions、
 *       官方 0 次、界面内联图直发、无 ￥ 行（§27 的成果不许退）。
 *
 * 官方地址写成 http://127.0.0.1:<mock>/api.deepseek.com —— 计价只看地址里含不含
 * api.deepseek.com（pricing.ts::isOfficialBaseUrl），这样幕二才能看到真实的 ￥ 费用行。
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
const MOCK_PORT = 9931
const CDP_BASE = 9281
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(OUT, { recursive: true })
const imagePath = path.join(OUT, 'vision-policy-image.png')
writeFileSync(
  imagePath,
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
)

// ---------- mock：官方（Anthropic 协议，走带 api.deepseek.com 的路径）+ 学校（OpenAI 协议）----------
const log = []
const raw = []
let fileSeq = 0
const OFFICIAL = '/api.deepseek.com'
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
    raw.push({ method: req.method, url: req.url })
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push({ url: req.url, body })
    if (req.url === OFFICIAL + '/anthropic/v1/files') {
      fileSeq += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'file-' + fileSeq, type: 'file', bytes: 1 }))
      return
    }
    if (req.url === OFFICIAL + '/anthropic/v1/messages') {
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
      // 按这一次请求体自己判断（不翻历史日志，免得后一幕被前一幕污染）
      const hasDigestText = body.includes('【图片转写】')
      const hasImageBlock = body.includes('image_url')
      const text = hasDigestText
        ? 'SCHOOL_FROM_DIGEST：转写里写着 HELLO。'
        : hasImageBlock
          ? 'SCHOOL_SAW_IMAGE：我直接看图，图里写着 HELLO。'
          : 'SCHOOL_TEXT_ONLY：纯文字轮次照常回答。'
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
          JSON.stringify({ id: 'c1', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 20 } }) +
          '\n\n'
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (req.url === '/school/v1/models' || req.url === OFFICIAL + '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

/** 把存储种成指定形态：schema / 学校的图片输入与代看开关 */
const providerSeed = (schema, vision, visionDelegate) =>
  [
    'try {',
    '  localStorage.clear()',
    '  localStorage.setItem(' + JSON.stringify('chat-demo:providers') + ', JSON.stringify([',
    '    { id: ' + JSON.stringify('deepseek-official') + ', name: ' + JSON.stringify('DeepSeek 官方') + ', protocol: ' + JSON.stringify('anthropic') + ',',
    '      baseUrl: ' + JSON.stringify('http://127.0.0.1:' + MOCK_PORT + OFFICIAL) + ', apiKey: ' + JSON.stringify('sk-official') + ',',
    '      models: ' + JSON.stringify(['deepseek-flash']) + ', model: ' + JSON.stringify('deepseek-flash') + ',',
    '      search: true, vision: true, visionDelegate: false, thinking: false, params: {}, builtin: true },',
    '    { id: ' + JSON.stringify('school') + ', name: ' + JSON.stringify('学校集群') + ', protocol: ' + JSON.stringify('openai') + ',',
    '      baseUrl: ' + JSON.stringify('http://127.0.0.1:' + MOCK_PORT + '/school/v1') + ', apiKey: ' + JSON.stringify('sk-school') + ',',
    '      models: ' + JSON.stringify(['deepseek-flash', 'DeepSeek-V4.1-Flash-1017']) + ', model: ' + JSON.stringify('deepseek-flash') + ',',
    '      search: false, vision: ' + vision + ', visionDelegate: ' + visionDelegate + ', thinking: false,',
    '      params: {}, delegateId: ' + JSON.stringify('deepseek-official') + ', builtin: true }',
    '  ]))',
    '  localStorage.setItem(' + JSON.stringify('chat-demo:active-provider') + ', ' + JSON.stringify('school') + ')',
    '  localStorage.setItem(' + JSON.stringify('chat-demo:providers-schema') + ', ' + JSON.stringify(schema) + ')',
    '  localStorage.setItem(' + JSON.stringify('chat-demo:locale') + ', ' + JSON.stringify('zh-CN') + ')',
    '} catch (error) {}',
  ].join('\n')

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
      '--remote-debugging-port=' + cdpPort,
      '--user-data-dir=' + path.join(OUT, profileName),
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + cdpPort + '/json/list')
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
  ws.addEventListener('message', (message) => {
    const data = JSON.parse(message.data)
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data)
      pending.delete(data.id)
    } else if (data.method) {
      events.push(data)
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
  const shot = async (name) => {
    const message = await send('Page.captureScreenshot', { format: 'png' })
    if (message.result && message.result.data) {
      writeFileSync(path.join(OUT, name), Buffer.from(message.result.data, 'base64'))
      return name
    }
    return null
  }
  return { browser, ws, send, evaluate, shot, events }
}

const UI_PROBE = '(' + function () {
  const text = document.body.innerText || ''
  const alert = document.querySelector('[role="alert"]')
  const status = document.querySelector('[role="status"]')
  const textarea = document.querySelector('textarea')
  return {
    alert: alert ? (alert.innerText || '').trim() : null,
    toast: status ? (status.innerText || '').trim() : null,
    textarea: textarea ? textarea.value : null,
    previews: document.querySelectorAll('img[src^="blob:"]').length,
    bubbles: document.querySelectorAll('[data-message-id]').length,
    stopButton: !!document.querySelector('[aria-label="停止生成"]'),
    digesting: text.indexOf('正在识别图片') >= 0,
    schoolSawImage: text.indexOf('SCHOOL_SAW_IMAGE') >= 0,
    schoolFromDigest: text.indexOf('SCHOOL_FROM_DIGEST') >= 0,
    schoolTextOnly: text.indexOf('SCHOOL_TEXT_ONLY') >= 0,
    costShown: /￥/.test(text),
    textHead: text.slice(0, 200),
  }
} + ')()'

/** 选图 → 填问题 → 发送 → 立刻读一次界面（toast 只留 3 秒），再轮询等回复 */
const sendImage = async (api) => {
  const { send, evaluate } = api
  const documentNode = await send('DOM.getDocument', { depth: -1 })
  const fileInput = await send('DOM.querySelector', {
    nodeId: documentNode.result.root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!fileInput.result || !fileInput.result.nodeId) {
    throw new Error('找不到文件输入框')
  }
  await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: fileInput.result.nodeId })
  await sleep(1500)
  let previews = await evaluate('document.querySelectorAll(\'img[src^="blob:"]\').length')
  if (previews === 0) {
    await evaluate(
      'document.querySelector(\'input[type="file"]\').dispatchEvent(new Event(\'change\', { bubbles: true }))'
    )
    await sleep(1500)
    previews = await evaluate('document.querySelectorAll(\'img[src^="blob:"]\').length')
  }
  await evaluate(
    '(' + function () {
      const textarea = document.querySelector('textarea')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(textarea, '这张图里是什么？')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    } + ')()'
  )
  await sleep(400)
  await evaluate('document.querySelector(\'button[aria-label="发送"]\') ? document.querySelector(\'button[aria-label="发送"]\').click() : null')
  // toast 三秒就消失：点完立刻读一次
  await sleep(500)
  const rightAfterClick = await evaluate(UI_PROBE)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await sleep(800)
    const state = await evaluate(UI_PROBE)
    if (state.schoolSawImage || state.schoolFromDigest || state.bubbles > 0) {
      break
    }
  }
  await sleep(1200)
  const settled = await evaluate(UI_PROBE)
  return { previews, rightAfterClick, settled }
}

/** 只发纯文字：图片策略只管带图片的消息，纯文字轮次不许被「图片输入」开关影响 */
const sendText = async (api, marker) => {
  const { evaluate } = api
  await evaluate(
    '(' + function () {
      const textarea = document.querySelector('textarea')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(textarea, '纯文字也能发出去')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    } + ')()'
  )
  await sleep(400)
  await evaluate('document.querySelector(\'button[aria-label="发送"]\') ? document.querySelector(\'button[aria-label="发送"]\').click() : null')
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await sleep(600)
    const state = await evaluate(UI_PROBE)
    if (state.schoolTextOnly) {
      break
    }
  }
  await sleep(600)
  return evaluate(UI_PROBE)
}

const readConfig = (api) =>
  api.evaluate(
    '(' + function () {
      const list = JSON.parse(localStorage.getItem('chat-demo:providers') || '[]')
      const school = list.find((item) => item.id === 'school') || null
      return {
        schema: localStorage.getItem('chat-demo:providers-schema'),
        schoolVision: school ? school.vision : null,
        schoolVisionDelegate: school ? (school.visionDelegate === undefined ? 'absent' : school.visionDelegate) : null,
        officialBaseUrl: (list.find((item) => item.id === 'deepseek-official') || {}).baseUrl || null,
      }
    } + ')()'
  )

const summarize = (entries) => ({
  total: entries.length,
  school: entries.filter((entry) => entry.url === '/school/v1/chat/completions').length,
  officialMessages: entries.filter((entry) => entry.url === OFFICIAL + '/anthropic/v1/messages').length,
  officialFiles: entries.filter((entry) => entry.url === OFFICIAL + '/anthropic/v1/files').length,
  urls: Array.from(new Set(entries.map((entry) => entry.url))),
})

const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp: stamp }
const shots = []

// ================= 幕一：vision=false + 代看关（新默认）→ 报错停止、0 请求 =================
{
  const api = await openBrowser('vision-policy-profile-1-' + stamp, CDP_BASE)
  const { send, evaluate, shot } = api
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: providerSeed('5', false, false) })
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  result.act1 = { config: await readConfig(api) }
  // 先发一条**纯文字**：图片策略只管带图片的消息，纯文字轮次必须照常（1 个请求）
  const textLogBefore = log.length
  const textRawBefore = raw.length
  result.act1.textSent = await sendText(api)
  result.act1.textRequests = summarize(log.slice(textLogBefore))
  result.act1.textRawRequests = raw.slice(textRawBefore).length
  const bubblesBeforeImage = result.act1.textSent.bubbles
  const before = log.length
  const rawBefore = raw.length
  const run = await sendImage(api)
  const entries = log.slice(before)
  const rawEntries = raw.slice(rawBefore)
  result.act1.bubblesBeforeImage = bubblesBeforeImage
  result.act1.previews = run.previews
  result.act1.rightAfterClick = run.rightAfterClick
  result.act1.settled = run.settled
  result.act1.requests = summarize(entries)
  result.act1.rawRequests = rawEntries
  result.act1.shot = await shot('vision-policy-01-blocked.png')
  shots.push(result.act1.shot)
  api.ws.close()
  api.browser.kill()
  await sleep(1500)
}

// ================= 幕二：vision=false + 代看开 → 官方各 1 次 + 学校 1 次 + ￥ 费用行 =================
{
  const api = await openBrowser('vision-policy-profile-2-' + stamp, CDP_BASE + 1)
  const { send, evaluate, shot } = api
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: providerSeed('5', false, true) })
  const before = log.length
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  result.act2 = { config: await readConfig(api) }
  const run = await sendImage(api)
  const firstRound = log.slice(before)
  result.act2.settled = run.settled
  result.act2.requests = summarize(firstRound)
  const schoolCall = firstRound.find((entry) => entry.url === '/school/v1/chat/completions')
  result.act2.schoolHasDigestText = schoolCall ? schoolCall.body.includes('【图片转写】') : null
  result.act2.schoolHasImageUrl = schoolCall ? schoolCall.body.includes('image_url') : null
  result.act2.digestSavedIntoQuestion = schoolCall ? schoolCall.body.includes('白底黑字') : null
  await shot('vision-policy-02-delegate.png')
  shots.push('vision-policy-02-delegate.png')
  // 复用已存转写：点「重新生成」→ 学校再要一次，官方一次都不许多花
  const beforeRegenerate = log.length
  await evaluate(
    '(' + function () {
      const button = Array.prototype.slice.call(document.querySelectorAll('button')).find(function (item) {
        return (item.getAttribute('aria-label') || '') === '重新生成'
      })
      if (button) button.click()
      return !!button
    } + ')()'
  )
  await sleep(4000)
  const regenerated = log.slice(beforeRegenerate)
  result.act2.regenerated = {
    buttonFound: true,
    requests: summarize(regenerated),
    bodyHasDigest: regenerated.some((entry) => entry.body.indexOf('【图片转写】') >= 0),
  }
  result.act2.afterRegenerate = await evaluate(UI_PROBE)
  await shot('vision-policy-04-reuse.png')
  shots.push('vision-policy-04-reuse.png')
  result.act2.consoleErrors = api.events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        (event.method === 'Log.entryAdded' && event.params.entry.level === 'error')
    )
    .map((event) =>
      event.method === 'Log.entryAdded' ? event.params.entry.text : event.params.exceptionDetails.text
    )
    .slice(0, 6)
  api.ws.close()
  api.browser.kill()
  await sleep(1500)
}

// ================= 幕三：vision=true（内置学校默认）→ 仍只有 1 个请求打到学校 =================
{
  const api = await openBrowser('vision-policy-profile-3-' + stamp, CDP_BASE + 2)
  const { send, evaluate, shot } = api
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: providerSeed('5', true, false) })
  const before = log.length
  await send('Page.navigate', { url: PAGE })
  await sleep(5000)
  result.act3 = { config: await readConfig(api) }
  const run = await sendImage(api)
  const entries = log.slice(before)
  result.act3.settled = run.settled
  result.act3.requests = summarize(entries)
  const schoolCall = entries.find((entry) => entry.url === '/school/v1/chat/completions')
  const schoolBody = schoolCall ? JSON.parse(schoolCall.body) : null
  const lastUser = schoolBody && schoolBody.messages ? schoolBody.messages.filter((m) => m.role === 'user').pop() : null
  const blocks = lastUser && Array.isArray(lastUser.content) ? lastUser.content : []
  const imageBlock = blocks.find((block) => block.type === 'image_url')
  result.act3.imageBlockUrlPrefix = imageBlock ? String(imageBlock.image_url.url).slice(0, 22) : null
  result.act3.contentBlockTypes = blocks.map((block) => block.type)
  result.act3.bodyHasDigestText = schoolCall ? schoolCall.body.includes('【图片转写】') : null
  result.act3.shot = await shot('vision-policy-03-inline.png')
  shots.push(result.act3.shot)
  api.ws.close()
  api.browser.kill()
  await sleep(1200)
}

// ================= 判定 =================
const A = result.act1
const B = result.act2
const C = result.act3
const alertOk = typeof A.settled.alert === 'string' && A.settled.alert.indexOf('图片输入') >= 0 && A.settled.alert.indexOf('设置') >= 0 && A.settled.alert.indexOf('学校集群') >= 0
const checks = {
  '幕一 配置是 vision=off + 代看=off': A.config.schoolVision === false && A.config.schoolVisionDelegate === false,
  '幕一 纯文字轮次照常发 1 个请求（图片策略只管带图片的消息）':
    A.textRequests.total === 1 && A.textRequests.school === 1 && A.textSent.schoolTextOnly === true,
  '幕一 图片那次 0 个新增请求（连 OPTIONS 预检都没有）': A.requests.total === 0 && A.rawRequests.length === 0,
  '幕一 界面出现可操作错误（点名服务商 + 设置入口）': alertOk,
  '幕一 toast 也给了同一条文案': typeof A.rightAfterClick.toast === 'string' && A.rightAfterClick.toast.indexOf('图片输入') >= 0,
  '幕一 没有进入流式': A.settled.stopButton === false && A.settled.digesting === false,
  '幕一 没有「正在识别图片」': A.settled.digesting === false,
  '幕一 输入框文字没丢': A.settled.textarea === '这张图里是什么？',
  '幕一 已选附件没丢': A.settled.previews === 1,
  '幕一 消息列表没被写脏（纯文字那两条之后一条都没多）':
    A.settled.bubbles === A.bubblesBeforeImage && A.bubblesBeforeImage === 2,
  '幕一 没有费用行': A.settled.costShown === false,
  '幕二 配置是 vision=off + 代看=on': B.config.schoolVision === false && B.config.schoolVisionDelegate === true,
  '幕二 官方 files/messages 各 1 次': B.requests.officialFiles === 1 && B.requests.officialMessages === 1,
  '幕二 学校 1 次': B.requests.school === 1,
  '幕二 学校只收到转写文本': B.schoolHasDigestText === true && B.schoolHasImageUrl === false,
  '幕二 转写已存进提问': B.digestSavedIntoQuestion === true,
  '幕二 界面按转写作答且有 ￥ 费用行': B.settled.schoolFromDigest === true && B.settled.costShown === true,
  '幕二 重新生成复用已存转写（官方不再加）':
    B.regenerated.requests.school === 1 &&
    B.regenerated.requests.officialMessages === 0 &&
    B.regenerated.requests.officialFiles === 0 &&
    B.regenerated.bodyHasDigest === true,
  '幕二 无控制台报错': Array.isArray(B.consoleErrors) && B.consoleErrors.length === 0,
  '幕三 配置是 vision=on（内置默认）': C.config.schoolVision === true,
  '幕三 只有 1 个请求打到学校': C.requests.school === 1 && C.requests.total === 1,
  '幕三 官方 0 次': C.requests.officialMessages === 0 && C.requests.officialFiles === 0,
  '幕三 图片内联直发学校': String(C.imageBlockUrlPrefix).indexOf('data:image/png') === 0 && C.bodyHasDigestText === false,
  '幕三 界面没有错误条 / 没有费用行': C.settled.alert === null && C.settled.costShown === false,
}
result.checks = checks
result.failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name)
result.shots = shots
result.ok = result.failed.length === 0
console.log(JSON.stringify(result, null, 2))
mock.close()
process.exit(result.ok ? 0 : 1)
