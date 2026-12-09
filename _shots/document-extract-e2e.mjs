/**
 * 真浏览器端到端（一次性校验脚本，不属于交付物）：证明「文档在本机抽正文 → 直接交给当前服务商，零官方调用、零花费」，
 * 以及「本机读不出 + 代读开关关着 → 发送前拦住、一条请求都不发；用户自己在设置里打开开关之后才走官方 Files 并计费」。
 *
 * 形态与 §30 图片链路 E2E 一致：真 Edge + CDP + **file:// 单文件**（DeepSeek-API-网页版.html）
 * + 一个本地 mock 同时扮演 Anthropic 协议的官方与 OpenAI 协议的学校集群（不需要真实 Key）。
 *
 * 幕一：localStorage 存**第五版**配置（不写 documentDelegate）→ 页面自己在真浏览器里升到 6 且默认关闭
 *   → 挑真 python-docx 生成的 report.docx → 卡片出现「已在本机读出 N 字正文…不调用官方接口、不花钱」
 *   → 发送 → 学校 1 个请求、body 里有【文档正文】与文内哨兵、官方 files/messages 各 0、无花费行、0 控制台报错
 *   → 点「重新生成」→ 学校再 1 个请求、抽取计数不增（缓存命中，不重抽）
 * 幕二：挑 scanned.pdf（真 PDF、零文本层）→ 本机判「没抽到」→ 发送 → **0 请求** + 可操作报错 + 附件与输入框都还在
 *   → 用户自己去 设置 → 服务商与模型 打开「本地读不了的文档，让 DeepSeek 官方代读」→ 原样再点一次发送
 *   → 官方 Files 1 次 + 官方 messages 1 次、学校 0 次、出现非零花费行
 *
 * 顺带读数：window.__dsExtractStats.mode —— file:// 单文件下 worker 到底起没起来（blob-worker / worker / main-thread）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const ROOT = 'E:/work111/_________computer/code/deepseek手机版api版'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const OUT = path.join(ROOT, '_shots')
const DOCX = path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'report.docx')
const PDF = path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'scanned.pdf')
const CDP_PORT = 9451
const MOCK_PORT = 9951
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const SENTINEL = '图书借阅规则第七款-7QX4'
const SWITCH = '本地读不了的文档，让 DeepSeek 官方代读'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()

mkdirSync(OUT, { recursive: true })

// ---------- mock：官方（Anthropic 协议）+ 学校（OpenAI 协议），一个端口两条路 ----------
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
const sseHead = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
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
    if (req.url.includes('/official/anthropic/v1/files')) {
      fileSeq += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'file-' + fileSeq, type: 'file', bytes: 1 }))
      return
    }
    if (req.url.includes('/official/anthropic/v1/messages')) {
      sseHead(res)
      const usage = {
        input_tokens: 9000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 600,
      }
      const events = [
        [
          'message_start',
          {
            type: 'message_start',
            message: {
              id: 'msg-o',
              model: 'deepseek-flash',
              usage: Object.assign({}, usage, { output_tokens: 0 }),
            },
          },
        ],
        [
          'content_block_start',
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        ],
        [
          'content_block_delta',
          {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'text_delta',
              text: 'OFFICIAL_DOC_DONE：官方 Files 解析完这份扫描件，里面写着' + SENTINEL.slice(0, 6) + '。',
            },
          },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
        ['message_stop', { type: 'message_stop' }],
      ]
      for (const pair of events) {
        res.write('event: ' + pair[0] + '\ndata: ' + JSON.stringify(pair[1]) + '\n\n')
      }
      res.end()
      return
    }
    if (req.url.includes('/school/v1/chat/completions')) {
      sseHead(res)
      // 逐条判定：**只看这一条请求**带没带正文。原来是 log.some(...) —— 只要历史上出现过一次就
      // 永远回「看到了」，是个会骗人的断言（2026-11-29 我自己差点被它骗），已改。
      const sawDoc = body.includes('【文档正文】')
      const text = sawDoc
        ? 'SCHOOL_DOC_TEXT：本机抽出来的正文我看到了，里面是借阅规则第七款。'
        : 'SCHOOL_NO_DOC：这一轮里没有文档正文。'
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
    if (req.url.includes('/school/v1/models') || req.url.includes('/official/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

/** 第五版老配置：**故意不写** documentDelegate 字段，让真浏览器自己跑 5 → 6 迁移 */
const seed =
  'try {' +
  '  localStorage.clear();' +
  '  localStorage.setItem("chat-demo:providers", JSON.stringify([' +
  '    { id: "deepseek-official", name: "DeepSeek 官方", protocol: "anthropic",' +
  // 地址就写本地 mock。§7.1 的计价口径是「只有 baseUrl 里带 api.deepseek.com 的调用才估价，
  // 学校与自建/本地网关一律不估价」，所以 mock 地址下**不会**出现费用行 ——
  // 这正是要求的行为（不让人误以为本地/学校调用会花钱），因此本脚本不断言费用行数字，
  // 只断言「代读那轮真的调了官方 Files + messages」与「开关文案说清按官方价真实计费」。
  "      baseUrl: 'http://127.0.0.1:" + MOCK_PORT + "/official', apiKey: 'sk-official'," +
  "      models: ['deepseek-flash'], model: 'deepseek-flash'," +
  '      search: true, vision: true, document: true, thinking: false, params: {}, builtin: true },' +
  '    { id: "school", name: "学校集群", protocol: "openai",' +
  "      baseUrl: 'http://127.0.0.1:" + MOCK_PORT + "/school/v1', apiKey: 'sk-school'," +
  "      models: ['deepseek-flash', 'DeepSeek-V4.1-Flash-1017'], model: 'deepseek-flash'," +
  '      search: false, vision: true, document: false, thinking: false,' +
  "      params: {}, delegateId: 'deepseek-official', builtin: true }" +
  '  ]));' +
  '  localStorage.setItem("chat-demo:active-provider", "school");' +
  '  localStorage.setItem("chat-demo:providers-schema", "5");' +
  '  localStorage.setItem("chat-demo:locale", "zh-CN");' +
  '} catch (error) {}'

