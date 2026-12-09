/**
 * 手机端 / 桌面端「回车行为」的浏览器级校验（一次性校验脚本，不属于交付物）。
 *
 * 用真实 Edge 打开 **生产构建**（node serve.mjs 8099 提供 dist），全程不连任何服务商：
 * 页面注入一个假的 fetch，把 /chat/completions 回成本地合成的 SSE，并记录调用次数，
 * 所以「有没有真的发出去」是可读数的。
 *
 * 覆盖：
 * 1. 手机视口 390x844 / dpr2 / 触摸模拟：回车不发送、defaultPrevented=false（换行没被吃掉）、
 *    输入框里真的出现换行、已发送消息条数不变、没有发起请求；Shift+回车同样只换行；
 *    **点发送按钮才发得出去**（消息条数 +1，且发起了 1 次请求）。
 * 2. 桌面视口 1440x900：回车发送（条数 +1、defaultPrevented=true）；Shift+回车只换行不发送。
 * 3. 输入法组字：compositionstart 后 isComposing=true 的回车不发送、不 preventDefault；
 *    只有 keyCode 229（Safari 兜底）的回车同样不发送；真实 IME（Input.imeSetComposition）后按回车也不发送；
 *    组字结束后桌面端回车仍能发送。
 * 4. 控制台 0 报错、无失败请求。
 *
 * 跑法（需要 danger-full-access，否则 Edge 起不来：mojo 命名管道被沙箱拒绝 0x5）：
 *   node _shots/mobile-enter-check.mjs
 *   静态服务若没起，脚本会自己 spawn `node serve.mjs 8099`，结束时会一起关掉。
 *
 * 想确认脚本会红（复核用）：临时删掉 src/components/chatInput/composerKeys.ts 里的
 * `if (event.isMobile) { return false }`（即把手机端判断去掉），重新
 * `node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts`，
 * 再跑本脚本 → 应看到「手机端回车没有发送」等 FAIL 与 RESULT fail；改回并重建后恢复全绿。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const SERVE_DIR = path.join(ROOT, 'official-chat-demo')
const STATIC_PORT = 8099
const CDP_PORT = 9231
const PAGE = 'http://127.0.0.1:' + STATIC_PORT + '/'
const EDGE_LOG = path.join(OUT, 'mobile-enter-edge-stderr.txt')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

/** 三个阶段的标记词：用「消息里出现这个标记」判定是否真的发出去 */
const MARKER_MOBILE = '手机端回车标记甲'
const MARKER_MOBILE_SHIFT = '手机端取消回车换行乙'
const MARKER_DESKTOP = '桌面端回车发送丙'
const MARKER_DESKTOP_SHIFT = '桌面端换行丁'
const MARKER_IME = '组字回车戊'
const MARKER_AFTER_IME = '组字结束己'

const checks = []
const record = (name, pass, detail) => {
  // 失败/跳过存字符串：只存 false 的话聚合容易把失败当成通过
  const value = pass === true ? true : pass === 'skip' ? 'skip' : false
  checks.push({ name, pass: value === false ? 'fail' : value, detail })
}

let browser = null
let server = null
const cleanup = () => {
  try {
    browser?.kill()
  } catch {}
  try {
    server?.kill()
  } catch {}
}

