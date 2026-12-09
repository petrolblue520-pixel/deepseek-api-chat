import { extractText } from './extractText.js'

/**
 * 文档抽取的 Web Worker 入口：大文件（几十 MB 的 docx、几十页 PDF）在 worker 里解，
 * 主线程只等结果 —— 「不能卡 UI」是硬要求（手机端尤其明显）。
 *
 * 与主线程退回路径共用**同一个** extractText 实现（含默认 DecompressionStream），
 * 所以 worker 与退回路径的结果必然一致，不存在「worker 里能抽、退回就抽不出」。
 */

/** worker 作用域的最小面（不引 webworker lib，避免与 DOM lib 抢全局声明） */
type WorkerScope = {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}

const scope = self as unknown as WorkerScope & { __dsExtractWorkerMarker?: string }

/**
 * 单文件构建的认脸标记：rspack 把 worker 产物和普通异步 chunk 发在同一个目录里
 * （Output 没有 workerChunkFilename 选项），build-single.mjs 靠这个字符串把它挑出来，
 * 当**字符串**内联成 window.__dsExtractWorkerSource，而不是当 jsonp chunk 内联进页面。
 * 写成对 self 的赋值：这是有副作用的语句，压缩器不会把它当死代码删掉。
 */
scope.__dsExtractWorkerMarker = '__ds_extract_worker__'

type Request = {
  type: 'ping' | 'extract'
  id?: number
  name?: string
  mimeType?: string
  bytes?: ArrayBuffer
}

scope.onmessage = async (event: { data: unknown }) => {
  const request = (event.data ?? {}) as Request
  if (request.type === 'ping') {
    scope.postMessage({ type: 'pong' })
    return
  }
  if (request.type !== 'extract' || request.id === undefined) {
    return
  }
  const id = request.id
  try {
    const outcome = await extractText({
      name: request.name ?? '',
      mimeType: request.mimeType ?? '',
      bytes: new Uint8Array(request.bytes ?? new ArrayBuffer(0)),
    })
    scope.postMessage({ type: 'result', id, outcome })
  } catch (error) {
    scope.postMessage({
      type: 'error',
      id,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
