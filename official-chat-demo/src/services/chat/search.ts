import type { Message, Session } from './types.js'

/**
 * 全库会话搜索：在本机全部会话（标题 + 提问 + 回答正文 + 附件名）里找关键词。
 *
 * 设计参照工业界的「大文件搜索」做法（ripgrep / VS Code 搜索 / 浏览器端分块调度）：
 * 1. **不建索引，按需扫描**：会话本来就以一条 JSON 的形式存在 IndexedDB 里，
 *    倒排索引既占空间、又要在每次流式落盘时维护，收益不值。扫描只与内容量成正比。
 * 2. **流式产出**：`iterateSessionHits` 是一条生成器，命中一条 `yield` 一条；
 *    `runSearch` 每拿到一条就回调一次，界面「搜到一个出来一个」，不等全部扫完。
 * 3. **分块让出主线程**：单个会话可能是几十万字的「大文件」，所以按 8ms 时间片让出一次，
 *    让浏览器有机会渲染；每扫完一个会话也让出一次（会话之间本来就有 IndexedDB 读取的异步边界）。
 * 4. **可取消 + 上限**：新查询立刻中止旧查询；单条消息、单个会话、全部结果各有上限，
 *    到了上限明确报告「已截断」，绝不让界面被结果淹没。
 */

/** 关键词：按空白拆分，全部命中才算匹配（AND），大小写不敏感 */
export type SearchQuery = {
  raw: string
  terms: string[]
  /** 每个关键词一个全局正则，用于取命中位置；关键词里的元字符已转义 */
  patterns: RegExp[]
}

/** 高亮片段的一段：`hit` 为 true 表示这段要标出来 */
export type SnippetPart = { text: string; hit: boolean }
export type Snippet = SnippetPart[]

/** 一条搜索结果；标题命中时 `messageId` 为 null */
export type SearchHit = {
  sessionId: string
  sessionTitle: string
  sessionUpdatedAt: number
  messageId: string | null
  role: 'title' | 'user' | 'assistant'
  createdAt: number
  /** 命中上下文，最多 `snippetsPerMessage` 段 */
  snippets: Snippet[]
}

export type SearchLimits = {
  /** 单条消息展示几段上下文 */
  snippetsPerMessage: number
  /** 单个会话最多几条消息命中 */
  hitsPerSession: number
  /** 全部会话累计最多几条命中，超出即截断并停止扫描 */
  hitsTotal: number
  /** 单条消息最多收集多少个命中位置（超长正文的扫描上限，只影响计数不影响正确性） */
  rangesPerMessage: number
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = {
  snippetsPerMessage: 2,
  hitsPerSession: 8,
  hitsTotal: 100,
  rangesPerMessage: 60,
}

/** 命中上下文：命中处前后各留多少字符 */
const CONTEXT_BEFORE = 16
const CONTEXT_AFTER = 54
/** 一段上下文里最多标几处，避免短关键词在长片段里标成一片 */
const SNIPPET_RANGES = 8
/** 单个会话内的扫描时间片；超过就先把已找到的结果交给界面渲染 */
const FRAME_BUDGET_MS = 8

type Range = { start: number; end: number }

/** 关键词按字面量匹配；`.gitignore`、`a.b` 这类输入不能被当成正则 */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const createQuery = (raw: string): SearchQuery | null => {
  const terms = [...new Set(raw.trim().toLowerCase().split(/\s+/).filter(Boolean))]
  if (terms.length === 0) {
    return null
  }
  return {
    raw: raw.trim(),
    terms,
    // 不加 u 标志：粘贴进来的孤立代理项会让 new RegExp 直接抛错，而中文匹配不需要它
    patterns: terms.map((term) => new RegExp(escapeRegExp(term), 'gi')),
  }
}

/**
 * 参与搜索的文本：提问正文 + 附件名、回答的正文块。
 * 思考块、工具块和服务端模板文案不参与——它们要么是模型草稿，要么是界面提示，
 * 搜出来对用户没有意义（模板文案还会在每条错误回复上命中）。
 */
export const getSearchableText = (message: Message): string | null => {
  if (message.role === 'user') {
    const text = [message.content, ...message.files.map((file) => file.name)]
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n')
    return text || null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' && !block.isTemplate ? [block.text] : []))
    .join('\n')
    .trim()
  return text || null
}

const mergeRanges = (ranges: Range[]): Range[] => {
  const merged: Range[] = []
  for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
      continue
    }
    merged.push({ ...range })
  }
  return merged
}

/** 全部关键词在文本里的命中位置，按起点排序并合并重叠；超过上限就停止收集 */
export const findRanges = (text: string, query: SearchQuery, limit = Infinity): Range[] => {
  const ranges: Range[] = []
  for (const pattern of query.patterns) {
    pattern.lastIndex = 0
    let match = pattern.exec(text)
    while (match && ranges.length < limit) {
      ranges.push({ start: match.index, end: match.index + match[0].length })
      match = pattern.exec(text)
    }
    if (ranges.length >= limit) {
      break
    }
  }
  return mergeRanges(ranges)
}

const toParts = (text: string, ranges: Range[]): Snippet => {
  const parts: SnippetPart[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) {
      parts.push({ text: text.slice(cursor, range.start), hit: false })
    }
    parts.push({ text: text.slice(range.start, range.end), hit: true })
    cursor = range.end
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), hit: false })
  }
  return parts
}

