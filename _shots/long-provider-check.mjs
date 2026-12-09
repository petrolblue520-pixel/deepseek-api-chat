/* 长文本服务商浏览器级验证：新装列表 / schema2 老配置升级 / 默认仍是官方。
   一条命令跑完，打印 RESULT ok 或 RESULT fail:原因。CHECK_PORT 默认 8098，CDP_PORT 默认 9226 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DEMO = path.join(ROOT, 'official-chat-demo')
const PORT = Number(process.env.CHECK_PORT || 8098)
const CDP_PORT = Number(process.env.CDP_PORT || 9226)
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const URL_BASE = 'http://127.0.0.1:' + PORT + '/'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = { ok: false, notes: [], fresh: null, migrated: null, consoleErrors: [], checks: [] }

/* 第二版老配置：官方有 Key、学校还自认为能看图、没有长文本、schema=2、当前用的是学校 */
const SEED = [
  'var p = [',
  '{ id: "deepseek-official", name: "official", protocol: "anthropic", baseUrl: "https://api.deepseek.com", apiKey: "sk-official-legacy", models: ["deepseek-flash"], model: "deepseek-flash", search: true, vision: true, thinking: false, params: {}, builtin: true },',
  '{ id: "school", name: "school", protocol: "openai", baseUrl: "https://gateway.example.com/v1", apiKey: "sk-school", models: ["deepseek-flash"], model: "deepseek-flash", search: false, vision: true, thinking: false, params: {}, builtin: true }',
  '];',
  'localStorage.clear();',
  'localStorage.setItem("chat-demo:providers-schema", "2");',
  'localStorage.setItem("chat-demo:active-provider", "school");',
  'localStorage.setItem("chat-demo:providers", JSON.stringify(p));',
  'seeded',
].join(' ')

const READ = [
  'var list = JSON.parse(localStorage.getItem("chat-demo:providers") || "[]");',
  'JSON.stringify({',
  '  schema: localStorage.getItem("chat-demo:providers-schema"),',
  '  active: localStorage.getItem("chat-demo:active-provider"),',
  '  providers: list.map(function (item) {',
  '    return { id: item.id, protocol: item.protocol, baseUrl: item.baseUrl, apiKey: item.apiKey, vision: item.vision, delegateId: item.delegateId || null }',
  '  })',
  '})',
].join(' ')

const main = async () => {
  let server = null
  try {
    await fetch(URL_BASE, { signal: AbortSignal.timeout(1500) })
    report.notes.push('reuse ' + URL_BASE)
  } catch {
    server = spawn(process.execPath, ['serve.mjs', String(PORT)], { cwd: DEMO, stdio: 'ignore' })
    report.notes.push('spawned serve.mjs ' + PORT)
    await sleep(2500)
  }
  // 每次都要干净配置目录，否则上一轮留下的 localStorage 会让「全新安装」这一路失真
  const profile = path.join(HERE, 'cdp-profile-longctx')
  rmSync(profile, { recursive: true, force: true })
  const browser = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profile,
    '--window-size=390,844', 'about:blank',
  ], { stdio: 'ignore' })
  const cleanup = () => {
    try { browser.kill() } catch {}
    if (server) { try { server.kill() } catch {} }
  }
  let target = null
  for (let i = 0; i < 80 && !target; i += 1) {
    try {
      const res = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
      target = (await res.json()).find((item) => item.type === 'page')
    } catch {}
    if (!target) { await sleep(400) }
  }
  if (!target) {
    cleanup()
    console.log(JSON.stringify(report))
    console.log('RESULT fail:browser-unavailable')
    process.exitCode = 1
    return
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  const pending = new Map()
  let nextId = 0
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params.exceptionDetails
      report.consoleErrors.push(String((detail.exception && detail.exception.description) || detail.text).slice(0, 200))
    }
  })
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
  const send = (method, params) => new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params: params || {} }))
  })
  const evaluate = async (expression) => {
    const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    const result = message.result && message.result.result
    return result ? result.value : (message.result ? null : null)
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })

  await send('Page.navigate', { url: URL_BASE })
  await sleep(3500)
  report.fresh = JSON.parse((await evaluate(READ)) || '{}')
  report.freshText = await evaluate('document.body.innerText.slice(0, 3000)')

  await evaluate(SEED)
  await send('Page.navigate', { url: URL_BASE })
  await sleep(3500)
  report.migrated = JSON.parse((await evaluate(READ)) || '{}')
  cleanup()

  const fresh = report.fresh
  const migrated = report.migrated
  const ids = (fresh.providers || []).map((item) => item.id).join(',')
  const longFresh = (fresh.providers || [])[1] || {}
  const longMigrated = (migrated.providers || [])[1] || {}
  const schoolMigrated = (migrated.providers || []).find((item) => item.id === 'school') || {}
  const expect = (pass, label) => { report.checks.push({ label, pass: !!pass }) }
  // 新装的默认服务商只在内存里（没改动就不落盘），所以这一路看界面而不是看 localStorage
  const text = String(report.freshText || '')
  expect(text.indexOf('DeepSeek 官方') >= 0, 'fresh screen shows official as current: ' + text.slice(0, 60))
  expect(text.indexOf('DeepSeek 长文本 · ') < 0, 'fresh screen does not default to the long provider')
  expect(ids === '' || ids === 'deepseek-official,deepseek-long,school', 'fresh storage either untouched or already 3 providers: ' + ids)
  expect(fresh.schema === '4', 'fresh schema written as 4 = ' + fresh.schema)
  expect((migrated.providers || []).length === 3, 'v2 config gains long provider = ' + (migrated.providers || []).length)
  expect(longMigrated.id === 'deepseek-long', 'long inserted right after official')
  expect(longMigrated.apiKey === 'sk-official-legacy', 'official key copied to long on upgrade')
  expect(migrated.active === 'school', 'upgrade keeps current provider = ' + migrated.active)
  // 第四版：学校集群（CSU 网关的千问系模型自带视觉）迁移后图片输入是打开的
  expect(schoolMigrated.vision === true, 'school vision migrated ON (schema 4)')
  expect(migrated.schema === '4', 'schema upgraded to 4 = ' + migrated.schema)
  report.ok = report.checks.every((item) => item.pass)
  console.log(JSON.stringify(report, null, 2))
  console.log(report.ok ? 'RESULT ok' : 'RESULT fail:assertions')
  if (!report.ok) { process.exitCode = 1 }
}

main().catch((error) => {
  console.log(JSON.stringify(report))
  console.log('RESULT fail:' + (error && error.message ? error.message : String(error)))
  process.exitCode = 1
})
