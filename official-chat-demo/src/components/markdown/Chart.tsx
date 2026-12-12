import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  canShowPie,
  type ChartData,
  type ChartType,
} from '../../services/markdown/visualization.js'

const colors = [
  '#527df4',
  '#17aa98',
  '#edab44',
  '#9a79db',
  '#eb7483',
  '#379fca',
  '#87b44b',
  '#d87842',
  '#6460c8',
  '#c75aaa',
]
const modes = {
  bar: 'visualBar',
  line: 'visualLine',
  pie: 'visualPie',
  table: 'visualTable',
} as const
export type ChartMode = ChartType | 'table'

type PlotProps = {
  data: ChartData
  active: number
  select: (i: number) => void
}
const compact = (v: number) => (v === 0 ? '0' : Number(v.toPrecision(4)).toString())

function Cartesian({ data: { values, labels, type, unit }, active, select }: PlotProps) {
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(480)
  useEffect(() => {
    if (!container.current || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  // Round outward, keeping zero on a tick for negative and mixed data.
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values) || (min ? 0 : 1)
  const magnitude = Math.max(Number.MIN_VALUE, 10 ** Math.floor(Math.log10(max - min)))
  const tick =
    [0.2, 0.25, 0.5, 1, 2].map((f) => magnitude * f).find((v) => v > 0 && (max - min) / v <= 5) ??
    max - min
  const first = Math.floor(min / tick)
  const last = Math.ceil(max / tick)
  const low = first * tick
  const high = last * tick
  const y = (v: number) => 18 + 180 * ((high - v) / (high - low))
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (last - i) * tick)
  const left = 12 + 7 * Math.max(...ticks.map((v) => compact(v).length))
  const step = Math.max(40, (width - left - 8) / values.length)
  const x = (i: number) => left + (i + 0.5) * step
  const end = left + values.length * step
  const barWidth = Math.min(52, step * 0.55)
  const points = values.map((v, i) => x(i) + ',' + y(v)).join(' ')
  return (
    <div ref={container} className="visual-plot">
      <svg width={end + 8} height="236" fontSize="11">
        {ticks.map((v, i) => (
          <g key={i}>
            <line
              x1={left}
              x2={end}
              y1={y(v)}
              y2={y(v)}
              stroke="currentColor"
              opacity=".15"
              strokeDasharray="3 4"
            />
            <text x={left - 8} y={y(v) + 4} textAnchor="end" fill="currentColor">
              {compact(v)}
            </text>
          </g>
        ))}
        <line x1={left} x2={end} y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".35" />
        {type === 'line' && (
          <polyline
            points={points}
            fill="none"
            stroke={colors[0]}
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        )}
        {values.map((v, i) => {
          const label = Array.from(labels[i])
          const limit = Math.floor((step - 4) / 12)
          return (
            <g
              key={i}
              className="visual-point"
              tabIndex={0}
              role="button"
              aria-label={labels[i] + ' ' + v + ' ' + unit}
              aria-pressed={i === active}
              onPointerEnter={() => select(i)}
              onClick={() => select(i)}
              onFocus={() => select(i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  select(i)
                }
              }}
            >
              <title>
                {labels[i]} · {v} {unit}
              </title>
              {type === 'bar' ? (
                <rect
                  x={x(i) - barWidth / 2}
                  width={barWidth}
                  rx="4"
                  y={Math.min(y(v), y(0))}
                  height={Math.abs(y(0) - y(v))}
                  fill={colors[0]}
                  opacity={active === i ? 1 : 0.64}
                />
              ) : (
                <circle
                  cx={x(i)}
                  cy={y(v)}
                  r={i === active ? 6 : 4}
                  stroke="var(--dsw-alias-bg-layer-2)"
                  strokeWidth="2"
                  fill={colors[0]}
                />
              )}
              {String(v).length * 8 < step - 4 && (
                <text
                  x={x(i)}
                  y={y(v) + (v < 0 ? 16 : -9)}
                  textAnchor="middle"
                  fill="var(--dsw-alias-label-primary)"
                  fontSize="12"
                  fontWeight="500"
                >
                  {v}
                </text>
              )}
              <text
                x={x(i)}
                y="230"
                textAnchor="middle"
                fill="currentColor"
                fontWeight={active === i ? 700 : 400}
              >
                {label.length > limit ? label.slice(0, limit - 1).join('') + '…' : labels[i]}
              </text>
              <rect x={left + i * step} width={step} height="230" fill="transparent" />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function Pie({ data: { labels, values }, active, select }: PlotProps) {
  const total = values.reduce((a, b) => a + b, 0)
  const percent = values.map((v) => (v / total) * 100)
  return (
    <div className="visual-pie">
      <svg viewBox="0 0 200 200" width="190" height="190" aria-hidden="true">
        {percent.map((p, i) => (
          <circle
            key={i}
            cx="100"
            cy="100"
            r="77"
            fill="none"
            pathLength="100"
            stroke={colors[i]}
            strokeWidth={i === active ? 32 : 24}
            strokeDasharray={p + ' ' + (100 - p)}
            strokeDashoffset={-percent.slice(0, i).reduce((a, b) => a + b, 0)}
            transform="rotate(-90 100 100)"
            onClick={() => select(i)}
            onPointerEnter={() => select(i)}
          />
        ))}
        <text
          x="100"
          y="107"
          fill="currentColor"
          fontSize="21"
          fontWeight="600"
          textAnchor="middle"
        >
          {Number(percent[active].toFixed(1))}%
        </text>
      </svg>
      <div>
        {labels.map((label, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={i === active}
            onFocus={() => select(i)}
            onPointerEnter={() => select(i)}
            onClick={() => select(i)}
          >
            <i style={{ backgroundColor: colors[i] }} />
            <span>{label}</span>
            {values[i]}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Chart({
  data,
  mode,
  onMode,
}: {
  data: ChartData
  mode: ChartMode
  onMode: (m: ChartMode) => void
}) {
  const t = useTranslate()
  const [index, select] = useState(0)
  const active = Math.min(index, data.values.length - 1)
  const pie = canShowPie(data.values)
  const current = mode === 'pie' && !pie ? data.type : mode
  return (
    <div className="visual-chart">
      <div className="visual-title">{data.title || t('visualChart')}</div>
      <div className="visual-options">
        {(Object.keys(modes) as ChartMode[]).map(
          (m) =>
            (m !== 'pie' || pie) && (
              <button key={m} type="button" aria-pressed={current === m} onClick={() => onMode(m)}>
                {t(modes[m])}
              </button>
            )
        )}
      </div>
      {current === 'table' ? (
        <div className="visual-plot">
          <table>
            <thead>
              <tr>
                <th>{t('visualItem')}</th>
                <th>
                  {t('visualValue')} {data.unit}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.labels.map((label, i) => (
                <tr key={i}>
                  <td>{label}</td>
                  <td>{data.values[i]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="visual-readout" aria-live="polite">
            {data.labels[active]}{' '}
            <strong>
              {data.values[active]} {data.unit}
            </strong>
          </div>
          {current === 'pie' ? (
            <Pie data={data} active={active} select={select} />
          ) : (
            <Cartesian data={{ ...data, type: current }} active={active} select={select} />
          )}
        </>
      )}
    </div>
  )
}
