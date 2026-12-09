import { statSync as sizeOf, writeFileSync as writeResult } from "node:fs"

// ===== 验收 B2：用 CDP 把 CPU 降速 20 倍，逼出「超过 8 秒等待上限」这条降级路 =====
const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp, giantSize: sizeOf(GIANT).size }
const pickNow = async (file) => {
  const doc = await send("DOM.getDocument", { depth: -1 })
  const input = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "input[type=file]" })
  await send("DOM.setFileInputFiles", { files: [file], nodeId: input.result.nodeId })
}
await send("Emulation.setCPUThrottlingRate", { rate: 20 })
const beforeB = log.length
const t0 = Date.now()
await pickNow(GIANT)
await sleep(3000)
result.statsBeforeSend = await evaluate(STATS)
await typeText("这份文档讲了什么？")
await clickButton("发送")
result.clickedAt = Date.now() - t0
await sleep(15000)
const uiB = await evaluate(UI)
result.B_blocked = {
  elapsedMs: Date.now() - t0,
  counts: countsFrom(beforeB),
  entries: log.slice(beforeB).map((e) => ({ url: e.url.replace("http://127.0.0.1:" + MOCK_PORT, ""), length: String(e.body).length })),
  alert: uiB.alert,
  textarea: uiB.textarea,
  bodyHasQuestion: String(uiB.body).indexOf("这份文档讲了什么？") >= 0,
  cardStillThere: String(uiB.body).indexOf("giant.docx") >= 0,
  stats: await evaluate(STATS),
  body: String(uiB.body).slice(0, 460),
}
await shot("fixcheck-B2-blocked.png")
await send("Emulation.setCPUThrottlingRate", { rate: 1 })
await sleep(20000)
const uiB2 = await evaluate(UI)
result.B_afterDone = {
  stats: await evaluate(STATS),
  textarea: uiB2.textarea,
  extractingNote: String(uiB2.body).indexOf("正在本机读取") >= 0,
  truncatedNote: uiB2.truncatedNote,
  body: String(uiB2.body).slice(0, 460),
}
const beforeRetry = log.length
await clickButton("发送")
await sleep(12000)
result.B_retry = {
  counts: countsFrom(beforeRetry),
  entries: log.slice(beforeRetry).map((e) => ({ url: e.url.replace("http://127.0.0.1:" + MOCK_PORT, ""), length: String(e.body).length, hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0 })),
  alert: (await evaluate(UI)).alert,
}
await shot("fixcheck-B2-retry.png")
result.consoleErrorsAll = consoleErrors()
writeResult(path.join(OUT, "fixcheck-B2-result.json"), JSON.stringify(result, null, 1), "utf8")
console.log("B2_WRITTEN", JSON.stringify(result.B_blocked.counts), "alert=" + String(result.B_blocked.alert).slice(0, 70))
await send("Browser.close").catch(() => {})
mock.close()
process.exit(0)
