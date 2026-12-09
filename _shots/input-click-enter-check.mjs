/**
 * 「不最大化时点输入框不进入输入 / 回车发不出去」修复的浏览器级校验（一次性脚本，不属于交付物）。
 *
 * 单文件网页版（file://）实跑，真实鼠标 / 真实触摸序列，本地 mock 服务商记录请求次数：
 * A. 鼠标 + 700x640（移动布局）：点输入框**左半屏**（25% 处）必须能聚焦、能打字、回车能发送；
 * B. 鼠标 + 1280x800（桌面布局）：同上（对照，确认没改坏桌面）；
 * C. 触摸 + 390x844：点输入框聚焦、回车**只换行不发送**、点发送按钮才发出去（手机习惯不能丢）；
 * D. 鼠标 + 700x640（移动布局）的**手势口径**（2026-11-28 改判）：鼠标右滑**不再**拉开抽屉
 *    ——「该不该滑」只看输入设备（触屏），不再看窗口宽度，拖窄的桌面窗口不是手机。
 *    抽屉改由顶栏三条杠打开、点遮罩关闭；从输入框上起手右滑同样不接管、当次按下照样聚焦。
 *    （触屏侧的侧滑与第 19.4 节手感由 _shots/gesture-check.mjs 与 _shots/pointer-mode-check.mjs 守。）
 *
 * 跑法：node _shots/input-click-enter-check.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9249
const MOCK_PORT = 9917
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

const profileDir = path.join(OUT, 'click-enter-profile')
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
  if (message.result?.exceptionDetails) return { __error: message.result.exceptionDetails.text }
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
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

const setViewport = async (width, height, mobile) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 1 : 0 })
  await send('Emulation.setEmulatedMedia', {
    features: mobile
      ? [
          { name: 'hover', value: 'none' },
          { name: 'pointer', value: 'coarse' },
        ]
      : [
          { name: 'hover', value: 'hover' },
          { name: 'pointer', value: 'fine' },
        ],
  })
}

const flags = () =>
  evaluate(`({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    mobileLayout: matchMedia('not all and (min-width: 768px)').matches,
    touchInput: matchMedia('(hover: none) and (pointer: coarse)').matches,
  })`)

const textareaBox = () =>
  evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    if (!textarea) return null
    const rect = textarea.getBoundingClientRect()
    return {
      left: Math.round(rect.left), right: Math.round(rect.right),
      top: Math.round(rect.top), bottom: Math.round(rect.bottom),
      quarter: Math.round(rect.left + (rect.right - rect.left) * 0.25),
      mid: Math.round((rect.top + rect.bottom) / 2),
    }
  })()`)

const mouseClick = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(350)
}

const touchTap = async (x, y) => {
  const point = { x, y, radiusX: 12, radiusY: 12, force: 1, id: 1 }
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await sleep(60)
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(400)
}

const pressEnter = async () => {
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
  await sleep(1800)
  const state = await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    return {
      value: textarea ? textarea.value : null,
      replied: document.body.innerText.includes('收到'),
    }
  })()`)
  return { sent: requests.length > before, ...state }
}

const typeText = async (text) => {
  await send('Input.insertText', { text })
  await sleep(300)
  return evaluate(`document.querySelector('textarea')?.value ?? null`)
}

const focused = () =>
  evaluate(`document.activeElement === document.querySelector('textarea')`)

/** 真实鼠标拖动（pointer 事件路径，抽屉的鼠标手势就靠它） */
const mouseDrag = async (fromX, toX, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromX, y, button: 'left', clickCount: 1 })
  const steps = 6
  for (let step = 1; step <= steps; step += 1) {
    const x = Math.round(fromX + ((toX - fromX) * step) / steps)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
    await sleep(30)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y, button: 'left', clickCount: 1 })
  await sleep(900)
}

const drawerOpen = () =>
  evaluate(`(() => {
    const drawer = document.querySelector('[class*="drawer-"]')
    return drawer ? drawer.getAttribute('data-open') === 'true' : null
  })()`)

