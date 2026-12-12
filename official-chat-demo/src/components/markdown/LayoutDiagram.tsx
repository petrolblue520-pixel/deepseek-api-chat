import { useId, useState, type CSSProperties } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { rangeSize, type Layout } from '../../services/markdown/layout.js'
import { compileBlocks, type Scene, type Shape } from '../../services/markdown/layoutEngine.js'
import './layout.css'

function SymbolShape({ shape, pattern }: { shape: Shape; pattern: string }) {
  const { x, y, width: w, height: h, op, lines, horizontal, tone } = shape
  const cx = x + w / 2
  const cy = y + h / 2
  const fill =
    op === 'hole' ? 'url(#' + pattern + ')' : op === 'group' ? 'none' : 'var(--cell-' + tone + ')'
  const textY = shape.textY
  const base = y + h - 9
  return (
    <g data-op={op} stroke="var(--layout-line)" strokeWidth="1.5">
      {op === 'arrow' ? (
        horizontal ? (
          <path d={`M${x} ${base}h${w}m-8 -6l8 6 -8 6`} strokeWidth="2" fill="none" />
        ) : (
          <path
            d={`M${cx} ${y + lines.length * 21}V${base}m-6 -8l6 8 6 -8`}
            strokeWidth="2"
            fill="none"
          />
        )
      ) : op === 'circle' ? (
        <circle cx={cx} cy={cy} r={w / 2} fill={fill} />
      ) : (
        op !== 'label' &&
        op !== 'heading' && (
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx={op === 'group' ? 12 : 0}
            fill={fill}
            strokeDasharray={op === 'group' ? '5 4' : undefined}
          />
        )
      )}
      {lines.map((line, i) => (
        <text
          key={i}
          x={cx}
          y={textY + i * 21}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={op === 'arrow' ? 14 : 16}
          fontWeight={op === 'group' || op === 'heading' ? 650 : 500}
          fill="currentColor"
          stroke="none"
        >
          {line}
        </text>
      ))}
    </g>
  )
}

export function SceneView({ scene }: { scene: Scene }) {
  const pattern = 'hatch-' + useId().replaceAll(':', '')
  const description = scene.shapes.flatMap((s) => s.lines).join(' · ')
  return (
    <div className="layout-scene" style={{ '--scene-width': scene.width + 'px' } as CSSProperties}>
      <svg viewBox={`0 0 ${scene.width} ${scene.height}`} role="img" aria-label={description}>
        <defs>
          <pattern id={pattern} width="8" height="8" patternUnits="userSpaceOnUse">
            <path d="M0 8L8 0" stroke="currentColor" opacity=".15" />
          </pattern>
        </defs>
        {scene.shapes.map((shape, i) => (
          <SymbolShape key={i} shape={shape} pattern={pattern} />
        ))}
      </svg>
    </div>
  )
}

function memoryTone(label: string) {
  if (/未分配|空洞|^空$|空闲|未使用|^hole$|unallocated|^empty$|^free$/i.test(label)) {
    return 'hole'
  }
  if (/代码|code|text/i.test(label)) {
    return 'code'
  }
  if (/栈|stack/i.test(label)) {
    return 'stack'
  }
  if (/堆|heap/i.test(label)) {
    return 'heap'
  }
  return 'data'
}

function MemoryView({ entries, pages }: Extract<Layout, { kind: 'memory' }>) {
  const t = useTranslate()
  const [index, setIndex] = useState(() => entries.findIndex(Boolean))
  const selected = entries[index]
  const size = selected && rangeSize(selected.address)
  const hasTarget = entries.some((e) => e?.target)
  const storage = !pages && entries.every((e) => !e || /\d\s*[KMGT]i?B$/i.test(e.address))
  return (
    <div className="layout-memory">
      <div className="visual-title">
        {t(pages ? 'visualPages' : storage ? 'visualStorage' : 'visualMemory')}
      </div>
      <div className="memory-scroller">
        <div className={pages ? 'memory-pages' : 'memory-rows'} data-targets={hasTarget}>
          {entries.map((entry, i) => {
            if (!entry) {
              return (
                <div key={i} className="memory-gap" aria-label={t('visualOmitted')}>
                  {pages ? '…' : '⋮'}
                </div>
              )
            }
            return (
              <button
                type="button"
                key={i}
                className="memory-entry"
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
                onFocus={() => setIndex(i)}
              >
                <span className="memory-address">{entry.address}</span>
                <span
                  className={'memory-cell memory-' + memoryTone(entry.label)}
                  style={
                    storage && memoryTone(entry.label) !== 'hole'
                      ? { backgroundColor: 'var(--cell-' + (i % 5) + ')' }
                      : undefined
                  }
                >
                  {entry.label}
                </span>
                {entry.target && (
                  <span className="memory-target">
                    <span aria-hidden="true">⟶</span>
                    {entry.target}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
      {selected && (
        <div className="memory-detail" aria-live="polite">
          <strong>{selected.label}</strong>
          <span>{selected.address}</span>
          {size && <span>{size}</span>}
          {selected.target && <span>→ {selected.target}</span>}
        </div>
      )}
      <div className="memory-note">{t('visualScale')}</div>
    </div>
  )
}

export function LayoutDiagram({ layout }: { layout: Layout }) {
  const t = useTranslate()
  if (layout.kind === 'memory') {
    return <MemoryView {...layout} />
  }
  if (layout.kind === 'cache') {
    return (
      <div className="layout-cache">
        <div className="cache-source">{layout.source}</div>
        <div aria-hidden="true">⇄</div>
        <div className="cache-store">
          <strong>
            {layout.cache} · {t('visualCache')}
          </strong>
          <div className="cache-unit">
            {layout.unit} · {layout.description}
          </div>
        </div>
      </div>
    )
  }
  const scene = compileBlocks(layout.rows)
  return <SceneView scene={scene} />
}