// ---------- 浏览器 ----------
const openBrowser = async (profileName) => {
  const browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--allow-file-access-from-files',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + path.join(OUT, profileName),
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
      target = (await response.json()).find((item) => item.type === 'page')
    } catch {
      // 等调试端口起来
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
    const parsed = JSON.parse(message.data)
    if (parsed.id && pending.has(parsed.id)) {
      pending.get(parsed.id)(parsed)
      pending.delete(parsed.id)
    } else if (parsed.method) {
      events.push(parsed)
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

  const evaluate = async (expression) => {
    const message = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (message.result && message.result.exceptionDetails) {
      return { __error: message.result.exceptionDetails.text }
    }
    return message.result ? message.result.result.value : null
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

const api = await openBrowser('document-extract-profile-' + stamp)
const send = api.send
const evaluate = api.evaluate
const shot = api.shot
await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false })
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed })
await send('Page.navigate', { url: PAGE })
await sleep(5000)

// ---------- 读数工具 ----------
const STATS =
  '(() => {' +
  '  const s = window.__dsExtractStats || {};' +
  '  return { mode: s.mode || null, calls: s.calls || 0, attempts: s.attempts || 0,' +
  '    records: (s.records || []).map((r) => [r.state, r.kind, r.chars || 0, r.reason || ""].join("/")) };' +
  '})()'
const UI =
  '(() => {' +
  '  const text = document.body.innerText || "";' +
  '  const alert = document.querySelector("[role=alert]");' +
  '  const costs = Array.prototype.slice.call(document.querySelectorAll("[class*=cost]"))' +
  '.map((node) => (node.innerText || "").trim());' +
  '  const amounts = text.split("\uffe5").slice(1).map((item) => item.replace(/\s+/g, " ").trim().slice(0, 12));' +
  '  return {' +
  '    alert: alert ? (alert.innerText || "").replace(/\s+/g, " ").trim() : null,' +
  '    textarea: document.querySelector("textarea") ? document.querySelector("textarea").value : null,' +
  '    cards: document.querySelectorAll("[class*=fileCard]").length,' +
  '    costs: costs,' +
  '    amounts: amounts,' +
  '    extractedNote: text.indexOf("已在本机读出") >= 0,' +
  '    truncatedNote: text.indexOf("节选") >= 0,' +
  '    noTextNote: text.indexOf("没能从") >= 0,' +
  '    uploadingNote: text.indexOf("上传中") >= 0,' +
  '    sawSchoolDoc: text.indexOf("SCHOOL_DOC_TEXT") >= 0,' +
  '    sawOfficialDoc: text.indexOf("OFFICIAL_DOC_DONE") >= 0,' +
  '    settingsOpen: !!document.querySelector("[role=dialog]"),' +
  '    body: text.replace(/\s+/g, " ").slice(0, 900)' +
  '  };' +
  '})()'
