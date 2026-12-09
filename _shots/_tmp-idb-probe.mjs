import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
const ROOT = "E:/work111/_________computer/code/deepseek手机版api版"
const fileUrl = (p) => 'file:///' + p.split(String.fromCharCode(92)).join('/')
const APP = fileUrl(join(ROOT, "DeepSeek-API-网页版.html"))
const SEED = fileUrl(join(ROOT, "_shots/_tmp-idb-seed.html"))
const DOCX = join(ROOT, "official-chat-demo/_test/fixtures/report.docx")
const CDP = 9471
const profile = mkdtempSync(join(tmpdir(), "ds-idb-probe-"))
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=" + CDP, "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let ws = null
const pending = new Map()
const events = []
let seq = 0
const send = (method, params) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params: params || {} })) })
const call = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  const res = r.result || {}
  if (res.exceptionDetails) console.log("EVAL-THREW", JSON.stringify(res.exceptionDetails.exception?.description || res.exceptionDetails.text).slice(0, 240))
  if (res.result && res.result.subtype === "error") console.log("EVAL-ERROR", JSON.stringify(res.result.description).slice(0, 240))
  return res.result ? res.result.value : null
}
const list = async () => (await (await fetch("http://127.0.0.1:" + CDP + "/json/list")).json())
for (let i = 0; i < 80; i += 1) {
  const page = (await list().catch(() => [])).find((t) => t.type === "page")
  if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej }); break }
  await sleep(400)
}
if (!ws) throw new Error("连不上 CDP")
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id) }
  if (msg.method === "Runtime.consoleAPICalled" && (msg.params.type === "error" || msg.params.type === "warning")) {
    events.push(msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 180))
  }
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") events.push("log.error: " + msg.params.entry.text.slice(0, 180))
}
await send("Runtime.enable")
await send("Log.enable")
await send("Page.enable")
const dbs = 'indexedDB.databases().then((d) => d.map((x) => x.name + "@" + x.version).join(";"))'
const stores = 'Promise.race([indexedDB.open("chat-demo").then((db) => "v" + db.version + " stores=" + Array.from(db.objectStoreNames).sort().join(",")).catch((e) => "OPEN-ERROR " + e.name + " " + e.message), new Promise((r) => setTimeout(() => r("TIMEOUT"), 6000))])'
const readExtracts = 'Promise.race([indexedDB.open("chat-demo").then((db) => new Promise((res) => { try { const tx = db.transaction("extracts", "readwrite"); const st = tx.objectStore("extracts"); st.put({ id: "probe-write", state: "ok", kind: "probe", text: "x", chars: 1, truncated: false, createdAt: Date.now() }); const q = st.getAll(); q.onsuccess = () => res(JSON.stringify(q.result.map((r) => r.state + "/" + r.kind + "/" + r.chars))); tx.onerror = () => res("tx-error") } catch (e) { res("THREW " + e.name + " " + e.message) } })), new Promise((r) => setTimeout(() => r("TIMEOUT"), 6000))])'

// 1) 先造一个 1.3 时代的旧库（version 11，没有 extracts）
await send("Page.navigate", { url: SEED })
await sleep(2500)
console.log("seedDone", await call("window.__seedDone || null"))
console.log("databasesBefore", await call(dbs))

// 2) 打开新包：升级会不会建出 extracts、有没有被 catch 吞掉的错误
await send("Page.navigate", { url: APP })
await sleep(7000)
console.log("databasesAfter", await call(dbs))
console.log("storesAfter", await call(stores))
console.log("extractsReadAfterBoot", await call(readExtracts))
console.log("bootExtractStats", JSON.stringify(await call("window.__dsExtractStats || null")))

// 3) 在这台「旧库设备」上真的挑一份 docx：抽完之后 extracts 里到底有没有写进去
const doc = (await send("DOM.getDocument")).root.nodeId
const q = await send("DOM.querySelector", { nodeId: doc, selector: "input[type=file]" })
if (!q.nodeId) throw new Error("页面上找不到文件输入框（可能停在设置/引导页）")
await send("DOM.setFileInputFiles", { files: [DOCX], nodeId: q.nodeId })
await sleep(6000)
console.log("oldRecordSurvived", 'Promise.race([indexedDB.open("chat-demo").then((db) => new Promise((res) => { const tx = db.transaction("sessions", "readonly"); const q = tx.objectStore("sessions").get("seed-session"); q.onsuccess = () => res(JSON.stringify(q.value ? q.value.title : null)); q.onerror = () => res("get-error") })), new Promise((r) => setTimeout(() => r("TIMEOUT"), 6000))])')
console.log("extractStats", JSON.stringify(await call("window.__dsExtractStats || null")))
console.log("extractsAfterPick", await call(readExtracts))
console.log("storesEnd", await call(stores))
console.log("sessionsInDb", 'Promise.race([indexedDB.open("chat-demo").then((db) => new Promise((res) => { try { const tx = db.transaction("sessions", "readonly"); const q = tx.objectStore("sessions").getAllKeys(); q.onsuccess = () => res(JSON.stringify(q.result)); tx.onerror = () => res("tx-error"); db.close() } catch (e) { res("THREW " + e.name) } })), new Promise((r) => setTimeout(() => r("TIMEOUT"), 8000))])'.then(async (e) => await call(e)))
console.log("events", JSON.stringify(events.slice(0, 10), null, 1))
ws.close()
edge.kill()
console.log("profileKept", profile)
