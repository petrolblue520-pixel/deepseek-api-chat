/**
 * 全库会话搜索的浏览器级校验（一次性校验脚本，不属于交付物）。
 *
 * 在手机视口（390×844 / dpr2）里用真实 Edge 跑单文件网页版，种入 45 个会话
 * （其中一条回答是 160KB 级别的「大文件」，还有标题命中、只命中模板/思考的干扰项、
 * 藏在非当前分支里的消息），逐项验证：
 * 1. 侧栏入口能打开搜索面板；
 * 2. **边搜边出**：DOM 里的结果条数在搜索过程中分多次增长（MutationObserver 时间线），
 *    且主线程确实让出过（rAF 帧数增长），不是等全部扫完一次性渲染；
 * 3. 全部会话都被搜到：最旧的一条命中也出现在结果里；
 * 4. 大文件正文命中的片段带省略号（窗口化截取，不是把整篇塞进结果行）；
 * 5. 模板文案与思考块不参与搜索；
 * 6. 大小写不敏感、高亮保留原文大小写；
 * 7. 点结果能跳转：目标消息滚进视口、闪一下高亮、抽屉收起；
 * 8. 命中不在当前分支时自动切分支再定位；
 * 9. Esc 先清词、再关面板；控制台 0 报错。
 *
 * 跑法（必须 danger-full-access，否则 Edge 起不来：mojo 命名管道被沙箱拒绝）：
 *   node _shots/search-check.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9251
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
/** 种子里的大段填充：页面侧展开，避免把几 MB 文本塞进 CDP 表达式 */
const FILLER = '填充段落内容。'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

const KEYWORD = '蓝鲸标记词'
const HUGE_TITLE = '一份很长的文档'
const JUMP_TITLE = '跳转目标会话'
const BRANCH_TITLE = '分支会话'
const OLD_TITLE = '很久以前的对话'
const TITLE_ONLY_TITLE = `${KEYWORD}要点`
const TEMPLATE_TITLE = '只命中模板的会话'
const FILLERS = 40

const overview = {
  keyword: KEYWORD,
  sessions: FILLERS + 6,
  /** 预期命中：标题 1 条 + 大文件 / 跳转 / 分支 / 最旧 各 1 条 = 5 条 */
  expectedHits: 5,
}

const checks = []
const record = (name, pass, detail) => {
  // 失败/跳过存字符串：只存 false 的话聚合容易把失败当成通过（老脚本踩过这个坑）
  const value = pass === true ? true : pass === 'skip' ? 'skip' : false
  checks.push({ name, pass: value === false ? 'fail' : value, detail })
}

const fail = (error) => {
  console.log(JSON.stringify({ ok: false, error, checks }, null, 2))
  browser.kill()
  process.exit(1)
}