/** 起不来时也落一份报告（ok:false + 原因），路径与正常报告一致，便于复核 */
const writeReport = (payload) => {
  writeFileSync(path.join(OUT, 'mobile-enter-report.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

const fail = async (error) => {
  const payload = { ok: false, error, checks, edgeStderr: edgeTail() }
  console.log(JSON.stringify(payload, null, 2))
  writeReport(payload)
  cleanup()
  process.exit(1)
}

/** Edge 自己的 stderr 尾巴：沙箱拒绝命名管道时这里会有 mojo 那一行 */
const edgeTail = () => {
  try {
    return readFileSync(EDGE_LOG, 'utf8').split(/\r?\n/).filter(Boolean).slice(-8)
  } catch {
    return []
  }
}

// ---------- 页面注入：假 fetch + 种子配置 + 探针 ----------
const INJECT = [
  'try {',
  '  localStorage.setItem("chat-demo:providers-schema", "3")',
  '  localStorage.setItem("chat-demo:active-provider", "mock")',
  '  localStorage.setItem("chat-demo:providers", JSON.stringify([{',
  '    id: "mock", name: "本地模拟服务商", protocol: "openai",',
  '    baseUrl: "https://mock.invalid/v1", apiKey: "sk-mock-local-only",',
  '    models: ["mock-model"], model: "mock-model",',
  '    search: false, vision: false, thinking: false, params: {}',
  '  }]))',
  '} catch (error) {}',
  '',
  'window.__mock = { calls: [] }',
  'const __realFetch = window.fetch.bind(window)',
  'window.fetch = function (input, init) {',
  '  const url = typeof input === "string" ? input : String(input && input.url ? input.url : input)',
  '  window.__mock.calls.push(url)',
  '  if (/\\/chat\\/completions$/.test(url) || /\\/messages$/.test(url)) {',
  '    const chunk = JSON.stringify({ id: "mock-1", object: "chat.completion.chunk", created: 1, model: "mock-model",',
  '      choices: [{ index: 0, delta: { role: "assistant", content: "收到（本地模拟）" }, finish_reason: null }] })',
  '    const stop = JSON.stringify({ id: "mock-1", object: "chat.completion.chunk", created: 1, model: "mock-model",',
  '      choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })',
  '    const sse = "data: " + chunk + "\\n\\n" + "data: " + stop + "\\n\\n" + "data: [DONE]\\n\\n"',
  '    const stream = new ReadableStream({',
  '      start(controller) { controller.enqueue(new TextEncoder().encode(sse)); controller.close() },',
  '    })',
  '    return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }))',
  '  }',
  '  return __realFetch(input, init)',
  '}',
  '',
  'window.__keys = []',
  'window.__t = {',
  '  composer: function () { return document.querySelector(\'textarea[rows="2"]\') },',
  '  sendButton: function () { return document.querySelector(\'button[aria-label="发送"]\') },',
  '  stopButton: function () { return document.querySelector(\'button[aria-label="停止生成"]\') },',
  '  plusButton: function () { return document.querySelector(\'button[aria-label="添加附件"]\') },',
  '  value: function () { const c = window.__t.composer(); return c ? c.value : null },',
  '  setText: function (value) {',
  '    const c = window.__t.composer()',
  '    if (!c) { return false }',
  '    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set',
  '    setter.call(c, value)',
  '    c.dispatchEvent(new Event("input", { bubbles: true }))',
  '    c.focus()',
  '    return true',
  '  },',
  '  messages: function () { return Array.prototype.slice.call(document.querySelectorAll("[data-message-id]")) },',
  '  sentCount: function (marker) {',
  '    return window.__t.messages().filter(function (node) { return (node.textContent || "").indexOf(marker) >= 0 }).length',
  '  },',
  '  mockCalls: function () { return window.__mock.calls.length },',
  '  isMobile: function () { return window.matchMedia("not all and (min-width: 768px)").matches },',
  '  keys: function () { return window.__keys.slice() },',
  '  clearKeys: function () { window.__keys.length = 0; return true },',
  '  /** 合成一次「组字中的回车」：isComposing 或 keyCode 229 */',
  '  imeEnter: function (mode) {',
  '    const c = window.__t.composer()',
  '    if (!c) { return { ok: false } }',
  '    c.focus()',
  '    c.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "ceshi" }))',
  '    const init = { key: "Enter", code: "Enter", isComposing: mode === "composing", bubbles: true, cancelable: true }',
  '    const event = new KeyboardEvent("keydown", init)',
  '    if (mode === "keycode229") {',
  '      try { Object.defineProperty(event, "keyCode", { get: function () { return 229 } }) } catch (error) {}',
  '      try { Object.defineProperty(event, "which", { get: function () { return 229 } }) } catch (error) {}',
  '    }',
  '    c.dispatchEvent(event)',
  '    c.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ceshi" }))',
  '    return { ok: true, isComposing: event.isComposing, keyCode: event.keyCode, defaultPrevented: event.defaultPrevented }',
  '  },',
  '}',
  '',
  'document.addEventListener("keydown", function (event) {',
  '  if (event.key !== "Enter") { return }',
  '  const composer = window.__t.composer()',
  '  window.__keys.push({',
  '    key: event.key,',
  '    isComposing: event.isComposing,',
  '    keyCode: event.keyCode,',
  '    shiftKey: event.shiftKey,',
  '    defaultPrevented: event.defaultPrevented,',
  '    trusted: event.isTrusted,',
  '    valueAtKeydown: composer ? composer.value : null,',
  '  })',
  '}, false)',
  'true',
].join('\n')

// ---------- 静态服务 ----------
const serverAlive = async () => {
  try {
    const response = await fetch(PAGE, { method: 'GET' })
    return response.ok
  } catch {
    return false
  }
}
if (!(await serverAlive())) {
  server = spawn(process.execPath, ['serve.mjs', String(STATIC_PORT)], {
    cwd: SERVE_DIR,
    stdio: 'ignore',
  })
  for (let attempt = 0; attempt < 40 && !(await serverAlive()); attempt += 1) {
    await sleep(250)
  }
  if (!(await serverAlive())) {
    await fail('静态服务 ' + STATIC_PORT + ' 起不来')
  }
}

// ---------- 浏览器 ----------
const profileDir = path.join(OUT, 'mobile-enter-profile')
rmSync(profileDir, { recursive: true, force: true })
browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profileDir,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', openSync(EDGE_LOG, 'w')] }
)

let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 等调试端口
  }
  if (!target) await sleep(500)
}
if (!target) await fail('调试端口 ' + CDP_PORT + ' 未就绪：Edge 没起来（沙箱不允许创建命名管道时会走到这里，见 edgeStderr）')

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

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

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (message.result?.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
  return message.result?.result?.value
}

