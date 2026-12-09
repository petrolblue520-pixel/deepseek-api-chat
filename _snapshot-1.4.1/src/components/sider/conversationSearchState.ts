import { create } from 'zustand'
import { iterateSessionsByRecency } from '../../services/chat/db.js'
import { createQuery, runSearch, type SearchHit } from '../../services/chat/search.js'
import { useChatStore } from '../../services/chat/store.js'

/**
 * 侧栏「搜索全部对话」的状态与执行器。
 *
 * - 输入防抖 150ms，新输入立刻中止上一轮（AbortSignal），不排队、不串台；
 * - 结果是流式追加的：`onHit` 每命中一条就更新一次 store，界面不必等全部扫完；
 * - `results` 由 `runSearch` 的条数上限兜底（默认 100 条），到顶会显示「已截断」。
 */
type ConversationSearchState = {
  open: boolean
  query: string
  results: SearchHit[]
  running: boolean
  /** 已扫描的会话数 / 会话总数，用来显示进度 */
  scanned: number
  total: number
  truncated: boolean
  /** 本轮用时（毫秒）；没搜过或还没搜完为 null */
  elapsedMs: number | null
}

const DEBOUNCE_MS = 150

const IDLE = {
  results: [] as SearchHit[],
  running: false,
  scanned: 0,
  total: 0,
  truncated: false,
  elapsedMs: null,
}

export const useConversationSearch = create<ConversationSearchState>(() => ({
  open: false,
  query: '',
  ...IDLE,
}))

let controller: AbortController | null = null
let timer: ReturnType<typeof setTimeout> | undefined

const stop = () => {
  if (timer !== undefined) {
    clearTimeout(timer)
    timer = undefined
  }
  controller?.abort()
  controller = null
}

export const openConversationSearch = () => {
  if (useConversationSearch.getState().open) {
    return
  }
  useConversationSearch.setState({ open: true })
  if (useConversationSearch.getState().query.trim()) {
    // 重新打开时按上次的词重搜一遍：关掉期间历史可能已经变了
    schedule()
  }
}

export const closeConversationSearch = () => {
  stop()
  // 保留关键词，下次打开可以接着找；结果清掉，避免展示一份过期的列表
  useConversationSearch.setState({ open: false, ...IDLE })
}

export const setConversationSearchQuery = (query: string) => {
  useConversationSearch.setState({ query })
  schedule()
}

/** 立即重搜当前关键词（点击「重试」或按回车前调用） */
export const rerunConversationSearch = () => {
  stop()
  void runNow()
}

const schedule = () => {
  stop()
  if (!createQuery(useConversationSearch.getState().query)) {
    useConversationSearch.setState({ ...IDLE })
    return
  }
  timer = setTimeout(() => {
    timer = undefined
    void runNow()
  }, DEBOUNCE_MS)
}

const runNow = async () => {
  const query = createQuery(useConversationSearch.getState().query)
  if (!query) {
    useConversationSearch.setState({ ...IDLE })
    return
  }
  stop()
  const current = new AbortController()
  controller = current
  const total = useChatStore.getState().sessions.length
  useConversationSearch.setState({ ...IDLE, total, running: true })

  const outcome = await runSearch({
    query,
    totalSessions: total,
    // 已加载进内存的会话（含正在生成、还没落盘的）用内存版本，其余逐条从 IndexedDB 读
    sessions: iterateSessionsByRecency(useChatStore.getState().sessionCache),
    signal: current.signal,
    onHit: (hit) => {
      if (current.signal.aborted) {
        return
      }
      useConversationSearch.setState((state) => ({ results: [...state.results, hit] }))
    },
    onProgress: ({ scanned }) => {
      if (current.signal.aborted) {
        return
      }
      useConversationSearch.setState({ scanned })
    },
  })

  if (current.signal.aborted || controller !== current) {
    return
  }
  controller = null
  useConversationSearch.setState({
    running: false,
    scanned: outcome.scanned,
    truncated: outcome.truncated,
    elapsedMs: outcome.elapsedMs,
  })
}

/** 会话被删除 / 导入替换后，正在展示的结果可能已经不存在：直接收起重搜 */
export const resetConversationSearch = () => {
  stop()
  useConversationSearch.setState({ ...IDLE })
  if (useConversationSearch.getState().open && useConversationSearch.getState().query.trim()) {
    schedule()
  }
}
