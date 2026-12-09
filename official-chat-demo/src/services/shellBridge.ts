import type { TranslationKey } from '../i18n/index.js'

/**
 * APK 壳（`window.AndroidHost`）的出方向桥：把一份字节交给原生侧处理。
 *
 * - `saveBlobInShell`：已有的导出保存桥（弹系统保存框），WebView 里 `<a download>` 不可靠；
 * - `openBlobInShell`：**新增**，内置查看器的降级面板用——原生侧把字节写进自家
 *   `cache/shots`，用自家 PhotoProvider 供出 `content://` 并显式授权给能打开这个类型的应用，
 *   再 `ACTION_VIEW`（授权做法与拍照一致）。
 *
 * 纯浏览器里没有这个对象：两个函数分别返回 `null` / `hasShell=false`，调用方决定怎么降级。
 */

/** 单次过桥的字节上限：base64 要占 4/3 内存，再大不如让用户先保存 */
export const SHELL_BRIDGE_MAX_BYTES = 48 * 1024 * 1024

export type ShellResult = { ok: true } | { ok: false; key: TranslationKey; params?: Record<string, string | number> }

/** 当前环境有没有壳桥 */
export const hasShellBridge = (): boolean =>
  typeof window !== 'undefined' && !!window.AndroidHost

/** Blob → base64（去掉 dataURL 前缀）：与导出历史用的是同一套读法 */
export const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })

const oversized = (bytes: number): ShellResult | null =>
  bytes > SHELL_BRIDGE_MAX_BYTES
    ? { ok: false, key: 'viewerBridgeTooLarge', params: { size: Math.round(bytes / 1024 / 1024) } }
    : null

/**
 * 用系统保存框落盘（APK 内）。
 * @returns `null` = 没有桥（调用方回落到 \<a download\>）；否则是原生调用的结果。
 */
export const saveBlobInShell = async (
  name: string,
  mime: string,
  blob: Blob
): Promise<ShellResult | null> => {
  const bridge = typeof window === 'undefined' ? undefined : window.AndroidHost
  if (!bridge?.saveFile) {
    return null
  }
  const tooLarge = oversized(blob.size)
  if (tooLarge) {
    return tooLarge
  }
  try {
    bridge.saveFile(name, mime || 'application/octet-stream', await blobToBase64(blob))
    return { ok: true }
  } catch {
    return { ok: false, key: 'viewerBridgeFailed' }
  }
}

/** 用其他应用打开（仅 APK 内）。没有桥时返回 `hasShell: false`，界面上不出现这个按钮。 */
export const openBlobInShell = async (
  name: string,
  mime: string,
  blob: Blob
): Promise<{ hasShell: false } | ShellResult> => {
  const bridge = typeof window === 'undefined' ? undefined : window.AndroidHost
  if (!bridge?.openWith) {
    return { hasShell: false }
  }
  const tooLarge = oversized(blob.size)
  if (tooLarge) {
    return tooLarge
  }
  try {
    bridge.openWith(name, mime || 'application/octet-stream', await blobToBase64(blob))
    return { ok: true }
  } catch {
    return { ok: false, key: 'viewerBridgeFailed' }
  }
}

/** 浏览器里的保存到本机：造一个临时地址点 \<a download\> */
export const saveBlobInBrowser = (name: string, blob: Blob): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