const waitFor = async (expression, label, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) return true
    await sleep(80)
  }
  return false
}

/** 真实按键：type=keyDown 带 text 才会走默认动作（textarea 里插入换行） */
const pressEnter = async (shift = false) => {
  const modifiers = shift ? 8 : 0
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: '\r',
    unmodifiedText: '\r',
    modifiers,
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    modifiers,
  })
}

const screenshot = async (name) => {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  if (shot.result?.data) {
    writeFileSync(path.join(OUT, name), Buffer.from(shot.result.data, 'base64'))
    return true
  }
  return false
}

const setViewport = (width, height, deviceScaleFactor, mobile) =>
  send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile })

/** 等生成结束（假回复是即时的，但状态要等一拍） */
const waitIdle = async () => {
  await waitFor('!window.__t.stopButton()', '生成结束', 8000)
  await sleep(150)
}

const result = { ok: true, page: PAGE, mockProvider: 'https://mock.invalid/v1 (openai, 页面内假 fetch)' }

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')

// ================= 阶段 1：手机视口 =================
await setViewport(390, 844, 2, true)
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
await send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT })
await send('Page.navigate', { url: PAGE })

const firstReady = await waitFor(
  'document.body.textContent.includes("开启新对话") && !!window.__t.composer()',
  '手机端首屏就绪',
  20000
)
if (!firstReady) await fail('应用首屏没有就绪')
await sleep(300)

const mobileEnv = await evaluate(
  '({ isMobile: window.__t.isMobile(), plus: !!window.__t.plusButton(), send: !!window.__t.sendButton(), viewport: window.innerWidth + "x" + window.innerHeight, dpr: window.devicePixelRatio })'
)
record(
  '手机视口生效（390x844 / dpr2，matchMedia 判定为移动端）',
  mobileEnv?.isMobile === true && mobileEnv?.plus === true,
  JSON.stringify(mobileEnv)
)

// --- 1. 手机端 Enter：不发送、真换行 ---
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_MOBILE) + ')')
await evaluate('window.__t.clearKeys()')
const beforeMobileEnter = await evaluate(
  '({ value: window.__t.value(), sent: window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE) + '), total: window.__t.messages().length, calls: window.__t.mockCalls() })'
)
await pressEnter(false)
await sleep(250)
const afterMobileEnter = await evaluate(
  '({ value: window.__t.value(), sent: window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE) + '), total: window.__t.messages().length, calls: window.__t.mockCalls(), keys: window.__t.keys() })'
)
result.mobileEnter = { before: beforeMobileEnter, after: afterMobileEnter }
const mobileKey = afterMobileEnter?.keys?.[0]
record(
  '手机端回车没有发送（消息条数不变、没有发起请求）',
  afterMobileEnter?.sent === 0 && afterMobileEnter?.total === beforeMobileEnter?.total && afterMobileEnter?.calls === beforeMobileEnter?.calls,
  '发送条数 ' + beforeMobileEnter?.sent + '→' + afterMobileEnter?.sent + '，消息总数 ' + beforeMobileEnter?.total + '→' + afterMobileEnter?.total + '，请求数 ' + beforeMobileEnter?.calls + '→' + afterMobileEnter?.calls
)
record(
  '手机端回车没有被 preventDefault（换行交给浏览器默认动作）',
  mobileKey?.defaultPrevented === false,
  'keydown.defaultPrevented=' + mobileKey?.defaultPrevented + '（isComposing=' + mobileKey?.isComposing + '，keyCode=' + mobileKey?.keyCode + '）'
)
record(
  '手机端回车真的插入了换行',
  typeof afterMobileEnter?.value === 'string' && afterMobileEnter.value.includes('\n') && afterMobileEnter.value.startsWith(MARKER_MOBILE),
  JSON.stringify(afterMobileEnter?.value)
)

