import { statSync as sizeOf, writeFileSync as writeResult } from "node:fs"

// ===== 修完之后的验收 A / C（B 用更大的样本单独跑）=====
const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp, hugeSize: sizeOf(HUGE).size }
const pickNow = async (file) => {
  const doc = await send("DOM.getDocument", { depth: -1 })
  const input = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "input[type=file]" })
  await send("DOM.setFileInputFiles", { files: [file], nodeId: input.result.nodeId })
}
const pollExtract = async (ms) => {
  const t0 = Date.now()
  for (let i = 0; i < Math.ceil((ms || 40000) / 500); i += 1) {
    const s = await evaluate(STATS)
    const rec = String((s.records || [])[0] || "")
    if (rec && rec.indexOf("pending/") !== 0) {
      return { doneMs: Date.now() - t0, record: rec }
    }
    await sleep(500)
  }
  return { doneMs: -1, record: "still-pending" }
}
const marks = (entries) => entries.map((e) => ({
  url: e.url.replace("http://127.0.0.1:" + MOCK_PORT, ""),
  method: e.method || null,
  length: String(e.body).length,
  hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0,
  hasHead: String(e.body).indexOf("HEAD_SENTINEL_9F2K") >= 0,
  has7QX4: String(e.body).indexOf("7QX4") >= 0,
  hasFileId: String(e.body).indexOf("file_id") >= 0,
}))

// ---------- A：挑完立刻发送（pending 竞态的正解）----------
const beforeA = log.length
const tA = Date.now()
await pickNow(HUGE)
await typeText("请把正文最后一段原样复述")
const clickA = Date.now() - tA
await clickButton("发送")
result.A = { pickToSendMs: clickA, statsAtClick: await evaluate(STATS) }
result.A.extractDone = await pollExtract(40000)
await sleep(6000)
const uiA = await evaluate(UI)
result.A.counts = countsFrom(beforeA)
result.A.entries = marks(log.slice(beforeA))
result.A.ui = uiA
result.A.stats = await evaluate(STATS)
result.A.errors = consoleErrors()
await shot("fixcheck-A.png")

// ---------- C：正常等完之后发送（防回归）----------
await clickedText("button", "开启新对话")
await sleep(1500)
const beforeC = log.length
await pickNow(DOCX)
await sleep(3000)
result.C_statsBeforeSend = await evaluate(STATS)
result.C_uiBeforeSend = await evaluate(UI)
await typeText("这份文档的借阅规则第七款写了什么？")
await clickButton("发送")
await sleep(9000)
result.C = { counts: countsFrom(beforeC), entries: marks(log.slice(beforeC)), ui: await evaluate(UI), stats: await evaluate(STATS) }
await shot("fixcheck-C.png")
result.consoleErrorsAll = consoleErrors()
writeResult(path.join(OUT, "fixcheck-result.json"), JSON.stringify(result, null, 1), "utf8")
console.log("FIXCHECK_WRITTEN", "A.extractDone=" + JSON.stringify(result.A.extractDone))
await send("Browser.close").catch(() => {})
mock.close()
process.exit(0)
