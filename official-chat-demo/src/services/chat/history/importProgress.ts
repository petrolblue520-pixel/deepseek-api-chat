/**
 * 导入进度的纯逻辑：百分比换算与回调节流。
 * 不依赖 ZIP 解析、IndexedDB 和 React，便于离线断言。
 */

/** 导入阶段：extract = 解压并把会话 / 图片写入暂存；commit = 用暂存替换本地数据（耗时不定的收尾） */
export type HistoryImportPhase = 'prepare' | 'extract' | 'commit'

export type HistoryImportProgress = {
  /** extract 阶段为 0..100 的整数（100 只在整包读完时给出）；commit 阶段固定 100，仅作占位 */
  percent: number
  phase: HistoryImportPhase
}

export type HistoryImportProgressCallback = (progress: HistoryImportProgress) => void

/** 两次回调之间的最小时间间隔（ms） */
export const PROGRESS_INTERVAL_MS = 100

/**
 * 已解压字节 → 百分比：向下取整并钳制在 0..100。
 * 分母无效（非正数 / NaN）时视为没有数据要解压，直接算完成。
 * done 已够但还没读完时封顶 99：100 只留给真正读完的那一刻。
 */
export const percentOf = (done: number, total: number): number => {
  if (!(total > 0)) {
    return 100
  }
  if (!(done > 0)) {
    return 0
  }
  if (done >= total) {
    return 100
  }
  // 这里永远不给 100（100 只由 done >= total 那条判定给出），钳制是给极端入参兜底的保险
  return Math.min(99, Math.floor((done / total) * 100))
}

export type ImportProgressReporter = {
  /** 报告累计已解压字节数；按节流规则回调，绝不回退、绝不超过 99 */
  report: (done: number, total: number) => void
  /** 整包读完（含最后一条）：必定回调一次 100%，extract 阶段定格 */
  finish: () => void
}

export type ProgressReporterOptions = {
  /** 当前时间源，注入后便于离线断言节流 */
  now?: () => number
  /** 最小回调间隔（ms），默认 ${PROGRESS_INTERVAL_MS} */
  intervalMs?: number
}

/**
 * 进度节流器：构造时先回调一次 0%（进度条立刻出现），之后两道闸门都过了才回调 ——
 * 「百分比至少涨 1」且「距上次回调至少 ${PROGRESS_INTERVAL_MS}ms」。
 * 这是「只在百分比变化 ≥ 1 或距上次回调 ≥ 100ms 时才回调」的收紧版：
 * 只是多丢一些中间值，绝不会多回调，也不会违反下界。
 * 百分比单调不减；report 封顶 99，100 只由 finish 给出。
 */
export const createProgressReporter = (
  onProgress?: HistoryImportProgressCallback,
  options: ProgressReporterOptions = {}
): ImportProgressReporter => {
  const now = options.now ?? (() => Date.now())
  const intervalMs = options.intervalMs ?? PROGRESS_INTERVAL_MS
  let percent = 0
  let lastAt = now()
  let finished = false
  onProgress?.({ percent, phase: 'extract' })
  return {
    report(done, total) {
      if (finished) {
        return
      }
      const next = Math.min(99, percentOf(done, total))
      // 单调不减：百分比没涨（或这一步已经报过）直接丢掉
      if (next <= percent) {
        return
      }
      const at = now()
      // 变化不足 1%、或距上次回调不足 100ms 都丢掉：大包因此只有稀疏的几十次回调
      if (next - percent < 1 || at - lastAt < intervalMs) {
        return
      }
      percent = next
      lastAt = at
      onProgress?.({ percent, phase: 'extract' })
    },
    finish() {
      if (finished) {
        return
      }
      finished = true
      percent = 100
      lastAt = now()
      onProgress?.({ percent: 100, phase: 'extract' })
    },
  }
}

/** 解压与暂存写入完成、开始替换本地数据：耗时不定，必须回调一次，交给界面显示不确定态。 */
export const commitProgress = (onProgress?: HistoryImportProgressCallback): void => {
  onProgress?.({ percent: 100, phase: 'commit' })
}