/** 抽屉实时读数：data-open + 实时 translateX + 是否被判定成拖动中 */
const drawerState = () =>
  evaluate(`(() => {
    const drawer = document.querySelector('[class*="drawer-"]')
    if (!drawer) return null
    const text = getComputedStyle(drawer).transform
    let x = null
    if (text && text !== 'none') {
      const values = text.slice(text.indexOf('(') + 1, -1).split(',').map(Number)
      x = values.length === 16 ? values[12] : values[4]
    }
    return {
      open: drawer.getAttribute('data-open') === 'true',
      x: x,
      dragging: Array.from(drawer.classList).some((name) => name.indexOf('dragging') >= 0),
    }
  })()`)

/** 顶栏三条杠（aria-label=打开边栏）的中心点：鼠标形态下历史对话的唯一入口 */
const entryButton = () =>
  evaluate(`(() => {
    const button = document.querySelector('button[aria-label="打开边栏"]')
    if (!button) return null
    const rect = button.getBoundingClientRect()
    return { cx: Math.round(rect.left + rect.width / 2), cy: Math.round(rect.top + rect.height / 2), width: Math.round(rect.width), height: Math.round(rect.height), visible: rect.width > 8 && rect.height > 8 }
  })()`)

const reset = async () => {
  await evaluate(`document.activeElement?.blur?.()`)
  await sleep(150)
}

const result = { ok: true, phases: {} }

// ---------- A. 鼠标 + 移动布局（700x640）：左半屏点击必须能进输入、回车必须发送 ----------
await setViewport(700, 640, false)
await send('Page.navigate', { url: PAGE })
await sleep(4500)
const boxA = await textareaBox()
await reset()
await mouseClick(boxA.quarter, boxA.mid)
const focusA = await focused()
const typedA = focusA ? await typeText('abc') : null
const enterA = typedA ? await pressEnter() : null
result.phases.A_mouse_700 = {
  flags: await flags(),
  textareaBox: boxA,
  clickedAt: `25%（x=${boxA.quarter}，左半屏）`,
  focusedAfterClick: focusA,
  valueAfterType: typedA,
  enter: enterA,
}
const shotA = await send('Page.captureScreenshot', { format: 'png' })
if (shotA.result?.data) writeFileSync(path.join(OUT, 'click-enter-A-700.png'), Buffer.from(shotA.result.data, 'base64'))

// ---------- D1. 鼠标右滑必须**不**拉开抽屉，打开只能走三条杠 ----------
const beforeDrag = requests.length
const closedX = (await drawerState())?.x ?? null
// 拖动途中读一次：口径要求全程停在关闭位，不许出现半开跟手
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60, y: 200, button: 'none', buttons: 0 })
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 200, button: 'left', clickCount: 1 })
for (let step = 1; step <= 8; step += 1) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60 + step * 40, y: 200, button: 'left', buttons: 1 })
  await sleep(24)
}
const midDrag = await drawerState()
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 380, y: 200, button: 'left', clickCount: 1 })
await sleep(900)
const openedByBody = await drawerOpen()
const afterDrag = await drawerState()
const dragFiredRequest = requests.length !== beforeDrag
// 三条杠必须能把抽屉打开（关掉了手势，入口不能跟着没）
const entry = await entryButton()
if (entry) await mouseClick(entry.cx, entry.cy)
await sleep(700)
const openedByButton = await drawerState()
// 点遮罩关闭，准备 D2
await mouseClick(680, 300)
await sleep(600)
const closedAgain = (await drawerOpen()) === false

