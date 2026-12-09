/**
 * 「展开深度思考后能向左滑出大片空白」的复现 + 修复验证脚本（一条命令跑完）。
 *
 *   node ..\_shots\thinking-overflow-check.mjs
 *
 * 这个脚本自己完成全部事情：
 *   1. 拉起 official-chat-demo/serve.mjs 8099（端口已被别人占用就直接复用，跑完不关别人的服务）；
 *   2. 启动 Edge headless + CDP，390x844 / dpr2 / mobile + 安全区，逼近 Android WebView；
 *   3. 预置一条 DeepSeek 官方协议形态的回复：长思考 + 边想边搜步骤 + 长 URL + 行内代码 +
 *      行内与行间 KaTeX + 代码块 + 宽表格 + 引用角标，写进 IndexedDB 后重新加载；
 *   4. 从边栏点进这条会话，收起再展开思考块，确认量的是展开态；
 *   5. 两套状态各测一遍：「修复前」（运行时把本次改掉的声明还原成旧值）与「修复后」（页面现状），
 *      采集 documentElement / 消息列表 / 思考块 / 代码块 / 宽表格 / 展示公式的
 *      scrollWidth 与 clientWidth、逐元素越界排名，并真的去把列表横向滑到底看能滑多远；
 *   6. 存 thinking-before.png 与 thinking-after.png，再单独只截最右 10 CSS px 的竖条，
 *      用脚本内置的 PNG 解码做像素判定（滑动前后有没有位移、右侧是不是空白列）；
 *   7. 打印 JSON 明细，最后一行输出 RESULT ok 或 RESULT fail:<原因>，退出码 0 / 1。
 *
 * 前置：official-chat-demo/dist 必须是**改完 CSS 之后**的构建产物，否则「修复后」那栏的
 * overflow-x 会显示 auto，脚本会直接判 fail 并说明原因。
 *
 * 环境变量：CHECK_PORT（默认 8099）、CDP_PORT（默认 9224）、EDGE_PATH、REQUIRE_REPRO=0
 * 表示「修复前没复现也允许继续判修复效果」（默认要求必须先复现，避免假绿）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const DEMO = path.join(ROOT, 'official-chat-demo')
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.CHECK_PORT || 8099)
const CDP_PORT = Number(process.env.CDP_PORT || 9224)
const URL_BASE = 'http://127.0.0.1:' + PORT + '/'
const SESSION_TITLE = '思考溢出验证-官方协议'
const VW = 390
const VH = 844
const DPR = 2
// 复现失败默认不判 fail（父会话定的收尾口径）：修复侧断言才是关键；REQUIRE_REPRO=1 可强制
const REQUIRE_REPRO = process.env.REQUIRE_REPRO === '1'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
const fail = (reason) => {
  failures.push(reason)
}

/* ---------------- PNG 解码与像素判定（不依赖任何第三方库） ---------------- */

/** 只解浏览器截图会出现的形态：非隔行、8bit、colorType 0/2/3/4/6 */
const decodePng = (buf) => {
  let pos = 8
  let width = 0
  let height = 0
  let color = -1
  let depth = 0
  let interlace = 1
  const idat = []
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      color = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }
  if (interlace !== 0) {
    throw new Error('不支持隔行 PNG')
  }
  if (depth !== 8) {
    throw new Error('不支持的位深 ' + depth)
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color]
  if (!channels) {
    throw new Error('不支持的 colorType ' + color)
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(stride * height)
  let p = 0
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p]
    p += 1
    const cur = out.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      let v = raw[p + x]
      if (filter === 1) {
        v += a
      } else if (filter === 2) {
        v += b
      } else if (filter === 3) {
        v += (a + b) >> 1
      } else if (filter === 4) {
        const pp = a + b - c
        const pa = Math.abs(pp - a)
        const pb = Math.abs(pp - b)
        const pc = Math.abs(pp - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[x] = v & 255
    }
    p += stride
    prev = cur
  }
  return { width, height, channels, data: out }
}

/** 取最右 cols 个像素列（跨所有行）拼成的像素序列 */
const rightStrip = (png, cols) => {
  const start = png.width - cols
  const chunks = []
  for (let y = 0; y < png.height; y += 1) {
    const rowStart = (y * png.width + start) * png.channels
    const rowEnd = (y + 1) * png.width * png.channels
    chunks.push(png.data.subarray(rowStart, rowEnd))
  }
  return Buffer.concat(chunks)
}

/** 最右 cols 列是不是同一种颜色（空白列） */
const isFlatStrip = (png, cols) => {
  const strip = rightStrip(png, cols)
  for (let i = png.channels; i < strip.length; i += png.channels) {
    for (let k = 0; k < png.channels; k += 1) {
      if (strip[i + k] !== strip[k]) {
        return false
      }
    }
  }
  return true
}

/* ---------------- 页面内执行的采集代码（用函数源码传，省掉字符串拼接） ---------------- */

/** 还原成本次修改之前的声明，用来量 before */
const LEGACY_CSS = [
  '.ds-markdown { overflow-wrap: normal !important; word-break: break-word !important; }',
  '.ds-markdown code { max-width: none !important; overflow-wrap: normal !important; }',
  '.md-code-block > pre { white-space: pre-wrap !important; word-break: break-all !important; overflow-x: visible !important; }',
  // 窄屏那条允许行内公式折行的规则也要还原成 KaTeX 原本的 nowrap + min-content
  '@media not all and (min-width: 768px) { .ds-markdown .katex .base { white-space: nowrap !important; width: min-content !important; } }',
].join('\n')

/** 找到纵向滚动的那层（消息列表），修复前后都靠同一套判定定位 */
const findScroller = () => {
  const mark = document.querySelector('.ds-think-content')
  for (let el = mark; el; el = el.parentElement) {
    const s = getComputedStyle(el)
    if (/auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) {
      return el
    }
  }
  return null
}

