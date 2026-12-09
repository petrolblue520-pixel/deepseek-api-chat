/**
 * 「PDF 上传失败」的浏览器级复现/回归校验（一次性脚本，不属于交付物）。
 *
 * 用一份真实 Edge 打开静态产物，把**没有后缀**的文件喂进「文件」入口（等价于 Android
 * content:// 的 display_name 没有后缀，且 WebView 的 File.type 是从文件名推的 → 也是空），
 * 观察：toast 文案、是否发出 POST /anthropic/v1/files、请求体形状、输入框卡片上的文件名。
 *
 * 跑法（Edge 起不来是会话沙箱问题：mojo platform_channel.cc ... 拒绝访问 (0x5)，
 * 需要 danger-full-access 的会话；端口 8124/9334 是本脚本自己的，不与别的校验冲突）：
 *
 *   # A) 验「修复后」：先构建到 _shots/pdf-check-out（不碰 dist）
 *   cd official-chat-demo
 *   $env:NODE_ENV='production'
 *   node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts --output-path ../_shots/pdf-check-out
 *   cd ..
 *   node _shots/pdf-upload-check.mjs --root _shots/pdf-check-out            # 期望 mode=postfix
 *
 *   # B) 验「上一版产物」（official-chat-demo/dist 目前是 turn-1 修复后的构建，还没有手机上的
 *   #    错误详情入口 —— 正好当新断言的红灯基线；真正「修复前」的产物已不在仓库里）
 *   node _shots/pdf-upload-check.mjs --root official-chat-demo/dist --expect postfix
 *
 * 期望读数：
 *   修复后（mode=postfix）
 *     A 无后缀 + 内容 %PDF-   → 被接受：1 个请求；URL=/anthropic/v1/files；表单顺序 purpose,file；
 *                               purpose=rich_layout_recognition；filename=document.pdf；卡片显示 document.pdf
 *     B 无后缀 + 内容不是 PDF → 拒绝：toast「上传的文件包含暂未支持的文件格式…」；0 个请求；无卡片
 *     C 报告.pdf              → 同 A，filename=报告.pdf；且**没有**「查看错误详情」按钮、没有原文行
 *     D 服务端 400（手机视口 390×844 + 触屏，Tooltip 在手机上是禁用的）
 *        卡片上出现可点按钮「查看错误详情」（aria-expanded=false，高度 ≥20px）→ 手指点一下
 *        → 展开一行 [role=note] 纯文本：'HTTP 400 · purpose is not allowed for this file type'
 *        （0 个子元素 = 不是 HTML 拼接；user-select:text = 可长按复制）→ 再点收起
 *        → 全程请求数不变（点详情不会顺手重试）
 *     E 服务端 500（可重试）→ 卡片仍有重试入口；点详情同样只展开、请求数仍是 1（不劫持重试）
 *   旧产物（无错误详情入口，mode=postfix）
 *     A/B/C 的结论与修复后相同（上一版已修好「无后缀被拒」）
 *     D/E 的 7 条新断言全红：卡片上没有「查看错误详情」按钮，原文行读不到
 *   真正「修复前」（无后缀被整批拒绝，mode=prefix）
 *     A → toast「…未支持的文件格式…」、0 个请求、无卡片（这就是用户说的「上传失败」）
 *     C → 与修复后相同（有后缀的文件本来就不受影响），D/E 的新断言在 prefix 下不参与
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
/** 静态端口用临时端口（连续跑两次也不会撞 TIME_WAIT）；调试端口按下面顺序挑一个能用的 */
let STATIC_PORT = 0
const CDP_PORTS = [9334, 9335, 9336, 9337, 9338]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback
}
const ROOT_DIR = path.resolve(ROOT, argOf('--root', 'official-chat-demo/dist'))
const EXPECT = argOf('--expect', 'postfix')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
}

const checks = []
const record = (name, pass, detail) => {
  checks.push({ name, pass: pass === true ? true : pass === 'skip' ? 'skip' : false, detail })
}

const PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1')
const TMP = path.join(OUT, 'pdf-e2e-tmp')
const FILE_NAMELESS_PDF = path.join(TMP, 'document')
const FILE_NAMELESS_JUNK = path.join(TMP, 'junk')
const FILE_NAMED_PDF = path.join(TMP, '报告.pdf')
mkdirSync(TMP, { recursive: true })
writeFileSync(FILE_NAMELESS_PDF, PDF_BYTES)
writeFileSync(FILE_NAMELESS_JUNK, Buffer.from('not a pdf', 'utf8'))
writeFileSync(FILE_NAMED_PDF, PDF_BYTES)