const includesTerm = (text: string, pattern: RegExp) => {
  pattern.lastIndex = 0
  return pattern.test(text)
}

/**
 * 关键词是否全中，中了就给出上下文片段。
 * 片段两端加省略号，内部所有命中（不只是触发这一段的那一处）都标出来。
 */
export const matchText = (
  text: string,
  query: SearchQuery,
  limit = DEFAULT_SEARCH_LIMITS.snippetsPerMessage
): Snippet[] | null => {
  if (!text || !query.patterns.every((pattern) => includesTerm(text, pattern))) {
    return null
  }
  const snippets: Snippet[] = []
  // 相邻命中落在同一段上下文里时不重复出段
  let windowEnd = -1
  for (const range of findRanges(text, query, DEFAULT_SEARCH_LIMITS.rangesPerMessage)) {
    if (range.start < windowEnd) {
      continue
    }
    const start = Math.max(0, range.start - CONTEXT_BEFORE)
    const end = Math.min(text.length, range.end + CONTEXT_AFTER)
    const slice = text.slice(start, end)
    const parts = toParts(slice, findRanges(slice, query, SNIPPET_RANGES))
    snippets.push([
      ...(start > 0 ? [{ text: '…', hit: false }] : []),
      ...parts,
      ...(end < text.length ? [{ text: '…', hit: false }] : []),
    ])
    windowEnd = end
    if (snippets.length >= limit) {
      break
    }
  }
  return snippets
}

/**
 * 一个会话的命中，按「标题 → 最新消息往前」的顺序逐条产出。
 * 消息按时间倒序：用户找的往往是刚聊过的内容。
 */
export function* iterateSessionHits(
  session: Session,
  query: SearchQuery,
  limits: SearchLimits = DEFAULT_SEARCH_LIMITS
): Generator<SearchHit, void, void> {
  const base = {
    sessionId: session.id,
    sessionTitle: session.title,
    sessionUpdatedAt: session.updatedAt,
  }
  const title = matchText(session.title, query)
  if (title) {
    yield { ...base, messageId: null, role: 'title', createdAt: session.updatedAt, snippets: title }
  }
  let hits = 0
  for (let index = session.messages.length - 1; index >= 0 && hits < limits.hitsPerSession; index -= 1) {
    const message = session.messages[index]
    const snippets = matchText(getSearchableText(message) ?? '', query, limits.snippetsPerMessage)
    if (!snippets) {
      continue
    }
    hits += 1
    yield {
      ...base,
      messageId: message.id,
      role: message.role,
      createdAt: message.createdAt,
      snippets,
    }
  }
}

export type SearchProgress = { scanned: number; total: number; hits: number }

export type SearchOutcome = {
  hits: number
  scanned: number
  /** 会话总数，用来显示「已扫描 N/M」 */
  total: number
  /** 命中数达到上限，后面还有内容没扫 */
  truncated: boolean
  /** 被新查询取代或用户关掉了搜索 */
  cancelled: boolean
  elapsedMs: number
}

/** 让出一帧：微任务不让浏览器渲染，必须回到宏任务里 */
const yieldToBrowser = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })

/**
 * 流式搜索：一条命中就回调一次，界面可以边搜边显示。
 * `sessions` 是会话来源（真实实现按最近更新倒序、一次只读一条），
 * `yieldToUi` 只在自测里替换，其余参数注入都是为了离线断言。
 */
export const runSearch = async (options: {
  query: SearchQuery
  sessions: AsyncIterable<Session>
  totalSessions: number
  onHit: (hit: SearchHit) => void
  onProgress?: (progress: SearchProgress) => void
  signal?: AbortSignal
  limits?: SearchLimits
  now?: () => number
  yieldToUi?: () => Promise<void>
}): Promise<SearchOutcome> => {
  const limits = options.limits ?? DEFAULT_SEARCH_LIMITS
  const now = options.now ?? Date.now
  const yieldToUi = options.yieldToUi ?? yieldToBrowser
  const startedAt = now()
  let hits = 0
  let scanned = 0
  let truncated = false
  let cancelled = false
  let lastYield = startedAt

  for await (const session of options.sessions) {
    if (options.signal?.aborted) {
      cancelled = true
      break
    }
    const iterator = iterateSessionHits(session, options.query, limits)
    for (let step = iterator.next(); !step.done; step = iterator.next()) {
      if (options.signal?.aborted) {
        // 命中之间的中止判定不能只在让出那一拍做：一个超大会话里两次让出之间可能隔着很多条
        cancelled = true
        break
      }
      if (hits >= limits.hitsTotal) {
        // 还有下一条没处放：明确报告被截断，而不是悄悄丢掉
        truncated = true
        break
      }
      options.onHit(step.value)
      hits += 1
      if (now() - lastYield >= FRAME_BUDGET_MS) {
        lastYield = now()
        await yieldToUi()
        if (options.signal?.aborted) {
          cancelled = true
          break
        }
      }
    }
    if (truncated || cancelled) {
      break
    }
    scanned += 1
    options.onProgress?.({ scanned, total: options.totalSessions, hits })
    lastYield = now()
    await yieldToUi()
  }

  return {
    hits,
    scanned,
    total: options.totalSessions,
    truncated,
    cancelled,
    elapsedMs: now() - startedAt,
  }
}
