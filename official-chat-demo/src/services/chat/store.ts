import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamChat } from '../api/client.js'
import { toOpenAiMessages, type OpenAiRequestBody } from '../api/openai.js'
import type { CreateMessageRequest } from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import { shouldDegradeThinkingFields, thinkingRequestFields } from '../api/thinkingRequest.js'
import { cancelUpload, describeUploadError, uploadAttachment, useUploads } from '../attachments.js'
import {
  getActiveProvider,
  resolveCapabilityProvider,
  supportsCapability,
  updateProvider,
  useProviders,
  type Provider,
} from '../providers.js'
import { useSettings } from '../settings.js'
import { visualPromptFor } from '../markdown/visualization.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { imageLocalGateOf } from './pickedImage.js'
import { createImageDigest, type ImageDigest } from './imageDigest.js'
import { imageBlockMessage, planDraftImages, planRoundImages } from './imagePolicy.js'
import { documentBlockMessage, planDocuments } from './documentPolicy.js'
import {
  awaitExtracts,
  composeTextForAttachments,
  documentStateOf,
  documentTextOf,
  ensureExtracts,
} from '../extract/attachmentExtract.js'
import { EXTRACT_WAIT_LIMIT_MS } from '../extract/limits.js'
import { pdfEngineReady, renderPdfPages } from '../extract/pdfPages.js'
import {
  pdfAttachmentsOf,
  documentFilesOf,
  documentGateStates,
  imagedSourceIdsOf,
  pdfPagesFallbackMessage,
  willBeImaged,
  planPdfPages,
} from './pdfPagesPolicy.js'
import { createLatestReminder } from './latestReminder.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
  type InlineImages,
} from './reply.js'
import { planReplyRoute, type RequestNeeds } from './routing.js'
import { estimateCost } from '../pricing.js'
import { summarizeSessionCost, type CostStats } from '../costStats.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type PdfPageSet,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** 没有配置任何服务商时的兜底模型名 */
const FALLBACK_MODEL = 'deepseek-flash'
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式（仅官方协议支持） */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000

/** 本地生成会话标题的字符上限（OpenAI 兼容服务商没有服务端标题接口） */
const LOCAL_TITLE_LIMIT = 30

/**
 * 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。
 * 只在服务商支持服务端联网工具时声明。
 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 本地标题：取首条提问的首行，截断到固定长度 */
const localTitle = (text: string): string => {
  const line = text.trim().split(/[\r\n]+/)[0]?.trim() ?? ''
  return line.length > LOCAL_TITLE_LIMIT ? `${line.slice(0, LOCAL_TITLE_LIMIT)}…` : line
}

/** 是否走 OpenAI 兼容协议（图片内联、无服务端工具） */
const isOpenAi = (provider: Provider) => provider.protocol === 'openai'

/**
 * 本轮请求真正需要的能力：
 * - 打开智能搜索时整轮交给官方（搜索、边想边搜、读取提问里的链接都在官方服务端完成）；
 * - 上下文里出现过**本机读不出正文的**文档才整轮交给官方，避免带这种文档的追问退回一个读不了文档的主服务商。
 *   本机已经抽出正文的文档带 `documentText`（由当前服务商直接读文本，零官方调用），
 *   所以**不再**把本轮推到官方 —— 这是「本地抽到文本 ⇒ 当前服务商自己答」的落点；
 *   旧会话里的历史附件没有 documentText，按原行为继续交给官方（不被新策略堵住）。
 * 图片不参与路由：主服务商看不懂图时先转写，回答仍由主服务商完成。
 */

const requestNeeds = (request: Request, search: boolean): RequestNeeds => {
  const messages = [
    request.question,
    ...getContextRounds(request.history).map(([user]) => user),
  ]
  return {
    search,
    documents: messages.some(
      (message) => documentFilesOf(message).length > 0 && !message.documentText,
    ),
  }
}

/** 把本地原件转成 data URL，供 OpenAI 协议的图片输入使用 */
const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** 每个会话的 token 费用小计，覆盖没加载进内存的会话；缺项表示还没统计到 */
  sessionCosts: Record<string, CostStats>
  /** 是否已经把本机全部会话统计过一遍；没统计完之前不显示总额，避免显示偏小的数字 */
  costReady: boolean
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  sessionCosts: {},
  costReady: false,
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    // 本机消息变过，累计费用需要在下一个查看者出现时重算（不在这里算）
    costDirty = true
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 统计任务同一时间只跑一个；本机数据没变过时复用上一次结果 */
let costTask: Promise<void> | undefined
let costDirty = true