/** 种子数据：消息里的 `@@FILLER@@` 由页面侧替换成数万字的填充文本 */
const buildSeed = () => {
  const base = Date.now() - 60_000
  const sessions = []
  const at = (index) => base - index * 60_000
  let index = 0
  let position = 0

  const push = (session) => sessions.push(session)
  const filler = (position) => {
    const id = `seed-fill-${String(position).padStart(2, '0')}`
    return {
      id,
      title: `填充会话 ${String(position).padStart(2, '0')}`,
      createdAt: at(index),
      updatedAt: at(index++),
      rootMessageId: undefined,
      messages: [
        {
          id: `${id}-m1`,
          role: 'user',
          content: `第 ${position} 个填充问题`,
          files: [],
          createdAt: at(index),
        },
        {
          id: `${id}-m2`,
          role: 'assistant',
          createdAt: at(index),
          model: null,
          prefix: false,
          status: 'done',
          blocks: [{ type: 'text', text: '@@FILLER@@' }],
        },
      ],
    }
  }
  const user = (id, content) => ({ id, role: 'user', content, files: [], createdAt: at(index) })
  const reply = (id, text) => ({
    id,
    role: 'assistant',
    createdAt: at(index),
    model: null,
    prefix: false,
    status: 'done',
    blocks: [{ type: 'text', text }],
  })

  // 0. 标题命中（正文里没有关键词）
  push({
    id: 'seed-title',
    title: TITLE_ONLY_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    messages: [user('st-1', '这条消息里没有关键词'), reply('st-2', '好的')],
  })
  for (; position < 6; position += 1) {
    push(filler(position))
  }

  // 1. 大文件：约 160KB 的回答，关键词在正中间
  push({
    id: 'seed-huge',
    title: HUGE_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    messages: [
      user('huge-1', '帮我看看这份很长的文档'),
      reply('huge-2', '@@FILLER@@\n@@FILLER@@\n' + KEYWORD + '\n@@FILLER@@\n@@FILLER@@'),
    ],
  })
  for (; position < 16; position += 1) {
    push(filler(position))
  }

  // 2. 跳转目标：24 条消息，关键词只在第 7 条（j6）里
  const jumpMessages = []
  for (let i = 0; i < 24; i += 1) {
    const id = `j${i}`
    jumpMessages.push(
      i % 2 === 0
        ? user(id, i === 6 ? `第 6 轮里写着${KEYWORD}` : `第 ${i} 轮的问题 ${'问'.repeat(60)}`)
        : reply(id, `第 ${i} 轮的回答 ${'答'.repeat(60)}`)
    )
  }
  push({
    id: 'seed-jump',
    title: JUMP_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    messages: jumpMessages,
  })
  for (; position < 30; position += 1) {
    push(filler(position))
  }

  // 3. 分支：关键词在**没被选中**的那个回答版本里
  push({
    id: 'seed-branch',
    title: BRANCH_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    rootMessageId: 'b1',
    messages: [
      { ...user('b1', '给我两个版本'), parentId: null, selectedChildId: 'b2' },
      { ...reply('b2', '第一个版本的回答'), parentId: 'b1', selectedChildId: null },
      {
        ...reply('b3', `第二个版本里才有${KEYWORD}`),
        parentId: 'b1',
        selectedChildId: null,
      },
    ],
  })
  for (; position < FILLERS; position += 1) {
    push(filler(position))
  }

  // 4. 最旧的一条：中文关键词与英文关键词都在这里（英文大小写不敏感用）
  push({
    id: 'seed-old',
    title: OLD_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    messages: [user('old-1', `${KEYWORD} 和 BlueWhaleMark 都在这一条里`)],
  })

  // 5. 干扰项：关键词只出现在模板文案与思考块里，不该被搜到
  push({
    id: 'seed-template',
    title: TEMPLATE_TITLE,
    createdAt: at(index),
    updatedAt: at(index++),
    messages: [
      user('tpl-1', '随便问问'),
      {
        id: 'tpl-2',
        role: 'assistant',
        createdAt: at(index),
        model: null,
        prefix: false,
        status: 'done',
        blocks: [
          { type: 'thinking', thinking: `思考里出现${KEYWORD}不算` },
          { type: 'text', text: `模板文案里有${KEYWORD}也不算`, isTemplate: true },
        ],
      },
    ],
  })

  return { sessions, filler: FILLER.repeat(6000) }
}

const seedPayload = buildSeed()
const seedExpression = `(async () => {
  const data = ${JSON.stringify(seedPayload.sessions)}
  const FILLER = ${JSON.stringify(seedPayload.filler)}
  const expand = (value) => (typeof value === 'string' ? value.split('@@FILLER@@').join(FILLER) : value)
  const normalize = (message) => ({
    ...message,
    content: message.content === undefined ? undefined : expand(message.content),
    blocks: message.blocks ? message.blocks.map((block) => block.type === 'text' ? { ...block, text: expand(block.text) } : block) : undefined,
  })
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
  })
  try {
    const db = await open()
    const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite')
    for (const raw of data) {
      const session = { ...raw, messages: raw.messages.map(normalize) }
      tx.objectStore('sessions').put(session)
      tx.objectStore('sessionSummaries').put({
        id: session.id,
        title: session.title,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        fileIds: [],
      })
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()
    return { seeded: data.length }
  } catch (error) {
    return { seeded: 0, error: String(error) }
  }
})()`