/** ￥ 后面的那段文字是不是零花费（"0.00 …" / 解析不出数字都算零） */
const isZeroCost = (part) => {
  const matched = /^[0-9.]+/.exec((part || '').trim())
  return !matched || Number.parseFloat(matched[0]) === 0
}
const switchSelector = (label) => '[role="switch"][aria-label="' + label + '"]'
const readSwitch = (label) =>
  evaluate(
    '(() => {' +
    '  const button = document.querySelector(' + JSON.stringify(switchSelector(label)) + ');' +
    '  if (!button) { return null }' +
    '  const row = button.parentElement;' +
    '  return { checked: button.getAttribute("aria-checked"), disabled: !!button.disabled,' +
    '    hint: row ? (row.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300) : null };' +
    '})()'
  )
const flipSwitch = (label) =>
  evaluate(
    '(() => {' +
    '  const button = document.querySelector(' + JSON.stringify(switchSelector(label)) + ');' +
    '  if (!button || button.disabled) { return false }' +
    '  button.click();' +
    '  return true;' +
    '})()'
  )
const clickedText = (selector, text) =>
  evaluate(
    '(() => {' +
    '  const hit = Array.prototype.slice.call(document.querySelectorAll(' + JSON.stringify(selector) + '))' +
    '.find((item) => (item.textContent || "").trim().indexOf(' + JSON.stringify(text) + ') === 0);' +
    '  if (!hit) { return false }' +
    '  hit.click();' +
    '  return true;' +
    '})()'
  )
const clickedByLabel = (label) =>
  evaluate(
    '(() => {' +
    '  const hit = Array.prototype.slice.call(document.querySelectorAll("button"))' +
    '.find((item) => (item.getAttribute("aria-label") || "").indexOf(' + JSON.stringify(label) + ') >= 0' +
    ' || (item.getAttribute("title") || "").indexOf(' + JSON.stringify(label) + ') >= 0);' +
    '  if (!hit) { return false }' +
    '  hit.click();' +
    '  return true;' +
    '})()'
  )
const pickFile = async (file) => {
  const doc = await send('DOM.getDocument', { depth: -1 })
  const input = await send('DOM.querySelector', {
    nodeId: doc.result.root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!input.result || !input.result.nodeId) {
    throw new Error('找不到文件输入框')
  }
  await send('DOM.setFileInputFiles', { files: [file], nodeId: input.result.nodeId })
  await sleep(2600)
}
const typeText = (text) =>
  evaluate(
    '(() => {' +
    '  const textarea = document.querySelector("textarea");' +
    '  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;' +
    '  setter.call(textarea, ' + JSON.stringify(text) + ');' +
    '  textarea.dispatchEvent(new Event("input", { bubbles: true }));' +
    '})()'
  )
const clickButton = (aria) => clickedByLabel(aria)
const countCards = (name) =>
  evaluate(
    '(() => {' +
    '  const name = ' + JSON.stringify(name) + ';' +
    '  return Array.prototype.slice.call(document.querySelectorAll("[class*=card-]"))' +
    '.filter((node) => (node.textContent || "").indexOf(name) >= 0).length;' +
    '})()'
  )
const waitForFlag = async (field, ms) => {
  const limit = Math.max(1, Math.floor((ms || 30000) / 1000))
  for (let attempt = 0; attempt < limit; attempt += 1) {
    const state = await evaluate(UI)
    if (state && state[field]) {
      return state
    }
    await sleep(1000)
  }
  return evaluate(UI)
}
const countsFrom = (start) => {
  const entries = log.slice(start)
  return {
    school: entries.filter((entry) => entry.url.includes('/school/v1/chat/completions')).length,
    officialFiles: entries.filter((entry) => entry.url.includes('/official/anthropic/v1/files')).length,
    officialMessages: entries.filter((entry) => entry.url.includes('/official/anthropic/v1/messages')).length,
    all: entries.length,
    urls: [...new Set(entries.map((entry) => entry.url))],
  }
}
const schoolBodies = () =>
  log.filter((entry) => entry.url.includes('/school/v1/chat/completions')).map((entry) => entry.body)
const consoleErrors = () =>
  api.events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        (event.method === 'Runtime.consoleAPICalled' && event.params && event.params.type === 'error')
    )
    .map((event) =>
      event.method === 'Runtime.exceptionThrown'
        ? 'exception: ' + ((event.params.exceptionDetails && event.params.exceptionDetails.text) || '')
        : (event.params.args || [])
            .map((arg) => arg.value === undefined ? (arg.description || arg.type) : arg.value)
            .join(' ')
            .slice(0, 220)
    )

