import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const base = ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--window-size=390,844']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function tryIt(label, udd, port) {
  const errFile = path.join('_shots', '_edge-stderr-' + port + '.txt')
  const fd = fs.openSync(errFile, 'w')
  const args = [...base, '--remote-debugging-port=' + port, '--user-data-dir=' + udd, 'about:blank']
  const p = spawn(EDGE, args, { stdio: ['ignore', fd, fd] })
  let code = 'still-running'
  p.on('exit', (c) => { code = c })
  let up = false
  for (let i = 0; i < 16 && !up; i += 1) {
    try { const l = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json()); up = l.some((x) => x.type === 'page') } catch {}
    if (!up) await sleep(400)
  }
  console.log((up ? 'OK   ' : 'FAIL ') + label + ' exit=' + code + ' udd=' + udd)
  try { p.kill('SIGKILL') } catch {}
  await sleep(1200)
  fs.closeSync(fd)
  const txt = fs.readFileSync(errFile, 'utf8').trim()
  console.log('     Edge stderr: ' + (txt ? txt.slice(0, 300).replace(/s+/g, ' ') : '（空）'))
  return up
}
await tryIt('E 绝对路径+全新 profile', path.join(process.cwd(), '_shots', '_e1-' + Date.now()), 9661)
await tryIt('F 绝对路径+复用已存在的 cdp-profile', path.join(process.cwd(), '_shots', 'cdp-profile'), 9662)
process.exit(0)