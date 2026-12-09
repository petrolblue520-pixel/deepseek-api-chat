/**
 * 第三轮排查：窄窗（移动布局）下，鼠标点在**左半屏**时到底被吞掉了什么（一次性脚本）。
 *
 * `useSwipeDrawer` 的鼠标路径在 pointerdown 里就 `preventDefault()`（为了跟手拖动不选中文字），
 * 而「拉开抽屉」的起手区正好是左半屏。这里逐点验证：
 * - 点左半屏的输入框 → textarea 能不能聚焦；
 * - 点左半屏的按钮（深度思考开关）→ click 到底有没有触发（aria-pressed 是否翻转）；
 * - 点右半屏同样的东西作为对照。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9248
const MOCK_PORT = 9916
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

const mock = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(404)
    res.end('x')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const profileDir = path.join(OUT, 'swallow-profile')
rmSync(profileDir, { recursive: true, force: true })
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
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
    // 等端口
  }
  if (!target) await sleep(500)
}
if (!target) {
  console.log('调试端口未就绪')
  browser.kill()
  mock.close()
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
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
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'p1', name: '本地 mock', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/v1', apiKey: 'sk-mock',
      models: ['m1'], model: 'm1', search: false, vision: false, thinking: false, params: {} }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:providers-schema', '3')
  localStorage.setItem('chat-demo:locale', 'zh-CN')
} catch (error) {}
`,
})

const click = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(400)
}

const report = {}
for (const [width, height] of [
  [700, 640],
  [1280, 800],
]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: PAGE })
  await sleep(4200)
  const entry = { isMobile: await evaluate(`matchMedia('not all and (min-width: 768px)').matches`) }

  // 1. 输入框中心（左半屏？先看坐标）与输入框内 25% / 75% 处
  entry.inputBoxes = await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    const rect = textarea.getBoundingClientRect()
    const toggle = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('深度思考'))
    const toggleRect = toggle ? toggle.getBoundingClientRect() : null
    return {
      viewport: [window.innerWidth, window.innerHeight],
      textarea: { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom), h: Math.round(rect.height) },
      toggle: toggleRect ? { left: Math.round(toggleRect.left), right: Math.round(toggleRect.right), top: Math.round(toggleRect.top), bottom: Math.round(toggleRect.bottom), pressed: toggle.getAttribute('aria-pressed') } : null,
    }
  })()`)

  const ta = entry.inputBoxes.textarea
  const x25 = Math.round(ta.left + (ta.right - ta.left) * 0.25)
  const x75 = Math.round(ta.left + (ta.right - ta.left) * 0.75)
  const yMid = Math.round((ta.top + ta.bottom) / 2)

  // 点左半屏（25%）处
  await evaluate(`document.activeElement?.blur?.()`)
  await click(x25, yMid)
  entry.clickLeftQuarter = await evaluate(
    `(() => ({ focused: document.activeElement === document.querySelector('textarea'), activeTag: document.activeElement?.tagName ?? null }))()`
  )
  // 点右半屏（75%）处
  await evaluate(`document.activeElement?.blur?.()`)
  await click(x75, yMid)
  entry.clickRightQuarter = await evaluate(
    `(() => ({ focused: document.activeElement === document.querySelector('textarea'), activeTag: document.activeElement?.tagName ?? null }))()`
  )

  // 2. 点「深度思考」开关（大概率在左半屏）→ aria-pressed 有没有翻转
  const toggle = entry.inputBoxes.toggle
  if (toggle) {
    const tx = Math.round((toggle.left + toggle.right) / 2)
    const ty = Math.round((toggle.top + toggle.bottom) / 2)
    entry.toggleX = tx
    entry.toggleInLeftHalf = tx < entry.inputBoxes.viewport[0] / 2
    const before = await evaluate(
      `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('深度思考')).getAttribute('aria-pressed')`
    )
    await click(tx, ty)
    const after = await evaluate(
      `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('深度思考')).getAttribute('aria-pressed')`
    )
    entry.togglePressed = { before, after, toggled: before !== after }
  }
  report[`${width}x${height}`] = entry
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  if (shot.result?.data) writeFileSync(path.join(OUT, `swallow-${width}.png`), Buffer.from(shot.result.data, 'base64'))
}

console.log(JSON.stringify(report, null, 2))
ws.close()
browser.kill()
mock.close()