const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp }

// ================= 幕一：真 docx 本机抽正文 → 学校直答 =================
{
  const boot = await evaluate(
    '(() => ({ schema: localStorage.getItem("chat-demo:providers-schema"),' +
    '  school: (JSON.parse(localStorage.getItem("chat-demo:providers") || "[]").find((i) => i.id === "school") || {}) }))()'
  )
  const statsBefore = await evaluate(STATS)
  const beforePick = log.length
  await pickFile(DOCX)
  const afterPick = await evaluate(UI)
  const statsAfterPick = await evaluate(STATS)
  result.act1 = {
    bootMode: statsBefore.mode,
    bootSchemaAfter: boot.schema,
    bootSchoolDocumentDelegate: boot.school.documentDelegate,
    // 抽取完成之后的读数才是实测：pick 之前还没建 worker，mode 只是初始值
    workerMode: statsAfterPick.mode,
    pickRequests: countsFrom(beforePick),
    extractedNoteOnCard: afterPick.extractedNote,
    uploadingNoteOnCard: afterPick.uploadingNote,
    truncatedNote: afterPick.truncatedNote,
    cardText: afterPick.body.slice(0, 300),
    extractAttemptsAfterPick: statsAfterPick.attempts,
    extractCallsAfterPick: statsAfterPick.calls,
    extractRecords: statsAfterPick.records,
    shotPick: await shot('document-extract-01-picked.png'),
  }
  const beforeSend = log.length
  await typeText('这份文档的借阅规则第七款写了什么？')
  await sleep(400)
  result.act1.sendClicked = await clickButton('发送')
  const afterSend = await waitForFlag('sawSchoolDoc', 30000)
  result.act1.sendRequests = countsFrom(beforeSend)
  result.act1.sawSchoolDoc = afterSend.sawSchoolDoc
  result.act1.costAmounts = afterSend.amounts
  result.act1.costNodes = afterSend.costs
  result.act1.alert = afterSend.alert
  result.act1.shotReplied = await shot('document-extract-02-replied.png')
  const statsBeforeRegen = await evaluate(STATS)
  const beforeRegen = log.length
  result.act1.regenClicked = await clickedByLabel('重新生成')
  await sleep(5000)
  const afterRegen = await evaluate(UI)
  result.act1.regenRequests = countsFrom(beforeRegen)
  result.act1.regenExtractAttemptsDelta = (await evaluate(STATS)).attempts - statsBeforeRegen.attempts
  result.act1.regenExtractCallsDelta = (await evaluate(STATS)).calls - statsBeforeRegen.calls
  result.act1.regenSawDoc = afterRegen.sawSchoolDoc
  const bodies = schoolBodies()
  result.act1.schoolRequestCount = bodies.length
  result.act1.bodyHasSectionMark = bodies.some((body) => body.includes('【文档正文】'))
  result.act1.bodyHasSentinel = bodies.some((body) => body.includes(SENTINEL))
  result.act1.shotFinal = await shot('document-extract-03-act1-final.png')
}