if (!existsSync(path.join(ROOT_DIR, 'index.html'))) {
  console.log(JSON.stringify({ ok: false, error: '产物目录里没有 index.html：' + ROOT_DIR }, null, 2))
  process.exit(2)
}

// ---------- 静态服务 ----------
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
  const file = path.join(ROOT_DIR, rel)
  if (!file.startsWith(ROOT_DIR) || !existsSync(file) || statSync(file).isDirectory()) {
    response.writeHead(404).end('not found')
    return
  }
  response.writeHead(200, {
    'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  })
  response.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
STATIC_PORT = server.address().port

// ---------- 浏览器 ----------
const profileDir = path.join(OUT, 'pdf-e2e-profile')
// 上一次的 Edge 可能还没完全退出，profile 目录偶尔删不掉：重试几次
for (let attempt = 0; attempt < 10; attempt += 1) {
  try {
    rmSync(profileDir, { recursive: true, force: true })
    break
  } catch {
    await sleep(300)
  }
}
let browser = null

const finish = async (payload, code) => {
  console.log(JSON.stringify(payload, null, 2))
  writeFileSync(path.join(OUT, 'pdf-upload-report.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8')
  try {
    browser.kill()
  } catch {}
  server.close()
  process.exit(code)
}

let target = null
let CDP_PORT = 0
for (const port of CDP_PORTS) {
  browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=OverscrollHistoryNavigation',
      '--remote-debugging-port=' + port,
      '--user-data-dir=' + profileDir,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  for (let attempt = 0; attempt < 40 && !target; attempt += 1) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
      const page = list.find((item) => item.type === 'page')
      if (page && page.webSocketDebuggerUrl) {
        target = page
        CDP_PORT = port
      }
    } catch {}
    if (!target) await sleep(250)
  }
  if (target) break
  try {
    browser.kill()
  } catch {}
  await sleep(300)
}
if (!target) await finish({ ok: false, error: '调试端口未就绪（Edge 没起来？）', checks }, 1)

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
  if (message.result && message.result.exceptionDetails) return { __error: message.result.exceptionDetails.text }
  return message.result && message.result.result ? message.result.result.value : undefined
}
const waitFor = async (expression, timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) return true
    await sleep(80)
  }
  return false
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('DOM.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

const PAGE = 'http://127.0.0.1:' + STATIC_PORT + '/'
const result = { ok: true, root: ROOT_DIR, expect: EXPECT, checks }

/** 页面侧要执行的函数本体（用 toString 传过去，避免在页面里再写模板） */
const seedPage = async () => {
  const official = {
    id: 'deepseek-official',
    name: 'DeepSeek 官方',
    protocol: 'anthropic',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-check-only',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    model: 'deepseek-flash',
    search: true,
    vision: true,
    thinking: false,
    params: {},
    builtin: true,
  }
  localStorage.setItem('chat-demo:providers', JSON.stringify([official]))
  localStorage.setItem('chat-demo:active-provider', 'deepseek-official')
  localStorage.setItem('chat-demo:providers-schema', '3')
  try {
    const regs = await navigator.serviceWorker.getRegistrations()
    await Promise.all(regs.map((reg) => reg.unregister()))
    const keys = await caches.keys()
    await Promise.all(keys.map((key) => caches.delete(key)))
  } catch {}
  return true
}

/** 页面侧的 fetch 拦截器：只记录请求形状，绝不真的发出去 */
const installMock = () => {
  window.__reqs = []
  window.__mockStatus = 200
  window.fetch = async (url, init) => {
    const entry = { url: String(url), method: init && init.method, headers: {}, parts: [] }
    const headers = (init && init.headers) || {}
    for (const key of Object.keys(headers)) entry.headers[key.toLowerCase()] = String(headers[key])
    const form = init && init.body
    if (form && typeof form.entries === 'function') {
      for (const pair of form.entries()) {
        entry.parts.push(pair[0])
        if (pair[0] === 'purpose') entry.purpose = pair[1]
        if (pair[1] && typeof pair[1] === 'object' && 'name' in pair[1]) {
          entry.filename = pair[1].name
          entry.fileType = pair[1].type
          entry.fileSize = pair[1].size
        }
      }
    }
    window.__reqs.push(entry)
    if (window.__mockStatus === 200) {
      return new Response(JSON.stringify({ id: 'file-api-check-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ error: { message: 'purpose is not allowed for this file type' } }), {
      status: window.__mockStatus,
      headers: { 'content-type': 'application/json' },
    })
  }
  return true
}

const readState = () => {
  const toastNode = document.querySelector('[role=status]')
  return {
    toast: toastNode ? toastNode.textContent || '' : '',
    requests: window.__reqs || [],
    captions: [...document.querySelectorAll('[class*="caption-"]')].map((node) => node.textContent || ''),
  }
}

/** D/E 用：失败卡片上的「查看错误详情」按钮 + 展开出来的原文行 */
const readDetailState = () => {
  const detailToggles = [...document.querySelectorAll('button[aria-expanded]')].filter((node) =>
    /错误详情/.test(node.getAttribute('aria-label') || '')
  )
  const toggle = detailToggles[0] || null
  const note = document.querySelector('[role=note]')
  const rect = toggle ? toggle.getBoundingClientRect() : null
  return {
    toggleCount: detailToggles.length,
    toggleLabel: toggle ? toggle.getAttribute('aria-label') || '' : '',
    toggleExpanded: toggle ? toggle.getAttribute('aria-expanded') || '' : '',
    toggleHeight: rect ? Math.round(rect.height) : 0,
    noteText: note ? note.textContent || '' : '',
    noteTag: note ? note.tagName : '',
    noteChildElements: note ? note.children.length : -1,
    noteUserSelect: note ? getComputedStyle(note).userSelect : '',
    retryTitles: [...document.querySelectorAll('[title]')]
      .map((node) => node.getAttribute('title') || '')
      .filter((title) => /重试/.test(title)),
    failedMarks: document.querySelectorAll('[class*="failed"]').length,
  }
}

/** 把「查看错误详情」按钮滚进视口，返回可点的中心坐标（手机视口下它可能在屏幕外） */
const toggleCenter = () => {
  const node = [...document.querySelectorAll('button[aria-expanded]')].find((item) =>
    /错误详情/.test(item.getAttribute('aria-label') || '')
  )
  if (!node) return null
  node.scrollIntoView({ block: 'center' })
  const rect = node.getBoundingClientRect()
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, w: Math.round(rect.width), h: Math.round(rect.height) }
}

/** 真实的 touch 事件没合成出 click 时的兜底（记录用的是哪条路径） */
const clickToggleOnPage = () => {
  const node = [...document.querySelectorAll('button[aria-expanded]')].find((item) =>
    /错误详情/.test(item.getAttribute('aria-label') || '')
  )
  if (!node) return false
  node.click()
  return true
}

await send('Page.navigate', { url: PAGE })
await waitFor('document.body && document.body.textContent.length > 0')
const seeded = await evaluate('(' + seedPage.toString() + ')()')
record('种入官方服务商配置（假 Key）并停用离线外壳', seeded === true, JSON.stringify(seeded))

const reset = async () => {
  await send('Page.navigate', { url: PAGE })
  await waitFor("!!document.querySelector('input[type=file]') && document.body.textContent.length > 0")
  await evaluate('(' + installMock.toString() + ')()')
  await sleep(300)
}

const pick = async (file) => {
  const doc = await send('DOM.getDocument', { depth: -1 })
  const found = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' })
  if (!found.result || !found.result.nodeId) return false
  await send('DOM.setFileInputFiles', { files: [file], nodeId: found.result.nodeId })
  return true
}

const cases = {}
for (const item of [
  ['A_nameless_pdf', FILE_NAMELESS_PDF],
  ['B_nameless_junk', FILE_NAMELESS_JUNK],
  ['C_named_pdf', FILE_NAMED_PDF],
]) {
  await reset()
  const picked = await pick(item[1])
  await sleep(1200)
  const state = await evaluate('(' + readState.toString() + ')()')
  state.detail = await evaluate('(' + readDetailState.toString() + ')()')
  state.picked = picked
  cases[item[0]] = state
}
// D/E 在手机视口（390×844）+ 触屏下跑：Tooltip 在手机上被禁用，原文只能靠手指点出来
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

const runFailureCase = async (name, status) => {
  await reset()
  await evaluate('window.__mockStatus = ' + status)
  await pick(FILE_NAMED_PDF)
  await sleep(1500)
  const state = await evaluate('(' + readState.toString() + ')()')
  state.detail = await evaluate('(' + readDetailState.toString() + ')()')
  state.tap = 'none'
  state.toggleCenter = null
  const center = await evaluate('(' + toggleCenter.toString() + ')()')
  state.toggleCenter = center
  if (center) {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: center.x, y: center.y }] })
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(400)
    state.tap = 'touch'
    state.detailAfterTap = await evaluate('(' + readDetailState.toString() + ')()')
    if (!state.detailAfterTap || state.detailAfterTap.toggleExpanded !== 'true') {
      await evaluate('(' + clickToggleOnPage.toString() + ')()')
      await sleep(300)
      state.tap = 'touch+click'
      state.detailAfterTap = await evaluate('(' + readDetailState.toString() + ')()')
    }
    state.requestsAfterTap = (await evaluate('(' + readState.toString() + ')()')).requests.length
    const center2 = await evaluate('(' + toggleCenter.toString() + ')()')
    if (center2 && state.detailAfterTap.toggleExpanded === 'true') {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: center2.x, y: center2.y }] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await sleep(300)
      state.detailAfterCollapse = await evaluate('(' + readDetailState.toString() + ')()')
    }
  }
  cases[name] = state
}
await runFailureCase('D_server_400', 400)
await runFailureCase('E_server_500', 500)
result.cases = cases