/** 用内存里的会话刷新这一个会话的小计，省掉一次全库读取 */
const syncSessionCost = (sessionId: string) => {
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const providers = useProviders.getState().providers
  set((state) => ({
    sessionCosts: { ...state.sessionCosts, [sessionId]: summarizeSessionCost(session, providers) },
  }))
}

/**
 * 重算本机全部会话的费用统计（一次全库读取，金额按 token 用量重算，不取整）。
 * 只在有查看者需要时调用：侧边栏挂载、打开设置的「费用统计」、导入或删除全部历史之后；
 * 本机数据没变过就直接复用上次的结果，任何情况下都不在渲染路径里调用。
 */
export const refreshCostStats = (): Promise<void> => {
  if (costTask) {
    return costTask
  }
  if (!costDirty && get().costReady) {
    return Promise.resolve()
  }
  const epoch = historyEpoch
  costTask = (async () => {
    try {
      const sessions = await db.loadAllSessions()
      if (epoch !== historyEpoch) {
        return
      }
      const providers = useProviders.getState().providers
      const sessionCosts: Record<string, CostStats> = {}
      for (const session of sessions) {
        sessionCosts[session.id] = summarizeSessionCost(session, providers)
      }
      // 读库期间可能刚好结束一轮，或内存里还有没落盘的改动：缓存内的会话以内存为准
      for (const cached of Object.values(get().sessionCache)) {
        sessionCosts[cached.id] = summarizeSessionCost(cached, providers)
      }
      costDirty = false
      set({ sessionCosts, costReady: true })
    } catch (error) {
      db.reportStorageError('summarize token cost')(error)
    } finally {
      if (epoch === historyEpoch) {
        costTask = undefined
      }
    }
  })()
  return costTask
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前服务商与开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const provider = getActiveProvider()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    providerId: provider.id,
    model: provider.model || FALLBACK_MODEL,
    thinking: provider.thinking,
    search: provider.search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    // 历史被整体替换，旧的每会话小计全部作废，按新库重新统计
    costTask = undefined
    costDirty = true
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      sessionCosts: {},
      costReady: false,
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
    // 导入或删除全部历史后立刻重算累计费用，侧边栏与设置里的总额跟着新库走
    void refreshCostStats()
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      sessionCosts: Object.fromEntries(
        Object.entries(state.sessionCosts).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  // 第零道闸，位置在所有路由与能力判定之前（§36 那条顺序：先本机处理 → 再算路由 → 再过闸）：
  // 图片还在本机验真 / 重编码，或本机根本解不开，就**一条请求都不发**、草稿原样留着。
  // 「为什么发不出去」由输入框用同一条判定（draftImageLocalBlock）说清，两处不会两套说法。
  if (imageLocalGateOf(getDraft(targetSessionId).attachments) !== 'ready') {
    return false
  }
  // 发送前的第一道闸（用户口径：当前这家不支持图片就报错停止，一条请求都不发）。
  // 位置很关键：**在创建会话、写入消息、清空草稿之前**就返回 false，
  // 所以既不产生任何请求（不发学校、也不发官方），用户已输入的文字与已选附件原样留在输入框。
  // 报错文案由输入框通过 draftImageBlock() 拿同一条判定展示，两处不会不一致。
  if (planDraftImages(files, getActiveProvider()).plan.mode === 'block') {
    return false
  }
  // 第二道闸（同一套哲学，判定在 services/chat/documentPolicy.ts）：本机抽不出正文的文档
  // （扫描件 PDF、.doc 老格式、损坏文件），当前服务商又不会自己解析、也没打开「让 DeepSeek 官方代读」，
  // 就在这一步返回 false —— 不建会话、不写消息、不清草稿，官方 Files 一次都不调。
  if (draftDocumentPlan(files).mode === 'block') {
    return false
  }
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    // 本机抽出的正文跟着消息存：重新生成、追问、导出都直接复用这一份，不再重抽
    documentText: documentTextForFiles(files) ?? undefined,
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/**
 * 输入框用的「这条草稿现在能不能发」：被图片能力拦住时返回可操作文案。
 * 与 `sendMessage` 里的第一道闸走**同一条纯函数判定**（services/chat/imagePolicy.ts），
 * 所以「提示说什么」和「实际怎么做」不可能两套；返回文案不代表会放行 ——
 * 真发不发由 sendMessage 再判一次（同一条判定，同一次同步读取配置）。
 */
/** 本轮（草稿里）非图片附件的文档判定 */
const draftDocumentPlan = (
  files: { id: string; isImage: boolean; name: string; mimeType?: string }[]
) => {
  const provider = getActiveProvider()
  const engineReady = pdfEngineReady()
  return planDocuments(
    // 会被整页转图的 PDF 直接按「本轮已解决」参与判定：草稿阶段还没真转，
    // 但要不要转在这里就说得准，输入框不能对着一条发得出去的扫描件报「读不了」。
    documentGateStates(
      files.filter((file) => !file.isImage),
      (file) => willBeImaged(provider, file, engineReady),
      documentStateOf
    ),
    provider
  ).plan
}

/**
 * 把这批附件里已抽出的正文拼成进上下文的文本（带《文件名》分块与「已节选」标记）。
 * 一个都没抽到就返回 null（不给消息挂空字段）。
 */
export const documentTextForFiles = (
  files: { id: string; name: string; isImage: boolean }[]
): string | null => {
  const documents = files.filter((file) => !file.isImage)
  if (documents.length === 0) {
    return null
  }
  return composeTextForAttachments(documents) || null
}

/**
 * 输入框用的「这条草稿被文档策略拦住了吗」：与 sendMessage 里第二道闸同一条纯函数判定，
 * 保证「提示说什么」和「实际怎么做」不可能两套。
 */
export const draftDocumentBlock = (targetSessionId: string | null): TranslationMessage | null => {
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return null
  }
  const plan = draftDocumentPlan(prepared.files)
  return plan.mode === 'block' ? documentBlockMessage(plan, getActiveProvider()) : null
}

/**
 * 输入框用的「这批图片本机处理完了吗」：与 sendMessage 里第零道闸**同一条**纯函数判定
 * （imageLocalGateOf），保证「提示说什么」与「实际怎么做」不可能两套。
 * 用户口径：没处理完就提示等待；本机打不开就说清是格式问题（例如 HEIC），让他删掉这张。
 */
export const draftImageLocalBlock = (targetSessionId: string | null): TranslationMessage | null => {
  const gate = imageLocalGateOf(getDraft(targetSessionId).attachments)
  if (gate === 'processing') {
    return { key: 'imageProcessingToast' }
  }
  if (gate === 'invalid') {
    return { key: 'imageUnreadableToast' }
  }
  return null
}

export const draftImageBlock = (targetSessionId: string | null): TranslationMessage | null => {
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return null
  }
  const { serving, plan } = planDraftImages(prepared.files, getActiveProvider())
  return plan.mode === 'block' ? imageBlockMessage(plan, serving) : null
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    // 图片没变就复用已有转写，重新编辑文字不必再花一次官方识别
    imageDigest: previous.imageDigest,
    // 文档正文同理：本机抽过一次就复用，编辑文字不必重抽
    documentText: previous.documentText,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = getActiveProvider()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用当前服务商与开关。
    providerId: previous.providerId ?? getActiveProvider().id,
    model: previous.model ?? FALLBACK_MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) =>
              serverIds.has(file.id) ? { ...file, serverId: serverIds.get(file.id) ?? null } : file
            ),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/** 在飞的补传任务：按附件 id 去重，避免同一份文件在一次发送里被传给官方两遍（Files 按次收解析费） */
