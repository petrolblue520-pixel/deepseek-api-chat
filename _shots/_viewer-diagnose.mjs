// 一次性诊断：注入的会话到底有没有渲染、点附件后查看器处于什么状态
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { existsSync } from 'node:fs'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const FIX = path.join(OUT, 'viewer-fixtures')
const PORT = 9281
const SERVE = 9918
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const MIME = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.docx': 'application/octet-stream', '.zip': 'application/zip' }
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0])
  let file = null
  if (url === '/') { file = path.join(ROOT, 'DeepSeek-API-网页版.html') }
  else if (url.startsWith('/fixtures/')) { file = path.join(FIX, url.slice(10)) }
  if (!file || !existsSync(file)) { res.writeHead(404); res.end('no'); return }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((r) => server.listen(SERVE, '127.0.0.1', r))
const PAGE = 'http://127.0.0.1:' + SERVE + '/'

const browser = spawn(EDGE, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--allow-file-access-from-files','--remote-debugging-port=' + PORT,'--user-data-dir=' + path.join(OUT, 'viewer-diagnose-profile'),'about:blank'], { stdio: 'ignore' })
let page = null
for (let i = 0; i < 80 && !page; i += 1) {
  try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/list'); page = (await r.json()).find((x) => x.type === 'page') } catch {}
  if (!page) { await sleep(500) }
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
ws.addEventListener('message', (raw) => {
  const m = JSON.parse(raw.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } else if (m.method) { events.push(m) }
})
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
const send = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
const evaluate = async (expression) => {
  const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (m.result && m.result.exceptionDetails) { return { __error: m.result.exceptionDetails.text, detail: JSON.stringify(m.result.exceptionDetails.exception || {}).slice(0, 400) } }
  return m.result && m.result.result ? m.result.result.value : undefined
}
const call = (fn, arg) => evaluate('(' + fn.toString() + ')(' + JSON.stringify(arg === undefined ? null : arg) + ')')
await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable'); await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })

await send('Page.navigate', { url: PAGE })
await sleep(5000)
const dbs = await call(async () => (indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name + '@' + d.version) : ['unsupported']))
const seed = [
  'localStorage.setItem("chat-demo:providers", ' + JSON.stringify(JSON.stringify([{ id: 'e2e', name: 'E2E', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:' + SERVE + '/mock', apiKey: 'sk', models: ['m'], model: 'm', search: false, vision: true, thinking: false, params: {}, builtin: true }])) + ');',
  'localStorage.setItem("chat-demo:active-provider", "e2e");',
  'localStorage.setItem("chat-demo:providers-schema", "4");',
  'localStorage.setItem("chat-demo:locale", "zh-CN");',
  'localStorage.setItem("chat-demo:theme-preference", "light");',
].join(String.fromCharCode(10))
await call(async () => { await new Promise((r) => { const q = indexedDB.deleteDatabase('chat-demo'); q.onsuccess = r; q.onerror = r; q.onblocked = r; setTimeout(r, 4000) }); return true })
await send('Page.navigate', { url: PAGE })
await sleep(3500)
await evaluate(seed)
await send('Page.navigate', { url: PAGE })
await sleep(4000)

const png = readFileSync(path.join(FIX, '红色方块.png')).toString('base64')
const png2 = readFileSync(path.join(FIX, '很长的截图.png')).toString('base64')
const inject = await call(async (data) => {
  const bytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i += 1) { u[i] = s.charCodeAt(i) } return u }
  const db = await new Promise((res, rej) => { const q = indexedDB.open('chat-demo'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error) })
  const stores = ['sessions', 'sessionSummaries', 'files']
  const names = Array.from(db.objectStoreNames)
  const tx = db.transaction(stores, 'readwrite')
  tx.objectStore('files').put({ id: 'f1', blob: new Blob([bytes(data.png)], { type: 'image/png' }) })
  tx.objectStore('files').put({ id: 'f2', blob: new Blob([bytes(data.png2)], { type: 'image/png' }) })
  const now = Date.now()
  const session = { id: 'diag-session', title: '诊断会话', createdAt: now, updatedAt: now, rootMessageId: 'u1', messages: [
    { id: 'u1', role: 'user', parentId: null, content: '诊断提问', createdAt: now, files: [
      { id: 'f1', serverId: null, name: '红色方块.png', size: 1575, isImage: true, mimeType: 'image/png' },
      { id: 'f2', serverId: null, name: '很长的截图.png', size: 169389, isImage: true, mimeType: 'image/png' }] },
    { id: 'a1', role: 'assistant', parentId: 'u1', createdAt: now + 1, model: null, prefix: true, status: 'done', blocks: [{ type: 'text', text: '诊断回答' }] },
  ] }
  tx.objectStore('sessions').put(session)
  tx.objectStore('sessionSummaries').put({ id: 'diag-session', title: '诊断会话', createdAt: now, updatedAt: now, fileIds: ['f1', 'f2'] })
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error) })
  const back = await new Promise((res) => { const q = db.transaction('sessions').get('diag-session'); q.onsuccess = () => res(q.result) })
  db.close()
  return { stores: names, wrote: !!back, messages: back ? back.messages.length : 0 }
}, { png, png2 })

await send('Page.navigate', { url: PAGE })
await sleep(5000)
const dump = await call(() => ({
  anchors: Array.from(document.querySelectorAll('a[href]')).map((a) => String(a.getAttribute('href')).slice(0, 14) + ' target=' + a.getAttribute('target') + ' title=' + a.getAttribute('title')),
  imgs: Array.from(document.querySelectorAll('img')).map((i) => String(i.src).slice(0, 14) + ' alt=' + i.alt + ' w=' + i.naturalWidth),
  body: document.body.innerText.replace(/\n+/g, ' | ').slice(0, 700),
}))
const clicked = await call(() => {
  const hit = Array.from(document.querySelectorAll('a[title]')).find((a) => String(a.getAttribute('title')).includes('红色方块'))
  if (!hit) { return { found: false } }
  hit.click()
  return { found: true, href: String(hit.getAttribute('href')).slice(0, 16) }
})
await sleep(2500)
const probe = await call(() => {
  const root = document.querySelector('[data-viewer="root"]')
  const img = root ? root.querySelector('img[data-viewer="image"]') : null
  return {
    open: !!root,
    mode: root ? (root.querySelector('[data-viewer="pane"]') || {}).getAttribute?.('data-viewer-mode') : null,
    name: root ? (root.querySelector('[data-viewer="name"]') || {}).textContent : null,
    meta: root ? (root.querySelector('[data-viewer="meta"]') || {}).textContent : null,
    reason: root ? (root.querySelector('[data-viewer="reason"]') || {}).textContent : null,
    hint: root ? (root.querySelector('[data-viewer="hint"]') || {}).textContent : null,
    img: img ? { nw: img.naturalWidth, src: String(img.src).slice(0, 16) } : null,
    overlayText: root ? root.innerText.replace(/\n+/g, ' | ').slice(0, 220) : null,
  }
})
const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')).map((e) => (e.method === 'Log.entryAdded' ? e.params.entry.text : JSON.stringify(e.params.exceptionDetails).slice(0, 300))).slice(0, 8)
const out = { dbs, inject, dump, clicked, probe, errors }
writeFileSync(path.join(OUT, '_viewer-diagnose.json'), JSON.stringify(out, null, 2), 'utf8')
console.log(JSON.stringify(out, null, 1))
ws.close()
browser.kill()
server.close()
process.exit(0)
