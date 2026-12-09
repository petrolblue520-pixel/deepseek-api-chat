import { memo, useMemo, useRef } from 'react'
import type { Source } from '../../services/chat/view.js'
import { emptyBlockCache, parseMarkdownIncremental, type BlockCache } from '../../services/markdown/blocks.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { useScrollToBottom } from '../messages/scrollContext.js'
import { MarkdownAstRenderer } from './MarkdownAstRenderer.js'
import { useThrottleMarkdownRender } from './useThrottleMarkdownRender.js'
import './markdown.css'
import './highlight.css'

/**
 * 渲染链路：节流 → 解析 AST → 渲染。
 * 传入 sources 时把正文里的 [citation:N] 渲染为角标。
 */
export const Markdown = memo(function Markdown({
  content,
  loading,
  cacheKey,
  className,
  disableLink,
  sources,
}: {
  content: string
  loading: boolean
  cacheKey: string
  className?: string
  disableLink: boolean
  sources?: Source[]
}) {
  const scrollToBottom = useScrollToBottom()
  const throttledMarkdown = useThrottleMarkdownRender(content, loading)
  /**
   * 选路：**只有正在输出的那条**走块级增量，其余一律整篇解析一次。
   *
   * 增量省的是「同一批 node 被一帧一帧重算」，这笔账只在流式期间存在；
   * 首屏、历史消息、完成之后的重挂载都只解析一次，走增量反倒多付一遍切块与逐块前缀比对 ——
   * 实测把打开会话的首屏拖慢 10~24%（N=40 挂 40 行 180.5→223.6 ms、N=400 宽窗 465.0→567.4 ms）。
   * 所以非流式这条连块数组都不分配，直接 toMdAst。
   *
   * 流式转完成的那一次会重新走整篇（loading 在依赖里）：形状必然与整篇一致，
   * 不会留下「最后一次增量比整篇多个把节点」的形状差。等价性由离线断言兜着：
   * 逐块解析 == 整篇、按 7 个字符喂进去 == 整篇、按 1 个字符喂进去 == 整篇
   *（见 _test/markdown-blocks.test.ts），所以两条路对同一篇正文给出同一个 AST。
   *
   * 缓存挂在组件实例上：一个实例就是列表里的一条消息（MessageList 以 message.id 为 key）。
   * 重新生成把正文清零重来也没关系 —— 命中的条件是「同一下标 + 源文本一字不差」，
   * 命中即等价，不存在拿旧内容糊新内容的可能。
   */
  const cacheRef = useRef<BlockCache>(emptyBlockCache())
  const ast = useMemo(() => {
    if (!throttledMarkdown) {
      return null
    }
    if (!loading) {
      // 非流式：不切块、不建缓存（顺手把上一轮流式留下的缓存丢掉，别让它占着内存）
      cacheRef.current = emptyBlockCache()
      return toMdAst(throttledMarkdown, { sources, disableLink })
    }
    const parsed = parseMarkdownIncremental(throttledMarkdown, { sources, disableLink }, cacheRef.current)
    cacheRef.current = parsed.cache
    return parsed.ast
  }, [throttledMarkdown, sources, disableLink, loading])
  return ast ? (
    <MarkdownAstRenderer
      key={cacheKey}
      className={className}
      ast={ast}
      loading={loading}
      onUpdate={scrollToBottom}
    />
  ) : null
})