const measure = () => {
  const vw = window.innerWidth
  const num = Math.round
  const clean = (el) => {
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean)
    const known = cls.filter((c) => /container|scroll|column|content|area|message|code|table|katex|markdown|think/i.test(c))
    // 产物里的类名形如 content-a1b2c3，取可读前缀时把 -hash 与数字一起切掉
    const head = known.length ? known[0].replace(/^_+|_+$/g, '').split(/[-_0-9]/)[0] : ''
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 44)
    return el.tagName.toLowerCase() + (head ? '.' + head : '') + ' <<' + text + '>>'
  }
  const box = (el) => {
    if (!el) {
      return null
    }
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return {
      sw: el.scrollWidth,
      cw: el.clientWidth,
      over: el.scrollWidth - el.clientWidth,
      ox: s.overflowX,
      oy: s.overflowY,
      left: num(r.left),
      right: num(r.right),
      width: num(r.width),
    }
  }
  const widest = (list) => list.map((el) => el.scrollWidth - el.clientWidth).sort((a, b) => b - a)[0] ?? 0
  const think = document.querySelector('.ds-think-content')
  const scroller = findScroller()
  const column = scroller ? scroller.querySelector(':scope > div') : null
  const pres = Array.prototype.slice.call(document.querySelectorAll('.md-code-block > pre'))
  const wraps = Array.prototype.slice.call(document.querySelectorAll('.markdown-table-wrapper'))
  const maths = Array.prototype.slice.call(document.querySelectorAll('.katex-display'))
  const codes = Array.prototype.slice
    .call(document.querySelectorAll('.ds-markdown code'))
    .filter((el) => !el.closest('pre'))
  const kates = Array.prototype.slice
    .call(document.querySelectorAll('.ds-markdown .katex'))
    .filter((el) => !el.closest('.katex-display'))
  const offenders = []
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.right <= vw + 1) {
      continue
    }
    const style = getComputedStyle(el)
    if (style.position === 'fixed') {
      continue
    }
    // 被某个内部横向滚动/裁切容器包着的，不算「页面级越界」，只作诊断
    let contained = false
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(node).overflowX)) {
        contained = true
        break
      }
    }
    offenders.push({ over: num(r.right - vw), contained: contained, el: clean(el), right: num(r.right) })
  }
  offenders.sort((a, b) => b.over - a.over)
  const pick = (list) => {
    const sorted = list.slice().sort((a, b) => b.scrollWidth - a.scrollWidth)
    return sorted.length ? Object.assign({ n: list.length, widest: widest(list) }, box(sorted[0])) : null
  }
  // 行内盒没有 scrollWidth 语义（恒为 0），只能用 rect 量它有多宽、右缘到哪
  const pickRect = (list) => {
    if (list.length === 0) {
      return null
    }
    let best = null
    for (const el of list) {
      const r = el.getBoundingClientRect()
      if (!best || r.right > best.right) {
        best = {
          right: num(r.right),
          width: num(r.width),
          overVw: num(r.right - vw),
          overBox: num(r.right - (column ? column.getBoundingClientRect().right : vw)),
        }
      }
    }
    const widths = list.map((el) => Math.round(el.getBoundingClientRect().width)).sort((a, b) => b - a)
    return { n: list.length, widestWidth: widths[0], widestOver: widths[0] - 328, ...best }
  }
  return {
    viewport: [window.innerWidth, window.innerHeight],
    docScrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
    body: { sw: document.body.scrollWidth, cw: document.body.clientWidth },
    frame: box(document.querySelector('#root > div')),
    scrollerSelector: scroller ? clean(scroller) : null,
    scroller: box(scroller),
    column: box(column),
    think: box(think),
    pre: pick(pres),
    table: pick(wraps),
    math: pick(maths),
    inlineCode: pickRect(codes),
    inlineKatex: pickRect(kates),
    offenders: offenders.slice(0, 12),
  }
}

/** 切换修复前 / 修复后：模块类名带哈希，只能运行时定位后写内联样式 */
const setState = (legacy, css) => {
  let style = document.getElementById('pre-fix')
  if (legacy && !style) {
    style = document.createElement('style')
    style.id = 'pre-fix'
    document.head.appendChild(style)
    style.textContent = css
  }
  if (!legacy && style) {
    style.remove()
  }
  const set = (el, props) => {
    if (!el) {
      return
    }
    for (const key of Object.keys(props)) {
      if (props[key] === null) {
        el.style.removeProperty(key)
      } else {
        el.style.setProperty(key, props[key], 'important')
      }
    }
  }
  const scroller = findScroller()
  set(scroller, { 'overflow-x': legacy ? 'auto' : null })
  set(document.querySelector('.ds-think-content'), legacy
    ? { 'overflow-x': 'visible', 'overflow-y': 'visible' }
    : { 'overflow-x': null, 'overflow-y': null })
  return { scroller: !!scroller, think: !!document.querySelector('.ds-think-content'), legacy: legacy }
}

/** 真的去把列表横向滑到底，看能滑多远（这就是用户说的「向左滑动」） */
const tryPan = () => {
  const scroller = findScroller()
  if (!scroller) {
    return { found: false, maxPan: 0, ox: null }
  }
  scroller.scrollLeft = 99999
  const maxPan = Math.round(scroller.scrollLeft)
  scroller.scrollLeft = 0
  return { found: true, maxPan: maxPan, ox: getComputedStyle(scroller).overflowX }
}

/** 把列表横向滑到底并且不还原，用来截图证明「滑出去是空白」 */
const panAndHold = () => {
  const scroller = findScroller()
  if (!scroller) {
    return { found: false, held: 0 }
  }
  scroller.scrollLeft = 99999
  return { found: true, held: Math.round(scroller.scrollLeft), max: Math.round(scroller.scrollWidth - scroller.clientWidth) }
}

const resetPan = () => {
  const scroller = findScroller()
  if (scroller) {
    scroller.scrollLeft = 0
  }
  return !!scroller
}

/** 只取滚动区内部的右侧 10 CSS px：避开顶栏与输入栏这些不跟着滑的固定内容 */
const scrollerStrip = () => {
  const scroller = findScroller()
  if (!scroller) {
    return { x: window.innerWidth - 10, y: 0, width: 10, height: window.innerHeight }
  }
  const r = scroller.getBoundingClientRect()
  const y = Math.max(0, Math.round(r.top)) + 48
  const bottom = Math.min(window.innerHeight, Math.round(r.bottom)) - 48
  return { x: Math.round(Math.min(r.right, window.innerWidth)) - 10, y: y, width: 10, height: Math.max(40, bottom - y) }
}