const a = (cases.A_nameless_pdf.requests || [])[0]
const b = (cases.B_nameless_junk.requests || [])[0]
const c = (cases.C_named_pdf.requests || [])[0]
const mode = a ? 'postfix' : 'prefix'
result.mode = mode

record(
  'B（无后缀且不是 PDF）始终被拒：toast「未支持的文件格式」且不发请求',
  !b && /未支持的文件格式/.test(cases.B_nameless_junk.toast),
  'toast="' + cases.B_nameless_junk.toast.slice(0, 40) + '"，请求数=' + (cases.B_nameless_junk.requests || []).length
)
record(
  'C（报告.pdf）一定能上传：1 个请求打到 anthropic Files API',
  !!c && c.url === 'https://api.deepseek.com/anthropic/v1/files' && c.method === 'POST',
  c ? c.url + ' ' + c.method : '没有请求，toast="' + cases.C_named_pdf.toast.slice(0, 40) + '"'
)
if (c) {
  record('C 请求体顺序 purpose 在 file 之前', (c.parts || []).join(',') === 'purpose,file', (c.parts || []).join(','))
  record('C purpose=rich_layout_recognition', c.purpose === 'rich_layout_recognition', String(c.purpose))
  record(
    'C 带 anthropic-beta / x-api-key',
    c.headers['anthropic-beta'] === 'files-api-2025-04-14' && !!c.headers['x-api-key'],
    JSON.stringify(c.headers)
  )
  record('C filename=报告.pdf', c.filename === '报告.pdf', String(c.filename))
  record(
    'C 输入框卡片显示 报告.pdf',
    (cases.C_named_pdf.captions || []).includes('报告.pdf'),
    JSON.stringify(cases.C_named_pdf.captions)
  )
}
if (mode === 'postfix') {
  record(
    'A（无后缀 + %PDF- 内容）被补名后上传：filename=document.pdf',
    !!a && a.filename === 'document.pdf' && a.purpose === 'rich_layout_recognition',
    a ? 'filename=' + a.filename + '，purpose=' + a.purpose : '没有请求（修复没生效？）'
  )
  record(
    'A 输入框卡片显示 document.pdf（名字已补后缀）',
    (cases.A_nameless_pdf.captions || []).includes('document.pdf'),
    JSON.stringify(cases.A_nameless_pdf.captions)
  )
  const warns = events
    .filter((event) => event.method === 'Log.entryAdded' || event.method === 'Runtime.consoleAPICalled')
    .map((event) => {
      if (event.method === 'Log.entryAdded') return String(event.params.entry.text)
      const args = (event.params.args || []).map((arg) => String(arg.value)).join(' ')
      return args
    })
    .filter((text) => /\[upload\] failed/.test(text))
  const d = cases.D_server_400
  const e = cases.E_server_500
  const dAfter = d.detailAfterTap || {}
  const dCollapsed = d.detailAfterCollapse || {}
  const eAfter = e.detailAfterTap || {}
  record(
    'D 服务端 400：请求只发一次 + 控制台留下服务端原文',
    (d.requests || []).length === 1 && warns.length > 0,
    '请求数=' + (d.requests || []).length + '，日志=' + String(warns[0] || '无').slice(0, 140)
  )
  record(
    'D 手机上能点到「查看错误详情」：是可点按钮（不是 hover 提示）+ 命中区够手指',
    d.detail.toggleLabel === '查看错误详情' && d.detail.toggleExpanded === 'false' && d.detail.toggleHeight >= 20 && d.detail.noteText === '',
    'aria-label="' + d.detail.toggleLabel + '"，aria-expanded=' + d.detail.toggleExpanded + '，高=' + d.detail.toggleHeight + 'px，展开行=' + JSON.stringify(d.detail.noteText)
  )
  record(
    'D 手指点开（' + d.tap + '）后卡片里出现原文行：HTTP 400 + 服务端原话',
    dAfter.toggleExpanded === 'true' && /HTTP 400/.test(dAfter.noteText || '') && /purpose is not allowed for this file type/.test(dAfter.noteText || ''),
    'tap=' + d.tap + '，原文行=' + JSON.stringify(dAfter.noteText || '')
  )
  record(
    'D 原文行是纯文本节点（0 个子元素，不是 HTML 拼接）且可长按选中复制',
    dAfter.noteChildElements === 0 && dAfter.noteTag === 'DIV' && /text/.test(dAfter.noteUserSelect || ''),
    '子元素=' + dAfter.noteChildElements + '，标签=' + dAfter.noteTag + '，user-select=' + dAfter.noteUserSelect
  )
  record(
    'D 再点一次收起：入口可逆，不长期占位、不挡重试/删除',
    dCollapsed.toggleExpanded === 'false' && dCollapsed.noteText === '',
    'aria-expanded=' + dCollapsed.toggleExpanded + '，展开行=' + JSON.stringify(dCollapsed.noteText || '')
  )
  record(
    'D 点详情不会顺手触发上传/重试：请求数不变',
    d.toggleCenter !== null && d.requestsAfterTap === (d.requests || []).length,
    '点前=' + (d.requests || []).length + '，点后=' + d.requestsAfterTap + '，按钮中心=' + JSON.stringify(d.toggleCenter)
  )
  record(
    'C 成功路径（200）没有「查看错误详情」入口，也没有原文行',
    cases.C_named_pdf.detail.toggleCount === 0 && cases.C_named_pdf.detail.noteText === '',
    '按钮数=' + cases.C_named_pdf.detail.toggleCount + '，原文行=' + JSON.stringify(cases.C_named_pdf.detail.noteText)
  )
  record(
    'E 服务端 500（可重试）：原文行带 HTTP 500，且卡片仍有重试入口',
    (e.requests || []).length === 1 && (e.detail.retryTitles || []).length > 0 && /HTTP 500/.test(eAfter.noteText || ''),
    '请求数=' + (e.requests || []).length + '，重试入口=' + JSON.stringify(e.detail.retryTitles) + '，原文行=' + JSON.stringify(eAfter.noteText || '')
  )
  record(
    'E 在「可重试」卡片上点详情，不会把重试一起点了：请求数仍是 1',
    e.tap !== 'none' && e.requestsAfterTap === 1,
    'tap=' + e.tap + '，点后请求数=' + e.requestsAfterTap
  )
} else {
  record(
    'A（无后缀 + %PDF- 内容）在修复前被整批拒绝（此即用户现象）',
    !a && (cases.A_nameless_pdf.captions || []).length === 0,
    '请求数=' + (cases.A_nameless_pdf.requests || []).length +
      '，卡片=' + JSON.stringify(cases.A_nameless_pdf.captions) +
      '，toast="' + cases.A_nameless_pdf.toast.slice(0, 40) + '"'
  )
}

const failed = checks.filter((check) => check.pass !== true && check.pass !== 'skip')
result.passed = checks.filter((check) => check.pass === true).length
result.failed = failed.length
result.ok = failed.length === 0 && mode === EXPECT
console.log('\nRESULT ' + (result.ok ? 'ok' : 'fail') + '  mode=' + mode + '（--expect ' + EXPECT + '）PASS ' + result.passed + ' / FAIL ' + failed.length)
if (mode !== EXPECT) {
  console.log('提示：当前产物是「' + mode + '」行为，与 --expect ' + EXPECT + ' 不一致。要验修复后请先构建：')
  console.log("  cd official-chat-demo; $env:NODE_ENV='production'; node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts --output-path ../_shots/pdf-check-out")
  console.log('  node _shots/pdf-upload-check.mjs --root _shots/pdf-check-out')
}
for (const check of failed) console.log('  - ' + check.name + '：' + check.detail)
ws.close()
await finish(result, result.ok ? 0 : 1)
