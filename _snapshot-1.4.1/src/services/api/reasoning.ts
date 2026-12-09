/**
 * OpenAI 兼容协议里「思考」载体的解析纯函数（不依赖任何运行时状态，可直接单测）。
 *
 * 分两层：
 * 1. 字段级：各家网关把思考放在不同字段里（`reasoning_content` / `reasoning` /
 *    `reasoning_text` / `reasoning_details` / `thinking_blocks`），这里统一读成一段字符串；
 *    非流式回包的 `choices[].message.reasoning` 用的是同一套字段名，所以同一个函数也适用。
 * 2. 标记级：部分网关把思考内联在 `delta.content` 里（` thinking…`、开头 `思考：`/`Thinking: `），
 *    这里按明确标记切成有序的思考段与正文段，并且能跨分片缓冲。
 *
 * 纪律：只认明确标记。没有标记的内容一律算正文，绝不做「猜前 N 段是思考」这类启发式，
 * 也不允许把找不到边界的候选思考当真思考交出去（宁可不折叠，也不能把真正文吞掉）。
 */

// ---------- 第 1 层：字段级 ----------

/** 字段读取顺序：先命中的非空字段胜出，避免同一段思考被多个字段重复追加 */
const REASONING_FIELDS = [
  'reasoning_content',
  'reasoning_text',
  'reasoning',
  'reasoning_details',
  'thinking_blocks',
] as const

/** 对象里可能的文本键；`content` 可能是字符串，也可能是 `[{ type, text }]` 这类块数组 */
const TEXT_KEYS = ['text', 'thinking', 'summary', 'content', 'reasoning', 'reasoning_content'] as const

/**
 * 把一个未知值读成文本：
 * - 字符串原样返回；
 * - 数组逐项读出后拼接（字符串数组、`[{ type, text }]` 都走这条）；
 * - 对象按 TEXT_KEYS 顺序取第一个非空值（`{ summary, content }`、`{ thinking, signature }` 都走这条）。
 * 只带 `type`/`data` 的加密思考块（`{ type: 'reasoning.encrypted' }`）会读成空串，等于跳过。
 */
const readAnyText = (value: unknown, depth = 0): string => {
  if (typeof value === 'string') {
    return value
  }
  if (depth > 3 || !value || typeof value !== 'object') {
    return ''
  }
  if (Array.isArray(value)) {
    return value.map((item) => readAnyText(item, depth + 1)).join('')
  }
  const record = value as Record<string, unknown>
  for (const key of TEXT_KEYS) {
    const text = readAnyText(record[key], depth + 1)
    if (text) {
      return text
    }
  }
  return ''
}

/**
 * 从一个流分片（delta）或一条完整消息里读出思考文本；没有思考载体时返回空串。
 * 同一份数据里出现多个载体时不拼接，按 REASONING_FIELDS 的顺序取第一个非空的，
 * 否则像 `reasoning_content` + 同文重复的 `reasoning` 这种回包会把思考写两遍。
 */
export const readReasoningText = (source: unknown): string => {
  if (!source || typeof source !== 'object') {
    return ''
  }
  const record = source as Record<string, unknown>
  for (const field of REASONING_FIELDS) {
    const text = readAnyText(record[field])
    if (text) {
      return text
    }
  }
  return ''
}

/** 读出正文文本：字符串直接用，块数组只取文本部分（图片、工具等非文本块丢弃） */
export const readContentText = (value: unknown): string => {
  if (typeof value === 'string') {
    return value
  }
  if (!Array.isArray(value)) {
    return ''
  }
  return value.map((part) => readAnyText(part)).join('')
}

// ---------- 第 2 层：标记级 ----------

/** 思考标签：只认这几个标签名，避免把普通 HTML 片段当思考 */
const OPEN_TAG = /<(?:think|thinking|reasoning)(?:\s[^>]*)?>/i
const CLOSE_TAG = /<\/(?:think|thinking|reasoning)\s*>/i
/** 标记可能被分片截断，缓冲区尾部命中这些前缀时必须留到下一片再判 */
const OPEN_TAG_HEADS = ['<think', '<thinking', '<reasoning'] as const
/** 开头的「思考：」形态；只有整条流的第一个字符处才算，正文中间不认 */
const PREFIX_MARKERS = ['思考：', '思考:', 'thinking:', 'reasoning:'] as const
/** 前缀形态的边界：空行（或思考闭合标签）。找不到边界时攒这么多字符就按正文处理 */
const PREFIX_HOLD_LIMIT = 1200
const PREFIX_END = /\n[ \t]*\n/

export type ReasoningSegment = { kind: 'thinking' | 'text'; text: string }