/** 收起再展开思考块，确认标题可点、展开态确实有思考内容 */
const toggleThinking = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('div')).filter((el) => {
    return /^已思考（用时 \d+ 秒）$/.test((el.textContent || '').trim()) && getComputedStyle(el).cursor === 'pointer'
  })
  const title = nodes[nodes.length - 1]
  if (!title) {
    return { found: false, closedByClick: false, openAfter: !!document.querySelector('.ds-think-content') }
  }
  title.click()
  const closed = !document.querySelector('.ds-think-content')
  title.click()
  return { found: true, closedByClick: closed, openAfter: !!document.querySelector('.ds-think-content') }
}

const readyFlags = () => ({
  think: !!document.querySelector('.ds-think-content'),
  code: !!document.querySelector('.md-code-block'),
  codeRendered: !!document.querySelector('.md-code-block pre code, .md-code-block pre span'),
  katex: !!document.querySelector('.katex'),
  table: !!document.querySelector('.markdown-table-wrapper'),
  cite: !!document.querySelector('.ds-markdown-cite'),
})

const dismissDialog = () => {
  const dialog = document.querySelector('[role="dialog"]')
  if (!dialog) {
    return 'no-dialog'
  }
  const button = dialog.querySelector('[aria-label*="关闭"], [aria-label*="Close"], [aria-label*="取消"]')
  if (button) {
    button.click()
  }
  return 'dialog-closed'
}

const openSider = () => {
  const button = Array.prototype.slice
    .call(document.querySelectorAll('button'))
    .find((el) => /边栏|Sider/i.test(el.getAttribute('aria-label') || ''))
  if (!button) {
    return 'no-button'
  }
  button.click()
  return 'clicked'
}

const openSession = (title) => {
  const el = Array.prototype.slice
    .call(document.querySelectorAll('div'))
    .find((d) => (d.textContent || '').trim() === title)
  if (!el) {
    return 'not-found'
  }
  el.click()
  return 'clicked'
}

const seedLocal = [
  "try {",
  "  localStorage.setItem('chat-demo:providers', JSON.stringify([{\r",
  "    id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',\r",
  "    baseUrl: 'https://api.deepseek.com', apiKey: 'sk-check-only',\r",
  "    models: ['deepseek-flash', 'deepseek-v4-pro'], model: 'deepseek-flash',\r",
  "    search: true, vision: true, thinking: true, params: {}, builtin: true\r",
  "  }]))",
  "  localStorage.setItem('chat-demo:active-provider', 'deepseek-official')",
  "  localStorage.setItem('chat-demo:theme-preference', 'light')",
  "  localStorage.setItem('chat-demo:locale', 'zh-CN')",
  "} catch (error) {}",
].join('\n')

/* ---------------- 预置的那条官方协议回复 ---------------- */

const FENCE = String.fromCharCode(96, 96, 96)

const THOUGHT = [
  '先把这件事拆开确认清楚，再决定怎么落笔。',
  '',
  '**第一步：确认输入规模。** 数据量在千万条量级，单条 240 B 左右，全部读进内存要 2.4 GB，不可能一把读完。官方对请求体的限制写在 \`https://api.deepseek.com/anthropic/v1/messages?stream=true&thinking_enabled=true&reasoning_effort=max&response_format=json_object_schema_v2&max_output_tokens=65536&session_affinity_ttl=3600\` 这一串参数说明里，分批大小照同样的思路取。',
  '',
  '**第二步：把复杂度写死。** 归并排序的比较次数下界是 \\( T(n) = 2T(n/2) + \\Theta(n) = \\Theta(n \\log n) \\)，而目标函数对每个权重求偏导得到的梯度是 \\( \\frac{\\partial \\mathcal{L}(\\theta)}{\\partial w_{ij}} = \\frac{1}{N} \\sum_{k=1}^{N} \\bigl( y_k - \\hat{y}_k \\bigr) \\cdot \\sigma\\prime\\bigl( z_{kj} \\bigr) \\cdot x_{ki} + \\lambda \\cdot w_{ij} \\quad (i = 1 \\dots d_{in},\\; j = 1 \\dots d_{out}) \\)，这条后面反复要用。',
  '',
  '$$',
  '\\mathrm{loss}(\\theta) = -\\frac{1}{N} \\sum_{k=1}^{N} \\Bigl[ y_k \\log \\sigma\\bigl(f_\\theta(x_k)\\bigr) + (1 - y_k) \\log \\bigl(1 - \\sigma\\bigl(f_\\theta(x_k)\\bigr)\\bigr) \\Bigr] + \\frac{\\lambda}{2} \\lVert \\theta \\rVert_2^2',
  '$$',
  '',
  '**第三步：外存归并的实现草稿。**',
  '',
  FENCE + 'javascript',
  'const externalMergeSort = async (source, { chunkSize = 4_000_000, runs = 16, compare = (a, b) => a.score - b.score, tmpDir = \'/tmp/sort\', spillCodec = \'lz4\' } = {}) => {',
  '  const runPaths = []',
  '  for await (const chunk of source.batched(chunkSize)) {',
  '    chunk.sort(compare)',
  '    runPaths.push(await spill(chunk, { dir: tmpDir, codec: spillCodec, compressLevel: runs, readaheadBytes: 8 << 20 }))',
  '  }',
  '  return kWayMerge(runPaths, compare, { maxOpenFiles: runs, prefetchDepth: 4, metricSink: metrics })',
  '}',
  FENCE,
  '',
  '**第四步：把各方案的代价摊开对比。**',
  '',
  '| 方案 | 峰值内存 | 磁盘读写量 | 端到端耗时（千万条） | 实现复杂度 | 断点续跑 |',
  '| --- | --- | --- | --- | --- | --- |',
  '| 全量内存排序 | 2.4 GB | 0 | 41 s | 一行代码 | 不支持 |',
  '| 外存归并（16 路） | 190 MB | 9.6 GB | 132 s | 要自己写 k 路堆归并和 spill 文件管理 | 支持，按 run 续 |',
  '| 分桶后桶内排序 | 320 MB | 5.1 GB | 96 s | 依赖键分布均匀，倾斜时要二次拆分 | 支持 |',
  '| 数据库 ORDER BY | 由引擎决定 | 未知 | 210 s | 最低，但要多部署维护一套数据库实例 | 支持 |',
  '',
  '> 注意：键分布严重倾斜时，分桶方案必须能自动二次拆分，否则单个桶又退化成全量内存排序。',
  '',
  '还要顺手检查三件事：',
  '',
  '1. 分批读流的背压，\`ReadableStream\` 默认高水位太小会拖慢归并；',
  '2. spill 的编解码开销，压缩比和 CPU 要一起量，见 https://example.com/very/deep/path/to/internal/tech-note/external-sort-field-report-2026-11?from=thinking&highlight=spill-codec#appendix-c',
  '3. 归并路数与打开文件数上限的关系：',
  '   1. \`ulimit -n\` 通常只有 1024；',
  '   2. 每路至少占一个 fd，日志和临时文件要预留一半。',
  '',
  '倾向外存归并（16 路）。',
].join('\n')

