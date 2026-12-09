/**
 * 第二轮排查：会话页 + 「最大化 → 还原」的实时缩放（一次性脚本，不属于交付物）。
 *
 * 上一轮探针在「新建对话」页、一开始就窄的情况下点输入框是好的，
 * 这一轮专门探两种更接近用户描述的场景：
 * A. 已经在会话页里（输入框在会话布局的容器里）；
 * B. 先在宽窗（桌面布局）加载，再把窗口缩窄（移动布局）后点输入框 / 按回车。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9247
const MOCK_PORT = 9915
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

const requests = []
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    requests.push(req.url)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.end(
      [
        `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: '收到' } }] })}`,
        `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`,
        `data: ${JSON.stringify({ id: 'c1', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } })}`,
        'data: [DONE]',
        '',
      ].join('\n\n')
    )
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const profileDir = path.join(OUT, 'input-focus-profile2')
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

const metrics = (width, height) =>
  send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })

const clickTextarea = async (label) => {
  const info = await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    if (!textarea) return { error: 'no textarea' }
    const rect = textarea.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    const hit = document.elementFromPoint(x, y)
    const chain = []
    for (let node = hit; node && node !== document.body; node = node.parentElement) {
      chain.push(node.tagName + '.' + String(node.className || '').slice(0, 40) + '[pe=' + getComputedStyle(node).pointerEvents + ']')
    }
    return {
      isMobile: matchMedia('not all and (min-width: 768px)').matches,
      viewport: [window.innerWidth, window.innerHeight],
      rect: { x, y, top: Math.round(rect.top), bottom: Math.round(rect.bottom), h: Math.round(rect.height) },
      hitTag: hit ? hit.tagName : null,
      hitIsTextarea: hit === textarea,
      hitChain: chain.slice(0, 3),
    }
  })()`)
  if (info.__error || info.error) return { label, info }
  const { x, y } = info.rect
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(500)
  const after = await evaluate(`(() => {
    const active = document.activeElement
    const textarea = document.querySelector('textarea')
    return { activeTag: active ? active.tagName : null, activeIsTextarea: active === textarea }
  })()`)
  return { label, isMobile: info.isMobile, viewport: info.viewport, rect: info.rect, hitIsTextarea: info.hitIsTextarea, hitTag: info.hitTag, hitChain: info.hitChain, afterClickFocused: after.activeIsTextarea }
}

const enterTest = async (label) => {
  const before = requests.length
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  await sleep(2200)
  const value = await evaluate(`document.querySelector('textarea')?.value ?? null`)
  return { label, isMobile: await evaluate(`matchMedia('not all and (min-width: 768px)').matches`), sent: requests.length > before, valueAfterEnter: value }
}

const report = { session: [], resize: [] }

// ---------- A. 会话页（先发一条，进入会话布局再点） ----------
for (const [width, height] of [
  [1280, 800],
  [1000, 800],
  [1000, 520],
  [760, 700],
  [700, 560],
]) {
  await metrics(width, height)
  await send('Page.navigate', { url: PAGE })
  await sleep(4200)
  // 先发一条消息，进入会话页
  await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(textarea, '第一条')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(400)
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)
  await sleep(3000)
  // 现在应该已经在会话布局里了：点输入框
  report.session.push(await clickTextarea(`${width}x${height}`))
  report.session.push(await enterTest(`${width}x${height} enter`))
}

// ---------- B. 宽窗加载 → 实时缩窄（模拟「最大化 → 还原」） ----------
await metrics(1280, 800)
await send('Page.navigate', { url: PAGE })
await sleep(4200)
const beforeResize = await clickTextarea('1280x800 before resize')
report.resize.push(beforeResize)

await metrics(700, 620)
await sleep(1200)
report.resize.push(await clickTextarea('after resize to 700x620'))
report.resize.push(await enterTest('after resize enter'))

await metrics(1000, 700)
await sleep(1200)
report.resize.push(await clickTextarea('after resize back to 1000x700'))
report.resize.push(await enterTest('after resize back enter'))

const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'input-resize.png'), Buffer.from(shot.result.data, 'base64'))
}

console.log(JSON.stringify(report, null, 2))
ws.close()
browser.kill()
mock.close()
