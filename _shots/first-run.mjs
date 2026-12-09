/**
 * 拍「全新浏览器第一次打开」的真实样子（不预置任何 Key）。
 * 用途：证明没填 Key 时应用长什么样、能不能直接聊天。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版\\_shots'
const PORT = 9224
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
    `--user-data-dir=${path.join(OUT, 'fresh-profile')}`,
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
let nextId = 0
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result
    ?.result?.value

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
await send('Emulation.setSafeAreaInsetsOverride', {
  insets: { top: 47, bottom: 34, left: 0, right: 0 },
})
await send('Page.navigate', { url: URL })
await sleep(5000)

const probe = await evaluate(`(() => {
  const chip = document.querySelector('[aria-haspopup="dialog"]')
  const dialog = document.querySelector('[role="dialog"]')
  const dot = chip ? chip.querySelector('span') : null
  return {
    localStorage: {
      providers: localStorage.getItem('chat-demo:providers'),
      activeProvider: localStorage.getItem('chat-demo:active-provider'),
      legacyKey: localStorage.getItem('chat-demo:api-key'),
    },
    chipText: chip ? chip.innerText : null,
    chipDotOk: dot ? dot.dataset.ok : null,
    chipDotColor: dot ? getComputedStyle(dot).backgroundColor : null,
    settingsDialogOpen: !!dialog,
    dialogText: dialog ? dialog.innerText.replace(/\\n+/g, ' | ').slice(0, 220) : null,
    pageText: document.body.innerText.replace(/\\n+/g, ' | ').slice(0, 220),
  }
})()`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'fresh-first-run.png'), Buffer.from(shot.result.data, 'base64'))
}

console.log(JSON.stringify({ ok: true, probe, screenshot: 'fresh-first-run.png' }, null, 2))
ws.close()
browser.kill()