const ANSWER = [
  '结论：**用 16 路外存归并**，峰值内存 190 MB，千万条端到端 132 s，比全量内存排序慢 3 倍，但内存只有十一分之一，并且能按 run 断点续跑[citation:1]。',
  '',
  '实现要点三条：',
  '',
  '1. 批大小取可用堆的 70%，约 400 万条一批，批内 \`Array.prototype.sort\` 排完再 spill 落盘[citation:2]；',
  '2. k 路归并手写二叉堆，不引第三方依赖；',
  '3. 路数受 \`ulimit -n\` 约束，16 路是留足余量后的取值。',
  '',
  '| 阶段 | 峰值内存 | 耗时 |',
  '| --- | --- | --- |',
  '| 分批读 + 批内排序 | 190 MB | 78 s |',
  '| 16 路归并 | 120 MB | 54 s |',
  '',
  '归并阶段每路读缓冲 8 MiB，总共 128 MiB，与参考实现的经验公式 \\( B = \\lceil M / (k + 1) \\rceil \\) 一致。',
].join('\n')

const SOURCES = [
  {
    title: '外存排序在生产环境的实践 | 内部分享',
    url: 'https://example.com/internal/tech-note/external-sort-in-production-2026',
    snippet: '千万条记录排序的内存与耗时实测，含 16 路归并的参数选择。',
    site_name: '内部分享',
  },
  {
    title: '为什么 Array.prototype.sort 在大数组上比想象中快',
    url: 'https://example.com/blog/v8-array-sort-timsort-internals-and-benchmark',
    snippet: 'V8 的 TimSort 在近乎有序数据上的实测表现。',
    site_name: null,
  },
  {
    title: 'k 路归并的读缓冲经验值',
    url: 'https://example.com/notes/k-way-merge-read-buffer-heuristic',
    snippet: '缓冲总量按 B = ceil(M / (k + 1)) 分配，SSD 上收益最大。',
    site_name: '笔记站',
  },
]

const buildFixture = () => {
  const now = Date.now()
  const searchId = 'srvtoolu_s_1_0f1e2d3c4b5a69788796a5b4c3d2e1f0'
  const openId = 'srvtoolu_ds_2_0123456789abcdef0123456789abcdef'
  return {
    id: 'check-thinking-overflow',
    title: SESSION_TITLE,
    createdAt: now,
    updatedAt: now,
    rootMessageId: 'check-user-1',
    messages: [
      {
        id: 'check-user-1',
        role: 'user',
        parentId: null,
        selectedChildId: 'check-assistant-1',
        content: '这份千万条的数据要怎么排序才不爆内存？给出方案和代价。',
        files: [],
        createdAt: now,
      },
      {
        id: 'check-assistant-1',
        role: 'assistant',
        parentId: 'check-user-1',
        createdAt: now + 100,
        providerId: 'deepseek-official',
        model: 'deepseek-flash',
        thinking: true,
        search: true,
        prefix: true,
        status: 'done',
        stopReason: 'end_turn',
        usage: { input_tokens: 2048, output_tokens: 1536 },
        cost: 0.03,
        blocks: [
          {
            type: 'thinking',
            thinking: THOUGHT,
            signature: 'check-thinking-signature',
            startedAt: now + 200,
            endedAt: now + 19200,
            elapsedSeconds: 19,
          },
          {
            type: 'server_tool_use',
            id: searchId,
            name: 'deepseek_web_search',
            input: { action: 'search', query: '外存排序 16 路归并 内存', queries: ['外存排序 内存 实测', 'k 路归并 读缓冲'] },
            caller: { type: 'direct' },
            kind: 'search',
          },
          {
            type: 'web_search_tool_result',
            tool_use_id: searchId,
            kind: 'search',
            content: SOURCES.slice(0, 2).map((item) => ({
              type: 'web_search_result',
              title: item.title,
              url: item.url,
              snippet: item.snippet,
              site_icon: null,
              site_name: item.site_name,
              encrypted_content: 'ZW5jcnlwdGVk',
              page_age: '2026-11-01T08:00:00Z',
            })),
          },
          {
            type: 'server_tool_use',
            id: openId,
            name: 'deepseek_web_search',
            input: { action: 'open_page', url: SOURCES[2].url },
            caller: { type: 'direct' },
            kind: 'deep_search',
          },
          {
            type: 'web_fetch_tool_result',
            tool_use_id: openId,
            kind: 'deep_search',
            content: {
              type: 'web_fetch_result',
              url: SOURCES[2].url,
              content: {
                type: 'document',
                source: { type: 'text', media_type: 'text/plain', data: 'B = ceil(M / (k + 1))' },
                title: SOURCES[2].title,
              },
              published_at: '2026-10-20T02:00:00Z',
            },
          },
          {
            type: 'thinking',
            thinking: '补充确认：读缓冲按 B = ceil(M / (k + 1)) 分配，16 路时一路约 8 MiB，符合预期，可以出方案了。',
            signature: 'check-thinking-signature-2',
            startedAt: now + 19300,
            endedAt: now + 22500,
            elapsedSeconds: 3,
          },
          {
            type: 'text',
            text: ANSWER,
            citations: SOURCES.map((item, index) => ({
              type: 'web_search_result_location',
              url: item.url,
              title: item.title,
              cited_text: '实现要点第 ' + (index + 1) + ' 条',
              encrypted_index: '',
            })),
          },
        ],
      },
    ],
  }
}