// --- 2. 手机端 Shift+Enter：同样只换行 ---
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_MOBILE_SHIFT) + ')')
await evaluate('window.__t.clearKeys()')
await pressEnter(true)
await sleep(250)
const afterMobileShift = await evaluate(
  '({ value: window.__t.value(), sent: window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE_SHIFT) + '), calls: window.__t.mockCalls(), keys: window.__t.keys() })'
)
result.mobileShiftEnter = afterMobileShift
record(
  '手机端 Shift+回车也只换行、不发送',
  afterMobileShift?.sent === 0 && typeof afterMobileShift?.value === 'string' && afterMobileShift.value.includes('\n') && afterMobileShift?.keys?.[0]?.defaultPrevented === false,
  'value=' + JSON.stringify(afterMobileShift?.value) + '，发送条数=' + afterMobileShift?.sent + '，defaultPrevented=' + afterMobileShift?.keys?.[0]?.defaultPrevented
)

await screenshot('mobile-enter-01-newline.png')

// --- 3. 手机端发送按钮：唯一出口 ---
// 先显式写回待发标记：不要依赖上一步（Shift+回车）残留在输入框里的文本，
// 否则「点按钮发出去的是乙、却在数甲」会永远为 0（这就是本脚本第一版的自相矛盾处）。
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_MOBILE) + ')')
const beforeSendClick = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE) + '), total: window.__t.messages().length, calls: window.__t.mockCalls(), pending: window.__t.value(), hasButton: !!window.__t.sendButton() })'
)
await evaluate('window.__t.sendButton().click()')
const sentByButton = await waitFor(
  'window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE) + ') === 1',
  '手机端发送按钮发出消息',
  10000
)
await sleep(400)
const afterSendClick = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_MOBILE) + '), total: window.__t.messages().length, calls: window.__t.mockCalls(), streaming: !!window.__t.stopButton(), value: window.__t.value() })'
)
result.mobileSendButton = { before: beforeSendClick, after: afterSendClick }
record(
  '手机端发送按钮能发出消息（条数 +1）',
  beforeSendClick?.pending === MARKER_MOBILE &&
    sentByButton === true &&
    afterSendClick?.sent === beforeSendClick.sent + 1,
  '待发文本=' + JSON.stringify(beforeSendClick?.pending) + '，发送条数 ' + beforeSendClick?.sent + '→' + afterSendClick?.sent + '，消息总数 ' + beforeSendClick?.total + '→' + afterSendClick?.total + '，输入框=' + JSON.stringify(afterSendClick?.value)
)
record(
  '手机端发送按钮确实发起了 1 次请求（回车那次没有）',
  beforeSendClick?.pending === MARKER_MOBILE && afterSendClick?.calls === beforeSendClick.calls + 1,
  '请求数 ' + beforeSendClick?.calls + '→' + afterSendClick?.calls + '（' + JSON.stringify(await evaluate('window.__mock.calls')) + '）'
)
await screenshot('mobile-enter-02-sent.png')
await waitIdle()

// ================= 阶段 2：桌面视口 =================
await send('Emulation.setTouchEmulationEnabled', { enabled: false })
await setViewport(1440, 900, 1, false)
await send('Page.navigate', { url: PAGE })
const desktopReady = await waitFor(
  'document.body.textContent.includes("开启新对话") && !!window.__t.composer()',
  '桌面端首屏就绪',
  20000
)
if (!desktopReady) await fail('桌面端首屏没有就绪')
await sleep(400)

