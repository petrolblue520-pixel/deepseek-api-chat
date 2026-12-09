import { statSync as sizeOf, writeFileSync as writeResult } from "node:fs"

// ===== 验收 B：抽取超过等待上限 → 必须「拦住」，不许「交给官方」 =====
const result = { ok: true, page: PAGE, mock: MOCK_PORT, stamp, giantSize: sizeOf(GIANT).size }
const pickNow = async (file) => {
  const doc = await send("DOM.getDocument", { depth: -1 })
  const input = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "input[type=file]" })
  await send("DOM.setFileInputFiles", { files: [file], nodeId: input.result.nodeId })
}
const beforeB = log.length
await pickNow(GIANT)
await typeText("这份文档讲了什么？")
await clickButton("发送")
result.B_statsAtClick = await evaluate(STATS)
await sleep(12000)
const uiB = await evaluate(UI)
result.B_at12s = {
  counts: countsFrom(beforeB),
  entries: log.slice(beforeB).map((e) => ({ url: e.url.replace("http://127.0.0.1:" + MOCK_PORT, ""), length: String(e.body).length })),
  alert: uiB.alert,
  textarea: uiB.textarea,
  cards: uiB.cards,
  stats: await evaluate(STATS),
  body: String(uiB.body).slice(0, 420),
}
await shot("fixcheck-B-blocked.png")
await sleep(26000)
const uiB2 = await evaluate(UI)
result.B_at38s = { stats: await evaluate(STATS), alert: uiB2.alert, textarea: uiB2.textarea, cards: uiB2.cards, truncatedNote: uiB2.truncatedNote, body: String(uiB2.body).slice(0, 420) }
// 抽完之后允许用户再发一次：这次不该再拦
const beforeB2 = log.length
await clickButton("发送")
await sleep(9000)
result.B_retry = {
  counts: countsFrom(beforeB2),
  entries: log.slice(beforeB2).map((e) => ({ url: e.url.replace("http://127.0.0.1:" + MOCK_PORT, ""), length: String(e.body).length, hasDocBlock: String(e.body).indexOf("【文档正文】") >= 0 })),
  alert: (await evaluate(UI)).alert,
}
await shot("fixcheck-B-retry.png")
result.consoleErrorsAll = consoleErrors()
writeResult(path.join(OUT, "fixcheck-B-result.json"), JSON.stringify(result, null, 1), "utf8")
console.log("FIXCHECK_B_WRITTEN", JSON.stringify(result.B_at12s.counts), "alert=" + String(result.B_at12s.alert).slice(0, 60))
await send("Browser.close").catch(() => {})
mock.close()
process.exit(0)
