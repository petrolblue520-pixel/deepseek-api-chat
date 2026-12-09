import { create } from 'zustand'
import { loadExtract, loadFile, saveExtract, type StoredExtract } from '../chat/db.js'
import { detectKind, isExtractableKind } from './kinds.js'
import { extractCallCount } from './extractText.js'
import { extractMode, runExtract } from './extractRunner.js'
import { composeDocumentText, limitDocumentText, limitStoredText } from './limits.js'

/**
 * 附件抽取的**应用层**（纯抽取能力在 extractText.ts，这一层只管「什么时候抽、抽完放哪儿」）。
 *
 * 三条硬要求都落在这一层：
 * - **选文件时自动抽一次**：queueExtract 由 drafts.addDraftFiles 调用，用户不需要点任何东西；
 * - **按 fileId 缓存**：内存一份（当前会话用）+ IndexedDB 一份（刷新、重新生成、追问都复用），
 *   同一个附件第二次发送**零重抽**（extractCallCount 可证）；
 * - **不卡 UI**：抽取跑在 worker（起不来退回主线程分片让出），失败只记状态、不抛异常。
 */

/** 一个附件的抽取记录（内存形态，与 StoredExtract 一一对应） */
export type ExtractRecord = {
  id: string
  /** pending = 还在抽；ok = 有可用正文；failed = 明确没抽到 */
  state: 'pending' | 'ok' | 'failed'
  kind: string
  text: string
  /** 抽到的原始字数（截断前） */
  chars: number
  /** 落盘文本是否被截过（进上下文还会再截一刀，界面两处都要说清） */
  truncated: boolean
  reason?: string
  note?: string
}

type ExtractState = {
  records: Record<string, ExtractRecord>
  upsert: (record: ExtractRecord) => void
}

export const useExtracts = create<ExtractState>((set) => ({
  records: {},
  upsert: (record) =>
    set((state) => (state.records[record.id] === record ? state : { records: { ...state.records, [record.id]: record } })),
}))

/** 正在抽的任务：发送前 await，避免「还没抽完就发出去」被误判成抽不到 */
const inflight = new Map<string, Promise<ExtractRecord>>()

/**
 * 页面侧「真的动手抽了几次」的计数：worker 模式下 extractText 跑在 worker 自己的模块实例里，
 * 页面里的 extractCallCount() 永远是 0，所以另记一个**与走哪条路无关**的计数，
 * 给「同一个附件第二次发送零重抽」这条要求在浏览器里也能被证明。
 */
let extractAttempts = 0

export const extractAttemptCount = (): number => extractAttempts

/** 把读数挂到 window：断言与 E2E 用（非浏览器环境下不挂） */
const publishStats = (): void => {
  if (typeof window === 'undefined') {
    return
  }
  const records = useExtracts.getState().records
  window.__dsExtractStats = {
    mode: extractMode(),
    calls: extractCallCount(),
    attempts: extractAttempts,
    records: Object.keys(records).map((id) => ({
      id,
      state: records[id].state,
      kind: records[id].kind,
      chars: records[id].chars,
      reason: records[id].reason ?? '',
    })),
  }
}

const upsert = (record: ExtractRecord): void => {
  useExtracts.getState().upsert(record)
  publishStats()
}

/** 附件的抽取状态（门禁只看这个：pending 也算「先当抽得到」，发送前会再确认） */
export const documentStateOf = (id: string): 'pending' | 'text' | 'unresolved' => {
  const record = useExtracts.getState().records[id]
  if (!record || record.state === 'pending') {
    return 'pending'
  }
  return record.state === 'ok' ? 'text' : 'unresolved'
}

export const extractRecordOf = (id: string): ExtractRecord | undefined =>
  useExtracts.getState().records[id]

/** 进上下文的正文（按上下文上限再截一刀）；没抽到就是 undefined */
export const documentTextOf = (id: string): string | undefined => {
  const record = useExtracts.getState().records[id]
  if (!record || record.state !== 'ok' || !record.text.trim()) {
    return undefined
  }
  return limitDocumentText(record.text).text
}