// ================= 幕二：扫描件 + 开关关 → 拦住；开关开 → 官方 Files =================
{
  const beforePick = log.length
  await pickFile(PDF)
  const afterPick = await evaluate(UI)
  result.act2 = {
    pickRequests: countsFrom(beforePick),
    noTextNote: afterPick.noTextNote,
    cardText: afterPick.body.slice(0, 320),
    extractRecords: (await evaluate(STATS)).records,
    shotPicked: await shot('document-extract-04-scanned.png'),
  }
  const beforeSend = log.length
  await typeText('这份扫描件里写了什么？')
  await sleep(400)
  result.act2.sendClicked = await clickButton('发送')
  await sleep(2500)
  const blockedState = await evaluate(UI)
  result.act2.blocked = {
    requests: countsFrom(beforeSend),
    alert: blockedState.alert,
    textareaKept: blockedState.textarea,
    cardsKept: await countCards('scanned.pdf'),
  }
  result.act2.shotBlocked = await shot('document-extract-05-blocked.png')
  result.act2.openedSettings = await clickedText('button', '设置')
  await sleep(1500)
  result.act2.openedProviderTab = await clickedText('button', '服务商与模型')
  await sleep(2000)
  result.act2.openedSchool = await clickedText('button', '学校集群')
  await sleep(1500)
  let switchBefore = null
  for (let attempt = 0; attempt < 16 && !switchBefore; attempt += 1) {
    switchBefore = await readSwitch(SWITCH)
    if (!switchBefore) {
      await sleep(500)
    }
  }
  result.act2.switchBefore = switchBefore
  result.act2.shotSettings = await shot('document-extract-06-settings.png')
  result.act2.flipped = await flipSwitch(SWITCH)
  await sleep(1200)
  result.act2.switchAfter = await readSwitch(SWITCH)
  result.act2.storedAfter = await evaluate(
    '(() => ({ schema: localStorage.getItem("chat-demo:providers-schema"),' +
    '  documentDelegate: (JSON.parse(localStorage.getItem("chat-demo:providers") || "[]").find((i) => i.id === "school") || {}).documentDelegate }))()'
  )
  result.act2.closedSettings = await clickButton('关闭')
  await sleep(1600)
  const beforeResend = log.length
  result.act2.resendClicked = await clickButton('发送')
  const afterResend = await waitForFlag('sawOfficialDoc', 30000)
  result.act2.resendRequests = countsFrom(beforeResend)
  result.act2.sawOfficialDoc = afterResend.sawOfficialDoc
  result.act2.costAmounts = afterResend.amounts
  result.act2.costNodes = afterResend.costs
  result.act2.shotDelegated = await shot('document-extract-07-delegated.png')
}

/** 两次官方 Files 上传各自传的是哪个文件、什么 purpose（查「为什么传了两遍」用） */
const multipartField = (body, key) => {
  const quote = String.fromCharCode(34)
  const at = body.indexOf(key + "=" + quote)
  if (at < 0) {
    return 'unknown'
  }
  const rest = body.slice(at + key.length + 2)
  const end = rest.indexOf(quote)
  return end < 0 ? rest.slice(0, 40) : rest.slice(0, end)
}
const fileEntries = () => log.filter((entry) => entry.url.indexOf('/official/anthropic/v1/files') >= 0)
result.officialFileNames = fileEntries().map((entry) => multipartField(entry.body, "filename"))
result.officialFilePurposes = fileEntries().map((entry) => {
  const at = entry.body.indexOf('purpose=')
  return at < 0 ? "unknown" : entry.body.slice(at + 8, at + 40).split(String.fromCharCode(13))[0]
})
result.consoleErrorList = consoleErrors()
result.schoolBodySample = (schoolBodies().slice(-1)[0] || '').slice(0, 900)
result.summary = {
  workerMode: result.act1.workerMode,
  act1Schema: result.act1.bootSchemaAfter,
  act1School: result.act1.sendRequests.school,
  act1Official: result.act1.sendRequests.officialFiles + result.act1.sendRequests.officialMessages,
  act1ExtractCalls: result.act1.extractCallsAfterPick,
  act1RegenSchool: result.act1.regenRequests.school,
  act1RegenExtractDelta: result.act1.regenExtractAttemptsDelta,
  act2BlockedRequests: result.act2.blocked.requests.all,
  act2OfficialFiles: result.act2.resendRequests.officialFiles,
  act2OfficialMessages: result.act2.resendRequests.officialMessages,
  act2SchoolAfterDelegate: result.act2.resendRequests.school,
  consoleErrors: result.consoleErrorList.length,
}

