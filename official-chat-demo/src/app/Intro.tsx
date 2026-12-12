import { useCallback, useEffect, useRef, useState } from 'react'
import { hasShellBridge } from '../services/shellBridge.js'
import { useSettings } from '../services/settings.js'
import { IconMenuOutline20 } from '../components/base/icons.js'
import './intro.css'

const key = 'chat-demo:intro:2.0'
const step = 500
const samples = [
  [
    100,
    '#527df4',
    '办公',
    'Office',
    '文档和表格占用较小，三年约用 100 GB。',
    'Documents and spreadsheets use around 100 GB.',
  ],
  [
    295,
    '#17aa98',
    '学生轻游戏',
    'Study & games',
    '课件加上几款游戏，用量接近 300 GB。',
    'Coursework and a few games take nearly 300 GB.',
  ],
  [
    430,
    '#edab44',
    '游戏玩家',
    'Gaming',
    '大型游戏把用量推高到 430 GB。',
    'Large games bring storage to 430 GB.',
  ],
  [
    430,
    '#9a79db',
    '视频/3D',
    'Video / 3D',
    '视频和模型素材，同样占了 430 GB。',
    'Video and 3D assets also take 430 GB.',
  ],
  [
    340,
    '#eb7483',
    '开发/VM',
    'Dev / VM',
    '开发工具和虚拟机占了 340 GB。',
    'Dev tools and virtual machines use 340 GB.',
  ],
] as const
const total = samples.reduce((n, d) => n + d[0], 0)
const segments = samples.map(([value], i) => {
  const start = (samples.slice(0, i).reduce((n, d) => n + d[0], 0) * 360) / total
  const span = (value * 360) / total
  const angle = ((start + span / 2 - 90) * Math.PI) / 180
  return {
    start,
    span,
    shift: 'translate(' + 7 * Math.cos(angle) + 'px,' + 7 * Math.sin(angle) + 'px)',
  }
})

export function needsIntro() {
  try {
    return hasShellBridge() && localStorage.getItem(key) !== '1'
  } catch {
    return false
  }
}

export function Intro({ onDone }: { onDone: (value: false) => void }) {
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [index, setIndex] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const current = samples[index]
  const finish = useCallback(() => {
    try {
      localStorage.setItem(key, '1')
    } catch {
      /* unavailable storage */
    }
    onDone(false)
  }, [onDone])
  useEffect(() => {
    const panel = card.current
    const layer = root.current
    if (!panel || !layer) {
      return
    }
    const background = layer.previousElementSibling
    background?.setAttribute('inert', '')
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let timer = 0
    let n = 0
    const exit = () => {
      const menu = document.querySelector<HTMLElement>('[data-menu-target]')
      if (reduced || !panel.animate) {
        finish()
        return
      }
      const a = panel.getBoundingClientRect(),
        b = menu?.getBoundingClientRect()
      const x = (b ? b.x + b.width / 2 : 30) - a.x - a.width / 2
      const y = (b ? b.y + b.height / 2 : 30) - a.y - a.height / 2
      panel.animate(
        [
          { transform: 'none', opacity: 1 },
          { transform: 'scale(.94)', opacity: 1, offset: 0.19 },
          {
            transform: `translate(${x * 0.46}px,${y * 0.73}px) scale(.38)`,
            opacity: 0.96,
            offset: 0.64,
          },
          { transform: `translate(${x}px,${y}px) scale(.025)`, opacity: 0 },
        ],
        { duration: 820, easing: 'cubic-bezier(.55,.01,.65,1)', fill: 'forwards' }
      )
      layer.classList.add('leaving')
      timer = window.setTimeout(() => {
        menu?.animate?.(
          [{ transform: 'scale(.86)' }, { transform: 'scale(1.18)' }, { transform: 'none' }],
          { duration: 460 }
        )
        finish()
      }, 820)
    }
    const next = () => {
      setIndex(++n)
      timer = n === samples.length ? window.setTimeout(exit, 1000) : window.setTimeout(next, step)
    }
    timer = window.setTimeout(next, step)
    return () => {
      window.clearTimeout(timer)
      background?.removeAttribute('inert')
    }
  }, [finish])
  const title = zh ? '可视化回复' : 'Visual replies'
  return (
    <div className="ds-intro" ref={root} role="dialog" aria-modal="true" aria-label={title}>
      <div className="intro-head">
        <IconMenuOutline20 />
        <button type="button" onClick={finish}>
          {zh ? '跳过' : 'Skip'}
        </button>
      </div>
      <article ref={card}>
        <div className="intro-top">
          <strong>
            <b>2.0</b>
            {title}
          </strong>
          <span>0{Math.min(index + 1, 5)} / 05</span>
        </div>
        <h2>{zh ? '3 年后已用容量对比' : 'Storage after 3 years'}</h2>
        <div className="intro-plot">
          <div className="intro-ring">
            <svg viewBox="-120 -120 240 240" aria-hidden="true">
              {segments.map(({ span, start, shift }, i) => (
                <g
                  key={i}
                  style={{
                    transform: i === index ? shift : 'none',
                    opacity: !current || index === i ? 1 : 0.78,
                  }}
                >
                  <circle
                    r="88"
                    fill="none"
                    stroke={samples[i][1]}
                    strokeWidth={i === index ? 39 : 30}
                    pathLength="360"
                    strokeDasharray={`${span - 1} 360`}
                    transform={`rotate(${start - 89.5})`}
                  />
                </g>
              ))}
            </svg>
            <div key={index} className={current ? 'intro-reading' : 'intro-end'}>
              {current ? (
                <>
                  <strong>{((current[0] * 100) / total).toFixed(1)}%</strong>
                  {current[0]} GB
                </>
              ) : (
                <>
                  {zh ? '新版本' : 'New version'}
                  <br />
                  {title}
                </>
              )}
            </div>
          </div>
          <div>
            {samples.map(([value, color, cn, en], i) => (
              <div className="intro-row" key={i} data-active={i === index}>
                <i style={{ background: color }} />
                {zh ? cn : en}
                <span>{value} GB</span>
              </div>
            ))}
          </div>
        </div>
        <div className="intro-story" style={{ borderColor: current?.[1] }}>
          <span key={index}>
            {current
              ? current[zh ? 4 : 5]
              : zh
                ? '在左上角菜单的设置中管理可视化回复。'
                : 'Manage visual replies in Settings from the top-left menu.'}
          </span>
        </div>
        <small>{zh ? '示例数据' : 'Example data'}</small>
      </article>
    </div>
  )
}
