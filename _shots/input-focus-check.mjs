/**
 * 输入框点击 / 回车行为的分辨率探针（一次性排查脚本，不属于交付物）。
 *
 * 用**真实鼠标与键盘事件**（CDP Input 域）在多种窗口宽度下探：
 * 1. 点在输入框正中央时，命中到的是哪个元素（有没有东西盖住它）；
 * 2. 点完之后 document.activeElement 是不是那个 textarea；
 * 3. 打字能不能进去；
 * 4. 按回车是「发送」还是「换行」。
 * 目的是复现「窗口不最大化时点输入框不进入输入、回车发不出去」。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9246
const MOCK_PORT = 9914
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

const profileDir = path.join(OUT, 'input-focus-profile')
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

const report = []
for (const [width, height] of [
  [1280, 800],
  [1000, 800],
  [900, 700],
  [760, 700],
  [700, 600],
  [420, 700],
]) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await send('Page.navigate', { url: PAGE })
  await sleep(4200)

  const info = await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    if (!textarea) return { error: 'no textarea' }
    const rect = textarea.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    const hit = document.elementFromPoint(x, y)
    const chain = []
    for (let node = hit; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node)
      chain.push(node.tagName + '.' + (node.className || '') + ' [pe=' + style.pointerEvents + ', z=' + style.zIndex + ']')
    }
    return {
      isMobile: matchMedia('not all and (min-width: 768px)').matches,
      innerWidth: window.innerWidth,
      rect: { x, y, w: Math.round(rect.width), h: Math.round(rect.height), top: Math.round(rect.top), bottom: Math.round(rect.bottom) },
      hitTag: hit ? hit.tagName : null,
      hitIsTextarea: hit === textarea,
      hitChain: chain.slice(0, 4),
      value: textarea.value,
    }
  })()`)
  if (info.__error || info.error) {
    report.push({ width, height, info })
    continue
  }

  // 真实鼠标点击输入框正中
  const { x, y } = info.rect
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(500)
  const afterClick = await evaluate(`(() => {
    const active = document.activeElement
    const textarea = document.querySelector('textarea')
    return {
      activeTag: active ? active.tagName : null,
      activeIsTextarea: active === textarea,
      focusedClass: active ? String(active.className) : null,
    }
  })()`)

  // 打字
  await send('Input.insertText', { text: 'abc' })
  await sleep(300)
  const afterType = await evaluate(`document.querySelector('textarea').value`)

  // 回车：keyDown 带 text，模拟真实按键（若没被 preventDefault，textarea 会插入换行）
  const before = requests.length
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: '\r',
    unmodifiedText: '\r',
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  })
  await sleep(2500)
  const afterEnter = await evaluate(
    `(() => { const t = document.querySelector('textarea'); return { value: t ? t.value : null, bodyHasReply: document.body.innerText.includes('收到') } })()`
  )

  report.push({
    width,
    height,
    isMobile: info.isMobile,
    innerWidth: info.innerWidth,
    textareaRect: info.rect,
    hitTag: info.hitTag,
    hitIsTextarea: info.hitIsTextarea,
    hitChain: info.hitChain,
    afterClick,
    valueAfterType: afterType,
    sentOnEnter: requests.length > before,
    valueAfterEnter: afterEnter.value,
    replyShown: afterEnter.bodyHasReply,
  })
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  if (shot.result?.data) {
    writeFileSync(path.join(OUT, `input-${width}.png`), Buffer.from(shot.result.data, 'base64'))
  }
}

console.log(JSON.stringify({ report, requests: requests.length }, null, 2))
ws.close()
browser.kill()
mock.close()
