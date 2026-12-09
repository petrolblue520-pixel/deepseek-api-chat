/**
 * 探针下载围栏（各探针共用）。
 *
 * 为什么要这个文件：附件查看器的「用其他应用打开 / 保存到本机」在浏览器形态下会退化成
 * `<a download>` 点击，Edge 就把文件落进用户默认的 D:\\下载。历史上 `_shots` 里的探针
 * 这样往用户目录里丢了 42 个 79 B 的 季度方案.docx。所以下载本身不许禁（要验的是「点得动」），
 * 但**落点必须钉死在 _shots/_download-sink**。
 *
 * 用法：连上 CDP、拿到 `send` 之后第一件事就 `await silenceDownloads(send)`，
 * 必须在任何导航与点击之前（这条行为对同一个 page 目标一直有效）。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 下载池目录：本文件所在目录下的 _download-sink（与 cwd 无关） */
export const downloadSinkPath = () =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), '_download-sink')

/** 建池目录并返回路径 */
export const ensureDownloadSink = () => {
  const dir = downloadSinkPath()
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 把下载行为钉到池目录。
 * 首选 `Browser.setDownloadBehavior`（`eventsEnabled: false`：不要下载事件，免得探针事件表被污染）；
 * 老版本或页面级会话不认这条时退回 `Page.setDownloadBehavior`（同一份 downloadPath）。
 * **任何失败都不抛**：围栏失效只是回到旧行为，不能因为它把整条探针搞红。
 */
export const silenceDownloads = async (send) => {
  const downloadPath = ensureDownloadSink()
  try {
    const first = await send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath,
      eventsEnabled: false,
    })
    if (!first || !first.error) {
      return { ok: true, domain: "Browser", downloadPath }
    }
    const second = await send("Page.setDownloadBehavior", { behavior: "allow", downloadPath })
    return {
      ok: !second || !second.error,
      domain: second && second.error ? "none" : "Page",
      downloadPath,
      error: first.error && first.error.message ? first.error.message : String(first.error),
    }
  } catch (error) {
    return { ok: false, domain: "none", downloadPath, error: String(error) }
  }
}
