import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { CodeBlock } from './CodeBlock.js'

const examples = [
  {
    label: 'visualMemory',
    language: 'memory',
    zh: '0x0000–0x0FFF|代码页|页框 5\n0x1000–0x1FFF|数据页|页框 2\n0x2000–0x2FFF|未分配\n...\n0x7000–0x7FFF|栈页|页框 8',
    en: '0x0000–0x0FFF|Code|Frame 5\n0x1000–0x1FFF|Data|Frame 2\n0x2000–0x2FFF|Unallocated\n...\n0x7000–0x7FFF|Stack|Frame 8',
  },
  {
    label: 'visualLayout',
    language: 'layout',
    zh: 'row\n  group 外存\n    stack\n      box 文件页 A\n      box 文件页 B\n      box 文件页 C\n  arrow 读入 B\n  group 物理内存\n    stack\n      box 页缓存 B\n      hole 空闲页框',
    en: 'row\n  group Disk\n    stack\n      box Page A\n      box Page B\n      box Page C\n  arrow Read B\n  group RAM\n    stack\n      box Cached B\n      hole Free frame',
  },
  {
    label: 'visualBlocks',
    language: 'blocks',
    zh: 'A\nB',
    en: 'A\nB',
  },
  {
    label: 'visualPages',
    language: 'memory',
    zh: '第 0 页|有数据\n第 1 页|空\n第 2 页|空\n...\n第 N 页|有数据',
    en: 'Page 0|Data\nPage 1|Empty\nPage 2|Empty\n...\nPage N|Data',
  },
  {
    label: 'visualDrawing',
    language: 'svg',
    zh: overlap('集合 A', '集合 B'),
    en: overlap('Set A', 'Set B'),
  },
  {
    label: 'visualChart',
    language: 'chart',
    zh: '{"type":"bar","title":"每月阅读量","unit":"本","labels":["1 月","2 月","3 月","4 月","5 月","6 月"],"values":[3,5,4,8,6,9]}',
    en: '{"type":"bar","title":"Monthly reading","unit":"books","labels":["Jan","Feb","Mar","Apr","May","Jun"],"values":[3,5,4,8,6,9]}',
  },
  {
    label: 'visualMind',
    language: 'mermaid',
    zh: 'mindmap\n  旅行计划\n    出行\n      车票\n      住宿\n    行李\n      证件\n      衣物\n    游玩\n      美食\n      景点',
    en: 'mindmap\n  Trip plan\n    Travel\n      Tickets\n      Hotel\n    Packing\n      Passport\n      Clothes\n    Activities\n      Food\n      Sights',
  },
  {
    label: 'visualFlow',
    language: 'mermaid',
    zh: 'flowchart TD\n A[提交申请] --> B{审核通过？}\n B -->|是| C[完成办理]\n B -->|否| D[补充材料]\n D --> A',
    en: 'flowchart TD\n A[Apply] --> B{Approved?}\n B -->|Yes| C[Done]\n B -->|No| D[Add details]\n D --> A',
  },
] as const

function overlap(left: string, right: string) {
  return `<svg viewBox="0 0 400 210">
  <circle cx="145" cy="105" r="90" fill="#578af9" fill-opacity="0.4" stroke="#3964d2"/>
  <circle cx="255" cy="105" r="90" fill="#18b997" fill-opacity="0.4" stroke="#188975"/>
  <g text-anchor="middle" font-size="16" fill="#182c49">
    <text x="110" y="111">${left}</text>
    <text x="200" y="111">A ∩ B</text>
    <text x="290" y="111">${right}</text>
  </g>
</svg>`
}

export function VisualExamples() {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [index, setIndex] = useState(0)
  const [open, setOpen] = useState(false)
  const example = examples[index]
  return (
    <details className="visual-examples" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('visualExamples')}</summary>
      {open && (
        <>
          <div className="visual-options">
            {examples.map(({ label }, i) => (
              <button
                key={label}
                type="button"
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <CodeBlock
            key={index}
            infostring={example.language}
            code={zh ? example.zh : example.en}
          />
        </>
      )}
    </details>
  )
}