// ---------- 浏览器 ----------
const profileDir = path.join(OUT, 'search-e2e-profile')
rmSync(profileDir, { recursive: true, force: true })
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OverscrollHistoryNavigation',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ],
  { stdio: 'ignore' }
)

let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 等调试端口
  }
  if (!target) await sleep(500)
}
if (!target) fail('调试端口未就绪')

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method) {
    events.push(message)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))

const evaluate = async (expression) => {
  const message = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (message.result?.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
  return message.result?.result?.value
}

const waitFor = async (expression, label, timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await evaluate(expression)) === true) return true
    await sleep(80)
  }
  return false
}

/** 页面侧的小工具：找元素、读结果行、装观察器 */
const HELPERS = `
window.__t = {
  panel: () => window.__t.input()?.closest('div[class*="search-"]') || null,
  input: () => document.querySelector('input[placeholder="搜索全部对话"]'),
  resultsBox: () => window.__t.panel()?.querySelector('[class*="results-"]') || null,
  rows: () => [...(window.__t.resultsBox()?.children || [])],
  rowTexts: () => window.__t.rows().map((row) => (row.textContent || '').replace(/\\s+/g, ' ').trim()),
  snippet: (index) => window.__t.rows()[index]?.querySelector('[class*="hitSnippet-"]')?.textContent || '',
  marks: (index) => [...(window.__t.rows()[index]?.querySelectorAll('mark') || [])].map((node) => node.textContent),
  status: () => window.__t.panel()?.querySelector('[class*="status-"]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
  drawer: () => [...document.querySelectorAll('div')].find((node) => /drawer/i.test(String(node.className)) && !/mask|dragging/i.test(String(node.className))) || null,
  drawerOpen: () => window.__t.drawer()?.getAttribute('data-open') === 'true',
  buttonByText: (text) => [...document.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === text) || null,
  setInput: (value) => {
    const input = window.__t.input()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  },
  observe: () => {
    const box = window.__t.resultsBox()
    if (!box) return false
    window.__t.timeline = []
    window.__t.observer = new MutationObserver(() => {
      window.__t.timeline.push({ t: Math.round(performance.now()), n: window.__t.rows().length })
    })
    window.__t.observer.observe(box, { childList: true })
    window.__t.frames = 0
    const tick = () => {
      window.__t.frames += 1
      window.__t.raf = requestAnimationFrame(tick)
    }
    window.__t.raf = requestAnimationFrame(tick)
    // 顺手采样状态文字：只要搜索期间出现过「已扫描 N/M」，就说明进度是边搜边刷的
    window.__t.statuses = []
    window.__t.sampler = setInterval(() => {
      const text = window.__t.status()
      if (window.__t.statuses.at(-1) !== text) window.__t.statuses.push(text)
    }, 5)
    return true
  },
  stop: () => {
    window.__t.observer?.disconnect()
    cancelAnimationFrame(window.__t.raf)
    clearInterval(window.__t.sampler)
  },
  jump: (messageId) => {
    const element = document.querySelector('[data-message-id="' + messageId + '"]')
    if (!element) return { found: false }
    const rect = element.getBoundingClientRect()
    let scroll = element.parentElement
    while (scroll && scroll.scrollHeight <= scroll.clientHeight + 4) scroll = scroll.parentElement
    return {
      found: true,
      flashed: element.classList.contains('messageJumpHighlight'),
      inView: rect.top >= -1 && rect.bottom <= window.innerHeight + 1,
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      height: Math.round(rect.height),
      viewport: window.innerHeight,
      scroller: scroll ? String(scroll.className).slice(0, 24) : null,
      scrollTop: scroll ? Math.round(scroll.scrollTop) : null,
      maxScroll: scroll ? Math.round(scroll.scrollHeight - scroll.clientHeight) : null,
    }
  },
}
true
`