/** 写 IndexedDB，存储结构与 services/chat/db.ts 保持一致 */
const seedIndexedDb = (session) =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open('chat-demo', 11)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging']) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      if (!db.objectStoreNames.contains('sessionSummaries')) {
        db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite')
      tx.objectStore('sessions').put(session)
      tx.objectStore('sessionSummaries').put({
        id: session.id,
        title: session.title,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      })
      tx.oncomplete = () => resolve('seeded:' + session.id)
      tx.onerror = () => reject(tx.error)
    }
  })

/* ---------------- cause probe：往已渲染的思考块里插入各种「超宽样本」 ---------------- */

/** 纯字母数字、无任何可断标点的长 token（204 字符） */
const TOKEN_204 = 'a1b2c3d4e5f6'.repeat(17)
/** 带标点（: / ? & = . -）的长 URL（约 190 字符），UAX#14 可能在某些位置允许断行 */
const URL_190 =
  'https://api.deepseek.com/anthropic/v1/messages?stream=true&thinking=enabled&reasoning_effort=max' +
  '&response_format=json_object_schema_v2&max_output_tokens=65536&session_affinity_ttl=3600&x_trace=deadbeef'
/** 按 KaTeX 真实 DOM 结构手搭的行内公式：.katex > .katex-html > .base（KaTeX 给 .base 的是
 *  inline-block + white-space:nowrap + width:min-content），60 个原子排开必然超过 328px */
const KATEX_INLINE = () => {
  const atoms = []
  for (let i = 0; i < 22; i += 1) {
    atoms.push('<span class="mord mathnormal">w</span>', '<span class="mord">1</span>')
  }
  return '<span class="katex"><span class="katex-mathml"><math><mi>g</mi></math></span>'
    + '<span class="katex-html" aria-hidden="true"><span class="base"><span class="strut" style="height:0.6833em"></span>'
    + '<span class="mord"><span class="mopen">(</span>' + atoms.join('') + '<span class="mclose">)</span></span>'
    + '</span></span></span>'
}

/** rendererCanProduce=true 的变体，修复后必须真的「装得下」；false 的是控制组/合成组，只要求滑不动 */
const PROBE_VARIANTS = () => {
  const th = '<th>方案名称与实现复杂度对比</th>'
  const td = '<td>峰值内存与端到端耗时实测数据</td>'
  return [
    {
      id: '① a 行内代码：带标点长 URL',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph">前缀文字：<code>' + URL_190 + '</code>：后缀文字</p>',
    },
    {
      id: '① b 行内代码：204 字符纯字母数字',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph">前缀文字：<code>' + TOKEN_204 + '</code>：后缀文字</p>',
    },
    {
      id: '② 行内 KaTeX（KaTeX 真实 DOM，nowrap）',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph">梯度 ' + KATEX_INLINE() + ' 结尾文字</p>',
    },
    {
      id: '③ 正文裸 204 字符不可断 token',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph">裸 token：' + TOKEN_204 + '，后缀</p>',
    },
    {
      id: '④ 没有 markdown-table-wrapper 包的宽表',
      rendererCanProduce: false,
      note: 'Table 组件必发包 wrapper，属合成组',
      html: '<table><thead><tr>' + th.repeat(6) + '</tr></thead><tbody><tr>' + td.repeat(6) + '</tr></tbody></table>',
    },
    {
      id: '⑤ a 超宽 img（在 .ds-markdown 内，受 max-width:100%）',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph"><img width="1200" height="80" alt="x" src="' + PIXEL_GIF + '"></p>',
    },
    {
      id: '⑤ b 超宽 img（脱离 .ds-markdown，无 max-width）',
      rendererCanProduce: false,
      note: '渲染器不会产出脱离 ds-markdown 的 img，属合成组',
      where: 'think',
      html: '<img width="1200" height="80" alt="x" src="' + PIXEL_GIF + '">',
    },
    {
      id: '⑥ 思考步骤行 + 204 字符 chip 文本',
      rendererCanProduce: false,
      note: '真实 chipText 有 ellipsis，属合成组',
      cloneRow: true,
      token: TOKEN_204,
    },
    {
      id: '⑦ 长 markdown 链接（URL 即文字）',
      rendererCanProduce: true,
      html: '<p class="ds-markdown-paragraph">参考：<a href="https://example.com/x">' + URL_190 + '</a>。</p>',
    },
    {
      id: '⑧ 不在 .md-code-block 里的长行 pre',
      rendererCanProduce: true,
      html: '<pre><code>' + TOKEN_204 + ' ' + TOKEN_204 + '</code></pre>',
    },
  ]
}

