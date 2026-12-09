/**
 * 一次性校验：补位可用 / 不可用时，输入框搜索开关、语音按钮与模型窗口提示是否跟着变。
 * 不属于交付物。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版\\_shots'
const PORT = 9226
const URL = 'http://localhost:8099/'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

mkdirSync(OUT, { recursive: true })
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(OUT, 'chatinput-profile')}`,
    'about:blank',
  ],
  { stdio: 'ignore' }
)

let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 端口还没起来
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  console.log(JSON.stringify({ ok: false, error: '调试端口未就绪' }))
  browser.kill()
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const pages = []
let nextId = 0
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method) {
    pages.push(message)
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
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

const seed = (officialKey) => `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com', apiKey: '${officialKey}', models: ['deepseek-flash'],
      model: 'deepseek-flash', search: true, vision: true, speech: true, thinking: false,
      params: {}, builtin: true },
    { id: 'school', name: '学校集群', protocol: 'openai',
      baseUrl: 'https://school.example/v1', apiKey: 'sk-school', models: ['deepseek-flash'],
      model: 'deepseek-flash', search: false, vision: false, speech: false, thinking: false,
      params: {}, delegateId: 'deepseek-official', builtin: true }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'school')
  localStorage.setItem('chat-demo:providers-schema', '2')
} catch (error) {}
`

const probe = `(() => {
  const search = document.querySelector('button[aria-label="智能搜索"]')
  const voice = document.querySelector(
    'button[aria-label="语音输入"], button[aria-label^="当前没有可用的语音服务"]'
  )
  return {
    searchDisabled: search ? search.disabled : null,
    voiceDisabled: voice ? voice.getAttribute('aria-disabled') : null,
    voiceLabel: voice ? voice.getAttribute('aria-label') : null,
    chipText: document.querySelector('[aria-haspopup="dialog"]')?.innerText ?? null,
  }
})()`

// 场景 A：官方有 Key，补位可用
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed('sk-official') })
await send('Page.navigate', { url: URL })
await sleep(4500)
const ready = await evaluate(probe)
await evaluate(`document.querySelector('[aria-haspopup="dialog"]').click()`)
await sleep(600)
const readyNote = await evaluate(
  `document.querySelector('[role="dialog"]')?.innerText.replace(/\\n+/g, ' | ') ?? null`
)
const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'model-picker-delegate.png'), Buffer.from(shot.result.data, 'base64'))
}

// 场景 B：官方没 Key，补位不可用
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed('') })
await send('Page.navigate', { url: URL })
await sleep(4500)
const missing = await evaluate(probe)
await evaluate(`document.querySelector('[aria-haspopup="dialog"]').click()`)
await sleep(600)
const missingNote = await evaluate(
  `document.querySelector('[role="dialog"]')?.innerText.replace(/\\n+/g, ' | ') ?? null`
)

const errors = pages
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded'
  )
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? `${event.params.entry.level}: ${event.params.entry.text}`
      : `exception: ${event.params.exceptionDetails.text}`
  )
  .filter((line) => !line.startsWith('verbose:'))

console.log(
  JSON.stringify(
    {
      ok: true,
      ready: {
        ...ready,
        // 模型窗口应提示「由 DeepSeek 官方 代答」
        delegateNote: readyNote?.includes('由 DeepSeek 官方 代答'),
        searchHint: readyNote?.includes('当前没有可用的联网搜索能力'),
      },
      missing: {
        ...missing,
        delegateNote: missingNote?.includes('由 DeepSeek 官方 代答'),
        searchHint: missingNote?.includes('当前没有可用的联网搜索能力'),
        dialogText: missingNote?.slice(0, 400),
      },
      errors,
    },
    null,
    2
  )
)
ws.close()
browser.kill()