/** 后缀不认识时，愿意读进内存做文本嗅探的体积上限 */
export const MAX_SNIFF_BYTES = 8 * 1024 * 1024

export type ExtractQueueInput = {
  id: string
  name: string
  mimeType?: string
  /** 原件（浏览器里就是选中的 File）；worker 只吃字节 */
  file: Blob
}

/**
 * 排队前的一次性判断：图片与 .doc/.xls/.ppt 直接标失败（连字节都不读，
 * 免得把几百 MB 的视频/压缩包 copy 进内存去嗅探）。
 * 'other' 留给 extractText 做「像不像文本」的嗅探，但只在体积小时才值得嗅。
 */
const sniffableWhenUnknown = (kind: string, size: number): boolean =>
  kind === 'other' && size <= MAX_SNIFF_BYTES

const runAndCache = async (input: ExtractQueueInput): Promise<ExtractRecord> => {
  // 走到这里就是真动手抽了一次（缓存命中与「已经抽过」都在 queueExtract 里返回，不增计数）
  extractAttempts += 1
  const kind = detectKind({ name: input.name, mimeType: input.mimeType })
  upsert({ id: input.id, state: 'pending', kind, text: '', chars: 0, truncated: false })
  let record: ExtractRecord
  try {
    const bytes = new Uint8Array(await input.file.arrayBuffer())
    const outcome = await runExtract({ name: input.name, mimeType: input.mimeType, bytes })
    if (outcome.ok && outcome.text.trim()) {
      const stored = limitStoredText(outcome.text)
      record = {
        id: input.id,
        state: 'ok',
        kind: outcome.kind,
        text: stored.text,
        chars: stored.from,
        truncated: stored.to < stored.from,
        note: outcome.note,
      }
    } else {
      record = {
        id: input.id,
        state: 'failed',
        kind: outcome.kind,
        text: '',
        chars: 0,
        truncated: false,
        reason: outcome.ok ? 'empty' : outcome.reason,
        note: outcome.ok ? undefined : outcome.detail,
      }
    }
  } catch (error) {
    // 兜底：任何意外都不让附件消失，也只是「这个附件没抽到文本」
    record = {
      id: input.id,
      state: 'failed',
      kind,
      text: '',
      chars: 0,
      truncated: false,
      reason: 'read-failed',
      note: error instanceof Error ? error.message : String(error),
    }
  }
  upsert(record)
  const storedRecord: StoredExtract = {
    id: record.id,
    state: record.state === 'ok' ? 'ok' : 'failed',
    kind: record.kind,
    text: record.text,
    chars: record.chars,
    truncated: record.truncated,
    reason: record.reason,
    note: record.note,
    createdAt: Date.now(),
  }
  try {
    await saveExtract(storedRecord)
  } catch {
    // 落盘失败（配额满 / 隐私模式）只影响「刷新后重抽」，本次会话仍然可用
  }
  return record
}

/**
 * 选文件时调用：**自动**排队抽取（不等结果、不阻塞选文件）。
 * 图片与不支持的格式直接标 failed（不发 worker，省一次无谓的字节拷贝）。
 */
export const queueExtract = (input: ExtractQueueInput): Promise<ExtractRecord> => {
  const existing = inflight.get(input.id)
  if (existing) {
    return existing
  }
  const cached = useExtracts.getState().records[input.id]
  if (cached && cached.state !== 'pending') {
    // 已经抽过（含失败）：零重抽
    publishStats()
    return Promise.resolve(cached)
  }
  const kind = detectKind({ name: input.name, mimeType: input.mimeType })
  const size = input.file.size
  if (!isExtractableKind(kind) && !sniffableWhenUnknown(kind, size)) {
    // 图片、.doc/.xls/.ppt、以及大个体又不认识的后缀：不读字节，直接给「格式不支持」
    upsert({
      id: input.id,
      state: 'failed',
      kind,
      text: '',
      chars: 0,
      truncated: false,
      reason: kind === 'legacy-office' ? 'legacy-office' : 'unsupported-format',
    })
    return Promise.resolve(useExtracts.getState().records[input.id])
  }
  const task = runAndCache(input).then((record) => {
    inflight.delete(input.id)
    return record
  })
  inflight.set(input.id, task)
  return task
}