const uploadsInFlight = new Map<string, Promise<string | null>>()

/**
 * 本模块补传成功的官方 id：一次发送里有两处要 serverId（路由判定与真正拼请求），
 * 而 uploadAttachment 不写 useUploads 的任务表，光靠 task.status === 'done' 拦不住第二次 ——
 * 真浏览器实测就把同一个文件传给官方两遍，**多收一份文件解析费**。
 * 只缓存成功的结果；失败不进表，下次调用真的重试。serverId 失效时由下面一并清掉。
 */
const uploadedServerIds = new Map<string, string>()

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (
  apiKey: string,
  baseUrl: string,
  file: FileAttachment
): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const memo = uploadedServerIds.get(file.id)
  if (memo) {
    return memo
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  // 同一份文件已经有在飞的上传：等那一个，别再传一遍。
  // 官方 Files 是**按次收文件解析费**的，一次发送里传两遍就是多收一份钱，
  // 而路由判定与真正发请求这两处都会要 serverId，并发撞上的概率不低。
  if (task?.status === 'uploading') {
    const pending = uploadsInFlight.get(file.id)
    if (pending) {
      return pending
    }
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  const started = uploadAttachment(apiKey, baseUrl, file.id, blob, file.name, file.isImage)
  uploadsInFlight.set(file.id, started)
  try {
    const serverId = await started
    if (serverId) {
      // 成功才缓存：同一次发送里第二处要 serverId 的人直接吃这个结果
      uploadedServerIds.set(file.id, serverId)
    }
    return serverId
  } finally {
    // 只清自己这一条：失败也要清掉，否则下次重试会一直等一个已经结束的 Promise
    if (uploadsInFlight.get(file.id) === started) {
      uploadsInFlight.delete(file.id)
    }
  }
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件并准备内联图片。
 * - 官方协议（含补位过去的官方）：上传缺 serverId 的附件，走 Files API；
 * - OpenAI 兼容协议没有 Files API：自己能看图时（内置学校集群默认支持）把本轮与上下文里的图片
 *   内联成 data URL 直发，不产生任何补位调用；只有该服务商关掉「图片输入」、看不了图时才不内联，
 *   由提问上的图片转写代替，见 imageDigest.ts；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (
  sessionId: string,
  request: Request,
  signal: AbortSignal,
  provider: Provider
): Promise<Request & { inline: InlineImages }> => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const serverIds = new Map<string, string>()
  if (isOpenAi(provider)) {
    const inline: InlineImages = new Map()
    // 自己看不懂图时不内联图片：这些图片已经由补位服务商转写成文字
    if (supportsCapability(provider, 'vision')) {
      const senders = [
        request.question,
        ...getContextRounds(request.history).map(([user]) => user),
      ]
      for (const message of senders) {
        for (const file of message.files) {
          if (!file.isImage) {
            continue
          }
          signal.throwIfAborted()
          const blob = await db.loadFile(file.id)
          if (!blob) {
            continue
          }
          try {
            inline.set(file.id, await blobToDataUrl(blob))
          } catch {
            // 读取失败就跳过该图片，不阻断整轮提问
          }
        }
      }
    }
    const session = getSession(sessionId)
    const resolve = <T extends Message>(message: T): T =>
      (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
    return {
      history: request.history.map(resolve),
      question: resolve(request.question),
      prefix: request.prefix,
      inline,
    }
  }
  const apiKey = provider.apiKey
  const baseUrl = provider.baseUrl
  // 已经整页转成图片交给模型的 PDF：原件**不再**上传官方 Files ——
  // 整页原样图已经在请求里了，那次按次解析费没道理再花一遍（历史轮次同理）。
  const imagedSourceIds = new Set<string>()
  for (const message of [request.question, ...getContextRounds(request.history).map(([user]) => user)]) {
    for (const set of message.pdfPages ?? []) {
      imagedSourceIds.add(set.sourceId)
    }
  }
  // 看不懂图时图片由转写代替，不再往这个服务商传（传了也不会进入请求）
  const needsUpload = (file: FileAttachment) => {
    if (file.isImage) {
      return supportsCapability(provider, 'vision')
    }
    if (imagedSourceIds.has(file.id)) {
      return false
    }
    // §33：本机已经抽出正文的文档以纯文本进请求，**不必**再传给官方 Files ——
    // 那是一次真实的按次文件解析计费，而内容模型已经拿到了。历史轮次同理。
    return !documentTextOf(file.id)
  }
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const uploads = Promise.allSettled(
    request.question.files.filter(needsUpload).map(async (file) => {
      const serverId = await ensureServerId(apiKey, baseUrl, file)
      if (serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).toReversed()) {
    for (const file of user.files) {
      if (needsUpload(file) && !file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    signal.throwIfAborted()
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, baseUrl, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      signal.throwIfAborted()
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
    inline: new Map(),
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach((id) => {
    cancelUpload(id)
    // 本模块的「已补传」缓存也要一起清，否则失效的官方 id 会被一直复用（换补位服务商时会漏传新的）
    uploadedServerIds.delete(id)
  })
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
/**
 * 把这条提问里的 PDF 逐页切成整页图片，页图作为**普通图片附件**挂到这条提问上。
 *
 * 为什么做成普通图片附件，而不是另开一条「页图通道」：图片怎么投递（OpenAI 协议内联 data URL、
 * 官方协议传 Files）、历史轮次怎么复用、界面怎么显示、失败怎么重试 —— 全都是跑过真浏览器的现成路；
 * 再造一套平行机制就等于多一处会错的地方，而且历史导出格式也要跟着改。
 *
 * 只做一次：第二次发送（重新生成、追问）直接复用 IndexedDB 里的同一批页图，一页都不重渲。
 * 转不动的那一份保持原样走文字层，并留下一条用户看得懂的说明 —— **绝不静默换路**。
 */
const convertQuestionPdfs = async (
  sessionId: string,
  request: Request,
  provider: Provider,
  signal: AbortSignal,
  onProgress: (current: number, total: number) => void
): Promise<{ request: Request; notes: TranslationMessage[] }> => {
  const notes: TranslationMessage[] = []
  const question = request.question
  const done = imagedSourceIdsOf(question.pdfPages)
  const targets = pdfAttachmentsOf(question.files, provider).filter((file) => !done.has(file.id))
  if (targets.length === 0) {
    return { request, notes }
  }
  const sets: PdfPageSet[] = []
  const pageFiles: FileAttachment[] = []
  const failedNames: string[] = []
  for (const file of targets) {
    signal.throwIfAborted()
    const original = await db.loadFile(file.id)
    if (!original) {
      failedNames.push(file.name)
      continue
    }
    const bytes = new Uint8Array(await original.arrayBuffer())
    const outcome = await renderPdfPages({
      sourceId: file.id,
      name: file.name,
      bytes,
      onProgress,
      signal,
    })
    if (!outcome.ok) {
      failedNames.push(file.name)
      if (typeof console !== 'undefined') {
        console.warn('[pdf-pages]', file.name, outcome.reason, outcome.detail ?? '')
      }
      continue
    }
    const manifest = outcome.manifest
    sets.push({
      sourceId: file.id,
      pageIds: manifest.pages.map((page) => page.id),
      total: manifest.total,
      cut: manifest.cut,
      skipped: manifest.skipped,
    })
    manifest.pages.forEach((page, index) => {
      pageFiles.push({
        id: page.id,
        serverId: null,
        name: `${file.name} · 第 ${index + 1} 页`,
        size: page.bytes,
        isImage: true,
        mimeType: 'image/jpeg',
      })
    })
    if (manifest.cut) {
      notes.push({
        key: 'pdfPagesTruncated',
        params: {
          total: manifest.total,
          sent: manifest.pages.length,
          skipped: manifest.skipped.join('、'),
        },
      })
    }
  }
  if (failedNames.length > 0) {
    notes.push({ key: 'pdfPagesFailed', params: { name: failedNames.join('、') } })
  }
  if (sets.length === 0) {
    return { request, notes }
  }
  const files = [...question.files, ...pageFiles]
  const pdfPages = [...(question.pdfPages ?? []), ...sets]
  const imaged = new Set(pdfPages.map((set) => set.sourceId))
  // 用户口径：走整页图片的那几份**不再**把文字层正文塞进请求（模型看的是原样页面）；
  // 其它附件（Word / PPT / 这份没转成的）的正文一个字都不动。
  const survivors = files.filter((file) => !file.isImage && !imaged.has(file.id))
  const documentText = composeTextForAttachments(survivors) || undefined
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.id === question.id
        ? { ...message, files, pdfPages, documentText }
        : message
    ),
  }))
  persist(sessionId)
  return { request: { ...request, question: { ...question, files, pdfPages, documentText } }, notes }
}

const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  // 本地费用估算：图片转写那次官方调用的费用先累计，主请求等最终 usage 出来再算
  let digestCost = 0
  let costProvider: Provider | undefined
  let costModel = ''
  let costAt = 0
  /** 这一轮实际发起请求的服务商；400 降级重试时要回读它的协议与「关思考」标记 */
  let servingProvider: Provider | undefined
  /** 关思考的扩展字段是否已经因为 400 未知字段去掉过（只降级重试一次） */
  let thinkingDegraded = false
  /** 本次请求是否真的带上了关思考的扩展字段 */
  let thinkingFieldsSent = false
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        thinkingFieldsSent = false
        // 重试时用会话里的最新消息：图片转写、补传的 serverId 都要立刻生效
        request = refreshRequest(sessionId, request)
        // 每次重试都重新读当前服务商：设置页改完立刻生效
        const provider = getActiveProvider()
        // §33.9 顺序铁律：**先把本机抽取等完，再决定这一轮交给谁**（原来这段在路由之后，2026-11-29 真浏览器实测抓到事故：
        // 抽取还在 pending 时先算了路由，「本机明明读得出正文」的文档被当成读不出 → 整轮派给官方代答（真花钱），
        // 而随后抽到的正文又以纯文本形式跟着进了那条官方请求 —— 钱花了、官方却没拿到原件，还显得像模型能力差。
        // 现在：等完 → 正文回填进 request → 才轮到下面的路由与两道闸，判定用的永远是**最新事实**。
        const roundDocuments = request.question.files.filter((file) => !file.isImage)
        if (roundDocuments.length > 0) {
          // 先按附件 id 从 IndexedDB 水合（刷新页面后点「重新生成」就是这条路：读到上次抽好的正文，零重抽），
          // 再等仍在排队的任务收尾（刚选完就发送的那几毫秒），最多等 EXTRACT_WAIT_LIMIT_MS。
          // 等不到不降级给官方：仍 pending 与「本机读不出」同一条路（下面的文档闸会拦住，由用户决定开不开代读）。
          await ensureExtracts(
            roundDocuments.map((file) => ({ id: file.id, name: file.name, mimeType: file.mimeType }))
          )
          await awaitExtracts(roundDocuments.map((file) => file.id), EXTRACT_WAIT_LIMIT_MS)
          const composedText = composeTextForAttachments(roundDocuments)
          if (composedText && request.question.documentText !== composedText) {
            request = { ...request, question: { ...request.question, documentText: composedText } }
            updateSession(sessionId, (session) => ({
              ...session,
              messages: session.messages.map((message) =>
                message.role === 'user' && message.id === request.question.id
                  ? { ...message, documentText: composedText }
                  : message
              ),
            }))
            persist(sessionId)
          }
        }
        // **PDF 整页转成图片**（2026-11-29 用户拍板的主路）：判定与降级见 services/chat/pdfPagesPolicy.ts。
        // 位置必须在这里 —— 路由与两道闸**之前**：转成整页图之后这一轮不再需要「文档解析」能力，
        // 既不会被整轮派去官方 Files（那是按次花钱的），也不该被文档闸拦下。
        // 与上面 §33.9 那条顺序铁律同一个道理：判定永远用刚发生的事实。
        const pdfNotes: TranslationMessage[] = []
        const pdfPlan = planPdfPages(provider, request.question.files, pdfEngineReady())
        if (pdfPlan.mode === 'images') {
          const converted = await convertQuestionPdfs(
            sessionId,
            request,
            provider,
            controller.signal,
            (current, total) => {
              reply = { ...reply, pdfPagesRendering: { current, total } }
              updateReply(sessionId, reply)
            }
          )
          request = converted.request
          pdfNotes.push(...converted.notes)
        } else {
          // 看不了图 / 内核跑不了 pdf.js：退回原来的文字层，并把原因明说（不许静默换路）
          const fallback = pdfPagesFallbackMessage(pdfPlan)
          if (fallback) {
            pdfNotes.push(fallback)
          }
        }
        if (reply.pdfPagesRendering || reply.pdfPagesNotes || pdfNotes.length > 0) {
          reply = {
            ...reply,
            pdfPagesRendering: undefined,
            pdfPagesNotes: pdfNotes.length > 0 ? pdfNotes : undefined,
          }
          updateReply(sessionId, reply)
        }
        // 主服务商缺少本轮需要的能力时，整轮交给补位服务商（通常是 DeepSeek 官方）
        const route = planReplyRoute(provider, requestNeeds(request, initial.search ?? false))
        const serving = route.provider
        servingProvider = serving
        if (serving.id !== provider.id) {
          reply = { ...reply, servedBy: serving.id, routeReasons: route.reasons }
          updateReply(sessionId, reply)
        } else if (reply.servedBy || reply.routeReasons) {
          // 重新生成或改过设置后不再需要补位，清掉上一轮的标记
          reply = { ...reply, servedBy: undefined, routeReasons: undefined }
          updateReply(sessionId, reply)
        }

        // 文档这道闸在**任何请求发出之前**（与图片闸同一个位置、同一套哲学）：
        // 本机没抽出正文、当前服务商自己也不会解析文档、又没打开「让 DeepSeek 官方代读」→
        // 一条请求都不发、不上传任何附件，只留一条点名服务商与开关位置的可操作报错。
        // 已经整页转成图片的 PDF 按「本轮已解决」参与文档判定：内容以整页原样图进请求了，
        // 既不需要文字层，也不需要官方 Files —— documentPolicy 的判定表本身一行没改。
        // 已经整页转成图片的原件：本轮以整页原样图进请求，文字层与官方 Files 都不再需要
        const imagedPdfIds = imagedSourceIdsOf(request.question.pdfPages)
        const documentPlan = planDocuments(
          documentGateStates(roundDocuments, (file) => imagedPdfIds.has(file.id), documentStateOf),
          provider
        ).plan
        if (documentPlan.mode === 'block') {
          preparing = false
          throw new ApiError('protocol', documentBlockMessage(documentPlan, provider))
        }
        // 「派给官方 Files、结果一份原件都不上传」是我最不想看到第二次的组合（2026-11-29 真浏览器抓到过一次，
        // 就是上面那条顺序铁律的成因：钱花了、官方只收到用户那句话）。走官方 Files 的前提是
        // **本轮至少有一份文档真的要靠官方去读**（本机读不出正文的那些才会上传）。
        // 顺序改对之后这条本不可能出现；真出现了也宁可不发 —— 绝不偷偷花钱。
        if (
          documentPlan.mode === 'officialFiles' &&
          roundDocuments.length > 0 &&
          roundDocuments.every((file) => !!documentTextOf(file.id))
        ) {
          preparing = false
          throw new ApiError('protocol', {
            key: 'attachmentNeedsOfficialApi',
            params: { name: roundDocuments[0].name },
          })
        }
        // OpenAI 兼容协议投不了文档：补位也没覆盖、本机又没抽出正文时明确报错，不要悄悄丢附件
        const unsupported =
          isOpenAi(serving) && !request.question.documentText
            ? request.question.files.find((file) => !file.isImage && !imagedPdfIds.has(file.id))
            : undefined
        if (unsupported) {
          preparing = false
          throw new ApiError('protocol', {
            key: 'attachmentNeedsOfficialApi',
            params: { name: unsupported.name },
          })
        }
        // 图片走哪条路只有这一个判定处（纯函数，16 种组合的真值表见 _test/image-policy.test.ts）：
        // - inline：回答这一轮的服务商自己看得懂图 → 图片由 prepareFiles 内联直发，零官方调用；
        // - officialDigest + stored：这条提问已经有转写 → 直接复用，同样零官方调用
        //   （**老会话不被新策略堵住**：复用不再产生官方调用，与「不许偷偷花钱」不冲突）；
        // - officialDigest + delegate：用户显式打开了「让 DeepSeek 官方代看一眼」并且补位配齐
        //   → 才允许花官方的钱把图转写成文字，回答仍由当前服务商完成；
        // - block：服务商看不懂图、又没开代看（第五版默认）→ **在这里就停住**：
        //   prepareFiles 还没跑，所以没有任何上传；请求一条都没发、不进流式、
        //   不进「正在识别图片」、零 token 消耗，只留一条点名服务商与入口的可操作报错。
        const imagePlan = planRoundImages(serving, {
          hasImages: request.question.files.some((file) => file.isImage),
          hasStoredDigest: !!request.question.imageDigest,
        })
        if (imagePlan.mode === 'block') {
          preparing = false
          throw new ApiError('protocol', imageBlockMessage(imagePlan, serving))
        }
        const imageDigests = imagePlan.mode === 'officialDigest'
        if (
          imageDigests &&
          request.question.files.some((file) => file.isImage) &&
          !request.question.imageDigest
        ) {
          const visionProvider = resolveCapabilityProvider(provider, 'vision')
          // 兜底：判定认为补位配齐却拿不到能看图的服务商（同一帧内配置被改）时仍然不静默丢图
          if (!visionProvider) {
            preparing = false
            throw new ApiError('protocol', { key: 'imageNeedsVision' })
          }
          // 转写不是附件上传：失败按普通接口错误展示，不要显示成「上传失败」。
          // 转写完再把 preparing 打开，prepareFiles 的失败仍然按上传失败处理。
          preparing = false
          reply = { ...reply, imageDigesting: true }
          updateReply(sessionId, reply)
          persist(sessionId)
          let digest: ImageDigest
          try {
            digest = await createImageDigest(
              visionProvider,
              request.question.files.filter((file) => file.isImage),
              request.question.content,
              controller.signal
            )
          } catch (error) {
            if (controller.signal.aborted) {
              throw error
            }
            // 不带上状态码：统一用 imageDigestFailed 说明「是补位服务商识别图片失败」，
            // 否则 401 会被归类成当前服务商的 Key 无效，引导到错误的地方
            throw new ApiError(
              error instanceof ApiError ? error.kind : 'protocol',
              {
                key: 'imageDigestFailed',
                params: { message: error instanceof Error ? error.message : String(error) },
              }
            )
          }
          saveServerIds(sessionId, digest.serverIds)
          updateSession(sessionId, (session) => ({
            ...session,
            messages: session.messages.map((message) =>
              message.role === 'user' && message.id === request.question.id
                ? { ...message, imageDigest: digest.text }
                : message
            ),
          }))
          persist(sessionId)
          reply = { ...reply, imageDigesting: false }
          updateReply(sessionId, reply)
          digestCost +=
            estimateCost(visionProvider, visionProvider.model, digest.usage, Date.now()) ?? 0
          preparing = true
        }
        const prepared = await prepareFiles(sessionId, request, controller.signal, serving)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const messages = toRequestMessages(
          prepared.history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder,
          prepared.inline,
          imageDigests
        )
        // 补位时用补位服务商自己的模型，不能把学校集群的模型名发去官方
        const model =
          serving.id === provider.id
            ? (initial.model ?? provider.model ?? FALLBACK_MODEL)
            : serving.model || FALLBACK_MODEL
        // 记录计费上下文：最终 usage 回来时按这个服务商 / 模型 / 请求时间估算
        costProvider = serving
        costModel = model
        costAt = Date.now()
        // 只有官方协议支持服务端标题与联网工具，其余走本地标题和纯对话
        const wantsTitle = titleRequests.has(controller) && !isOpenAi(serving)
        const visualPrompt = useSettings.getState().visualReplies
          ? visualPromptFor(prepared.question.content)
          : ''
        const anthropicBody: CreateMessageRequest = {
          model,
          system: visualPrompt ? SYSTEM_PROMPT + '\n\n' + visualPrompt : SYSTEM_PROMPT,
          messages,
          thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
          safety_check: SAFETY_CHECK,
          tools: serverTools((initial.search ?? false) && supportsCapability(serving, 'search')),
          ...(wantsTitle ? { title: { enabled: true } } : {}),
        }
        // 用户关掉「深度思考」时真的要发关闭字段，否则等于永远开着；
        // 开着 / 跟随默认一律不发，服务商被标记「不支持关闭思考」或已降级过也不发。
        const thinkingFields = thinkingRequestFields({
          protocol: serving.protocol,
          thinking: initial.thinking ?? false,
          degraded: thinkingDegraded,
          unsupported: serving.thinkingOffUnsupported === true,
        })
        thinkingFieldsSent =
          thinkingFields.thinking !== undefined || thinkingFields.reasoning_effort !== undefined
        const openAiBody: OpenAiRequestBody = {
          model,
          messages: toOpenAiMessages(messages, visualPrompt),
          stream: true,
          stream_options: { include_usage: true },
          ...thinkingFields,
          ...(serving.params.temperature === undefined
            ? {}
            : { temperature: serving.params.temperature }),
          ...(serving.params.topP === undefined ? {} : { top_p: serving.params.topP }),
          ...(serving.params.maxTokens === undefined
            ? {}
            : { max_tokens: serving.params.maxTokens }),
        }
        const events = streamChat(serving, anthropicBody, openAiBody, controller.signal)
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            frame ||= requestAnimationFrame(flush)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        // OpenAI 兼容服务商没有服务端标题接口，用首条提问本地生成；
        // 只有图片时用图片转写生成，避免会话一直没有标题
        if (titleRequests.has(controller) && !controller.signal.aborted && !get().importingHistory) {
          const text =
            localTitle(prepared.question.content) || localTitle(prepared.question.imageDigest ?? '')
          if (text) {
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title: text }))
          }
          titleRequests.delete(controller)
        }
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 400 且文案像「不认识这个字段」：多半是关思考的扩展字段（thinking / reasoning_effort）
        // 被这套网关拒了。去掉这些字段重试恰好一次，并把该服务商记进设置、后续不再发。
        if (
          shouldDegradeThinkingFields({
            fieldsSent: thinkingFieldsSent,
            alreadyDegraded: thinkingDegraded,
            status: error instanceof ApiError ? error.status : undefined,
            message: error instanceof Error ? error.message : String(error),
          })
        ) {
          thinkingDegraded = true
          thinkingFieldsSent = false
          if (servingProvider) {
            updateProvider(servingProvider.id, { thinkingOffUnsupported: true })
          }
          continue
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    // 转写失败 / 停止时也要把「识别中」标记清掉，避免写进历史
    reply = { ...reply, imageDigesting: false }
    // 本地费用估算：主请求按最终 usage，图片转写按它自己的 usage；
    // 没有用量就不显示（自定义服务商没有价格表）
    const tokenCost = costProvider
      ? estimateCost(costProvider, costModel, reply.usage, costAt)
      : undefined
    if (tokenCost !== undefined || digestCost > 0) {
      reply = { ...reply, cost: digestCost + (tokenCost ?? 0) }
    }
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    // 本轮费用已写进 reply，直接用内存里的会话刷新该会话小计，不做全库读取
    syncSessionCost(sessionId)
  }
}
