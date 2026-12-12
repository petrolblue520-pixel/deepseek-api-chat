import { useTranslate } from '../../i18n/index.js'
import { createContext, memo, useContext, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { IconCheckOutline16, IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import { useSettings } from '../../services/settings.js'
import { parseLayout } from '../../services/markdown/layout.js'
import { VisualView, ExpandedVisual } from './VisualView.js'
import type { ChartMode } from './Chart.js'
import './visual.css'
import styles from './CodeBlock.module.css'

export const InThinking = createContext(false)

/** 代码块标题栏：左侧语言名，右侧复制 */
const CodeInfoRow = ({
  code,
  infostring,
  showDiagram,
  onToggleDiagram,
  onExpand,
}: {
  code: string
  infostring: string
  showDiagram: boolean
  onToggleDiagram?: () => void
  onExpand?: () => void
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
    <div className={styles.container}>
      {onToggleDiagram ? (
        <div className="md-code-block-switch" aria-label={t('mermaidSwitchLabel')}>
          <button
            type="button"
            className={styles.button}
            aria-pressed={showDiagram}
            onClick={() => !showDiagram && onToggleDiagram()}
          >
            {t('mermaidDiagram')}
          </button>
          <button
            type="button"
            className={styles.button}
            aria-pressed={!showDiagram}
            onClick={() => showDiagram && onToggleDiagram()}
          >
            {t('mermaidCode')}
          </button>
        </div>
      ) : (
        <span className={styles.name}>{infostring}</span>
      )}
      <div className="md-code-actions">
        {onExpand && (
          <button
            type="button"
            className={styles.button}
            onClick={onExpand}
            aria-label={t('visualOpen')}
            title={t('visualOpen')}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className={styles.button}
          onClick={async () => {
            if (!(await copyText(code))) {
              showToast({ key: 'copyFailed' })
              return
            }
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
        >
          {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
          <span>{t(copied ? 'copied' : 'copy')}</span>
        </button>
      </div>
    </div>
  )
}

/** 代码块：语言包按需加载，不支持或尚未加载的语言按纯文本显示 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const language = infostring.toLowerCase()
  const thinking = useContext(InThinking)
  const enabled = useSettings((state) => state.visualReplies)
  const renderVisual = enabled && !thinking
  const layout = useMemo(
    () => (renderVisual && !loading ? parseLayout(language, code) : null),
    [renderVisual, loading, language, code]
  )
  const visual =
    renderVisual &&
    (layout !== null ||
      ['mermaid', 'chart', 'svg', 'memory', 'blocks', 'layout'].includes(language))
  const [expanded, setExpanded] = useState(false)
  const [mode, onMode] = useState<ChartMode>()
  const viewProps = { code, loading, language, layout, mode, onMode }
  const [showDiagram, setShowDiagram] = useState(true)
  // 语言包注册在全局 Prism 上，每次渲染直接判断；加载完成后触发一次重渲染
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])
  const renderedHtml = useMemo(() => {
    const name = lang !== null && loaded ? lang : 'plaintext'
    return Prism.highlight(code, Prism.languages[name], name)
  }, [code, lang, loaded])
  return (
    <div className={visual ? 'md-code-block md-visual' : 'md-code-block'}>
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          showDiagram={showDiagram}
          onToggleDiagram={visual ? () => setShowDiagram((show) => !show) : undefined}
          onExpand={visual && showDiagram ? () => setExpanded(true) : undefined}
        />
      </div>
      {visual && showDiagram ? (
        <VisualView {...viewProps} />
      ) : (
        <pre dangerouslySetInnerHTML={{ __html: renderedHtml }}></pre>
      )}
      {visual && expanded && <ExpandedVisual {...viewProps} onClose={() => setExpanded(false)} />}
    </div>
  )
})