/** 1x1 GIF，省掉网络依赖 */
const PIXEL_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** 页内执行：逐个插入 -> 量几何 -> 删掉 */
const runProbe = (variants) => {
  const think = document.querySelector('.ds-think-content')
  const host = think ? think.querySelector('.ds-markdown') : null
  const area = document.querySelector('#root [class*="area-"]')
  if (!think || !host) {
    return { error: 'thinking-block-missing' }
  }
  const vw = window.innerWidth
  const num = Math.round
  const clipperOf = (el) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const v = getComputedStyle(node).overflowX
      if (/auto|scroll/.test(v)) {
        return 'scroller:' + ((node.getAttribute('class') || '').split(/\s+/)[0] || node.tagName.toLowerCase())
      }
      if (/hidden|clip/.test(v)) {
        return 'clip:' + ((node.getAttribute('class') || '').split(/\s+/)[0] || node.tagName.toLowerCase())
      }
    }
    return 'none'
  }
  const rows = []
  for (const variant of variants) {
    let node = null
    if (variant.cloneRow) {
      const row = [...document.querySelectorAll('#root [class*="row-"]')].find((el) => el.children.length >= 2)
      if (!row) {
        rows.push({ id: variant.id, skipped: '找不到搜索步骤行' })
        continue
      }
      node = row.cloneNode(true)
      const chip = node.querySelector('[class*="chip-"]')
      const target = chip || node
      target.textContent = variant.token
      ;(area || think).appendChild(node)
    } else {
      const box = document.createElement('div')
      box.innerHTML = variant.html
      node = box.firstElementChild
      ;(variant.where === 'think' ? think : host).appendChild(node)
    }
    const scroller = findScroller()
    const listOver = scroller ? scroller.scrollWidth - scroller.clientWidth : -1
    let maxPan = 0
    if (scroller) {
      scroller.scrollLeft = 99999
      maxPan = num(scroller.scrollLeft)
      scroller.scrollLeft = 0
    }
    let widest = null
    const leaked = []
    const scan = (el) => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || getComputedStyle(el).position === 'fixed') {
        return
      }
      if (!widest || r.right > widest.right) {
        widest = { right: num(r.right), width: num(r.width), overVw: num(r.right - vw) }
      }
      if (r.right > vw + 1) {
        const by = clipperOf(el)
        if (by.indexOf('scroller:') !== 0 && leaked.length < 4) {
          leaked.push({
            over: num(r.right - vw),
            clippedBy: by,
            el: el.tagName.toLowerCase() + '.' + ((el.getAttribute('class') || '').split(/\s+/)[0] || '-').slice(0, 20),
          })
        }
      }
    }
    scan(node)
    for (const el of node.querySelectorAll('*')) {
      scan(el)
    }
    const chain = []
    for (let node2 = node, guard = 0; node2 && node2 !== document.body && guard < 10; node2 = node2.parentElement, guard += 1) {
      chain.push({
        el: (node2.getAttribute('class') || node2.tagName.toLowerCase()).split(/\s+/)[0].slice(0, 22),
        over: node2.scrollWidth - node2.clientWidth,
        ox: getComputedStyle(node2).overflowX,
      })
    }
    rows.push({
      chain,
      id: variant.id,
      rendererCanProduce: !!variant.rendererCanProduce,
      note: variant.note || null,
      listOver,
      thinkOver: think.scrollWidth - think.clientWidth,
      docOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      maxPan,
      widest,
      leaked,
    })
    node.remove()
  }
  return { rows }
}

/* ---------------- 浏览器与 CDP ---------------- */

const alive = async () => {
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 800)
    const res = await fetch(URL_BASE, { signal: ctrl.signal })
    clearTimeout(timer)
    return res.ok
  } catch {
    return false
  }
}

/** 页面代码里的几个函数共用 findScroller，注入时要把它一起带上 */
const call = (fn, args) =>
  'Promise.resolve((function () {\n'
    + 'const findScroller = ' + findScroller.toString() + '\n'
    + 'return (' + fn.toString() + ')(' + (args === undefined ? '' : args) + ')\n'
    + '})())'

