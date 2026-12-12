import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { parseChart } from '../../services/markdown/visualization.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import { Chart, type ChartMode } from './Chart.js'
import type { Layout } from '../../services/markdown/layout.js'
import { staticSvg } from '../../services/markdown/staticSvg.js'
import { LayoutDiagram, SceneView } from './LayoutDiagram.js'
import { compileLayout } from '../../services/markdown/layoutEngine.js'

type Props = {
  code: string
  language: string
  layout: Layout | null
  loading: boolean
  mode?: ChartMode
  onMode: (mode: ChartMode) => void
}

export function VisualView({ code, loading, language, layout, mode, onMode }: Props) {
  const t = useTranslate()
  const scene = useMemo(
    () => (language === 'layout' && !loading ? compileLayout(code) : null),
    [language, code, loading]
  )
  const drawing = useMemo(
    () =>
      language === 'svg' && (!loading || code.trimEnd().endsWith('</svg>'))
        ? staticSvg(code)
        : null,
    [code, loading, language]
  )
  if (scene) {
    return <SceneView scene={scene} />
  }
  if (layout) {
    return <LayoutDiagram layout={layout} />
  }
  if (drawing) {
    return (
      <div className="visual-drawing">
        <img src={drawing.src} alt={drawing.title || t('visualDrawing')} />
      </div>
    )
  }
  if (language === 'mermaid') {
    return <MermaidDiagram code={code} loading={loading} />
  }
  const chart = language === 'chart' ? parseChart(code) : null
  if (chart) {
    return <Chart data={chart} mode={mode ?? chart.type} onMode={onMode} />
  }
  if (loading) {
    return (
      <div className="md-mermaid-status" role="status">
        {t('mermaidLoading')}
      </div>
    )
  }
  return (
    <div className="visual-error">
      {t('visualError')}
      <pre>{code}</pre>
    </div>
  )
}

export function ExpandedVisual({ onClose, ...props }: Props & { onClose: () => void }) {
  const t = useTranslate()
  const ref = useRef<HTMLDialogElement>(null)
  const [zoom, setZoom] = useState(100)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) {
      return
    }
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const title =
    props.layout?.kind === 'memory'
      ? t('visualMemory')
      : props.language === 'layout'
        ? t('visualLayout')
        : props.layout?.kind === 'blocks'
          ? t('visualBlocks')
          : props.language === 'chart'
            ? t('visualChart')
            : props.language === 'svg'
              ? t('visualDrawing')
              : /^\s*mindmap\b/i.test(props.code)
                ? t('visualMind')
                : t('mermaidDiagram')
  return createPortal(
    <dialog
      ref={ref}
      className="visual-dialog"
      aria-label={title}
      onCancel={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === ref.current) {
          onClose()
        }
      }}
    >
      <div className="visual-header">
        <strong>{title}</strong>
        <div className="visual-options">
          {props.language !== 'chart' && (
            <>
              <button
                type="button"
                aria-label={t('visualOut')}
                disabled={zoom <= 50}
                onClick={() => setZoom(zoom - 25)}
              >
                −
              </button>
              <button type="button" title={t('visualFit')} onClick={() => setZoom(100)}>
                {zoom}%
              </button>
              <button
                type="button"
                aria-label={t('visualIn')}
                disabled={zoom >= 400}
                onClick={() => setZoom(zoom + 25)}
              >
                +
              </button>
            </>
          )}
          <button type="button" aria-label={t('close')} onClick={onClose}>
            ×
          </button>
        </div>
      </div>
      <div className="visual-scroll">
        <div
          style={
            { width: zoom + '%', margin: 'auto', '--visual-scale': zoom / 100 } as CSSProperties
          }
        >
          <VisualView {...props} />
        </div>
      </div>
    </dialog>,
    document.body
  )
}
