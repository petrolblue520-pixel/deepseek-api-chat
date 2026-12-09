import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { ensureKatex, type Katex } from '../../services/markdown/katex.js'
import { useMathScroll } from './useMathScroll.js'

/** renderToString 外层包裹的标签，组件自己渲染外层，这里切掉 */
const KATEX_WRAPPER = {
  inline: ['<span class="katex">', '</span>'],
  display: ['<span class="katex-display"><span class="katex">', '</span></span>'],
} as const

type MathHtmlResult = {
  html: string
  renderMode: 'katex' | 'fallback'
}

const noop = () => {}

/** KaTeX 渲染公式；出错时保留上次成功的结果（流式中公式未写完），没有则展示原文 */
const useMathHtml = (input: string, isInline: boolean): MathHtmlResult => {
  const previousResultRef = useRef<MathHtmlResult | null>(null)
  const katexRef = useRef(ensureKatex())
  const [katex, setKatex] = useState<Katex | null>(
    katexRef.current instanceof Promise ? null : katexRef.current
  )

  useEffect(() => {
    if (katexRef.current instanceof Promise) {
      katexRef.current.then(setKatex, noop)
    }
  }, [])

  return useMemo((): MathHtmlResult => {
    if (!katex) {
      return { html: input, renderMode: 'fallback' }
    }
    try {
      const [prefix, suffix] = KATEX_WRAPPER[isInline ? 'inline' : 'display']
      const html = katex
        .renderToString(input, { throwOnError: true, strict: false, displayMode: !isInline })
        .slice(prefix.length, -suffix.length)
      const result = { html, renderMode: 'katex' } as const
      previousResultRef.current = result
      return result
    } catch {
      return previousResultRef.current ?? { html: input, renderMode: 'fallback' }
    }
  }, [input, isInline, katex])
}

/**
 * 溢出口的外壳（行内与行间共用一套结构，样式见 markdown.css 的 .ds-math-* 段）：
 *
 *   外壳（不溢出时 display:inline / 行间是 block，**不产生任何额外空隙**）
 *   ├── 滚动容器 .ds-math-viewport —— 只有判定溢出之后才变成 overflow-x:auto 的滚动盒；
 *   │   ├── .katex（KaTeX 原样产物；.base 的 nowrap + min-content 原子盒一条属性都没动，§26）
 *   │   └── .ds-math-track 常驻滑条（sticky 在滚动容器里 → 内容滚它不滚，双向同步）
 *   ├── .ds-math-fade 右侧渐隐遮罩（还有内容在右边才亮）
 *   └── .ds-math-source LaTeX 原文（屏幕上 display:none；打印时用它替掉会被切一半的公式）
 *
 * 判定与同步都在 useMathScroll 里，这里只负责把 ref 交出去。
 */
const useMathShell = (mode: 'inline' | 'display', html: string) => {
  const t = useTranslate()
  const hostRef = useRef<HTMLSpanElement>(null)
  const viewportRef = useRef<HTMLSpanElement>(null)
  const thumbRef = useRef<HTMLSpanElement>(null)
  const { overflowing } = useMathScroll({ mode, contentKey: html, hostRef, viewportRef, thumbRef })
  return {
    hostRef,
    viewportRef,
    thumbRef,
    overflowing,
    label: overflowing ? t('mathScrollableHint') : undefined,
  }
}

/** 溢出时才出现的常驻滑条（放在滚动容器**内部**：既是「公式下方」，又让 §19.4 的
 *  inHorizontalScroller 认出这里正在横滚，手指在滑条上拖不会误拉抽屉） */
const MathTrack = ({ thumbRef }: { thumbRef: RefObject<HTMLSpanElement> }) => (
  <span className="ds-math-track">
    <span className="ds-math-thumb" ref={thumbRef}></span>
  </span>
)

export const MathBlock = memo(function MathBlock({ value }: { value: string }) {
  const { html, renderMode } = useMathHtml(value, false)
  const shell = useMathShell('display', html)
  if (renderMode === 'fallback') {
    return <p className="ds-markdown-paragraph">{html}</p>
  }
  return (
    <span
      className="ds-math-figure"
      data-ds-math-overflow={shell.overflowing ? '1' : '0'}
      ref={shell.hostRef}
    >
      <span
        className="katex-display ds-markdown-math ds-math-viewport"
        ref={shell.viewportRef}
        tabIndex={shell.overflowing ? 0 : undefined}
        role={shell.overflowing ? 'group' : undefined}
        aria-label={shell.label}
      >
        <span className="katex" dangerouslySetInnerHTML={{ __html: html }}></span>
        {shell.overflowing ? <MathTrack thumbRef={shell.thumbRef} /> : null}
      </span>
      {shell.overflowing ? <span className="ds-math-fade" aria-hidden="true"></span> : null}
      <span className="ds-math-source" aria-hidden="true">{'$$' + value + '$$'}</span>
    </span>
  )
})

export const InlineMath = memo(function InlineMath({ value }: { value: string }) {
  const { html, renderMode } = useMathHtml(value, true)
  const shell = useMathShell('inline', html)
  if (renderMode === 'fallback') {
    return html
  }
  return (
    <span
      className="ds-math-inline"
      data-ds-math-overflow={shell.overflowing ? '1' : '0'}
      ref={shell.hostRef}
    >
      <span
        className="ds-math-viewport"
        ref={shell.viewportRef}
        tabIndex={shell.overflowing ? 0 : undefined}
        role={shell.overflowing ? 'group' : undefined}
        aria-label={shell.label}
      >
        <span className="katex" dangerouslySetInnerHTML={{ __html: html }}></span>
        {shell.overflowing ? <MathTrack thumbRef={shell.thumbRef} /> : null}
      </span>
      {shell.overflowing ? <span className="ds-math-fade" aria-hidden="true"></span> : null}
      <span className="ds-math-source" aria-hidden="true">{'$' + value + '$'}</span>
    </span>
  )
})