const pressEscape = async () => {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    })
  }
}

// ---------- 启动 ----------
await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})

const result = { ok: true, overview }
await send('Page.navigate', { url: PAGE })
const firstReady = await waitFor(
  `document.body.textContent.includes('开启新对话')`,
  '首屏就绪'
)
if (!firstReady) fail('应用首屏没有就绪')

// 种数据 → 重新加载，让列表从 IndexedDB 读出来
// 先等应用自己把库和对象存储建好（首屏出现不代表 initChat 已经跑完）
const dbReady = await waitFor(
  `new Promise((resolve) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => {
      const db = request.result
      const ready = db.objectStoreNames.contains('sessions') && db.objectStoreNames.contains('sessionSummaries')
      db.close()
      resolve(ready)
    }
    request.onerror = () => resolve(false)
  })`,
  'IndexedDB 就绪',
  15000
)
record('应用已建好 IndexedDB 库', dbReady === true, `sessions / sessionSummaries 存储存在`)
if (!dbReady) fail('IndexedDB 没有在预期时间内就绪')
result.seed = await evaluate(seedExpression)
if (!result.seed?.seeded) fail(`种子写入失败：${JSON.stringify(result.seed)}`)
await evaluate('location.reload()')
const seeded = await waitFor(
  `document.body.textContent.includes('${JUMP_TITLE}')`,
  '种子会话出现在列表里'
)
record('种子数据写入并在列表中可见', seeded, `写入 ${result.seed.seeded} 个会话`)

// 打开抽屉 → 打开搜索面板
await evaluate(`document.querySelector('[aria-label="打开边栏"]')?.click()`)
await sleep(500)
const drawerOpen = await evaluate(
  `(() => { const d = [...document.querySelectorAll('div')].find((n) => /drawer/i.test(String(n.className)) && !/mask|dragging/i.test(String(n.className))); return d ? d.getAttribute('data-open') === 'true' : false })()`
)
record('移动端抽屉能打开', drawerOpen === true, `drawer.data-open=${drawerOpen}`)

await evaluate(HELPERS)
const panelOpened = await evaluate(
  `(() => { const button = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '搜索对话'); if (!button) return false; button.click(); return true })()`
)
await sleep(400)
const hasInput = await waitFor(`!!document.querySelector('input[placeholder="搜索全部对话"]')`, '搜索框出现')
record('侧栏入口能打开搜索面板', panelOpened === true && hasInput === true, `入口点击=${panelOpened}，输入框=${hasInput}`)

// ---------- 第一轮：中文关键词，验证边搜边出 ----------
const observed = await evaluate('window.__t.observe()')
record('观察器装在结果容器上', observed === true, `observe=${observed}`)
const startedAt = Date.now()
await evaluate(`window.__t.setInput(${JSON.stringify(KEYWORD)})`)
const finished = await waitFor(
  `/找到\\s*5\\s*条/.test(window.__t.status()) && !/已扫描|正在搜索/.test(window.__t.status())`,
  '搜索完成'
)
const elapsed = Date.now() - startedAt
const searchState = await evaluate(`(() => {
  window.__t.stop()
  const counts = window.__t.timeline.map((item) => item.n)
  return {
    status: window.__t.status(),
    counts,
    mutations: window.__t.timeline.length,
    frames: window.__t.frames,
    spanMs: counts.length > 1 ? window.__t.timeline.at(-1).t - window.__t.timeline[0].t : 0,
    statuses: window.__t.statuses,
    rows: window.__t.rowTexts(),
    marks: window.__t.rows().map((row) => [...row.querySelectorAll('mark')].map((node) => node.textContent)),
  }
})()`)
result.search = { elapsedMs: elapsed, ...searchState }