export type ReasoningSplitState = {
  /** normal：正文扫描；thinking：标签内思考；prefix：开头「思考：」待定 */
  mode: 'normal' | 'thinking' | 'prefix'
  /** 还没定论的尾部缓冲（被截断的标记，或待定的前缀思考），不能提前当正文吐出去 */
  pending: string
  /** 是否仍在流的最开头：只有此时才认「思考：」前缀形态 */
  atStart: boolean
}

export type ReasoningSplitResult = {
  segments: ReasoningSegment[]
  state: ReasoningSplitState
}

export const createReasoningSplitState = (): ReasoningSplitState => ({
  mode: 'normal',
  pending: '',
  atStart: true,
})

/** 缓冲区尾部有多少字符可能是被截断的标记（同一类标记取最长匹配） */
const partialHeadLength = (buffer: string, heads: readonly string[]): number => {
  const longest = Math.max(...heads.map((head) => head.length))
  for (let length = Math.min(buffer.length, longest - 1); length > 0; length--) {
    const tail = buffer.slice(buffer.length - length).toLowerCase()
    if (heads.some((head) => head.startsWith(tail))) {
      return length
    }
  }
  return 0
}

/**
 * 把一个正文分片按思考标记切开，返回有序的思考段与正文段，以及新的解析状态。
 * 相邻同类段会合并，所以「正文 → 思考 → 正文」会得到三段，块顺序由调用方按序落到事件流里。
 */
export const splitReasoningMarkers = (
  state: ReasoningSplitState,
  chunk: string
): ReasoningSplitResult => {
  let buffer = state.pending + chunk
  let mode = state.mode
  let atStart = state.atStart
  const segments: ReasoningSegment[] = []
  const emit = (kind: ReasoningSegment['kind'], text: string) => {
    if (!text) {
      return
    }
    const last = segments.at(-1)
    if (last && last.kind === kind) {
      last.text += text
      return
    }
    segments.push({ kind, text })
  }

  for (;;) {
    if (mode === 'thinking') {
      const close = CLOSE_TAG.exec(buffer)
      if (close) {
        emit('thinking', buffer.slice(0, close.index))
        buffer = buffer.slice(close.index + close[0].length)
        mode = 'normal'
        atStart = false
        continue
      }
      // 闭合标记还没出现：整段先攒着不动，流结束时按正文交出（见 flushReasoningMarkers）。
      // 这样「模型只是在正文里提了一句 <thinking>」不会被误判成思考而把回答折叠掉。
      break
    }

    if (mode === 'prefix') {
      const close = CLOSE_TAG.exec(buffer)
      const blank = PREFIX_END.exec(buffer)
      const end = close && blank ? (close.index <= blank.index ? close : blank) : (close ?? blank)
      if (end) {
        emit('thinking', buffer.slice(0, end.index))
        buffer = buffer.slice(end.index + end[0].length)
        mode = 'normal'
        atStart = false
        continue
      }
      // 一直找不到边界：按正文交出去，避免把真正的回答吞进思考里
      if (buffer.length <= PREFIX_HOLD_LIMIT) {
        break
      }
      mode = 'normal'
      atStart = false
      continue
    }

    if (atStart) {
      const leading = /^[\s\uFEFF]*/.exec(buffer)?.[0] ?? ''
      const rest = buffer.slice(leading.length)
      const lower = rest.toLowerCase()
      const marker = PREFIX_MARKERS.find((item) => lower.startsWith(item.toLowerCase()))
      if (marker) {
        // 标记后的空格与标记前的空白都不算内容，直接丢掉
        buffer = rest.slice(marker.length).replace(/^[ \t]+/, '')
        mode = 'prefix'
        atStart = false
        continue
      }
      if (PREFIX_MARKERS.some((item) => item.toLowerCase().startsWith(lower))) {
        // 还没攒够，无法排除前缀标记：等下一片
        break
      }
      atStart = false
    }

    const open = OPEN_TAG.exec(buffer)
    if (open) {
      emit('text', buffer.slice(0, open.index))
      buffer = buffer.slice(open.index + open[0].length)
      mode = 'thinking'
      atStart = false
      continue
    }
    const hold = partialHeadLength(buffer, OPEN_TAG_HEADS)
    emit('text', buffer.slice(0, buffer.length - hold))
    buffer = buffer.slice(buffer.length - hold)
    break
  }

  return { segments, state: { mode, pending: buffer, atStart } }
}

/**
 * 流结束时把缓冲里的残留交出去：一律按正文。
 * 无论标签内还是前缀形态，只要没等到闭合标记 / 明确边界就还没被判定为思考，
 * 收尾时按正文交出 ⇒ 宁可漏判（折叠入口少一个），也绝不把真正的回答吞进思考里。
 */
export const flushReasoningMarkers = (state: ReasoningSplitState): ReasoningSplitResult => {
  const segments: ReasoningSegment[] = state.pending ? [{ kind: 'text', text: state.pending }] : []
  return { segments, state: { mode: 'normal', pending: '', atStart: false } }
}
