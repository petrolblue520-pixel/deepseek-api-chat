/**
 * 单文件网页版「历史会话」回看校验（一次性校验脚本，不属于交付物）。
 *
 * 沿用 single-file-e2e.mjs 的浏览器 profile（file:// 源下的 IndexedDB 里已经有一条会话），
 * 检查：侧边栏能否列出历史会话、点开后能否完整还原回复（含公式 / 代码块 / Mermaid）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9243
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

mkdirSync(OUT, { recursive: true })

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
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (message.result?.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Page.navigate', { url: PAGE })
await sleep(5000)

// 侧边栏是常驻挂载的，收起时 visibility:hidden —— 用 textContent 读，不用 innerText
const result = { ok: true }
result.sider = await evaluate(`(() => {
  const drawer = document.querySelector('[class*="drawer-"]')
  if (!drawer) return { found: false }
  const titles = [...drawer.querySelectorAll('[class*="title-"]')].map((node) => node.textContent)
  return {
    found: true,
    dataOpen: drawer.getAttribute('data-open'),
    titles: titles.filter((text) => text && text.length > 1),
    sessionButtons: drawer.querySelectorAll('[class*="item-"]').length,
  }
})()`)

const clicked = await evaluate(`(() => {
  const drawer = document.querySelector('[class*="drawer-"]')
  const item = drawer && drawer.querySelector('[class*="item-"]')
  if (!item) return false
  item.click()
  return true
})()`)
await sleep(7000)

result.opened = await evaluate(`(() => {
  const text = document.body.innerText
  return {
    uiHasReply: text.includes('SINGLE_OK'),
    katex: document.querySelectorAll('.katex').length,
    codeTokens: document.querySelectorAll('pre span.token').length,
    mermaidSvg: !!document.querySelector('.md-mermaid-diagram svg'),
    thinking: text.includes('先看一下用户要什么') || text.includes('已思考'),
  }
})()`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(path.join(OUT, 'single-04-history.png'), Buffer.from(shot.result.data, 'base64'))
  result.screenshot = 'single-04-history.png'
}
result.clicked = clicked
result.errors = events
  .filter((event) => event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded')
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? `${event.params.entry.level}: ${event.params.entry.text}`
      : `exception: ${event.params.exceptionDetails.text}`
  )
  .filter((line) => !line.startsWith('verbose:'))
  .slice(0, 15)

console.log(JSON.stringify(result, null, 2))
ws.close()
browser.kill()