const distinctCounts = [...new Set(searchState.counts)]
const monotonic = searchState.counts.every((n, i) => i === 0 || n >= searchState.counts[i - 1])
record(
  '搜索能跑完并给出结果条数',
  finished === true && /找到\s*5\s*条/.test(searchState.status),
  `status="${searchState.status}"，用时 ${elapsed}ms`
)
record(
  '边搜边出：结果条数分多次增长（不是一次性渲染）',
  distinctCounts.length >= 3 && monotonic && searchState.counts.at(-1) > searchState.counts[0] && searchState.spanMs >= 15,
  `时间线 ${searchState.counts.join('→')}（${searchState.mutations} 次 DOM 变更，跨度 ${searchState.spanMs}ms）`
)
record(
  '搜索期间持续显示进度，主线程让出过（rAF 有帧）',
  searchState.statuses.some((text) => text.includes('已扫描')) && searchState.frames >= 1,
  `状态采样：${searchState.statuses.map((text) => text.slice(0, 22)).join(' → ')}（${searchState.frames} 帧）`
)
record(
  '全部会话都被搜到（最旧的一条也在结果里）',
  searchState.rows.some((text) => text.includes(OLD_TITLE)),
  `结果行：${searchState.rows.map((text) => text.slice(0, 18)).join(' / ')}`
)
record(
  '标题命中单独标出',
  searchState.rows.some((text) => text.includes(TITLE_ONLY_TITLE) && text.includes('标题匹配')),
  '存在「标题匹配」标签的结果行'
)
record(
  '模板文案与思考块不参与搜索',
  !searchState.rows.some((text) => text.includes(TEMPLATE_TITLE)),
  `结果里${searchState.rows.some((text) => text.includes(TEMPLATE_TITLE)) ? '出现' : '没有'}「${TEMPLATE_TITLE}」`
)
const hugeIndex = searchState.rows.findIndex((text) => text.includes(HUGE_TITLE))
const hugeSnippet = hugeIndex >= 0 ? await evaluate(`window.__t.snippet(${hugeIndex})`) : ''
record(
  '16.8 万字大文件的命中片段是窗口化截取的',
  hugeIndex >= 0 && hugeSnippet.includes(KEYWORD) && hugeSnippet.startsWith('…'),
  `片段="${hugeSnippet.slice(0, 24)}…"（${hugeSnippet.length} 字）`
)
record(
  '命中处被高亮，且与关键词一致',
  searchState.marks.every((list) => list.length > 0) &&
    searchState.marks.flat().every((text) => text.toLowerCase() === KEYWORD.toLowerCase()),
  `高亮文本：${[...new Set(searchState.marks.flat())].join(' / ')}`
)

const shot1 = await send('Page.captureScreenshot', { format: 'png' })
if (shot1.result?.data) {
  writeFileSync(path.join(OUT, 'search-01-results.png'), Buffer.from(shot1.result.data, 'base64'))
}

// ---------- 第二轮：点结果跳转（普通消息） ----------
const jumpIndex = await evaluate(
  `window.__t.rowTexts().findIndex((text) => text.includes(${JSON.stringify(JUMP_TITLE)}))`
)
record('结果里有跳转目标会话', jumpIndex >= 0, `行号 ${jumpIndex}`)
await evaluate(`window.__t.rows()[${jumpIndex}]?.click()`)
const jumped = await waitFor(`!!document.querySelector('[data-message-id="j6"]')`, '跳转目标渲染')
const jumpState = await evaluate(`window.__t.jump('j6')`)
await sleep(1200)
const jumpStateLater = await evaluate(`window.__t.jump('j6')`)
record(
  '点结果能跳到那条消息（滚进视口 + 闪一下高亮）',
  jumped === true &&
    jumpState.found === true &&
    jumpState.inView === true &&
    jumpState.flashed === true &&
    jumpState.scrollTop > 0,
  `found=${jumpState.found} inView=${jumpState.inView} flashed=${jumpState.flashed} rect=${jumpState.top}~${jumpState.bottom}/${jumpState.viewport} scrollTop=${jumpState.scrollTop}/${jumpState.maxScroll} scroller=${jumpState.scroller}（1.2s 后高亮=${jumpStateLater.flashed}）`
)
const drawerClosed = await evaluate(
  `(() => { const d = window.__t.drawer(); return d ? d.getAttribute('data-open') === 'false' : true })()`
)
record('移动端选中结果后抽屉收起', drawerClosed === true, `data-open=false`)
const shot2 = await send('Page.captureScreenshot', { format: 'png' })
if (shot2.result?.data) {
  writeFileSync(path.join(OUT, 'search-02-jump.png'), Buffer.from(shot2.result.data, 'base64'))
}

