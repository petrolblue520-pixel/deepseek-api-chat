import type { Root, RootContent } from 'mdast'
import type { Source } from '../chat/view.js'
import { toMdAst } from './parse.js'

/**
 * Markdown 的块级增量解析。
 *
 * 病根：流式输出时每个字符都会把整篇正文重新 toMdAst 一遍（整篇重解析，代价随长度平方增长），
 * 并且解析产物每次都是全新对象，渲染层每个块的 memo 都比不过身份比较，整条回答的子树每帧重新协调。
 *
 * 这里的做法：先把正文按「安全块边界」切成顶层块（纯函数），与上一次的切块结果按下标前缀对齐。
 * 文本只会往尾部追加，前面的块源文本一个字都不会变，于是可以直接复用上一次解析出来的同一批 node 对象，
 * 只重解析从第一个变化点开始的块。未变化的块拿到的还是同一个 node 引用，
 * 渲染层的 memo 就真能 bail（KaTeX 与 Prism 自然也不会重跑）。
 *
 * 判定「哪些位置可以切」「哪一段是新的」全是纯函数，离线断言在 _test/markdown-blocks.test.ts：
 * 逐块解析再拼接的结果必须与整篇解析完全一致，包括把正文一句一句喂进去的流式路径。
 */

/** 解析选项：会影响解析结果的就这两样 */
export type MarkdownParseOptions = {
  sources: Source[] | undefined
  disableLink: boolean
}

/** 上一次的切块与解析结果；按不可变用，每轮返回新的 */
export type BlockCache = {
  /** 选项指纹：变了就整块作废，绝不拿旧选项的产物去糊新选项 */
  signature: string
  /** 上一次每一块的源文本 */
  blocks: string[]
  /** 与 blocks 一一对应的解析产物 */
  children: RootContent[][]
}

export const emptyBlockCache = (): BlockCache => ({ signature: '', blocks: [], children: [] })

const isBlank = (line: string) => line.trim() === ''

/** 行首缩进（制表符按 4 格折算，与 CommonMark 的口径一致） */
const indentOf = (line: string) => {
  let count = 0
  for (const char of line) {
    if (char === ' ') {
      count += 1
    } else if (char === '\t') {
      count += 4
    } else {
      break
    }
  }
  return count
}

/** 列表项起手行：- * + 或 1. / 1) 后面跟空白或行尾 */
const isListItem = (line: string) => /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)

// 反引号用码位取，免得这个文件里到处是转义
const backtick = String.fromCharCode(96)
const fencePattern = new RegExp('^ {0,3}(' + backtick + '{3,}|~{3,})')

/** 围栏行：三个以上的反引号或波浪线 */
const fenceOf = (line: string) => fencePattern.exec(line)?.[1] ?? null

/** 能跨过空行的 HTML 原始块（类型 1-4）的起手标签：跨过去切就把一段 HTML 拦腰切断 */
const rawHtmlTagOf = (line: string) =>
  /^ {0,3}<(script|pre|style|textarea|title)\b/i.exec(line)?.[1] ?? null

/**
 * 引用式链接定义（[label]: url）与脚注定义（[^label]: ...）能让**前面**块里的
 * [x][home] / [^1] 变成 link / footnoteReference 节点，而单独解析前面那块时定义不在场，
 * 拿到的就是原样文本，形状与整篇解析不一样。这是唯一一类跨块的定义依赖，
 * 一律「见到定义就整篇不切」处理：那种回答退回整篇解析（也就是本改动之前的行为），
 * 宁可不省，也不许把引用式链接与脚注渲染成原文。
 */
const definitionPattern = /^ {0,3}\[\^?[^\]]+\]:/m

/** 数一行里某个定界符出现几次，跳过被反斜杠转义的那些 */
const countDelimiters = (line: string, delimiter: string) => {
  let count = 0
  let at = line.indexOf(delimiter)
  while (at >= 0) {
    if (line[at - 1] !== '\\') {
      count += 1
    }
    at = line.indexOf(delimiter, at + delimiter.length)
  }
  return count
}

/**
 * 按安全块边界切块（纯函数）。
 *
 * 只在「一行空行 + 下一行确实另起一坨」的地方切。不切的情形：
 * - 代码围栏没关（切进去等于把代码块劈成两半）；
 * - 两个美元符的展示公式或方括号公式没关（同上，公式会被劈断）；
 * - pre / script 这类能跨空行的 HTML 原始块没关；
 * - 下一行缩进 4 格以上（那是上一块的延续内容，不是新块）；
 * - 正文里有引用式链接或脚注的**定义行**（见上面 definitionPattern 的说明）；
 * - 上一块是列表项：列表项后接空行再接缩进内容是松散列表的延续，
 *   接空行再接又一个列表项也是同一个列表，两种都必须合成一块解析，
 *   否则会被拆成两个紧列表，间距与松散度都跟原来不一样。
 * 空行不进任何块（块文本首尾都不带空行），流式末尾那一段永远整块重解析。
 */
