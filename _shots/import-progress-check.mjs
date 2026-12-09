import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = {}
for (const item of process.argv.slice(2)) { const parts = item.split('='); args[parts[0]] = parts.slice(1).join('=') }
const DIST = path.resolve(args['--dist'] ?? 'official-chat-demo/dist')
const PORT = Number(args['--port'] ?? 8101)
const CDP = Number(args['--cdp'] ?? 9245)
const FIXTURE = path.resolve(args['--fixture'] ?? '_shots/import-fixture.zip')
const OUT = path.resolve('_shots')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.map': 'application/json' }
const server = createServer((request, response) => {
  const url = decodeURIComponent((request.url || '/').split('?')[0])
  const file = path.join(DIST, url === '/' ? 'index.html' : url)
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) { response.writeHead(404); response.end('not found'); return }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  response.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const browser = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(OUT, args['--profile'] ?? 'import-progress-profile')}`, 'about:blank'], { stdio: 'ignore' })
let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try { const response = await fetch(`http://127.0.0.1:${CDP}/json/list`); target = (await response.json()).find((item) => item.type === 'page') } catch { }
  if (!target) await sleep(500)
}
if (!target) { console.log('RESULT ' + JSON.stringify({ ok: false, error: '调试端口未就绪' })); browser.kill(); server.close(); process.exit(1) }

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) } else if (message.method) { events.push(message) }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
const send = (method, params = {}) => new Promise((resolve) => { const id = (nextId += 1); pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
const evaluate = async (expression) => { const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (message.result?.exceptionDetails) return { __error: message.result.exceptionDetails.text }; return message.result?.result?.value }

const log = (...parts) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + parts.join(' '))
const WAIT_MS = Number(args['--wait'] ?? 120000)

const SEED = [
  'try {',
  "  localStorage.setItem('chat-demo:providers', JSON.stringify([{ id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com', apiKey: '', models: ['deepseek-flash'], model: 'deepseek-flash', search: true, vision: true, speech: true, thinking: false, params: {}, builtin: true }]))",
  "  localStorage.setItem('chat-demo:active-provider', 'deepseek-official')",
  "  localStorage.setItem('chat-demo:providers-schema', '2')",
  '} catch (error) {}',
].join('\n')

const HELPERS = [
  'window.__ip = { samples: [], errors: [] }',
  'window.__ipStart = function () { if (window.__ipTimer) return; window.__ipTimer = setInterval(function () {',
  "  var el = document.querySelector('[role=progressbar]')",
  '  if (!el) return',
  '  var fill = el.firstElementChild',
  '  var rect = el.getBoundingClientRect()',
  '  var cs = fill ? getComputedStyle(fill) : null',
  '  window.__ip.samples.push({ t: Math.round(performance.now()), now: el.getAttribute("aria-valuenow"), label: el.getAttribute("aria-label"), fill: cs ? cs.width : null, anim: cs ? cs.animationName : null, left: Math.round(rect.left), top: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height), right: Math.round(rect.right), bottom: Math.round(rect.bottom), vw: window.innerWidth, vh: window.innerHeight })',
  '}, 40) }',
  'window.__ipStart()',
  'window.__fromText = function (text) {',
  "  var nodes = Array.prototype.slice.call(document.querySelectorAll('button,[role=\"tab\"],[role=\"option\"],[role=\"menuitem\"],a,li,span,div'))",
  "  var exact = nodes.filter(function (n) { return (n.textContent || '').trim() === text })",
  "  if (exact.length) return exact[exact.length - 1]",
  "  var partial = nodes.filter(function (n) { return (n.textContent || '').trim().indexOf(text) >= 0 })",
  '  return partial.length ? partial[partial.length - 1] : null',
  '}',
  'window.__clickText = function (text) { var node = window.__fromText(text); if (!node) return false; node.click(); return true }',
  "window.__cellText = function () { var node = window.__fromText('导入历史对话'); if (!node) return null; var cell = node.closest('div'); return cell ? (cell.innerText || '').replace(/\\s+/g, ' ').trim() : null }",
].join('\n')

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844, mobile: true },
  { name: 'desktop', width: 1280, height: 900, mobile: false },
]
const results = []

