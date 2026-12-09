import { statSync as sizeOf, writeFileSync as writeResult } from "node:fs"
﻿
// ===== 一次性探针（只读现有产物，不构建）：pending 竞态 / 超限截断 / 干净刷新 =====
const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp, hugeSize: sizeOf(HUGE).size }
await sleep(5000)

// 挑文件后一秒都不等，立刻打字、立刻按发送（真人就这么干）
const beforePick = log.length
const docNode = await send("DOM.getDocument", { depth: -1 })
const inputNode = await send("DOM.querySelector", { nodeId: docNode.result.root.nodeId, selector: "input[type=file]" })
const t0 = Date.now()
await send("DOM.setFileInputFiles", { files: [HUGE], nodeId: inputNode.result.nodeId })
const statsAtPick = await evaluate(STATS)
const uiAtPick = await evaluate(UI)
await typeText("请把正文最后一段原样复述")
const tClick = Date.now()
const sendBtnState = await evaluate('(() => { const b = Array.from(document.querySelectorAll("button")).find((x) => (x.getAttribute("aria-label") || "").indexOf("发送") >= 0); return b ? { disabled: b.disabled, aria: b.getAttribute("aria-disabled"), cls: String(b.className).slice(0, 40) } : null })()')
result.pickToSendMs = tClick - t0
result.statsAtPick = statsAtPick
result.uiAtPick = JSON.stringify(uiAtPick)
result.sendBtnState = sendBtnState
result.clicked = await clickButton("发送")
result.statsAtClick = await evaluate(STATS)
await sleep(18000)
result.uiAfterSend = JSON.stringify(await evaluate(UI))
result.statsAfter = await evaluate(STATS)
result.counts1 = countsFrom(beforePick)
// 关键补充：pending 时那一轮如果真被派给了官方，那条官方请求里到底带了什么
result.officialBodiesInRound = log.slice(beforePick).filter((e) => e.url.includes("/official/anthropic/v1/messages")).map((e) => ({
  length: String(e.body).length,
  hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0,
  hasHeadSentinel: String(e.body).indexOf("HEAD_SENTINEL_9F2K") >= 0,
  hasFileBlock: String(e.body).indexOf("\"type\":\"document\"") >= 0 || String(e.body).indexOf("\"type\": \"document\"") >= 0 || String(e.body).indexOf("file_id") >= 0,
  snippet: String(e.body).slice(0, 500),
}))
const mark = (b) => ({
  hasHead: String(b).indexOf("HEAD_SENTINEL_9F2K") >= 0,
  hasTail: String(b).indexOf("TAIL_SENTINEL_9F2K") >= 0,
  hasDocBlock: String(b).indexOf("【文档正文】") >= 0,
  length: String(b).length,
})
const bodies1 = schoolBodies()
result.bodyMarks1 = bodies1.map(mark)
const withBlock = bodies1.filter((b) => String(b).indexOf("【文档正文】") >= 0)
result.middleSnippet = withBlock.map((b) => String(b).slice(4200, 4340))
await shot("pending-01-after-send")

// 抽完之后点「重新生成」：第二轮必须带截断后的正文
const beforeRegen = log.length
await clickButton("重新生成")
await sleep(12000)
result.counts2 = countsFrom(beforeRegen)
result.bodyMarks2 = log.slice(beforeRegen).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => mark(e.body))
result.uiAfterRegen = JSON.stringify(await evaluate(UI))
result.statsAfterRegen = await evaluate(STATS)
await shot("pending-02-after-regen")

// 干净刷新：会话、附件、正文还在不在；再追问一轮
await send("Page.reload", { ignoreCache: false })
await sleep(7000)
result.afterReloadUI = JSON.stringify(await evaluate(UI))
result.afterReloadStats = await evaluate(STATS)
result.sessionsInDb = await evaluate('(async () => { try { const db = await new Promise((res, rej) => { const r = indexedDB.open("chat-demo"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) }); const keys = await new Promise((res) => { const q = db.transaction("sessions", "readonly").objectStore("sessions").getAllKeys(); q.onsuccess = () => res(q.result) }); const out = { version: db.version, stores: Array.from(db.objectStoreNames).join(","), sessions: keys }; db.close(); return JSON.stringify(out) } catch (e) { return "ERR " + (e && (e.name || e.message)) } })()')
result.extractsInDb = await evaluate('(async () => { try { const db = await new Promise((res, rej) => { const r = indexedDB.open("chat-demo"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) }); const rows = await new Promise((res) => { const q = db.transaction("extracts", "readonly").objectStore("extracts").getAll(); q.onsuccess = () => res(q.result.map((r) => r.state + "/" + r.kind + "/" + r.chars)) }); const out = { extracts: rows }; db.close(); return JSON.stringify(out) } catch (e) { return "ERR " + (e && (e.name || e.message)) } })()')
await shot("pending-03-after-reload")
const beforeAsk2 = log.length
await typeText("那第一段呢？")
await clickButton("发送")
await sleep(12000)
result.countsFollowUp = countsFrom(beforeAsk2)
result.followUpBodies = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => mark(e.body))
result.allSchoolBodyLengths = schoolBodies().map((b) => String(b).length)
result.followUpBodyTexts = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => String(e.body).slice(0, 700))
result.historyEcho = log.slice(beforeAsk2).filter((e) => e.url.includes("/school/v1/chat/completions")).map((e) => ({
  hasPreviousQuestion: String(e.body).indexOf("请把正文最后一段原样复述") >= 0,
  hasAssistantReply: String(e.body).indexOf("SCHOOL_DOC_TEXT") >= 0 || String(e.body).indexOf("OFFICIAL_DOC_DONE") >= 0,
  hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0,
}))
result.followUpUI = JSON.stringify(await evaluate(UI)).slice(0, 1400)
const docNode2 = await send("DOM.getDocument", { depth: -1 })
const input2 = await send("DOM.querySelector", { nodeId: docNode2.result.root.nodeId, selector: "input[type=file]" })
await send("DOM.setFileInputFiles", { files: [HUGE], nodeId: input2.result.nodeId })
await sleep(20000)
result.cardAfterFullExtract = JSON.stringify(await evaluate(UI))
result.statsAfterFullExtract = await evaluate(STATS)
result.consoleErrors = consoleErrors()
writeResult(path.join(OUT, "pending-probe-result.json"), JSON.stringify(result, null, 1), "utf8")
console.log("RESULT_WRITTEN")
console.log("pickToSendMs", result.pickToSendMs, "counts1", JSON.stringify(result.counts1))
await send("Browser.close").catch(() => {})
mock.close()
process.exit(0)
