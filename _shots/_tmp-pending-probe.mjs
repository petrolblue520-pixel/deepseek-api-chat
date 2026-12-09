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

const ROOT = 'E:/work111/_________computer/code/deepseek手机版api版'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const OUT = path.join(ROOT, '_shots')
const DOCX = path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'report.docx')
const HUGE = path.join(ROOT, '_shots', '_tmp-samples', 'huge.docx')
const CDP_PORT = 9488
const MOCK_PORT = 9988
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
      const sawDoc = log.some(
        (entry) => entry.url.includes('/school/v1/chat/completions') && entry.body.includes('【文档正文】')
      )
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
import { statSync as sizeOf, writeFileSync as writeResult } from "node:fs"
﻿
// ===== 一次性探针（只读现有产物，不构建）：pending 竞态 / 超限截断 / 干净刷新 =====
const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp, hugeSize: sizeOf(HUGE).size }
await sleep(5000)

// 挑文件后一秒都不等，立刻打字、立刻按发送（真人就这么干）
const beforePick = log.length
const docNode = await send("DOM.getDocument", { depth: -1 })
const inputNode = await send("DOM.querySelector", { nodeId: docNode.result.root.nodeId, selector: "input[type=file]" })
const t0 = Date.now()
await send("DOM.setFileInputFiles", { files: [HUGE], nodeId: inputNode.result.nodeId })
const statsAtPick = await evaluate(STATS)
const uiAtPick = await evaluate(UI)
await typeText("请把正文最后一段原样复述")
const tClick = Date.now()
const sendBtnState = await evaluate('(() => { const b = Array.from(document.querySelectorAll("button")).find((x) => (x.getAttribute("aria-label") || "").indexOf("发送") >= 0); return b ? { disabled: b.disabled, aria: b.getAttribute("aria-disabled"), cls: String(b.className).slice(0, 40) } : null })()')
result.pickToSendMs = tClick - t0
result.statsAtPick = statsAtPick
result.uiAtPick = JSON.stringify(uiAtPick)
result.sendBtnState = sendBtnState
result.clicked = await clickButton("发送")
result.statsAtClick = await evaluate(STATS)
await sleep(18000)
result.uiAfterSend = JSON.stringify(await evaluate(UI))
result.statsAfter = await evaluate(STATS)
result.counts1 = countsFrom(beforePick)
// 关键补充：pending 时那一轮如果真被派给了官方，那条官方请求里到底带了什么
result.officialBodiesInRound = log.slice(beforePick).filter((e) => e.url.includes("/official/anthropic/v1/messages")).map((e) => ({
  length: String(e.body).length,
  hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0,
  hasHeadSentinel: String(e.body).indexOf("HEAD_SENTINEL_9F2K") >= 0,
  hasFileBlock: String(e.body).indexOf("\"type\":\"document\"") >= 0 || String(e.body).indexOf("\"type\": \"document\"") >= 0 || String(e.body).indexOf("file_id") >= 0,
  snippet: String(e.body).slice(0, 500),
}))
const mark = (b) => ({
  hasHead: String(b).indexOf("HEAD_SENTINEL_9F2K") >= 0,
  hasTail: String(b).indexOf("TAIL_SENTINEL_9F2K") >= 0,
  hasDocBlock: String(b).indexOf("【文档正文】") >= 0,
  length: String(b).length,
})
const bodies1 = schoolBodies()
result.bodyMarks1 = bodies1.map(mark)
const withBlock = bodies1.filter((b) => String(b).indexOf("【文档正文】") >= 0)
result.middleSnippet = withBlock.map((b) => String(b).slice(4200, 4340))
await shot("pending-01-after-send")

// 抽完之后点「重新生成」：第二轮必须带截断后的正文
const beforeRegen = log.length
await clickButton("重新生成")
await sleep(12000)
result.counts2 = countsFrom(beforeRegen)
result.bodyMarks2 = log.slice(beforeRegen).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => mark(e.body))
result.uiAfterRegen = JSON.stringify(await evaluate(UI))
result.statsAfterRegen = await evaluate(STATS)
await shot("pending-02-after-regen")

// 干净刷新：会话、附件、正文还在不在；再追问一轮
await send("Page.reload", { ignoreCache: false })
await sleep(7000)
result.afterReloadUI = JSON.stringify(await evaluate(UI))
result.afterReloadStats = await evaluate(STATS)
result.sessionsInDb = await evaluate('(async () => { try { const db = await new Promise((res, rej) => { const r = indexedDB.open("chat-demo"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) }); const keys = await new Promise((res) => { const q = db.transaction("sessions", "readonly").objectStore("sessions").getAllKeys(); q.onsuccess = () => res(q.result) }); const out = { version: db.version, stores: Array.from(db.objectStoreNames).join(","), sessions: keys }; db.close(); return JSON.stringify(out) } catch (e) { return "ERR " + (e && (e.name || e.message)) } })()')
result.extractsInDb = await evaluate('(async () => { try { const db = await new Promise((res, rej) => { const r = indexedDB.open("chat-demo"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) }); const rows = await new Promise((res) => { const q = db.transaction("extracts", "readonly").objectStore("extracts").getAll(); q.onsuccess = () => res(q.result.map((r) => r.state + "/" + r.kind + "/" + r.chars)) }); const out = { extracts: rows }; db.close(); return JSON.stringify(out) } catch (e) { return "ERR " + (e && (e.name || e.message)) } })()')
await shot("pending-03-after-reload")
const beforeAsk2 = log.length
await typeText("那第一段呢？")
await clickButton("发送")
await sleep(12000)
result.countsFollowUp = countsFrom(beforeAsk2)
result.followUpBodies = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => mark(e.body))
result.allSchoolBodyLengths = schoolBodies().map((b) => String(b).length)
result.followUpBodyTexts = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => String(e.body).slice(0, 700))
result.historyEcho = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => ({
  hasPreviousQuestion: String(e.body).indexOf("请把正文最后一段原样复述") >= 0,
  hasAssistantReply: String(e.body).indexOf("SCHOOL_DOC_TEXT") >= 0 || String(e.body).indexOf("OFFICIAL_DOC_DONE") >= 0,
  hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0,
}))
result.followUpUI = JSON.stringify(await evaluate(UI)).slice(0, 1400)
const docNode2 = await send("DOM.getDocument", { depth: -1 })
const input2 = await send("DOM.querySelector", { nodeId: docNode2.result.root.nodeId, selector: "input[type=file]" })
await send("DOM.setFileInputFiles", { files: [HUGE], nodeId: input2.result.nodeId })
await sleep(20000)
result.cardAfterFullExtract = JSON.stringify(await evaluate(UI))
result.statsAfterFullExtract = await evaluate(STATS)
result.consoleErrors = consoleErrors()
writeResult(path.join(OUT, "pending-probe-result.json"), JSON.stringify(result, null, 1), "utf8")
console.log("RESULT_WRITTEN")
console.log("pickToSendMs", result.pickToSendMs, "counts1", JSON.stringify(result.counts1))
await send("Browser.close").catch(() => {})
mock.close()
process.exit(0)