export const splitMarkdownBlocks = (text: string): string[] => {
  if (definitionPattern.test(text)) {
    return [text]
  }
  const lines = text.split('\n')
  const segments: { start: number; end: number }[] = []
  let start = -1
  let previous = -1
  let afterBlank = false
  let fence: string | null = null
  let rawTag: string | null = null
  let mathOpen = false
  let bracketOpen = false
  const close = (end: number) => {
    if (start >= 0 && start <= end) {
      segments.push({ start, end })
    }
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (isBlank(line)) {
      afterBlank = true
      continue
    }
    if (afterBlank && previous >= 0) {
      const indent = indentOf(line)
      const previousIsItem = isListItem(lines[previous])
      // 上一块是列表项时，只有「零缩进 + 下一行不是列表项」才敢切
      const safe =
        fence === null &&
        rawTag === null &&
        !mathOpen &&
        !bracketOpen &&
        (previousIsItem ? indent === 0 && !isListItem(line) : indent < 4)
      if (safe) {
        close(previous)
        start = index
      }
    } else if (start < 0) {
      start = index
    }
    previous = index
    afterBlank = false
    // 状态在判完之后才更新：判的是「走到这一行时还在不在块里」
    const mark = fenceOf(line)
    if (fence !== null) {
      if (mark !== null && mark[0] === fence[0] && mark.length >= fence.length && isBlank(line.slice(mark.length))) {
        fence = null
      }
    } else if (mark !== null) {
      fence = mark
    }
    if (rawTag !== null) {
      if (line.toLowerCase().includes('</' + rawTag)) {
        rawTag = null
      }
    } else {
      rawTag = rawHtmlTagOf(line)
    }
    const mathMarks = countDelimiters(line, '$$')
    if (mathMarks % 2 === 1) {
      mathOpen = !mathOpen
    }
    bracketOpen = countDelimiters(line, '\\[') > countDelimiters(line, '\\]')
  }
  close(previous)
  const blocks: string[] = []
  for (const segment of segments) {
    const block = lines.slice(segment.start, segment.end + 1).join('\n')
    if (!isBlank(block)) {
      blocks.push(block)
    }
  }
  return blocks
}

/** 两份切块结果的公共前缀长度：文本只往尾部追加，前缀之外才是真的变了 */
export const commonBlockPrefixLength = (current: string[], previous: string[]): number => {
  const limit = Math.min(current.length, previous.length)
  let index = 0
  while (index < limit && current[index] === previous[index]) {
    index += 1
  }
  return index
}

/**
 * 选项指纹。sources 传空数组与不传结果不同（空数组会把 [citation:N] 删掉，不传则原样留着），
 * 所以两者必须分开记；来源的 index、标题、链接也要进去，换了来源绝不能命中旧缓存。
 */
const optionsSignature = (options: MarkdownParseOptions) => {
  const { sources, disableLink } = options
  const links = disableLink ? 'dl|' : 'el|'
  if (!sources) {
    return links + 'none'
  }
  return links + sources.length + '|' + sources.map((source) => source.index + ':' + source.title + ':' + source.url).join(',')
}

/**
 * 增量解析：返回与整篇解析等价的 AST，外加可以交给下一轮的缓存（纯函数）。
 *
 * 未变化的块复用同一个 node 数组（因此每个 node 的身份也不变），
 * 渲染层 MarkdownBlock 的 memo 就能整棵子树跳过。
 */
export const parseMarkdownIncremental = (
  text: string,
  options: MarkdownParseOptions,
  cache: BlockCache
): { ast: Root; cache: BlockCache } => {
  const signature = optionsSignature(options)
  const blocks = splitMarkdownBlocks(text)
  const known = cache.signature === signature ? cache.blocks : []
  const knownChildren = cache.signature === signature ? cache.children : []
  const matched = commonBlockPrefixLength(blocks, known)
  const childrenByBlock: RootContent[][] = []
  const children: RootContent[] = []
  for (let index = 0; index < blocks.length; index += 1) {
    // 命中前缀 = 这块源文本与上次解析的一字不差，直接搬上次的 node
    const parsed = index < matched ? knownChildren[index] : toMdAst(blocks[index], options).children
    childrenByBlock.push(parsed)
    for (const child of parsed) {
      children.push(child)
    }
  }
  return { ast: { type: 'root', children }, cache: { signature, blocks, children: childrenByBlock } }
}
