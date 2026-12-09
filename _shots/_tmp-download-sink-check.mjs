/**
 * 下载围栏的离线验证（**不需要真浏览器**，Edge 起不来的会话也能跑）。
 *
 * 做法：把 _shots/attachment-viewer-e2e.mjs 里的 openBrowser **原样抠出来**执行，
 * 对面挂一个假 CDP 端点（HTTP /json/list + WebSocket），记录探针连上之后发出的每一条命令，
 * 断言第一条就是 Browser.setDownloadBehavior，且 downloadPath 指向 _shots/_download-sink。
 * 证明的是「真探针自己的连接路径里，围栏在导航与点击之前第一件事就发出去」，不是另写一份等价代码。
 *
 * 依赖：_shots/_tmp-pdfspike/node_modules/ws（spike 期临时装的）。
 * 跑法：node _shots/_tmp-download-sink-check.mjs   （退出码 0 = 通过）
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SHOTS = path.dirname(fileURLToPath(import.meta.url))
const { WebSocketServer } = await import(new URL('./_tmp-pdfspike/node_modules/ws/wrapper.mjs', import.meta.url).href)
const { silenceDownloads, downloadSinkPath } = await import(new URL('./cdp-download-sink.mjs', import.meta.url).href)

const sink = downloadSinkPath()
const commands = []

// ---------- 假 CDP 端点 ----------
let PORT = 0
const wss = new WebSocketServer({ noServer: true })
wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw))
    if (message.method) {
      commands.push({ method: message.method, params: message.params })
    }
    socket.send(JSON.stringify({ id: message.id, result: {} }))
  })
})
const server = http.createServer((req, res) => {
  const body = JSON.stringify([
    {
      type: 'page',
      id: 'MOCK',
      title: 'mock',
      url: 'about:blank',
      webSocketDebuggerUrl: 'ws://127.0.0.1:' + PORT + '/devtools/page/MOCK', // PORT 在 listen 之后回填
    },
  ])
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
PORT = server.address().port
server.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request))
})

// ---------- 抠出探针里的 openBrowser ----------
const src = fs.readFileSync(path.join(SHOTS, 'attachment-viewer-e2e.mjs'), 'utf8')
const start = src.indexOf('const openBrowser = ')
if (start < 0) {
  console.error('FAIL: 在探针里找不到 openBrowser')
  process.exit(1)
}
const bodyStart = src.indexOf('async (', start)
// 函数体到第一个顶格的 } 为止（探针是顶层 const，闭合花括号在 0 列）
const bodyEnd = src.indexOf('\n}', bodyStart)
const fnSource = src.slice(bodyStart, bodyEnd + 2)

// 浏览器换成 cmd.exe：spawn 会成功（参数不认识只是立刻退出），探针只管轮询调试端口，
// 谁在应答它并不关心 —— 应答的是上面那个假 CDP 端点
const CMD = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe'
const OUT = SHOTS
const result = { shots: [] }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const openBrowser = await new Function(
  'spawn',
  'path',
  'OUT',
  'EDGE',
  'sleep',
  'writeFileSync',
  'result',
  'silenceDownloads',
  'return (' + fnSource + ')'
)(spawn, path, OUT, CMD, sleep, () => {}, result, silenceDownloads)

const opened = await openBrowser('_tmp-download-sink-profile', PORT, 'mock-ua')
await sleep(200)

// ---------- 断言 ----------
const failures = []
const first = commands[0]
if (!first || first.method !== 'Browser.setDownloadBehavior') {
  failures.push('第一条 CDP 命令不是 Browser.setDownloadBehavior，实际是：' + JSON.stringify(first))
}
const p = (first && first.params) || {}
if (p.behavior !== 'allow') {
  failures.push('behavior 应为 allow，实际 ' + p.behavior)
}
if (p.eventsEnabled !== false) {
  failures.push('eventsEnabled 应为 false，实际 ' + p.eventsEnabled)
}
if (!p.downloadPath || path.normalize(p.downloadPath) !== path.normalize(sink)) {
  failures.push('downloadPath 不是下载池目录：' + p.downloadPath + ' ≠ ' + sink)
}
if (!fs.existsSync(sink)) {
  failures.push('下载池目录没被创建：' + sink)
}

console.log('假 CDP 收到的命令序列：', commands.map((c) => c.method).join(' → '))
console.log('第一条参数：', JSON.stringify(p))
console.log('下载池：', sink)
if (failures.length > 0) {
  console.error('FAIL:')
  failures.forEach((line) => console.error('  - ' + line))
} else {
  console.log('PASS: 探针一连上 CDP 就把下载钉进 ' + sink)
}
try {
  opened.browser.kill()
} catch {}
wss.close()
server.close()
process.exit(failures.length > 0 ? 1 : 0)