// ---------- 第三轮：命中不在当前分支 → 先切分支再定位 ----------
await evaluate(`document.querySelector('[aria-label="打开边栏"]')?.click()`)
await sleep(500)
const panelKept = await waitFor(`!!window.__t.input()`, '搜索面板仍在')
record('点完结果后面板与结果仍在（桌面端可接着看下一条）', panelKept === true, '抽屉重开后输入框还在')
const branchIndex = await evaluate(
  `window.__t.rowTexts().findIndex((text) => text.includes(${JSON.stringify(BRANCH_TITLE)}))`
)
record('结果里有分支会话的命中', branchIndex >= 0, `行号 ${branchIndex}`)
await evaluate(`window.__t.rows()[${branchIndex}]?.click()`)
const branchJumped = await waitFor(
  `!!document.querySelector('[data-message-id="b3"]')`,
  '切分支后目标消息出现'
)
const branchState = await evaluate(`window.__t.jump('b3')`)
record(
  '命中在别的分支上时自动切分支再定位',
  branchJumped === true && branchState.found === true && branchState.inView === true,
  `found=${branchState.found} inView=${branchState.inView} flashed=${branchState.flashed}`
)

// ---------- 第四轮：英文关键词（大小写不敏感）+ Esc 两次 ----------
await evaluate(`document.querySelector('[aria-label="打开边栏"]')?.click()`)
await sleep(500)
// 面板在点完结果后仍然开着（入口是切换按钮，再点一次就关了），所以只在没开的时候才点入口
const panelStillOpen = await evaluate(`!!window.__t.input()`)
if (!panelStillOpen) {
  await evaluate(
    `(() => { const button = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '搜索对话'); button?.click() })()`
  )
}
await waitFor(`!!window.__t.input()`, '重新打开搜索面板')
await evaluate(`window.__t.setInput('bluewhale')`)
const asciiDone = await waitFor(
  `/找到\\s*1\\s*条/.test(window.__t.status()) && !/已扫描|正在搜索/.test(window.__t.status())`,
  '英文搜索完成'
)
const asciiState = await evaluate(`(() => ({
  status: window.__t.status(),
  rows: window.__t.rowTexts(),
  marks: window.__t.rows().flatMap((row) => [...row.querySelectorAll('mark')].map((node) => node.textContent)),
}))()`)
record(
  '英文关键词大小写不敏感，高亮保留原文大小写',
  asciiDone === true &&
    /找到\s*1\s*条/.test(asciiState.status) &&
    asciiState.marks.join('|') === 'BlueWhale' &&
    asciiState.rows.some((text) => text.includes('BlueWhaleMark')),
  `status="${asciiState.status}"，高亮=${asciiState.marks.join('|')}（原文 BlueWhaleMark）`
)

await evaluate(`window.__t.input().focus()`)
await pressEscape()
await sleep(300)
const cleared = await evaluate(
  `(() => { const input = window.__t.input(); return !!input && input.value === '' && window.__t.rows().length === 0 })()`
)
record('Esc 第一次清空关键词与结果', cleared === true, `输入框与结果都已清空`)
await pressEscape()
await sleep(300)
const closed = await evaluate(`!window.__t.input()`)
const listBack = await evaluate(`document.body.textContent.includes('${BRANCH_TITLE}')`)
record(
  'Esc 第二次关闭面板并回到会话列表',
  closed === true && listBack === true,
  `面板关闭=${closed}，列表恢复=${listBack}`
)

