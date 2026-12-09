/**
 * 手机视口冒烟测试（一次性校验脚本，不属于交付物）。
 *
 * 用 Edge 的 DevTools 协议打开 dist 产物，在 390×844 的手机视口下：
 * 1. 预置一个假的 DeepSeek 官方服务商，跳过「首次打开必须填 Key」的设置弹窗；
 * 2. 采集布局数据（是否横向溢出、顶栏模型芯片位置、输入框位置、主题色）；
 * 3. 点开模型选择窗口，确认移动端折成单列且不超出屏幕；
 * 4. 深浅色各截图一张，并收集控制台报错。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版\\_shots'
const PORT = 9223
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
    `--user-data-dir=${path.join(OUT, 'cdp-profile')}`,
    '--window-size=390,844',
    'about:blank',
  ],
  { stdio: 'ignore' }
)

const fail = (error) => {
  console.log(JSON.stringify({ ok: false, error }, null, 2))
  browser.kill()
  process.exit(1)
}

let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 端口还没起来，继续等
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  fail('调试端口未就绪')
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
  const data = message.result?.data
  if (!data) {
    return null
  }
  writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'))
  return name
}

const seedTheme = (theme) => `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([{
    id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',
    baseUrl: 'https://api.deepseek.com', apiKey: 'sk-smoke-test',
    models: ['deepseek-flash', 'deepseek-v4-pro'], model: 'deepseek-flash',
    search: true, vision: true, speech: true, thinking: false, params: {}, builtin: true
  }]))
  localStorage.setItem('chat-demo:active-provider', 'deepseek-official')
  localStorage.setItem('chat-demo:theme-preference', '${theme}')
} catch (error) {}
`

const PROBE = `(() => {
  const box = (element) => {
    if (!element) return null
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
  }
  const chip = document.querySelector('[aria-haspopup="dialog"]')
  const dialog = document.querySelector('[role="dialog"]')
  const main = dialog ? dialog.querySelector('div > div:nth-child(2)') : null
  return {
    title: document.title,
    viewport: [window.innerWidth, window.innerHeight],
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
    text: document.body.innerText.replace(/\\n+/g, ' | ').slice(0, 260),
    dialogOpen: !!dialog,
    dialogBox: box(dialog),
    dialogColumns: main ? getComputedStyle(main).gridTemplateColumns : null,
    chipText: chip ? chip.innerText : null,
    chipBox: box(chip),
    textareaBox: box(document.querySelector('textarea')),
    themeColor: document.querySelector('meta[name="theme-color"]')?.content ?? null,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
    bodyClass: document.body.className,
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    appleIcons: [...document.querySelectorAll('link[rel="apple-touch-icon"]')].map((link) => link.getAttribute('href')),
    safeAreaPaddingTop: getComputedStyle(document.body).paddingTop,
  }
})()`

/** 收集控制台与网络层报错（同源静态资源 404 之类的会被抓到） */
const collectErrors = () =>
  events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        event.method === 'Runtime.consoleAPICalled' ||
        event.method === 'Log.entryAdded'
    )
    .map((event) => {
      if (event.method === 'Log.entryAdded') {
        return `${event.params.entry.level}: ${event.params.entry.text} ${event.params.entry.url ?? ''}`
      }
      if (event.method === 'Runtime.exceptionThrown') {
        return `exception: ${event.params.exceptionDetails.text} ${event.params.exceptionDetails.exception?.description ?? ''}`
      }
      return `console.${event.params.type}: ${event.params.args.map((a) => a.value ?? a.description).join(' ')}`
    })
    .filter((line) => !/^console.(log|info|debug)/.test(line))

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
// 真手机视口（headless 的窗口有最小宽度限制，必须用设备模拟覆盖）+ 刘海/底部横条
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
try {
  await send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 47, bottom: 34, left: 0, right: 0 },
  })
} catch {
  // 旧版本没有这个命令，忽略
}

const result = { ok: true, light: null, dark: null, picker: null, firstRun: null, errors: [] }

for (const theme of ['light', 'dark']) {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: seedTheme(theme) })
  await send('Page.navigate', { url: `${URL}?theme=${theme}` })
  await sleep(4500)
  const probe = await evaluate(PROBE)
  const file = await shot(`welcome-${theme}.png`)
  result[theme] = { ...probe, screenshot: file }
}

// 点开模型选择窗口，确认移动端单列且不出屏
await evaluate(`document.querySelector('[aria-haspopup="dialog"]').click()`)
await sleep(700)
result.picker = await evaluate(PROBE)
result.pickerScreenshot = await shot('model-picker.png')

// 第一次打开（清空存储）：应当自动弹出设置里的「服务商与模型」
await evaluate(`localStorage.clear(); location.reload()`)
await sleep(4500)
result.firstRun = await evaluate(PROBE)
result.firstRunScreenshot = await shot('first-run.png')

result.errors = collectErrors()

console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