for (const viewport of VIEWPORTS.filter((item) => !args['--viewport'] || item.name === args['--viewport'])) {
  const checks = []
  const record = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); log((ok ? 'PASS ' : 'FAIL ') + name + ' :: ' + String(detail).slice(0, 140)) }
  await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 2, mobile: viewport.mobile })
  await send('Emulation.setTouchEmulationEnabled', { enabled: viewport.mobile, maxTouchPoints: viewport.mobile ? 5 : 1 })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED + '\n' + HELPERS })
  events.length = 0
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
  await sleep(5000)

  let dialogOpen = false
  for (let attempt = 0; attempt < 20 && !dialogOpen; attempt += 1) {
    dialogOpen = await evaluate("!!document.querySelector('[role=dialog]')")
    if (!dialogOpen) await sleep(300)
  }
  record(`${viewport.name} 设置弹窗打开`, dialogOpen, JSON.stringify(await evaluate("document.querySelector('[role=dialog]') ? 'dialog' : null")))

  let dataTab = false
  for (let attempt = 0; attempt < 20 && !dataTab; attempt += 1) {
    await evaluate("window.__clickText('数据管理')")
    await sleep(300)
    dataTab = await evaluate("!!window.__fromText('导入历史对话')")
  }
  record(`${viewport.name} 进入数据管理并可看到导入入口`, dataTab, String(await evaluate('window.__cellText()')).slice(0, 120))

  await send('DOM.enable')
  const doc = await send('DOM.getDocument', { depth: -1 })
  const inputNode = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' })
  record(`${viewport.name} 找到文件输入`, Boolean(inputNode.result?.nodeId), 'nodeId=' + String(inputNode.result?.nodeId))
  await send('DOM.setFileInputFiles', { files: [FIXTURE], nodeId: inputNode.result.nodeId })

  let confirmClicked = false
  for (let attempt = 0; attempt < 20 && !confirmClicked; attempt += 1) {
    confirmClicked = Boolean(await evaluate("window.__clickText('确认导入')"))
    if (!confirmClicked) await sleep(300)
  }
  record(`${viewport.name} 二次确认已点击`, confirmClicked, '确认导入')

  let shot = false
  const started = Date.now()
  let cell = ''
  let done = false
  let lastLog = 0
  while (Date.now() - started < WAIT_MS) {
    cell = String(await evaluate('window.__cellText()') ?? '')
    if (Date.now() - lastLog > 2000) {
      lastLog = Date.now()
      const snapshot = await evaluate('(function () { var s = window.__ip.samples; return { n: s.length, last: s.length ? s[s.length - 1] : null } })()')
      log(viewport.name + ' 等待 ' + Math.round((Date.now() - started) / 1000) + 's cell=' + cell.slice(0, 80) + ' samples=' + JSON.stringify(snapshot))
    }
    if (cell.includes('已导入')) { done = true; break }
    if (!shot) {
      const mid = await evaluate('(function () { var s = window.__ip.samples; var hit = s.filter(function (x) { return Number(x.now) > 2 && Number(x.now) < 98 && x.anim === "none" }); return hit.length ? hit[hit.length - 1] : null })()')
      if (mid && typeof mid === 'object') {
        const image = await send('Page.captureScreenshot', { format: 'png' })
        if (image.result?.data) { writeFileSync(path.join(OUT, `import-progress-${viewport.name}.png`), Buffer.from(image.result.data, 'base64')); shot = true }
      }
    }
    await sleep(150)
  }
  record(`${viewport.name} 导入完成（界面报已导入）`, done, cell.slice(0, 160))

  const summary = await evaluate('(function () { var s = window.__ip.samples; var nows = s.map(function (x) { return Number(x.now) }).filter(function (n) { return !isNaN(n) }); var mono = nows.every(function (n, i) { return i === 0 || n >= nows[i - 1] }); var grew = s.length > 1 && parseFloat(s[0].fill) <= parseFloat(s[s.length - 1].fill); var inside = s.every(function (x) { return x.left >= 0 && x.top >= 0 && x.right <= x.vw + 1 && x.bottom <= x.vh + 1 && x.w > 0 && x.h > 0 }); var max = nows.length ? Math.max.apply(null, nows) : null; return { samples: s.length, distinct: nows.filter(function (n, i) { return i === 0 || n !== nows[i - 1] }).length, max: max, mono: mono, grew: grew, inside: inside, busyFrames: s.filter(function (x) { return x.anim && x.anim !== "none" }).length, first: s.length ? s[0] : null, last: s.length ? s[s.length - 1] : null } })()')
  record(`${viewport.name} 进度条出现`, summary.samples > 0, 'samples=' + summary.samples)
  record(`${viewport.name} 百分比单调不减`, summary.mono, 'distinct=' + summary.distinct + ' max=' + summary.max)
  record(`${viewport.name} 填充宽度确实增长`, summary.grew, JSON.stringify({ first: summary.first && summary.first.fill, last: summary.last && summary.last.fill }))
  record(`${viewport.name} 进度条完整落在视口内且不溢出`, summary.inside, JSON.stringify(summary.last))
  record(`${viewport.name} 看到过不确定态（收尾滑动动画）`, summary.busyFrames > 0, 'busyFrames=' + summary.busyFrames)
  record(`${viewport.name} 进度至少走过 3 个不同百分比`, summary.distinct >= 3, 'distinct=' + summary.distinct)

  const errors = events.filter((item) => item.method === 'Log.entryAdded' && item.params?.entry?.level === 'error').map((item) => item.params.entry.text)
  const exceptions = events.filter((item) => item.method === 'Runtime.exceptionThrown').map((item) => item.params?.exceptionDetails?.text)
  record(`${viewport.name} 无控制台报错/未捕获异常`, errors.length === 0 && exceptions.length === 0, JSON.stringify({ errors, exceptions }).slice(0, 200))
  results.push({ viewport: viewport.name, checking: viewport.width + 'x' + viewport.height, checks, summary })
}

const failed = results.flatMap((item) => item.checks.filter((check) => !check.ok).map((check) => check.name))
const report = { ok: failed.length === 0, passed: results.flatMap((i) => i.checks).length - failed.length, failed: failed.length, failedNames: failed, results, fixture: FIXTURE, dist: DIST }
writeFileSync(path.join(OUT, 'import-progress-report.json'), JSON.stringify(report, null, 2))
for (const item of results) { console.log('--- ' + item.viewport + ' ---'); for (const check of item.checks) console.log((check.ok ? 'PASS  ' : 'FAIL  ') + check.name + ' :: ' + check.detail) }
console.log('RESULT ' + JSON.stringify({ ok: report.ok, passed: report.passed, failed: report.failed, failedNames: report.failedNames, report: path.join(OUT, 'import-progress-report.json') }))
ws.close()
browser.kill()
server.close()
process.exit(report.ok ? 0 : 1)