// ---------- 第五轮：桌面视口（侧栏常驻 + 桌面滚动容器） ----------
// 桌面端滚动层是 .container、入口是常驻侧栏，和移动端抽屉是两条不同的 DOM 路径
await send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
})
await send('Page.navigate', { url: PAGE })
const desktopReady = await waitFor(
  `document.body.textContent.includes('${OLD_TITLE}')`,
  '桌面端列表就绪'
)
await evaluate(HELPERS)
const desktopEntry = await evaluate(
  `(() => { const button = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '搜索对话'); if (!button) return { found: false }; button.click(); return { found: true } })()`
)
await sleep(400)
const desktopInput = await waitFor(`!!window.__t.input()`, '桌面端搜索框出现')
record(
  '桌面端侧栏入口能打开搜索面板',
  desktopReady === true && desktopEntry?.found === true && desktopInput === true,
  `列表就绪=${desktopReady}，入口=${desktopEntry?.found}，输入框=${desktopInput}`
)
await evaluate(`window.__t.setInput(${JSON.stringify(KEYWORD)})`)
const desktopDone = await waitFor(
  `/找到\\s*5\\s*条/.test(window.__t.status()) && !/已扫描|正在搜索/.test(window.__t.status())`,
  '桌面端搜索完成'
)
record(
  '桌面端也能搜到全部 5 条',
  desktopDone === true,
  `status="${await evaluate('window.__t.status()')}"`
)
const desktopJumpIndex = await evaluate(
  `window.__t.rowTexts().findIndex((text) => text.includes(${JSON.stringify(JUMP_TITLE)}))`
)
await evaluate(`window.__t.rows()[${desktopJumpIndex}]?.click()`)
await waitFor(`!!document.querySelector('[data-message-id="j6"]')`, '桌面端跳转目标渲染')
const desktopJump = await evaluate(`window.__t.jump('j6')`)
record(
  '桌面端点结果也能定位（滚动层是 .container）',
  desktopJump.found === true && desktopJump.inView === true && desktopJump.flashed === true && desktopJump.scrollTop > 0,
  `rect=${desktopJump.top}~${desktopJump.bottom}/${desktopJump.viewport} scrollTop=${desktopJump.scrollTop}/${desktopJump.maxScroll} scroller=${desktopJump.scroller}`
)
const shot3 = await send('Page.captureScreenshot', { format: 'png' })
if (shot3.result?.data) {
  writeFileSync(path.join(OUT, 'search-03-desktop.png'), Buffer.from(shot3.result.data, 'base64'))
}

// ---------- 控制台 ----------
result.errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') ||
      event.method === 'Network.loadingFailed'
  )
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? `log: ${event.params.entry.text}`
      : event.method === 'Network.loadingFailed'
        ? `loadingFailed: ${event.params.errorText}`
        : `exception: ${event.params.exceptionDetails.text}`
  )
  .slice(0, 15)
record('控制台没有报错', result.errors.length === 0, result.errors.join(' | ') || '0 条')

// ---------- 汇总 ----------
const failed = checks.filter((check) => check.pass !== true && check.pass !== 'skip')
result.checks = checks
result.passed = checks.filter((check) => check.pass === true).length
result.failed = failed.length
result.ok = failed.length === 0
console.log(JSON.stringify(result, null, 2))
writeFileSync(path.join(OUT, 'search-report.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
console.log(
  `\nRESULT ${result.ok ? 'ok' : 'fail'}  PASS ${result.passed} / FAIL ${failed.length} / SKIP 0`
)
if (failed.length > 0) {
  console.log('失败项：')
  for (const check of failed) {
    console.log(`  - ${check.name}：${check.detail}`)
  }
}
ws.close()
browser.kill()
process.exit(result.ok ? 0 : 1)
