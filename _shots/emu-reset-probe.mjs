
import { spawn } from 'node:child_process'
import path from 'node:path'
const EDGE = path.join('C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
const CDP = 9309
const PROFILE = path.join('E:/work111/_________computer/code/deepseek手机版api版/_shots', 'emu-reset-profile-' + Date.now())
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = spawn(EDGE, ['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=' + CDP,'--user-data-dir=' + PROFILE,'about:blank'], { stdio: ['ignore','ignore','ignore'] })
let ws = null
let send = null
let target = null
let lastErr = null
for (let i = 0; i < 60 && !target; i += 1) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/list'); const list = await r.json(); console.log('list#' + i + ' ' + JSON.stringify(list.map((t) => t.type + ':' + String(t.url).slice(0, 30)))); target = list.find((t) => t.type === 'page') } catch (e) { lastErr = e; await sleep(500) } }
if (!target) { console.log('NO TARGET; lastErr=' + String(lastErr)); process.exit(1) }
ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map(); let id = 0
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } })
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
send = (method, params) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params: params || {} })) })
const evaluate = async (expr) => { const m = await send('Runtime.evaluate', { expression: expr, returnByValue: true }); return m.result && m.result.result ? m.result.result.value : null }
const read = () => evaluate('JSON.stringify({ w: window.innerWidth, coarse: matchMedia("(hover: none) and (pointer: coarse)").matches, fine: matchMedia("(pointer: fine)").matches, hover: matchMedia("(hover: hover)").matches, mtp: navigator.maxTouchPoints })')
await send('Page.enable')
await send('Page.navigate', { url: 'about:blank' })
await sleep(600)
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] })
await sleep(300)
console.log('TOUCH   ', await read())
// 变体1：只关 touch + metrics false
await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false })
await send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 0 })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }] })
await sleep(300)
console.log('A 直接改', await read())
// 变体2：先清空 features 再设
await send('Emulation.setEmulatedMedia', { features: [] })
await sleep(200)
console.log('B 清空后', await read())
await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }] })
await sleep(200)
console.log('C media=screen', await read())
await send('Emulation.clearDeviceMetricsOverride')
await sleep(200)
console.log('D 清 metrics', await read())
ws.close(); browser.kill()
process.exit(0)