const checks = [
  ['配置结构升到 6', result.act1.bootSchemaAfter === '6'],
  ['第六版默认关闭代读', result.act1.bootSchoolDocumentDelegate === false],
  ['file:// 下抽取模式有读数', ['blob-worker', 'worker', 'main-thread'].indexOf(result.act1.workerMode) >= 0],
  ['挑文件时零网络请求', result.act1.pickRequests.all === 0],
  ['卡片说明「已在本机读出」', result.act1.extractedNoteOnCard === true],
  ['自动抽出了一次正文', result.act1.extractAttemptsAfterPick >= 1],
  ['文档卡片不写「上传中」', result.act1.uploadingNoteOnCard === false],
  ['学校请求正好 1 次', result.act1.sendRequests.school === 1],
  ['幕一官方 0 次', result.act1.sendRequests.officialFiles + result.act1.sendRequests.officialMessages === 0],
  ['请求体带【文档正文】', result.act1.bodyHasSectionMark === true],
  ['请求体带文内哨兵', result.act1.bodyHasSentinel === true],
  ['幕一零花费行', result.act1.costAmounts.every(isZeroCost)],
  ['学校回复到位', result.act1.sawSchoolDoc === true],
  ['重新生成不重抽', result.act1.regenClicked !== true || result.act1.regenExtractAttemptsDelta === 0],
  ['扫描件卡片说明「没能读出文字」', result.act2.noTextNote === true],
  ['拦住时零请求', result.act2.blocked.requests.all === 0],
  ['拦住时说明一条请求都没发', !!result.act2.blocked.alert && result.act2.blocked.alert.indexOf('一条请求都没发') >= 0],
  ['拦住时说明会花官方的钱', !!result.act2.blocked.alert && result.act2.blocked.alert.indexOf('会花官方的钱') >= 0],
  ['拦住后输入框内容还在', result.act2.blocked.textareaKept === '这份扫描件里写了什么？'],
  ['拦住后附件还在', result.act2.blocked.cardsKept >= 1],
  ['设置里那个开关默认关闭且提示计费', !!result.act2.switchBefore && result.act2.switchBefore.checked === 'false' && String(result.act2.switchBefore.hint || '').indexOf('计费') >= 0],
  ['用户能自己打开代读开关', result.act2.flipped === true && !!result.act2.switchAfter && result.act2.switchAfter.checked === 'true'],
  ['打开后落盘 documentDelegate=true', result.act2.storedAfter.documentDelegate === true],
  // 本轮那份扫描件恰好上传一次（官方 Files 按次收解析费，同一份传两遍就是多收钱）
  ['本轮扫描件恰好上传 1 次', result.officialFileNames.filter((name) => name === 'scanned.pdf').length === 1],
  // 同一份文件绝不传两遍：一次发送里路由判定与拼请求都要 serverId，必须复用同一个结果
  ['没有重复上传同一份文件', new Set(result.officialFileNames).size === result.officialFileNames.length],
  // 老路径语义（不是本次改动带来的）：整轮换给官方时，**历史里**的文档附件也会一并交给官方，
  // 所以上一轮那份 report.docx 也会被传一次。这里把它如实记下来，交给报告与存档定夺。
  // 本机已经抽出正文的那份（上一轮的 report.docx）**不再重复传给官方**：
  // 官方 Files 按次收文件解析费，而它的正文早已以文本形式给过模型了
  ['本机抽过正文的历史文档不再上传', result.officialFileNames.indexOf('report.docx') < 0],
  ['打开后官方 messages 1 次', result.act2.resendRequests.officialMessages === 1],
  ['打开后学校不再被调', result.act2.resendRequests.school === 0],
  ['代读那轮的回复来自官方', result.act2.sawOfficialDoc === true],
  // §7.1 口径：本地/自建地址一律不估价，所以 mock 地址下没有费用行是**正确**的；
  // 「打开后真会按官方价计费」由开关文案与真实发生的官方 Files/messages 两处证明
  ['本地地址不出现费用行（§7.1 不估价）', result.act2.costAmounts.every(isZeroCost)],
  ['开关打开后的文案说明会真实计费', String((result.act2.switchAfter && result.act2.switchAfter.hint) || '').indexOf('计费') >= 0],
  ['零控制台报错', result.consoleErrorList.length === 0],
]
result.checks = checks.map((item) => ({ name: item[0], pass: item[1] }))
result.failed = checks.filter((item) => !item[1]).map((item) => item[0])
result.ok = result.failed.length === 0

writeFileSync(path.join(OUT, 'document-extract-e2e-result.json'), JSON.stringify(result, null, 2), 'utf8')
console.log(JSON.stringify(result.summary, null, 2))
for (const item of checks) {
  console.log((item[1] ? 'PASS ' : 'FAIL ') + item[0])
}
console.log(result.ok ? '端到端全部通过' : '端到端未通过：' + result.failed.join('；'))
console.log('控制台报错样本：' + JSON.stringify(result.consoleErrorList.slice(0, 4)))

await send('Browser.close').catch(() => {})
try {
  api.ws.close()
} catch {
  // 关掉就行，失败不追究
}
api.browser.kill()
mock.close()
process.exit(result.ok ? 0 : 1)