// 临时诊断：document:true 的服务商 + 本机读不出的文档，发送之后到底停在哪一步（只看 DOM 与 mock 收到的请求）
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'

const ROOT = process.cwd()
const HTML = path.join(ROOT, 'DeepSeek-API-网页版.html')
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const CDP = 9461
const MOCK = 9961
const stamp = Date.now()
const served = []
const bodies = []
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const url = String(req.url)
    served.push(url)
    if (url.includes('/v1/messages')) { bodies.push(Buffer.concat(chunks).toString('utf8')) }
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    if (url.includes('/v1/messages')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('event: message_start' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ type: 'message_start', message: { id: 'm1', model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 2 } } }) + String.fromCharCode(10, 10))
      res.write('event: content_block_start' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + String.fromCharCode(10, 10))
      res.write('event: content_block_delta' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'PROBE_REPLY_OK' } }) + String.fromCharCode(10, 10))
      res.write('event: content_block_stop' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ type: 'content_block_stop', index: 0 }) + String.fromCharCode(10, 10))
      res.write('event: message_delta' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 10, output_tokens: 3 } }) + String.fromCharCode(10, 10))
      res.write('event: message_stop' + String.fromCharCode(10) + 'data: {}' + String.fromCharCode(10, 10))
      res.end()
      return
    }
    if (url.includes('/v1/files')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'file-p', type: 'file', bytes: 10 })); return }
    if (url.includes('models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] })); return }
    res.writeHead(404); res.end('nope')
  })
})
await new Promise((r) => mock.listen(MOCK, '127.0.0.1', r))
const browser = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + path.join(ROOT, '_shots', 'probe-profile-' + stamp), 'file:///' + HTML.replace(/\\/g, '/')], { stdio: 'ignore' })

