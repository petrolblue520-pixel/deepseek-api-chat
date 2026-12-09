/**
 * 单文件网页版端到端校验（一次性校验脚本，不属于交付物）。
 *
 * 直接用 file:// 打开 `DeepSeek-API-网页版.html`，配一个本地 mock 的 OpenAI 兼容网关，然后：
 * 1. 首屏能否渲染（内联主脚本 + 内联样式 + 内联字体）；
 * 2. 能否发消息、收到流式回复（含思考）；
 * 3. 回复里的公式 / 代码块 / Mermaid 能否渲染 —— 这三样都靠**内联的异步 chunk**，
 *    是「单文件版是否真的完整」的关键证据；
 * 4. 刷新后会话是否还在（file:// 源下的 IndexedDB）；
 * 5. 控制台报错与失败请求（单文件版不该有任何静态资源请求）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9242
const MOCK_PORT = 9912
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

mkdirSync(OUT, { recursive: true })

const ANSWER = [
  '# 单文件自检',
  '',
  '行内公式 $E=mc^2$，块级公式：',
  '',
  '$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$',
  '',
  '```js',
  'const answer = 42',
  '```',
  '',
  '| 项目 | 值 |',
  '| --- | --- |',
  '| 公式 | ok |',
  '',
  '```mermaid',
  'graph TD',
  '  A[开始] --> B[结束]',
  '```',
  '',
  '结束标记 SINGLE_OK',
  '',
].join('\n')

// ---------- mock 网关 ----------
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
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'mock-model' }] }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({
        id: 'c1',
        model: 'deepseek-flash',
        choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '先看一下用户要什么。' } }],
      })
      // 正文按 40 字一段分片，模拟真实流式
      for (let i = 0; i < ANSWER.length; i += 40) {
        send({ id: 'c1', choices: [{ index: 0, delta: { content: ANSWER.slice(i, i + 40) } }] })
      }
      send({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      send({
        id: 'c1',
        choices: [],
        usage: {
          prompt_tokens: 40,
          completion_tokens: 120,
          completion_tokens_details: { reasoning_tokens: 12 },
        },
      })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

// ---------- 浏览器 ----------
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(OUT, 'single-e2e-profile')}`,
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
    // 等调试端口
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  fail('调试端口未就绪（沙箱可能不允许 Edge 起进程）')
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

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([{
    id: 'mock', name: '本地 mock', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:${MOCK_PORT}/v1', apiKey: 'sk-mock',
    models: ['deepseek-flash'], model: 'deepseek-flash',
    search: false, vision: true, thinking: false, params: {}
  }]))
  localStorage.setItem('chat-demo:active-provider', 'mock')
  localStorage.setItem('chat-demo:providers-schema', '3')
  localStorage.setItem('chat-demo:locale', 'zh-CN')
} catch (error) {}
`,
})

const result = { ok: true, page: PAGE, errors: [] }
await send('Page.navigate', { url: PAGE })
await sleep(5000)

result.firstScreen = await evaluate(`(() => ({
  title: document.title,
  protocol: location.protocol,
  rootChildren: document.getElementById('root')?.children.length ?? -1,
  text: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 120),
  dialogOpen: !!document.querySelector('[role="dialog"]'),
  textarea: !!document.querySelector('textarea'),
  styleTags: document.querySelectorAll('style').length,
  scriptTags: document.scripts.length,
  katexFonts: [...document.fonts].filter((f) => f.family.startsWith('KaTeX')).length,
  katexLoaded: [...document.fonts].filter((f) => f.family.startsWith('KaTeX') && f.status === 'loaded').length,
}))()`)
result.firstShot = await shot('single-01-first-screen.png')

// 发一条消息，触发思考 + 公式 + 代码块 + 表格 + Mermaid
await evaluate(`(() => {
  const textarea = document.querySelector('textarea')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, '请给我一份渲染自检')
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(400)
await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

let streamed = false
for (let attempt = 0; attempt < 60 && !streamed; attempt += 1) {
  await sleep(1000)
  streamed = (await evaluate(`document.body.innerText.includes('SINGLE_OK')`)) === true
}
await sleep(8000) // 留给 Mermaid 绘制

result.reply = await evaluate(`(() => {
  const text = document.body.innerText
  const diagram = document.querySelector('.md-mermaid-diagram')
  return {
    streamed: text.includes('SINGLE_OK'),
    thinkingShown: text.includes('已思考') || text.includes('先看一下用户要什么'),
    katex: document.querySelectorAll('.katex').length,
    katexFontLoaded: [...document.fonts].some((f) => f.family === 'KaTeX_Main' && f.status === 'loaded'),
    codeTokens: document.querySelectorAll('pre code span.token, pre span.token').length,
    table: !!document.querySelector('table'),
    mermaidSvg: !!diagram && !!diagram.querySelector('svg'),
    mermaidStatus: document.querySelector('.md-mermaid-status')?.textContent ?? null,
    costShown: /￥|<￥/.test(text),
    textTail: text.replace(/\\n+/g, ' | ').slice(-160),
  }
})()`)
result.replyShot = await shot('single-02-reply.png')

// 刷新：会话应当从 file:// 源下的 IndexedDB 恢复
await send('Page.navigate', { url: PAGE })
await sleep(5000)
result.afterReload = await evaluate(`(async () => {
  const text = document.body.innerText
  const db = await new Promise((resolve) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    setTimeout(() => resolve(null), 5000)
  })
  const sessions = db
    ? await new Promise((resolve) => {
        const tx = db.transaction('sessions', 'readonly')
        const all = tx.objectStore('sessions').getAll()
        all.onsuccess = () => resolve(all.result)
        all.onerror = () => resolve([])
      })
    : []
  const raw = JSON.stringify(sessions)
  return {
    idbSessions: sessions.length,
    idbHasReply: raw.includes('SINGLE_OK'),
    idbHasTitle: raw.includes('渲染自检') || raw.includes('请给我一份渲染自检'),
    uiHasReply: text.includes('SINGLE_OK'),
    provider: localStorage.getItem('chat-demo:active-provider'),
  }
})()`)
result.afterReloadShot = await shot('single-03-after-reload.png')

const failedRequests = events
  .filter((event) => event.method === 'Network.loadingFailed')
  .map((event) => `${event.params.type}: ${event.params.errorText}${event.params.corsErrorStatus?.corsError ? ' / ' + event.params.corsErrorStatus.corsError : ''}`)
result.failedRequests = failedRequests

result.errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      (event.method === 'Runtime.consoleAPICalled' && !['log', 'info', 'debug'].includes(event.params.type)) ||
      event.method === 'Log.entryAdded'
  )
  .map((event) => {
    if (event.method === 'Log.entryAdded') {
      return `${event.params.entry.level}: ${event.params.entry.text}`
    }
    if (event.method === 'Runtime.exceptionThrown') {
      return `exception: ${event.params.exceptionDetails.text}`
    }
    return `console.${event.params.type}: ${event.params.args.map((a) => a.value ?? a.description).join(' ')}`
  })
  .filter((line) => !line.startsWith('verbose:'))
  .slice(0, 20)

result.mockRequests = log
console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
mock.close()
