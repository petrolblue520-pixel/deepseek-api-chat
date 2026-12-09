import { extractText, type ExtractInput } from './extractText.js'
import type { ExtractDeps, ExtractOutcome } from './types.js'
import { failText } from './types.js'
import { defaultInflateRaw } from './zipReader.js'

/**
 * 「在哪儿抽」的决策处：**优先 Web Worker，起不来就退回主线程 + 分片让出**。
 *
 * 为什么要有退回：单文件网页版是用 file:// 打开的一个 HTML，Chromium 在 file:// 下
 * 对 Worker 有额外限制（脚本源、blob: 的 origin 处理），**能不能起只能实测**。
 * 所以这里三条路都留着，并把**实际走了哪条**记进 extractMode() 给断言与 E2E 读数：
 * 1. 页面注入了内联 worker 源码（单文件版由 build-single.mjs 塞 window.__dsExtractWorkerSource）→ blob worker；
 * 2. 否则用打包器给出的 worker 文件 URL（常规 dist / 局域网 / APK assets 走这条）；
 * 3. 两条都不通（或握手超时）→ 主线程抽，文件之间与文件内部都按块让出事件循环，UI 不冻死。
 */

export type ExtractMode = 'worker' | 'blob-worker' | 'main-thread'

/** 握手等多久算「worker 起不来」：file:// 下失败通常是同步抛错，超时只兜住极少数挂死情况 */
const HANDSHAKE_TIMEOUT_MS = 4000

/** 单次抽取的兜底超时：worker 挂了不能把发送永远卡住 */
const EXTRACT_TIMEOUT_MS = 120000

let mode: ExtractMode = 'main-thread'
let worker: Worker | undefined
let workerTried = false
let nextRequestId = 1
const waiting = new Map<number, {
  resolve: (value: ExtractOutcome) => void
  timer: ReturnType<typeof setTimeout>
}>()

export const extractMode = (): ExtractMode => mode

/** 主线程退回路径用的让出：文件之间让一次事件循环，长文件内部按块让出 */
export const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const createWorker = (): { worker: Worker; mode: ExtractMode } | undefined => {
  if (typeof Worker !== 'function') {
    return undefined
  }
  const inline = typeof window === 'undefined' ? undefined : window.__dsExtractWorkerSource
  try {
    if (inline) {
      // 单文件版：worker 源码内联在 HTML 里，用 blob URL 起（file:// 下这是唯一有机会的一条路）
      const url = URL.createObjectURL(new Blob([inline], { type: 'text/javascript' }))
      const created = new Worker(url)
      URL.revokeObjectURL(url)
      return { worker: created, mode: 'blob-worker' }
    }
    // 常规构建：rspack 生成的 worker 文件（与页面同源）
    return { worker: new Worker(new URL('./extract.worker.ts', import.meta.url)), mode: 'worker' }
  } catch {
    // file:// 下的 SecurityError、找不到脚本、被 CSP 拦掉都从这里出去 → 退回主线程
    return undefined
  }
}

/** 建 worker 并等一次 ping/pong；任何环节不对都返回 undefined（只试一次，不反复重试） */
const ensureWorker = async (): Promise<Worker | undefined> => {
  if (worker) {
    return worker
  }
  if (workerTried) {
    return undefined
  }
  workerTried = true
  const created = createWorker()
  if (!created) {
    mode = 'main-thread'
    return undefined
  }
  const candidate = created.worker
  const handed = await new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(false), HANDSHAKE_TIMEOUT_MS)
    const onMessage = (event: { data: unknown }) => {
      if ((event.data as { type?: string } | undefined)?.type === 'pong') {
        candidate.removeEventListener('message', onMessage)
        finish(true)
      }
    }
    candidate.addEventListener('error', () => finish(false))
    candidate.addEventListener('message', onMessage)
    candidate.postMessage({ type: 'ping' })
  })
  if (!handed) {
    try {
      candidate.terminate()
    } catch {
      // terminate 失败也无所谓：本进程已经决定走主线程
    }
    mode = 'main-thread'
    return undefined
  }
  worker = candidate
  mode = created.mode
  worker.onmessage = (event: MessageEvent) => {
    const data = (event.data ?? {}) as { type?: string; id?: number; outcome?: ExtractOutcome; message?: string }
    if (data.id === undefined) {
      return
    }
    const pending = waiting.get(data.id)
    if (!pending) {
      return
    }
    waiting.delete(data.id)
    clearTimeout(pending.timer)
    if (data.type === 'result' && data.outcome) {
      pending.resolve(data.outcome)
      return
    }
    pending.resolve(failText('other', 'read-failed', data.message || 'worker-failed'))
  }
  worker.onerror = () => {
    // worker 整个挂了：手上的请求按「没抽到」结掉，后面的请求走主线程
    for (const [, pending] of waiting) {
      clearTimeout(pending.timer)
      pending.resolve(failText('other', 'read-failed', 'worker-error'))
    }
    waiting.clear()
    try {
      worker?.terminate()
    } catch {
      // 已经挂了，terminate 失败不用管
    }
    worker = undefined
    mode = 'main-thread'
  }
  return worker
}

/** 带超时的单次 worker 抽取（字节用 transferable 转移，不做二次拷贝） */
const extractInWorker = async (input: ExtractInput, active: Worker): Promise<ExtractOutcome> => {
  const id = nextRequestId
  nextRequestId += 1
  const buffer = input.bytes.slice().buffer
  return new Promise<ExtractOutcome>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      resolve(failText('other', 'read-failed', 'worker-timeout'))
    }, EXTRACT_TIMEOUT_MS)
    waiting.set(id, { resolve, timer })
    active.postMessage(
      { type: 'extract', id, name: input.name, mimeType: input.mimeType ?? '', bytes: buffer },
      [buffer]
    )
  })
}

/**
 * 抽一个附件：有 worker 就用 worker，否则主线程 + 让出。
 * worker 超时/挂掉时这一次返回 read-failed，由附件层当成「没抽到」并给可操作说明
 * （不做第二次昂贵抽取：同一个附件重试两次更卡）。
 */
export const runExtract = async (input: ExtractInput): Promise<ExtractOutcome> => {
  const active = await ensureWorker()
  if (active) {
    return extractInWorker(input, active)
  }
  const deps: ExtractDeps = { inflateRaw: defaultInflateRaw, yield: yieldToUi }
  return extractText(input, deps)
}

/** 只给断言用：把「试过一次 worker」的状态复位（生产路径不调用） */
export const resetExtractRunner = (): void => {
  workerTried = false
  mode = 'main-thread'
}