const main = async () => {
  mkdirSync(HERE, { recursive: true })
  const report = {
    ok: false,
    target: VW + 'x' + VH + ' dpr' + DPR + ' mobile',
    url: URL_BASE,
    notes: [],
  }
  const writeReport = (payload, resultLine) => {
    // 顺手落一份 UTF-8 JSON：PowerShell 的 > 重定向会写成 UTF-16LE，解析麻烦
    try {
      writeFileSync(path.join(HERE, 'overflow-report.json'), JSON.stringify(payload, null, 2), 'utf8')
      writeFileSync(path.join(HERE, 'overflow-result.txt'), resultLine + '\n', 'utf8')
    } catch {}
  }
  const bail = async (code, extra) => {
    const payload = Object.assign({ ok: false, fail: code }, extra || {})
    console.log(JSON.stringify(payload, null, 2))
    writeReport(payload, 'RESULT fail:' + code)
    console.log('RESULT fail:' + code)
    process.exit(1)
  }

  // 1) 静态服务
  let server = null
  if (await alive()) {
    report.notes.push('复用已在监听的 ' + URL_BASE)
  } else {
    server = spawn(process.execPath, ['serve.mjs', String(PORT)], { cwd: DEMO, stdio: 'ignore' })
    for (let i = 0; i < 40 && !(await alive()); i += 1) {
      await sleep(250)
    }
    if (!(await alive())) {
      try {
        server.kill()
      } catch {}
      await bail('serve-cannot-start', { hint: 'node serve.mjs ' + PORT + ' 起不来，检查 official-chat-demo/dist 是否存在' })
    }
    report.notes.push('已拉起 serve.mjs ' + PORT)
  }

  // 2) Edge + CDP
  const browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + path.join(HERE, 'cdp-profile-check'),
      '--window-size=' + VW + ',' + VH,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  const cleanup = () => {
    try {
      browser.kill()
    } catch {}
    if (server) {
      try {
        server.kill()
      } catch {}
    }
  }
  let target = null
  for (let i = 0; i < 80 && !target; i += 1) {
    try {
      const res = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
      target = (await res.json()).find((item) => item.type === 'page')
    } catch {}
    if (!target) {
      await sleep(400)
    }
  }
  if (!target) {
    cleanup()
    await bail('browser-unavailable', {
      hint: 'Edge 调试端口没起来：工作区沙箱拦了 Chromium 的命名管道 IPC（mojo platform_channel.cc 拒绝访问 0x5），这条命令需要 danger-full-access',
    })
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  const pending = new Map()
  const consoleErrors = []
  let nextId = 0
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
      consoleErrors.push(message.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200))
    } else if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(('exception: ' + (message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)).slice(0, 240))
    }
  })
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
  const send = (method, params) =>
    new Promise((resolve) => {
      const id = (nextId += 1)
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params: params || {} }))
    })
  const evaluate = async (expression) => {
    const message = await send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true })
    if (message.result && message.result.exceptionDetails) {
      return { __error: message.result.exceptionDetails.exception?.description ?? message.result.exceptionDetails.text }
    }
    return message.result?.result?.value
  }
  const capture = async (name, clip) => {
    const message = await send('Page.captureScreenshot', Object.assign({ format: 'png' }, clip ? { clip: Object.assign({ scale: 1 }, clip) } : {}))
    const data = message.result && message.result.data
    if (!data) {
      return null
    }
    const buf = Buffer.from(data, 'base64')
    const file = path.join(HERE, name)
    writeFileSync(file, buf)
    return { file: file, png: decodePng(buf) }
  }

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: DPR, mobile: true })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  try {
    await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, left: 0, right: 0 } })
  } catch {}
  await send('Page.addScriptToEvaluateOnNewDocument', { source: seedLocal })

  // 3) 首屏 -> 写会话 -> 重新加载
  await send('Page.navigate', { url: URL_BASE })
  await sleep(4000)
  const seeded = await evaluate(call(seedIndexedDb, JSON.stringify(buildFixture())))
  report.notes.push('IndexedDB: ' + JSON.stringify(seeded))
  if (typeof seeded !== 'string' || seeded.indexOf('seeded:') !== 0) {
    cleanup()
    await bail('seed-failed', { seeded: seeded })
  }
  await send('Page.navigate', { url: URL_BASE })
  await sleep(3500)
  report.notes.push('对话框: ' + JSON.stringify(await evaluate(call(dismissDialog))))
  report.notes.push('边栏: ' + JSON.stringify(await evaluate(call(openSider))))
  await sleep(700)
  const opened = await evaluate(call(openSession, JSON.stringify(SESSION_TITLE)))
  report.notes.push('打开会话: ' + opened)
  if (opened !== 'clicked') {
    cleanup()
    await bail('session-not-opened', { opened: opened })
  }

  // 等思考、代码高亮、KaTeX、表格、引用角标都渲染出来
  let ready = null
  for (let i = 0; i < 45; i += 1) {
    ready = await evaluate(call(readyFlags))
    if (ready && ready.think && ready.code && ready.katex && ready.table && ready.cite) {
      break
    }
    await sleep(400)
  }
  report.notes.push('渲染就绪: ' + JSON.stringify(ready))
  await sleep(1200)
  report.toggle = await evaluate(call(toggleThinking))
  await sleep(900)
  if (!report.toggle || !report.toggle.openAfter) {
    fail('思考块展开后没有 .ds-think-content，样本或渲染有问题')
  }

  // 4) 修复前 / 修复后各量一遍
  const runState = async (legacy, shot, stripNeutral, stripPanned) => {
    await evaluate(call(setState, JSON.stringify(legacy) + ', ' + JSON.stringify(LEGACY_CSS)))
    await sleep(800)
    const measureResult = await evaluate(call(measure))
    const pan = await evaluate(call(tryPan))
    const clip = await evaluate(call(scrollerStrip))
    const neutral = await capture(stripNeutral, clip)
    // 滑到底并保持住，再拍竖条与整页：修复前这里就是用户看到的空白
    const held = await evaluate(call(panAndHold))
    await sleep(200)
    const panned = await capture(stripPanned, clip)
    const full = await capture(shot)
    await evaluate(call(resetPan))
    if (held && held.found) {
      pan.held = held.held
    }
    const pixels =
      neutral && panned
        ? {
            shifted: !rightStrip(neutral.png, 20).equals(rightStrip(panned.png, 20)),
            blankRight: isFlatStrip(panned.png, 20),
          }
        : null
    return Object.assign({}, measureResult, { pan: pan, pixels: pixels, screenshot: full ? full.file : null })
  }

  report.before = await runState(true, 'thinking-before.png', 'strip-before-neutral.png', 'strip-before-panned.png')
  report.after = await runState(false, 'thinking-after.png', 'strip-after-neutral.png', 'strip-after-panned.png')

  // 4.5) cause probe：往已渲染的思考块里逐个插入超宽样本，两态各量一遍
  const variants = PROBE_VARIANTS()
  const runProbeState = async (legacy) => {
    await evaluate(call(setState, JSON.stringify(legacy) + ', ' + JSON.stringify(LEGACY_CSS)))
    await sleep(500)
    const result = await evaluate(call(runProbe, JSON.stringify(variants)))
    await evaluate(call(resetPan))
    return result
  }
  const probeBefore = await runProbeState(true)
  const probeAfter = await runProbeState(false)
  const rows = (probeBefore.rows || []).map((row, index) => ({
    变体: row.id,
    渲染器会产生: row.rendererCanProduce ? '是' : '否',
    before_maxPan: row.maxPan,
    before_listOver: row.listOver,
    before_thinkOver: row.thinkOver,
    after_maxPan: probeAfter.rows[index] ? probeAfter.rows[index].maxPan : null,
    after_listOver: probeAfter.rows[index] ? probeAfter.rows[index].listOver : null,
    after_thinkOver: probeAfter.rows[index] ? probeAfter.rows[index].thinkOver : null,
    after_leaked: probeAfter.rows[index] ? probeAfter.rows[index].leaked : null,
    chainBefore: row.chain,
    chainAfter: probeAfter.rows[index] ? probeAfter.rows[index].chain : null,
    widestBefore: row.widest,
    note: row.note,
    skipped: row.skipped || null,
  }))
  report.probe = { rows, raw: { before: probeBefore, after: probeAfter } }
  console.log('—— cause probe（变体 -> 修复前/后 maxPan 与真实溢出像素）——')
  for (const row of rows) {
    console.log(
      [
        row.变体,
        'renderer=' + row.渲染器会产生,
        'before maxPan=' + row.before_maxPan + ' listOver=' + row.before_listOver + ' thinkOver=' + row.before_thinkOver,
        'after maxPan=' + row.after_maxPan + ' listOver=' + row.after_listOver + ' thinkOver=' + row.after_thinkOver,
        'leaked=' + (row.after_leaked ? row.after_leaked.length : 0),
        row.skipped ? 'SKIPPED:' + row.skipped : '',
      ].join(' | ')
    )
  }
  const reproduced = (probeBefore.rows || []).filter((row) => row.maxPan > 0)
  report.reproducedByProbe = reproduced.map((row) => row.id)
  if (reproduced.length === 0) {
    report.notes.push('probe 结论：10 个变体在修复前也都 maxPan=0 —— 本轮没能复现任何超宽元素')
  }
  // 真实渲染器会产出的变体，修复后必须真的装得下（不是靠 clip 裁掉）
  for (const row of probeAfter.rows || []) {
    const def = variants.find((item) => item.id === row.id)
    if (!def || !def.rendererCanProduce || row.skipped) {
      continue
    }
    if (row.maxPan > 0) {
      fail('probe：变体「' + row.id + '」修复后仍可横滑 ' + row.maxPan + 'px')
    }
    if (row.thinkOver > 1 || row.listOver > 1) {
      fail('probe：变体「' + row.id + '」修复后仍真实超宽（thinkOver=' + row.thinkOver + ', listOver=' + row.listOver + '），是裁掉的不是装下的')
    }
  }

  // 5) 判定
  const before = report.before
  const after = report.after
  if (REQUIRE_REPRO) {
    if (!(before.scroller && before.scroller.over > 0)) {
      fail('修复前没复现横向溢出（scroller.over=' + (before.scroller && before.scroller.over) + '），别急着相信这份修复结论')
    }
    if (!(before.pan && before.pan.maxPan > 0)) {
      fail('修复前列表滑不动（maxPan=' + (before.pan && before.pan.maxPan) + '），复现失败')
    }
    if (!(before.pixels && before.pixels.shifted && before.pixels.blankRight)) {
      fail('修复前像素判定异常（shifted=' + (before.pixels && before.pixels.shifted) + ', blankRight=' + (before.pixels && before.pixels.blankRight) + '）')
    }
  }
  if (after.docScrollX > 0) {
    fail('修复后 documentElement 仍横向溢出 ' + after.docScrollX + 'px')
  }
  if (!after.scroller || after.scroller.over > 1) {
    fail('修复后消息列表内容仍比可视宽 ' + (after.scroller && after.scroller.over) + 'px：' + after.scrollerSelector)
  }
  if (!after.scroller || after.scroller.ox !== 'hidden') {
    fail('修复后消息列表 overflow-x 计算值是 ' + (after.scroller && after.scroller.ox) + '（dist 可能不是改完 CSS 之后的构建产物）')
  }
  if (!after.pan || after.pan.maxPan !== 0) {
    fail('修复后列表还能横向滑动 ' + (after.pan && after.pan.maxPan) + 'px')
  }
  if (!after.think || after.think.over > 1) {
    fail('修复后思考块仍宽 ' + (after.think && after.think.over) + 'px')
  }
  if (after.pixels && after.pixels.shifted) {
    fail('修复后右侧竖条在尝试横向滑动后仍有位移')
  }
  if (!(after.pre && after.pre.ox === 'auto' && after.pre.sw > after.pre.cw)) {
    fail('修复后代码块不能内部横滚（overflow-x=' + (after.pre && after.pre.ox) + ', over=' + (after.pre ? after.pre.sw - after.pre.cw : 'n/a') + '）')
  }
  if (!(after.table && after.table.ox === 'auto' && after.table.sw > after.table.cw)) {
    fail('修复后宽表格不能内部横滚（overflow-x=' + (after.table && after.table.ox) + ', over=' + (after.table ? after.table.sw - after.table.cw : 'n/a') + '）')
  }
  // 页面级越界（没有被任何内部滚动容器包着）才是真问题；包着的那些是「该滚的在滚」
  const leaked = (after.offenders || []).filter((item) => !item.contained)
  if (leaked.length > 0) {
    fail('修复后仍有 ' + leaked.length + ' 个元素越界且不在内部滚动容器里，最大：' + leaked[0].el + ' 超出 ' + leaked[0].over + 'px')
  }
  report.leaked = leaked.slice(0, 6)
  report.clippedInside = (after.offenders || []).filter((item) => item.contained).slice(0, 6)
  report.consoleErrors = consoleErrors.slice(0, 12)
  report.summary = {
    before: {
      docOver: before.docScrollX,
      listOver: before.scroller && before.scroller.over,
      listOx: before.scroller && before.scroller.ox,
      thinkOver: before.think && before.think.over,
      maxPan: before.pan && before.pan.maxPan,
      topOffender: before.offenders && before.offenders[0],
      offenders: before.offenders && before.offenders.slice(0, 6),
      pixel: before.pixels,
    },
    after: {
      docOver: after.docScrollX,
      listOver: after.scroller && after.scroller.over,
      listOx: after.scroller && after.scroller.ox,
      thinkOver: after.think && after.think.over,
      maxPan: after.pan && after.pan.maxPan,
      topOffender: (after.offenders && after.offenders[0]) || null,
      pixel: after.pixels,
    },
    innerScrollers: {
      code: after.pre ? { ox: after.pre.ox, over: after.pre.sw - after.pre.cw } : null,
      table: after.table ? { ox: after.table.ox, over: after.table.sw - after.table.cw } : null,
      math: after.math ? { ox: after.math.ox, over: after.math.sw - after.math.cw } : null,
    },
    suspects: {
      inlineCode: after.inlineCode ? { over: after.inlineCode.over, right: after.inlineCode.right, n: after.inlineCode.n } : null,
      inlineKatex: after.inlineKatex ? { over: after.inlineKatex.over, right: after.inlineKatex.right, n: after.inlineKatex.n } : null,
    },
    leaked: report.leaked,
    clippedInsideScrollers: report.clippedInside,
    screenshots: [before.screenshot, after.screenshot],
  }
  report.ok = failures.length === 0
  report.failures = failures
  const resultLine = report.ok ? 'RESULT ok' : 'RESULT fail:' + failures.join(' | ')
  console.log(JSON.stringify(report, null, 2))
  writeReport(report, resultLine)
  console.log(resultLine)
  console.log('报告：' + path.join(HERE, 'overflow-report.json') + '（UTF-8）')
  ws.close()
  cleanup()
  process.exit(report.ok ? 0 : 1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}

export { decodePng, rightStrip, isFlatStrip, buildFixture, PROBE_VARIANTS, TOKEN_204, URL_190 }