const desktopEnv = await evaluate(
  '({ isMobile: window.__t.isMobile(), plus: !!window.__t.plusButton(), paperclip: !!document.querySelector(\'button[aria-label="上传文件"]\'), viewport: window.innerWidth + "x" + window.innerHeight })'
)
record(
  '桌面视口生效（1440x900，matchMedia 判定为非移动端）',
  desktopEnv?.isMobile === false,
  JSON.stringify(desktopEnv)
)

// --- 4. 桌面端 Enter：发送 ---
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_DESKTOP) + ')')
await evaluate('window.__t.clearKeys()')
const beforeDesktopEnter = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_DESKTOP) + '), calls: window.__t.mockCalls() })'
)
await pressEnter(false)
const desktopSent = await waitFor(
  'window.__t.sentCount(' + JSON.stringify(MARKER_DESKTOP) + ') === 1',
  '桌面端回车发出消息',
  10000
)
await sleep(300)
const afterDesktopEnter = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_DESKTOP) + '), calls: window.__t.mockCalls(), value: window.__t.value(), keys: window.__t.keys() })'
)
result.desktopEnter = { before: beforeDesktopEnter, after: afterDesktopEnter }
record(
  '桌面端回车仍然发送（行为未变：条数 +1）',
  desktopSent === true && afterDesktopEnter?.sent === beforeDesktopEnter.sent + 1,
  '发送条数 ' + beforeDesktopEnter?.sent + '→' + afterDesktopEnter?.sent + '，defaultPrevented=' + afterDesktopEnter?.keys?.[0]?.defaultPrevented
)
record(
  '桌面端回车被 preventDefault（不会同时插入换行）',
  afterDesktopEnter?.keys?.[0]?.defaultPrevented === true && afterDesktopEnter?.value === '',
  'defaultPrevented=' + afterDesktopEnter?.keys?.[0]?.defaultPrevented + '，输入框=' + JSON.stringify(afterDesktopEnter?.value)
)
await waitIdle()

// --- 5. 桌面端 Shift+Enter：只换行 ---
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_DESKTOP_SHIFT) + ')')
await evaluate('window.__t.clearKeys()')
await pressEnter(true)
await sleep(250)
const afterDesktopShift = await evaluate(
  '({ value: window.__t.value(), sent: window.__t.sentCount(' + JSON.stringify(MARKER_DESKTOP_SHIFT) + '), keys: window.__t.keys() })'
)
result.desktopShiftEnter = afterDesktopShift
record(
  '桌面端 Shift+回车只换行、不发送',
  afterDesktopShift?.sent === 0 && typeof afterDesktopShift?.value === 'string' && afterDesktopShift.value.includes('\n') && afterDesktopShift?.keys?.[0]?.defaultPrevented === false,
  'value=' + JSON.stringify(afterDesktopShift?.value) + '，发送条数=' + afterDesktopShift?.sent + '，defaultPrevented=' + afterDesktopShift?.keys?.[0]?.defaultPrevented
)
await screenshot('mobile-enter-03-desktop.png')

// ================= 阶段 3：输入法组字 =================
// 3a. 合成事件：isComposing=true
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_IME) + ')')
await evaluate('window.__t.clearKeys()')
const beforeIme = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls() })'
)
const imeComposing = await evaluate('window.__t.imeEnter("composing")')
await sleep(250)
const afterImeComposing = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls() })'
)
record(
  '组字中（isComposing=true）的回车不发送',
  imeComposing?.ok === true && imeComposing?.isComposing === true && afterImeComposing?.sent === beforeIme?.sent && afterImeComposing?.calls === beforeIme?.calls,
  '事件 isComposing=' + imeComposing?.isComposing + '，defaultPrevented=' + imeComposing?.defaultPrevented + '，发送条数 ' + beforeIme?.sent + '→' + afterImeComposing?.sent + '，请求数 ' + beforeIme?.calls + '→' + afterImeComposing?.calls
)
record(
  '组字中的回车没有被 preventDefault（选词不被吞掉）',
  imeComposing?.defaultPrevented === false,
  'defaultPrevented=' + imeComposing?.defaultPrevented
)

// 3b. 合成事件：只有 keyCode 229（Safari 兜底）
const beforeIme229 = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls() })'
)
const ime229 = await evaluate('window.__t.imeEnter("keycode229")')
await sleep(250)
const afterIme229 = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls() })'
)
record(
  '只有 keyCode 229 的组字回车（Safari 兜底）也不发送',
  ime229?.ok === true && ime229?.keyCode === 229 && afterIme229?.sent === beforeIme229?.sent && afterIme229?.calls === beforeIme229?.calls,
  '事件 keyCode=' + ime229?.keyCode + '，isComposing=' + ime229?.isComposing + '，发送条数 ' + beforeIme229?.sent + '→' + afterIme229?.sent
)

