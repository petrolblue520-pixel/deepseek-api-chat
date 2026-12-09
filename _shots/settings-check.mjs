/**
 * 一次性校验：设置 → 服务商与模型 里的「补位服务商」下拉能正常渲染、能选。
 * 不属于交付物。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版\\_shots'
const PORT = 9225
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
    `--user-data-dir=${path.join(OUT, 'settings-profile')}`,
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

// 两个服务商：官方已配好；学校没填 Key 且补位到官方 → 首次打开自动弹设置到「服务商与模型」
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com', apiKey: '', models: ['deepseek-flash'],
      model: 'deepseek-flash', search: true, vision: true, speech: true, thinking: false,
      params: {}, builtin: true },
    { id: 'school', name: '学校集群', protocol: 'openai',
      baseUrl: 'https://school.example/v1', apiKey: '', models: ['deepseek-flash'],
      model: 'deepseek-flash', search: false, vision: false, speech: false, thinking: false,
      params: {}, delegateId: 'deepseek-official', builtin: true }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'school')
  localStorage.setItem('chat-demo:providers-schema', '2')
} catch (error) {}
`,
})
await send('Page.navigate', { url: URL })
await sleep(4500)

const probe = await evaluate(`(() => {
  const dialog = document.querySelector('[role="dialog"]')
  const text = dialog ? dialog.innerText : ''
  const delegateTrigger = [...document.querySelectorAll('button[aria-haspopup="listbox"]')]
    .find((button) => button.getAttribute('aria-label') === '补位服务商')
  const warning = [...document.querySelectorAll('div')]
    .map((node) => node.innerText)
    .find((value) => value && value.startsWith('补位服务商还没填好'))
  return {
    dialogOpen: !!dialog,
    hasDelegateLabel: text.includes('补位服务商'),
    hasDelegateHint: text.includes('自动交给它回答'),
    delegateValue: delegateTrigger ? delegateTrigger.innerText.replace(/\\n+/g, ' ').trim() : null,
    delegateTriggerFound: !!delegateTrigger,
    warningShown: !!warning,
  }
})()`)

// 点开补位下拉，确认能列出官方与「不补位」
await evaluate(`(() => {
  const button = [...document.querySelectorAll('button[aria-haspopup="listbox"]')]
    .find((item) => item.getAttribute('aria-label') === '补位服务商')
  if (button) button.click()
})()`)
await sleep(500)
const menu = await evaluate(`(() => {
  const list = document.querySelector('[role="listbox"]')
  return list ? [...list.querySelectorAll('[role="option"]')].map((item) => item.innerText.trim()) : null
})()`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'settings-delegate.png'), Buffer.from(shot.result.data, 'base64'))
}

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

console.log(JSON.stringify({ ok: true, ...probe, menu, errors }, null, 2))
ws.close()
browser.kill()
