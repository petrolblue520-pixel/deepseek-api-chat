/**
 * 费用口径的浏览器级校验（一次性校验脚本，不属于交付物）。
 *
 * 验证「只有官方 API 计价、学校 API 不计价也不计入」这条规则在界面上的表现：
 * 1. 学校（本地 mock，非官方地址）回答一轮 → 整页没有任何 ￥，侧栏不出现费用行，
 *    设置里的费用统计显示「还没有官方 API 的调用记录」；
 * 2. 切到指向 https://api.deepseek.com 的服务商再问一轮（用 CDP 的 Fetch 域把官方域名的
 *    请求直接伪造掉，不需要真 Key）→ 这一轮显示 ￥，侧栏出现「官方累计费用」，
 *    费用统计里轮次 / token / 金额都对得上，且**不包含**学校那一轮的量。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9244
const MOCK_PORT = 9913
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

const SCHOOL_USAGE = { prompt_tokens: 40, completion_tokens: 20 }
const OFFICIAL_USAGE = { prompt_tokens: 100000, completion_tokens: 50000 }

const sse = (text, usage) =>
  [
    `data: ${JSON.stringify({ id: 'c1', model: 'deepseek-flash', choices: [{ index: 0, delta: { role: 'assistant', content: text } }] })}`,
    `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`,
    `data: ${JSON.stringify({ id: 'c1', choices: [], usage })}`,
    'data: [DONE]',
    '',
  ].join('\n\n')

// ---------- 学校（本地 mock，非官方地址） ----------
const log = []
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
  res.setHeader('Access-Control-Max-Age', '600')
}
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push(`${req.method} ${req.url}`)
    if (req.url === '/school/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.end(sse('学校回答：SCHOOL_ROUND', SCHOOL_USAGE))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

// ---------- 浏览器 ----------
// profile 每次跑都清掉：否则上一轮留在 localStorage 里的 active-provider 会让第一段跑错服务商
const profileDir = path.join(OUT, 'cost-scope-profile')
rmSync(profileDir, { recursive: true, force: true })
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ],
  { stdio: 'ignore' }
)
const fail = (error) => {
  console.log(JSON.stringify({ ok: false, error }, null, 2))
  browser.kill()
  mock.close()
  process.exit(1)
}
let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 等端口
  }
  if (!target) await sleep(500)
}
if (!target) fail('调试端口未就绪')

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

/** 官方域名（含预检）直接用伪响应打发，不需要真 Key */
const fulfillOfficial = async (params) => {
  const headers = [
    { name: 'Access-Control-Allow-Origin', value: '*' },
    { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
    {
      name: 'Access-Control-Allow-Headers',
      value: 'Content-Type, Authorization, x-api-key, Accept, anthropic-beta',
    },
    { name: 'Access-Control-Max-Age', value: '600' },
  ]
  if (params.request.method === 'OPTIONS') {
    await send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 204,
      responseHeaders: headers,
    })
    return
  }
  events.push({ method: 'Intercepted', url: params.request.url, postData: params.request.postData })
  const body = Buffer.from(
    sse('官方回答：OFFICIAL_ROUND', OFFICIAL_USAGE),
    'utf8'
  ).toString('base64')
  await send('Fetch.fulfillRequest', {
    requestId: params.requestId,
    responseCode: 200,
    responseHeaders: [
      ...headers,
      { name: 'Content-Type', value: 'text/event-stream' },
      { name: 'Cache-Control', value: 'no-cache' },
    ],
    body,
  })
}

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method === 'Fetch.requestPaused') {
    void fulfillOfficial(message.params)
  } else if (message.method) {
    events.push(message)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (message.result?.exceptionDetails) return { __error: message.result.exceptionDetails.text }
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/*' }] })
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'school', name: '学校集群', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/school/v1', apiKey: 'sk-school',
      models: ['deepseek-flash'], model: 'deepseek-flash',
      search: false, vision: true, thinking: false, params: {}, builtin: true },
    { id: 'my-official', name: '我的官方', protocol: 'openai',
      baseUrl: 'https://api.deepseek.com', apiKey: 'sk-official',
      models: ['deepseek-flash'], model: 'deepseek-flash',
      search: false, vision: true, thinking: false, params: {} }
  ]))
  localStorage.setItem('chat-demo:active-provider', localStorage.getItem('chat-demo:active-provider') || 'school')
  localStorage.setItem('chat-demo:providers-schema', '3')
  localStorage.setItem('chat-demo:locale', 'zh-CN')
} catch (error) {}
`,
})

const ask = async (text, marker) => {
  await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(textarea, ${JSON.stringify(text)})
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(400)
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)
  let seen = false
  for (let attempt = 0; attempt < 40 && !seen; attempt += 1) {
    await sleep(500)
    seen = (await evaluate(`document.body.innerText.includes(${JSON.stringify(marker)})`)) === true
  }
  await sleep(1200)
  return seen
}

/** 打开「设置 → 费用统计」，返回面板文字 */
const openCostPanel = async () => {
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '设置')?.click()`
  )
  await sleep(900)
  const clicked = await evaluate(
    `(() => { const tab = [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes('费用统计')); if (!tab) return false; tab.click(); return true })()`
  )
  await sleep(800)
  const text = await evaluate(
    `(() => { const panel = document.querySelector('[role="tabpanel"]'); return panel ? panel.innerText.replace(/\\n+/g, ' | ') : null })()`
  )
  await evaluate(`document.querySelector('button[aria-label="关闭"]')?.click()`)
  await sleep(500)
  return { clicked, text }
}

const result = { ok: true }
const probe = `(() => {
  const drawer = document.querySelector('[class*="drawer-"]')
  const costRow = drawer ? drawer.querySelector('[class*="costRow-"]') : null
  const body = document.body.innerText
  return {
    hasYen: /￥/.test(body),
    yenTexts: [...new Set([...document.querySelectorAll('span, button, div')]
      .map((node) => node.textContent || '')
      .filter((text) => /^<?￥[\\d.]+$/.test(text.trim())))].slice(0, 8),
    siderCostRow: costRow ? costRow.textContent : null,
  }
})()`

// ---------- 第一轮：学校（免费，不该有任何费用痕迹） ----------
await send('Page.navigate', { url: PAGE })
await sleep(5000)
result.schoolRoundSeen = await ask('学校这一轮', 'SCHOOL_ROUND')
result.afterSchool = await evaluate(probe)
result.schoolPanel = await openCostPanel()
const shot1 = await send('Page.captureScreenshot', { format: 'png' })
if (shot1.result?.data) writeFileSync(path.join(OUT, 'cost-01-school.png'), Buffer.from(shot1.result.data, 'base64'))

// ---------- 第二轮：官方域名（应该计价） ----------
await evaluate(`localStorage.setItem('chat-demo:active-provider', 'my-official'); location.reload()`)
await sleep(5000)
result.officialRoundSeen = await ask('官方这一轮', 'OFFICIAL_ROUND')
result.afterOfficial = await evaluate(probe)
result.officialPanel = await openCostPanel()
result.bodyTail = await evaluate(`document.body.innerText.replace(/\\n+/g, ' | ').slice(-200)`)
const shot2 = await send('Page.captureScreenshot', { format: 'png' })
if (shot2.result?.data) writeFileSync(path.join(OUT, 'cost-02-official.png'), Buffer.from(shot2.result.data, 'base64'))

result.intercepted = events.filter((item) => item.method === 'Intercepted').map((item) => item.url)
result.mock = log
result.errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      event.method === 'Log.entryAdded' ||
      event.method === 'Network.loadingFailed'
  )
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? `${event.params.entry.level}: ${event.params.entry.text}`
      : event.method === 'Network.loadingFailed'
        ? `loadingFailed: ${event.params.errorText}`
        : `exception: ${event.params.exceptionDetails.text}`
  )
  .filter((line) => !line.startsWith('verbose:'))
  .slice(0, 15)

console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
mock.close()