// 3c. 真实 IME：Input.imeSetComposition 之后按回车（只作信息记录，不发送是硬要求）
// 同样先把输入框显式写成已知标记，断言只针对这一个标记（不依赖 3a/3b 的残留）
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_IME) + ')')
const beforeRealIme = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls(), value: window.__t.value() })'
)
await evaluate('window.__t.composer().focus(); window.__t.clearKeys()')
await send('Input.imeSetComposition', { text: 'ceshi', selectionStart: 5, selectionEnd: 5 })
await pressEnter(false)
await sleep(300)
const afterRealIme = await evaluate(
  '({ sent: window.__t.sentCount(' + JSON.stringify(MARKER_IME) + '), calls: window.__t.mockCalls(), keys: window.__t.keys() })'
)
const realImeKey = afterRealIme?.keys?.[0]
result.ime = { composing: imeComposing, keyCode229: ime229, realIme: { before: beforeRealIme, after: afterRealIme } }
record(
  '真实 IME 组字中按回车也不发送',
  afterRealIme?.sent === beforeRealIme?.sent && afterRealIme?.calls === beforeRealIme?.calls,
  '真实 IME 事件的 isComposing=' + realImeKey?.isComposing + '，keyCode=' + realImeKey?.keyCode + '，发送条数 ' + beforeRealIme?.sent + '→' + afterRealIme?.sent
)
await evaluate('window.__t.composer().focus()')
await send('Input.insertText', { text: '' })
await evaluate(
  '(() => { const c = window.__t.composer(); c.blur(); c.focus(); return true })()'
)
await sleep(200)

// 3d. 组字结束后，桌面端回车仍能发送（回归）
await evaluate('window.__t.setText(' + JSON.stringify(MARKER_AFTER_IME) + ')')
await evaluate('window.__t.clearKeys()')
await pressEnter(false)
const afterImeSent = await waitFor(
  'window.__t.sentCount(' + JSON.stringify(MARKER_AFTER_IME) + ') === 1',
  '组字结束后仍能发送',
  10000
)
record(
  '组字结束后桌面端回车仍能发送（没有被 IME 逻辑卡死）',
  afterImeSent === true,
  '发送条数=' + (await evaluate('window.__t.sentCount(' + JSON.stringify(MARKER_AFTER_IME) + ')'))
)
await waitIdle()
await screenshot('mobile-enter-04-ime.png')

// ================= 控制台 =================
result.errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') ||
      event.method === 'Network.loadingFailed'
  )
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? 'log: ' + event.params.entry.text
      : event.method === 'Network.loadingFailed'
        ? 'loadingFailed: ' + event.params.errorText
        : 'exception: ' + event.params.exceptionDetails.text
  )
  .slice(0, 15)
result.failedRequests = events
  .filter((event) => event.method === 'Network.loadingFailed')
  .map((event) => event.params.errorText)
result.mockCalls = await evaluate('window.__mock.calls')
record('控制台没有报错、没有失败请求', result.errors.length === 0, result.errors.join(' | ') || '0 条')

// ================= 汇总 =================
const failed = checks.filter((check) => check.pass !== true && check.pass !== 'skip')
result.checks = checks
result.passed = checks.filter((check) => check.pass === true).length
result.failed = failed.length
result.ok = failed.length === 0
result.viewport = {
  mobile: '390x844 dpr2 + touch',
  desktop: '1440x900 dpr1',
}
result.selectors = {
  composer: 'textarea[rows="2"]',
  sendButton: 'button[aria-label="发送"]',
  messages: '[data-message-id]',
}
console.log(JSON.stringify(result, null, 2))
writeFileSync(path.join(OUT, 'mobile-enter-report.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')
console.log('\nRESULT ' + (result.ok ? 'ok' : 'fail') + '  PASS ' + result.passed + ' / FAIL ' + failed.length + ' / SKIP 0')
if (failed.length > 0) {
  console.log('失败项：')
  for (const check of failed) {
    console.log('  - ' + check.name + '：' + check.detail)
  }
}
ws.close()
cleanup()
process.exit(result.ok ? 0 : 1)
