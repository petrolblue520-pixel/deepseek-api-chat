import { spawn } from 'node:child_process'
import path from 'node:path'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const base = ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check']
const sets = {
  'A cdp-check 同款': ['--window-size=390,844'],
  'B +allow-file-access': ['--allow-file-access-from-files'],
  'C +mute-audio': ['--mute-audio'],
  'D 两个都加（=探针现在）': ['--allow-file-access-from-files','--mute-audio'],
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let port = 9650
for (const [label, extra] of Object.entries(sets)) {
  port += 1
  const udd = path.join('_shots', '_bisect-' + port)
  const args = [...base, ...extra, '--remote-debugging-port=' + port, '--user-data-dir=' + udd, 'about:blank']
  const p = spawn(EDGE, args, { stdio: 'ignore' })
  let code = null
  p.on('exit', (c) => { code = c })
  let up = false
  for (let i = 0; i < 16 && !up; i += 1) {
    try { const l = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json()); up = l.some((x) => x.type === 'page') } catch {}
    if (!up) await sleep(400)
  }
  console.log((up ? 'OK   ' : 'FAIL ') + label + '   端口=' + port + '  提前退出码=' + code)
  try { p.kill('SIGKILL') } catch {}
  await sleep(600)
}
process.exit(0)