// ---------- D2. 从输入框上起手右滑：不接管手势（抽屉不开）且当次按下照样聚焦 ----------
const boxD = await textareaBox()
await reset()
const dragStartY = boxD.mid
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: boxD.quarter, y: dragStartY, button: 'left', clickCount: 1 })
await sleep(200)
const focusOnPress = await focused()
for (let step = 1; step <= 6; step += 1) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(boxD.quarter + (260 * step) / 6),
    y: dragStartY,
    button: 'left',
    buttons: 1,
  })
  await sleep(30)
}
await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: boxD.quarter + 260,
  y: dragStartY,
  button: 'left',
  clickCount: 1,
})
await sleep(900)
result.phases.D_gesture_mouse_700 = {
  bodyDragOpenedDrawer: openedByBody,
  // 全程 translateX 停在关闭位（无半开跟手、无 dragging 类）
  bodyDragNeverMoved: midDrag?.x === closedX && afterDrag?.x === closedX && afterDrag?.dragging === false && afterDrag?.open === false,
  closedTranslateX: closedX,
  midDragTranslateX: midDrag?.x ?? null,
  afterDragTranslateX: afterDrag?.x ?? null,
  bodyDragSentNothing: dragFiredRequest === false,
  entryButton: entry,
  drawerOpenedByHamburger: openedByButton?.open === true && (openedByButton?.x ?? 1) === 0,
  drawerClosedByMask: closedAgain,
  fieldDragOpenedDrawer: await drawerOpen(),
  fieldDragFocused: focusOnPress,
}

// ---------- B. 鼠标 + 桌面布局（1280x800）：对照 ----------
await setViewport(1280, 800, false)
await send('Page.navigate', { url: PAGE })
await sleep(4500)
const boxB = await textareaBox()
await reset()
await mouseClick(boxB.quarter, boxB.mid)
const focusB = await focused()
const typedB = focusB ? await typeText('abd') : null
const enterB = typedB ? await pressEnter() : null
result.phases.B_mouse_1280 = {
  flags: await flags(),
  clickedAt: `25%（x=${boxB.quarter}）`,
  focusedAfterClick: focusB,
  valueAfterType: typedB,
  enter: enterB,
}

// ---------- C. 触摸 + 手机视口（390x844）：回车只换行、按钮才发 ----------
await setViewport(390, 844, true)
await send('Page.navigate', { url: PAGE })
await sleep(4500)
const boxC = await textareaBox()
await reset()
await touchTap(boxC.quarter, boxC.mid)
const focusC = await focused()
const typedC = focusC ? await typeText('手机') : null
const enterC = typedC ? await pressEnter() : null
const beforeButton = requests.length
await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)
await sleep(2200)
const buttonSent = requests.length > beforeButton
result.phases.C_touch_390 = {
  flags: await flags(),
  focusedAfterTap: focusC,
  valueAfterType: typedC,
  enter: enterC,
  sendButtonSent: buttonSent,
  replyShown: await evaluate(`document.body.innerText.includes('收到')`),
}
const shotC = await send('Page.captureScreenshot', { format: 'png' })
if (shotC.result?.data) writeFileSync(path.join(OUT, 'click-enter-C-390.png'), Buffer.from(shotC.result.data, 'base64'))

result.requests = requests.length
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
  .slice(0, 12)

// 结论（供人工快速看一眼）
const a = result.phases.A_mouse_700
const b = result.phases.B_mouse_1280
const c = result.phases.C_touch_390
const d = result.phases.D_gesture_mouse_700
result.verdict = {
  'A 700 左半屏点击聚焦': a.focusedAfterClick === true,
  'A 700 回车发送': a.enter?.sent === true && a.enter?.value === '',
  'B 1280 左半屏点击聚焦': b.focusedAfterClick === true,
  'B 1280 回车发送': b.enter?.sent === true && b.enter?.value === '',
  'C 390 触摸点击聚焦': c.focusedAfterTap === true,
  'C 390 回车只换行不发送': c.enter?.sent === false && c.enter?.value === '手机\n',
  'C 390 发送按钮能发': c.sendButtonSent === true,
  'D 鼠标右滑不再拉开抽屉（电脑版不要滑动）': d.bodyDragOpenedDrawer === false,
  'D 鼠标拖动全程无半开跟手': d.bodyDragNeverMoved === true,
  'D 三条杠能打开抽屉（唯一入口没被关手势带走）': d.drawerOpenedByHamburger === true && d.entryButton?.visible === true,
  'D 点遮罩能关（鼠标）': d.drawerClosedByMask === true,
  'D 输入框上起手不接管手势': d.fieldDragOpenedDrawer === false && d.fieldDragFocused === true,
}
result.ok = Object.values(result.verdict).every(Boolean)

console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
mock.close()
