
import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = spawn(EDGE, ['--headless=new','--disable-gpu','--no-first-run','--allow-file-access-from-files','--remote-debugging-port=9295','--user-data-dir=' + path.join(OUT,'ui-diag-profile-' + Date.now()),'about:blank'], { stdio: 'ignore' })
let target = null
for (let i = 0; i < 60 && !target; i += 1) {
  try { const r = await fetch('http://127.0.0.1:9295/json/list'); target = (await r.json()).find((x) => x.type === 'page') } catch {}
  if (!target) await sleep(500)
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
let nextId = 0
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } })
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
const send = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: PAGE })
await sleep(5000)
const UI =
  '(() => {' +
  '  const text = document.body.innerText || "";' +
  '  const alert = document.querySelector("[role=alert]");' +
  '  return {' +
  '    alert: alert ? (alert.innerText || "").trim() : null,' +
  '    textarea: document.querySelector("textarea") ? document.querySelector("textarea").value : null,' +
  '    previews: document.querySelectorAll("img[src^=\'blob:\'"]' + ').' + 'length,' +
  '    sawImage: text.indexOf("SCHOOL_SAW_IMAGE") >= 0,' +
  '  }' +
  '})()'
const msg = await send('Runtime.evaluate', { expression: UI, returnByValue: true, awaitPromise: true })
console.log('RAW', JSON.stringify(msg).slice(0, 700))
const simple = await send('Runtime.evaluate', { expression: '({ a: 1, b: document.querySelectorAll("textarea").length })', returnByValue: true })
console.log('SIMPLE', JSON.stringify(simple).slice(0, 300))
ws.close()
browser.kill()
process.exit(0)