const getJson = async (u) => (await fetch(u)).json()
let ws = null
for (let i = 0; i < 40; i++) {
  try { const list = await getJson('http://127.0.0.1:' + CDP + '/json/list'); const p = list.find((t) => t.type === 'page' && t.url.startsWith('file:')); if (p) { ws = p.webSocketDebuggerUrl; break } } catch (e) {}
  await new Promise((r) => setTimeout(r, 500))
}
if (!ws) { console.log('NO TARGET'); process.exit(1) }
const sock = new WebSocket(ws)
await new Promise((r) => sock.addEventListener('open', r))
let n = 0
const pending = new Map()
sock.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } })
const send = (method, params) => new Promise((resolve) => { n += 1; pending.set(n, resolve); sock.send(JSON.stringify({ id: n, method, params: params || {} })) })
const call = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : null }
await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
// 先在这台「设备」上造一个 1.3 时代的旧库（version 11，没有 extracts），再打开新包：模拟真机升级
const SEED = 'file:///' + path.join(ROOT, '_shots', '_tmp-idb-seed.html').replace(/\\/g, '/')
await send('Page.navigate', { url: SEED })
await new Promise((r) => setTimeout(r, 2600))
console.log('seedDone', await call('window.__seedDone || null'))
console.log('databasesBefore', await call('indexedDB.databases().then((d) => d.map((x) => x.name + \'@\' + x.version).join(\';\'))'))
await send('Page.navigate', { url: 'file:///' + HTML.replace(/\\/g, '/') })
await new Promise((r) => setTimeout(r, 3500))
const seed = 'localStorage.setItem(' + JSON.stringify('chat-demo:providers') + ', ' + JSON.stringify(JSON.stringify([{ id: 'p-official', name: 'P 官方', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:' + MOCK + '/mock/anthropic', apiKey: 'sk-p', models: ['deepseek-flash'], model: 'deepseek-flash', search: false, vision: true, document: true, thinking: false, params: {}, builtin: true }])) + '); localStorage.setItem(' + JSON.stringify('chat-demo:active-provider') + ', ' + JSON.stringify('p-official') + '); localStorage.setItem(' + JSON.stringify('chat-demo:providers-schema') + ', ' + JSON.stringify('5') + ');'
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed })
await send('Page.reload')
await new Promise((r) => setTimeout(r, 4000))
console.log('schema', await call('localStorage.getItem(' + JSON.stringify('chat-demo:providers-schema') + ')'))
const files = [
  path.join(ROOT, 'official-chat-demo', 'public', 'icons', 'icon-192.png'),
  path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'report.docx'),
  path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'fake-zip.docx'),
  path.join(ROOT, 'official-chat-demo', '_test', 'fixtures', 'notes-gbk.txt'),
]
const doc = await send('DOM.getDocument', { depth: -1 })
const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type="file"]' })
await send('DOM.setFileInputFiles', { files: files, nodeId: q.result.nodeId })
await new Promise((r) => setTimeout(r, 3000))
console.log('cards', await call('document.querySelectorAll(' + JSON.stringify('[class*=card-]') + ').length'))
console.log('cardText', String(await call('Array.from(document.querySelectorAll(' + JSON.stringify('[class*=card-]') + ')).map((e) => e.textContent).join("|")')).slice(0, 200))
await call('(() => { const ta = document.querySelector("textarea"); if (!ta) { return "no textarea" } const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(ta, "探测一下"); ta.dispatchEvent(new Event("input", { bubbles: true })); return "typed" })()')
await new Promise((r) => setTimeout(r, 400))
console.log('sendClicked', await call('(() => { const btns = Array.from(document.querySelectorAll("button")); const b = btns.find((x) => (x.getAttribute("aria-label") || "").indexOf("发送") >= 0 || (x.getAttribute("title") || "").indexOf("发送") >= 0); if (!b) { return "no send btn:" + btns.length } b.click(); return true })()'))
await new Promise((r) => setTimeout(r, 9000))
console.log('mockUrls', JSON.stringify(served))
console.log('databasesAfter', await call('indexedDB.databases().then((d) => d.map((x) => x.name + \'@\' + x.version).join(\';\'))'))
// [关掉：我留下的 IDB 连接会阻塞页面] console.log('storesAfter', await call('Promise.race([indexedDB.open(\'chat-demo\').then((db) => \'v\' + db.version + \' stores=\' + Array.from(db.objectStoreNames).sort().join(\',\')), new Promise((r) => setTimeout(() => r(\'TIMEOUT\'), 6000))])'))
// [关掉：我留下的 IDB 连接会阻塞页面] console.log('extractsStoreRows', await call('Promise.race([indexedDB.open(\'chat-demo\').then((db) => new Promise((res) => { try { const tx = db.transaction(\'extracts\', \'readonly\'); const q = tx.objectStore(\'extracts\').getAll(); q.onsuccess = () => res(JSON.stringify(q.result.map((r) => r.state + \'/\' + r.kind + \'/\' + r.chars))); tx.onerror = () => res(\'tx-error\') } catch (e) { res(\'THREW \' + e.name + \' \' + e.message) } })), new Promise((r) => setTimeout(() => r(\'TIMEOUT\'), 6000))])'))
console.log("bodyHasDocMark", JSON.stringify(bodies.map((b) => b.includes("【文档正文】"))))
console.log("bodyHasSentinel", JSON.stringify(bodies.map((b) => b.includes("图书借阅规则第七款-7QX4"))))
console.log('alerts', String(await call('Array.from(document.querySelectorAll("[role=alert],[class*=error],[class*=Error]")).map((e) => e.textContent).join(" | ")')).slice(0, 400))
console.log('body', String(await call('document.body.innerText')).replace(/\n+/g, ' / ').slice(0, 700))
console.log('extractStats', JSON.stringify(await call('window.__dsExtractStats ? { mode: window.__dsExtractStats.mode, attempts: window.__dsExtractStats.attempts, records: window.__dsExtractStats.records } : null')))
// 刷新一次：附件与抽取缓存应当从 IndexedDB 里回来（升级过的库也一样），并且不再重抽
await send('Page.reload', { ignoreCache: false })
await new Promise((r) => setTimeout(r, 6000))
console.log('afterReloadCards', String(await call('Array.from(document.querySelectorAll("[class*=card-]")).map((e) => e.textContent).join(String.fromCharCode(124))')).slice(0, 240))
console.log('afterReloadStats', JSON.stringify(await call('window.__dsExtractStats ? { mode: window.__dsExtractStats.mode, attempts: window.__dsExtractStats.attempts, records: window.__dsExtractStats.records } : null')))
console.log('afterReloadBody', String(await call('document.body.innerText')).replace(/\s+/g, ' ').slice(-300))
console.log('fullBody', String(await call('document.body.innerText')).replace(/\n+/g, ' | '))
console.log('sendDisabled', await call('(() => { const b = Array.from(document.querySelectorAll("button")).find((x) => (x.getAttribute("aria-label") || "").indexOf("发送") >= 0); return b ? { disabled: b.disabled, aria: b.getAttribute("aria-disabled"), cls: String(b.className).slice(0, 60) } : null })()'))
console.log('cards2', await call('Array.from(document.querySelectorAll(' + JSON.stringify('[class*=card-]') + ')).map((e) => String(e.textContent).slice(0, 40)).join(" || ")'))
sock.close()
browser.kill()
mock.close()
process.exit(0)