/**
 * 发送前等这批附件抽完（还在抽的才等，已完成的直接过）。
 * `limitMs` 给一个上限（不传就等到底，保持旧行为）：超时就带着「还在 pending」这个事实返回，
 * 由调用方按「本机读不出」那套闸处理 —— **绝不因为等不及就把整轮推给官方（那是要花钱的）**。
 */
export const awaitExtracts = async (ids: string[], limitMs?: number): Promise<'done' | 'timeout'> => {
  const pending = ids.map((id) => inflight.get(id)).filter((task): task is Promise<ExtractRecord> => !!task)
  if (pending.length === 0) {
    return 'done'
  }
  if (!limitMs || limitMs <= 0) {
    await Promise.all(pending)
    return 'done'
  }
  let timer = 0
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), limitMs) as unknown as number
  })
  try {
    return await Promise.race([Promise.all(pending).then(() => 'done' as const), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 从 IndexedDB 水合（hydrate）：刷新页面、切回旧会话、重新生成时，
 * 内存里没有就从 IDB 读回来 —— 读到了就**不会**再抽一次（extractCallCount 不变）。
 */
export const hydrateExtracts = async (ids: string[]): Promise<void> => {
  const missing = ids.filter((id) => !useExtracts.getState().records[id] && !inflight.has(id))
  for (const id of missing) {
    const stored = await loadExtract(id)
    if (!stored) {
      continue
    }
    upsert({
      id: stored.id,
      state: stored.state === 'ok' ? 'ok' : 'failed',
      kind: stored.kind,
      text: stored.text,
      chars: stored.chars,
      truncated: stored.truncated,
      reason: stored.reason,
      note: stored.note,
    })
  }
}

/**
 * 补抽：既没在抽也没缓存（刷新后 IDB 里也没有）时，用 IndexedDB 的原件再抽一次。
 * 只在这一种情况下读原件字节 —— 正常路径永远不重复读。
 */
export const ensureExtracts = async (
  items: { id: string; name: string; mimeType?: string }[]
): Promise<void> => {
  await hydrateExtracts(items.map((item) => item.id))
  const missing = items.filter((item) => {
    const record = useExtracts.getState().records[item.id]
    return !record && !inflight.has(item.id)
  })
  for (const item of missing) {
    const blob = await loadFile(item.id)
    if (!blob) {
      upsert({
        id: item.id,
        state: 'failed',
        kind: detectKind({ name: item.name, mimeType: item.mimeType }),
        text: '',
        chars: 0,
        truncated: false,
        reason: 'missing-part',
      })
      continue
    }
    await queueExtract({ ...item, file: blob })
  }
}

/**
 * 把这批附件的缓存正文拼成进上下文的一段文本（带《文件名》与「已节选」标注）。
 * 没抽到正文的附件不进这一段 —— 它们的去向由 documentPolicy 决定（拦住或交给官方 Files），
 * 拼进正文里只会让模型以为读过了。
 */
export const composeTextForAttachments = (items: { id: string; name: string }[]): string => {
  const parts = items
    .map((item) => {
      const record = useExtracts.getState().records[item.id]
      if (!record || record.state !== 'ok' || !record.text.trim()) {
        return undefined
      }
      const limited = limitDocumentText(record.text)
      return { name: item.name, text: limited.text, truncated: limited.truncated, chars: record.chars }
    })
    .filter((part): part is { name: string; text: string; truncated: boolean; chars: number } => !!part)
  return parts.length > 0 ? composeDocumentText(parts) : ''
}

/** 只给断言用：清空内存与排队状态（不影响 IndexedDB），抽取计数也归零 */
export const resetExtractCacheForTests = (): void => {
  inflight.clear()
  useExtracts.setState({ records: {} })
  extractAttempts = 0
  publishStats()
}

if (typeof window !== 'undefined') {
  publishStats()
}