import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function tryIt(label, extra, port) {
  const udd = path.join(process.cwd(), '_shots', '_f' + port + '-' + Date.now())
  const errFile = path.join('_shots', '_edge-stderr-' + port + '.txt')
  const fd = fs.openSync(errFile, 'w')
  const args = ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check', ...extra, '--remote-debugging-port=' + port, '--user-data-dir=' + udd, 'about:blank']
  const p = spawn(EDGE, args, { stdio: ['ignore', fd, fd] })
  let code = 'still-running'
  p.on('exit', (c) => { code = c })
  let up = false
  for (let i = 0; i < 16 && !up; i += 1) {
    try { const l = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json()); up = l.some((x) => x.type === 'page') } catch {}
    if (!up) await sleep(400)
  }
  console.log((up ? 'OK   ' : 'FAIL ') + label.padEnd(26) + ' exit=' + code)
  try { p.kill('SIGKILL') } catch {}
  await sleep(1000)
  fs.closeSync(fd)
}
await tryIt('A 无 window-size（探针形状）', [], 9671)
await tryIt('B +allow-file-access', ['--allow-file-access-from-files'], 9672)
await tryIt('C +mute-audio', ['--mute-audio'], 9673)
await tryIt('D 两个都加（=探针全套）', ['--allow-file-access-from-files','--mute-audio'], 9674)
process.exit(0)