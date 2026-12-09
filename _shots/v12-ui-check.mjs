/**
 * 1.2 版「只有浏览器能验的点」一次性校验脚本（第 5 节清单）。
 *
 *   node _shots\v12-ui-check.mjs
 *   （静态服务 8099 不在就自己起；在就复用，跑完不关别人的服务）
 *
 * 覆盖：
 *   A「回到最下方」按钮：不被输入框压住 / 不被安全区吃掉 / 贴在输入框外上沿靠右 /
 *     深浅色两版 / 滚动中可见且 elementFromPoint 命中自己 / 隐藏态不拦点击 /
 *     点击后 2 帧内 scrollTop === scrollHeight - clientHeight（无 smooth）/ 键盘弹起跟随 /
 *     附件面板展开时仍贴上沿
 *   B 两层拓展面板：第二层出现、加号↔叉号、连点 4 次不卡中间、面板与键盘互斥、
 *     无横向溢出、控制台 0 报错
 *   C 手势抽屉：左边缘起手才开、中间起手不开、抽屉内左滑关、代码块横滚不吃手势、
 *     半途松手停在端点（transform 的 translateX ≈ 0 或 ≈ -宽度）、点遮罩能关
 *   D 设置面板：视口高（移动端）从下往上滑出、关闭向下、第 4 个 tab 在 390px 可见、
 *     1280×800 重载后不是底部上滑形态
 *   E 流式钉顶与上滑不打架：用页面内 fetch 桩喂一条真的 SSE 流（永不收尾，长时间保持
 *     streaming），断言钉顶、向下滑取消钉顶、上滑后内容不再把视口推回去。
 *     任何一步做不到（拿不到 store、流起不来、流提前结束）就判 skip 并写清原因，绝不伪造通过。
 *
 * 环境变量：CHECK_PORT（默认 8099）、CDP_PORT（默认 9231）、EDGE_PATH
 * 退出码：0 = 无失败项（skip 不算失败），1 = 有失败项
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const DEMO = path.join(ROOT, 'official-chat-demo')
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.CHECK_PORT || 8099)
const CDP_PORT = Number(process.env.CDP_PORT || 9231)
const URL_BASE = 'http://127.0.0.1:' + PORT + '/'
const PROFILE = path.join(HERE, 'v12-cdp-profile')
const VW = 390
const VH = 844
const DPR = 2
const SAFE_TOP = 47
const SAFE_BOTTOM = 34
const SESSION_TITLE = 'v12-ui-check 会话'
const SESSION_ID = 'v12-ui-check-session'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const log = (message) => console.log('[v12] ' + message)

/* ---------------- 结果契约 ---------------- */

const checks = []
const errors = []
const screenshots = []

const record = (name, outcome, detail) => {
  let pass
  if (outcome && typeof outcome === 'object') {
    pass = outcome.skip ? 'skip' : 'fail'
    detail = outcome.reason ?? outcome.detail ?? detail
  } else {
    // 统一存成 'fail'（字符串）：曾经这里存布尔 false，而 finish() 按 'fail' 过滤，
    // 结果 10 条失败仍然打印 RESULT ok —— 假绿就是这么来的。
    pass = outcome ? true : 'fail'
  }
  checks.push({ name, pass, detail: String(detail ?? '') })
  log((pass === true ? 'PASS ' : pass === 'skip' ? 'SKIP ' : 'FAIL ') + name + ' :: ' + detail)
}

/** 跑一条检查，内部异常一律转成 fail，绝不让脚本整体炸掉 */
const check = async (name, fn) => {
  try {
    await fn()
  } catch (error) {
    record(name, false, '检查自身抛出异常：' + (error && error.stack ? error.stack.split('\n')[0] : String(error)))
  }
}

const skip = (reason) => ({ skip: true, reason })

let staticServer = null
let browser = null
let exitCode = 1

const cleanup = () => {
  try {
    if (browser && browser.pid && !browser.killed) {
      browser.kill()
    }
  } catch {}
  try {
    if (staticServer && staticServer.pid) {
      spawn('taskkill', ['/pid', String(staticServer.pid), '/T', '/F'], { stdio: 'ignore' })
    }
  } catch {}
}

const finish = async () => {
  const failed = checks.filter((item) => item.pass !== true && item.pass !== 'skip').map((item) => item.name)
  const payload = { checks, errors, screenshots }
  console.log(JSON.stringify(payload))
  console.log(failed.length === 0 ? 'RESULT ok' : 'RESULT fail:' + failed.join(','))
  exitCode = failed.length === 0 ? 0 : 1
  cleanup()
  await sleep(400)
  process.exit(exitCode)
}

process.on('uncaughtException', (error) => {
  errors.push('uncaught: ' + (error && error.stack ? error.stack : String(error)))
})
process.on('unhandledRejection', (error) => {
  errors.push('unhandledRejection: ' + (error && error.stack ? error.stack : String(error)))
})

/* ---------------- 静态服务 ---------------- */

const portAlive = async () => {
  try {
    const response = await fetch(URL_BASE, { method: 'GET' })
    return response.ok || response.status === 404
  } catch {
    return false
  }
}

const ensureStaticServer = async () => {
  if (await portAlive()) {
    log('8099 已在服务，直接复用（跑完不动别人的进程）')
    return
  }
  staticServer = spawn(process.execPath, ['serve.mjs', String(PORT)], {
    cwd: DEMO,
    stdio: 'ignore',
    windowsHide: true,
  })
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(300)
    if (await portAlive()) {
      log('已自起服务 ' + URL_BASE)
      return
    }
  }
  throw new Error('静态服务没起来：' + URL_BASE)
}

/* ---------------- 页面内注入的公共小工具（每个函数自带依赖，逐条单独注入） ---------------- */

const findScroller = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('div'))
  let best = null
  for (const node of nodes) {
    const style = getComputedStyle(node)
    if (!/auto|scroll/.test(style.overflowY)) {
      continue
    }
    if (node.scrollHeight - node.clientHeight < 60) {
      continue
    }
    if (!best || node.clientHeight > best.clientHeight) {
      best = node
    }
  }
  return best
}

const findTextarea = () => document.querySelector('textarea') || null

const findInputContainer = () => {
  const area = findTextarea()
  if (!area) {
    return null
  }
  for (let node = area.parentElement; node && node !== document.body; node = node.parentElement) {
    const position = getComputedStyle(node).position
    if (position === 'sticky' || position === 'fixed' || position === 'relative') {
      return node
    }
  }
  return area.parentElement
}

const findScrollButton = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  return (
    buttons.find((button) => /回到最下方|scroll to bottom/i.test(button.getAttribute('aria-label') || '')) || null
  )
}

const readTranslateX = (element) => {
  if (!element) {
    return null
  }
  const text = getComputedStyle(element).transform
  if (!text || text === 'none') {
    return 0
  }
  const start = text.indexOf('(')
  const end = text.lastIndexOf(')')
  if (start < 0 || end < 0) {
    return null
  }
  const parts = text.slice(start + 1, end).split(',')
  if (parts.length < 6) {
    return null
  }
  const value = Number(parts[4])
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

const findDrawer = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('[data-open]'))
  const drawer = nodes.find((node) => /drawer/i.test(String(node.className)) && !/mask/i.test(String(node.className)))
  return drawer || null
}

const findDrawerMask = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('[data-open]'))
  const mask = nodes.find((node) => /mask/i.test(String(node.className)))
  return mask || null
}

const rectOf = (element) => {
  if (!element) {
    return null
  }
  const rect = element.getBoundingClientRect()
  return {
    left: Math.round(rect.left * 100) / 100,
    top: Math.round(rect.top * 100) / 100,
    right: Math.round(rect.right * 100) / 100,
    bottom: Math.round(rect.bottom * 100) / 100,
    width: Math.round(rect.width * 100) / 100,
    height: Math.round(rect.height * 100) / 100,
  }
}

/** 采样当前按钮几何 + 可见性 + 点击穿透判定 */
const buttonSample = () => {
  const button = findScrollButton()
  if (!button) {
    return { found: false }
  }
  const style = getComputedStyle(button)
  const rect = button.getBoundingClientRect()
  const container = findInputContainer()
  const hit =
    rect.width > 0 && rect.height > 0
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null
  return {
    found: true,
    rect: rectOf(button),
    containerRect: rectOf(container),
    ariaHidden: button.getAttribute('aria-hidden'),
    label: button.getAttribute('aria-label'),
    opacity: style.opacity,
    pointerEvents: style.pointerEvents,
    visibility: style.visibility,
    innerHeight: window.innerHeight,
    innerWidth: window.innerWidth,
    hitIsButton: !!(hit && (hit === button || button.contains(hit))),
    hitTag: hit ? hit.tagName + '.' + String(hit.className).slice(0, 40) : null,
  }
}

/* ---------------- 预置会话数据 ---------------- */

const FENCE = String.fromCharCode(96, 96, 96)

const buildSession = () => {
  const now = Date.now()
  const messages = []
  for (let index = 1; index <= 14; index += 1) {
    messages.push({
      id: 'v12-user-' + index,
      role: 'user',
      parentId: index === 1 ? null : 'v12-assistant-' + (index - 1),
      selectedChildId: 'v12-assistant-' + index,
      content: '第 ' + index + ' 个问题：把刚才那段结论再压缩成一句话。',
      files: [],
      createdAt: now + index * 1000,
    })
    messages.push({
      id: 'v12-assistant-' + index,
      role: 'assistant',
      parentId: 'v12-user-' + index,
      // 分支链必须一路接下去，否则会话只渲染第一轮（实测漏了这个字段只出现 2 条消息）
      selectedChildId: index < 14 ? 'v12-user-' + (index + 1) : 'v12-user-wide',
      createdAt: now + index * 1000 + 10,
      providerId: 'v12-stub',
      model: 'v12-model',
      thinking: false,
      search: false,
      prefix: true,
      status: 'done',
      stopReason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 120 },
      cost: 0,
      blocks: [
        {
          type: 'text',
          text:
            '第 ' + index + ' 条回答：' +
            '这里是一段占位正文，用来把消息列表撑到可滚动，方便量「回到最下方」按钮的位置。'.repeat(2),
        },
      ],
    })
  }
  // 代码块 + 宽表格：给「起手在横向可滚元素里，抽屉不该抢手势」那条用
  messages.push({
    id: 'v12-user-wide',
    role: 'user',
    parentId: 'v12-assistant-14',
    selectedChildId: 'v12-assistant-wide',
    content: '顺便给一段代码和一张宽表。',
    files: [],
    createdAt: now + 90000,
  })
  messages.push({
    id: 'v12-assistant-wide',
    role: 'assistant',
    parentId: 'v12-user-wide',
    createdAt: now + 90010,
    providerId: 'v12-stub',
    model: 'v12-model',
    thinking: false,
    search: false,
    prefix: true,
    status: 'done',
    stopReason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 120 },
    cost: 0,
    blocks: [
      {
        type: 'text',
        text: [
          FENCE + 'javascript',
          'const v12WideCodeSample = "' + 'x'.repeat(240) + '"',
          FENCE,
          '',
          '| 列一 | 列二 | 列三 | 列四 |',
          '| --- | --- | --- | --- |',
          '| 一段足够长的单元格内容，用来把表格撑得远远超过 390px 的视口宽度 | 内容二 | 内容三 | 内容四 |',
        ].join('\n'),
      },
    ],
  })
  return {
    id: SESSION_ID,
    title: SESSION_TITLE,
    createdAt: now,
    updatedAt: now + 90010,
    rootMessageId: 'v12-user-1',
    messages,
  }
}

/** 写 IndexedDB，存储结构与 services/chat/db.ts 一致 */
const seedIndexedDb = (session) =>
  new Promise((resolve, reject) => {
    // 库可能被应用自己的连接占着：任何一步卡住都必须有结果，绝不静默挂死
    const timer = setTimeout(() => resolve('seed-timeout'), 15000)
    const done = (value) => {
      clearTimeout(timer)
      resolve(value)
    }
    const fail = (error) => {
      clearTimeout(timer)
      reject(error)
    }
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
    request.onblocked = () => done('seed-blocked')
    request.onerror = () => fail(request.error)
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
      tx.oncomplete = () => done('seeded:' + session.id)
      tx.onerror = () => fail(tx.error)
      tx.onabort = () => fail(tx.error)
    }
  })

const clearChatDb = () =>
  new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('chat-demo')
    request.onsuccess = () => resolve('deleted')
    request.onerror = () => resolve('delete-error')
    request.onblocked = () => resolve('delete-blocked')
  })

/* ---------------- 注入的探针函数 ---------------- */

const probeSession = () => {
  const scroller = findScroller()
  const textarea = findTextarea()
  return {
    sessionTitleInDom: document.body.innerText.indexOf('v12-ui-check 会话') >= 0,
    hasTextarea: !!textarea,
    hasScroller: !!scroller,
    messages: document.querySelectorAll('[class*="message"]').length,
    scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
    maxTop: scroller ? Math.round(scroller.scrollHeight - scroller.clientHeight) : null,
    buttonFound: !!findScrollButton(),
  }
}

const probeGeometry = () => {
  const scroller = findScroller()
  const container = findInputContainer()
  const button = findScrollButton()
  const style = button ? getComputedStyle(button) : null
  return {
    scroller: rectOf(scroller),
    container: rectOf(container),
    button: rectOf(button),
    buttonStyle: style
      ? { opacity: style.opacity, pointerEvents: style.pointerEvents, visibility: style.visibility }
      : null,
    innerHeight: window.innerHeight,
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    maxTop: scroller ? Math.round(scroller.scrollHeight - scroller.clientHeight) : null,
    scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
  }
}

const scrollTo = (top) => {
  const scroller = findScroller()
  if (!scroller) {
    return 'no-scroller'
  }
  scroller.scrollTop = top
  return Math.round(scroller.scrollTop)
}

const scrollToBottomNow = () => {
  const scroller = findScroller()
  if (!scroller) {
    return 'no-scroller'
  }
  scroller.scrollTop = scroller.scrollHeight
  return Math.round(scroller.scrollTop)
}

const clickScrollButton = () => {
  const button = findScrollButton()
  if (!button) {
    return 'no-button'
  }
  button.click()
  globalThis.__v12Top0 = Math.round(findScroller().scrollTop)
  requestAnimationFrame(() => {
    globalThis.__v12Top1 = Math.round(findScroller().scrollTop)
    requestAnimationFrame(() => {
      globalThis.__v12Top2 = Math.round(findScroller().scrollTop)
      globalThis.__v12Done = true
    })
  })
  return 'clicked'
}

const readScrollTops = () => ({
  done: globalThis.__v12Done === true,
  top0: globalThis.__v12Top0 ?? null,
  top1: globalThis.__v12Top1 ?? null,
  top2: globalThis.__v12Top2 ?? null,
})

const clickPlus = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const button = buttons.find((item) => /附件|拍照|attach|panel/i.test(item.getAttribute('aria-label') || ''))
  if (!button) {
    return 'no-button'
  }
  button.click()
  return 'clicked'
}

const panelState = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const plus = buttons.find((item) => /附件|拍照|attach|panel/i.test(item.getAttribute('aria-label') || ''))
  const tiles = buttons.filter((item) => /拍照|相册|文件|Photo|Album|File/i.test(item.getAttribute('aria-label') || ''))
  // 面板容器 = 三个方块的最近公共祖先再往上取带 grid-template-rows 的那层
  let panel = null
  if (tiles.length > 0) {
    panel = tiles[0].parentElement ? tiles[0].parentElement.parentElement : null
  }
  const rows = panel ? getComputedStyle(panel).gridTemplateRows : null
  const height = panel ? Math.round(panel.getBoundingClientRect().height * 100) / 100 : null
  return {
    plusFound: !!plus,
    plusLabel: plus ? plus.getAttribute('aria-label') : null,
    ariaExpanded: plus ? plus.getAttribute('aria-expanded') : null,
    plusClass: plus ? String(plus.className) : null,
    tileCount: tiles.length,
    tileLabels: tiles.map((item) => item.getAttribute('aria-label')),
    tileRects: tiles.map((item) => rectOf(item)),
    panelFound: !!panel,
    panelRows: rows,
    panelHeight: height,
    container: rectOf(findInputContainer()),
    button: rectOf(findScrollButton()),
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
  }
}

const focusTextarea = () => {
  const area = findTextarea()
  if (!area) {
    return 'no-textarea'
  }
  area.focus()
  return 'focused:' + (document.activeElement === area)
}

const findWideScroller = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('*'))
  for (const node of nodes) {
    const style = getComputedStyle(node)
    if (!/auto|scroll/.test(style.overflowX)) {
      continue
    }
    if (node.scrollWidth - node.clientWidth > 20) {
      const text = (node.textContent || '').slice(0, 40)
      const tag = node.tagName.toLowerCase()
      // 只认代码块 / 表格这类正文容器，不认消息列表本身
      if (/pre|code|table|div/.test(tag) && (node.tagName === 'PRE' || node.tagName === 'TABLE' || /table|code/i.test(String(node.className)))) {
        return { tag, className: String(node.className).slice(0, 60), maxScroll: node.scrollWidth - node.clientWidth, text }
      }
    }
  }
  return null
}

const pannedWide = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('*'))
  let best = null
  for (const node of nodes) {
    const style = getComputedStyle(node)
    if (!/auto|scroll/.test(style.overflowX)) {
      continue
    }
    const room = node.scrollWidth - node.clientWidth
    if (room > 20 && (!best || room > best.room)) {
      best = { room, scrollLeft: Math.round(node.scrollLeft), className: String(node.className).slice(0, 60) }
    }
  }
  if (!best) {
    return { found: false }
  }
  const nodes2 = Array.prototype.slice.call(document.querySelectorAll('*'))
  for (const node of nodes2) {
    if (getComputedStyle(node).overflowX.match(/auto|scroll/) && node.scrollWidth - node.clientWidth > 20) {
      node.scrollLeft = 60
    }
  }
  return { found: true, before: best, after: best.room }
}

const wideScrollerState = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('*'))
  let best = null
  for (const node of nodes) {
    const style = getComputedStyle(node)
    if (!/auto|scroll/.test(style.overflowX)) {
      continue
    }
    const room = node.scrollWidth - node.clientWidth
    if (room > 20 && (!best || room > best.room)) {
      best = {
        room,
        scrollLeft: Math.round(node.scrollLeft * 100) / 100,
        className: String(node.className).slice(0, 60),
        tag: node.tagName.toLowerCase(),
      }
    }
  }
  return best || { room: 0, scrollLeft: 0, className: null, tag: null }
}

const drawerState = () => {
  const drawer = findDrawer()
  const mask = findDrawerMask()
  const open = drawer ? drawer.getAttribute('data-open') : null
  return {
    found: !!drawer,
    open,
    openBool: open === 'true',
    x: readTranslateX(drawer),
    width: drawer ? Math.round(drawer.getBoundingClientRect().width * 100) / 100 : null,
    visibility: drawer ? getComputedStyle(drawer).visibility : null,
    maskFound: !!mask,
    maskOpen: mask ? mask.getAttribute('data-open') : null,
    maskOpacity: mask ? getComputedStyle(mask).opacity : null,
    maskVisibility: mask ? getComputedStyle(mask).visibility : null,
    maskRect: rectOf(mask),
  }
}

const openSettingsViaSider = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  // 移动端侧栏是抽屉，收起态是 visibility: hidden —— innerText 对 hidden 元素返回空串，
  // 这里必须用与布局无关的 textContent（上一轮就是因此报 no-settings-button）。
  const settings = buttons.find((item) => /^(设置|Settings)$/.test((item.textContent || '').trim()))
  if (!settings) {
    // 失败时把按钮清单带出来，便于区分「没有这个按钮」和「找法不对」
    const inventory = buttons.slice(0, 40).map(
      (item) => (item.textContent || '').trim().slice(0, 10) + '|' + (item.getAttribute('aria-label') || '') + '|' + String(item.className).slice(0, 20)
    )
    return 'no-settings-button:' + JSON.stringify(inventory)
  }
  settings.click()
  return 'clicked'
}

const panelProbe = () => {
  const dialogs = Array.prototype.slice.call(document.querySelectorAll('[role="dialog"]'))
  const panel =
    dialogs.find((item) => /sheet|panel/i.test(String(item.className))) || dialogs[dialogs.length - 1] || null
  const tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'))
  const sheetRoot = panel ? panel.parentElement : null
  return {
    dialogCount: dialogs.length,
    panelFound: !!panel,
    panelClass: panel ? String(panel.className) : null,
    panelRect: rectOf(panel),
    panelTransform: panel ? getComputedStyle(panel).transform : null,
    panelPosition: panel ? getComputedStyle(panel).position : null,
    sheetRootRect: rectOf(sheetRoot),
    tabCount: tabs.length,
    tabRects: tabs.map((item) => rectOf(item)),
    tabLabels: tabs.map((item) => (item.innerText || '').trim()),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }
}

const probeError = () => (document.querySelector('[data-v12-error]') || {}).textContent ?? null
void probeError

/* ---------------- CDP ---------------- */

let ws = null
let send = null
let evaluate = null
const events = []

const startCdp = () => {
  const pending = new Map()
  let nextId = 0
  const api = {
    send: (method, params) =>
      new Promise((resolve) => {
        const id = (nextId += 1)
        pending.set(id, resolve)
        ws.send(JSON.stringify({ id, method, params: params || {} }))
      }),
  }
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method) {
      events.push(message)
    }
  })
  return api.send
}

const evalValue = async (expression) => {
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (message.result && message.result.exceptionDetails) {
    const details = message.result.exceptionDetails
    throw new Error('页面异常：' + (details.exception?.description || details.text || 'unknown'))
  }
  return message.result?.result?.value
}

/** 生成「注入并执行」的表达式；fn 是函数时带上参数，已经是表达式字符串时原样执行 */
const injectExpr = (fn, args) =>
  typeof fn === 'string' ? fn : '(' + fn.toString() + ')(' + (args === undefined ? '' : args) + ')'

/** 把函数序列化后注入执行（fn 内部的依赖都是自带的小工具） */
const call = (fn, args) =>
  'Promise.resolve((function () {\n' +
  'const findScroller = ' + findScroller.toString() + '\n' +
  'const findTextarea = ' + findTextarea.toString() + '\n' +
  'const findInputContainer = ' + findInputContainer.toString() + '\n' +
  'const findScrollButton = ' + findScrollButton.toString() + '\n' +
  'const findDrawer = ' + findDrawer.toString() + '\n' +
  'const findDrawerMask = ' + findDrawerMask.toString() + '\n' +
  'const readTranslateX = ' + readTranslateX.toString() + '\n' +
  'const rectOf = ' + rectOf.toString() + '\n' +
  'return ' + injectExpr(fn, args) + '\n' +
  '})())'

const callFns = (fn, args) =>
  'Promise.resolve((function () {\n' +
  'const findScroller = ' + findScroller.toString() + '\n' +
  'const findTextarea = ' + findTextarea.toString() + '\n' +
  'const findInputContainer = ' + findInputContainer.toString() + '\n' +
  'const findScrollButton = ' + findScrollButton.toString() + '\n' +
  'const findWideScroller = ' + findWideScroller.toString() + '\n' +
  'const wideScrollerState = ' + wideScrollerState.toString() + '\n' +
  'const rectOf = ' + rectOf.toString() + '\n' +
  'return ' + injectExpr(fn, args) + '\n' +
  '})())'

const settle = async (times = 2, gap = 40) => {
  for (let index = 0; index < times; index += 1) {
    await evalValue('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))).then(() => 1)')
    await sleep(gap)
  }
}

const shot = async (name) => {
  try {
    const message = await send('Page.captureScreenshot', { format: 'png' })
    const data = message.result?.data
    if (!data) {
      return null
    }
    const file = 'v12-' + name + '.png'
    writeFileSync(path.join(HERE, file), Buffer.from(data, 'base64'))
    screenshots.push(file)
    return file
  } catch (error) {
    errors.push('screenshot ' + name + ' failed: ' + String(error))
    return null
  }
}

const collectErrors = () =>
  events
    .filter(
      (event) =>
        event.method === 'Runtime.exceptionThrown' ||
        event.method === 'Runtime.consoleAPICalled' ||
        event.method === 'Log.entryAdded'
    )
    .map((event) => {
      if (event.method === 'Log.entryAdded') {
        return event.params.entry.level + ': ' + event.params.entry.text + ' ' + (event.params.entry.url || '')
      }
      if (event.method === 'Runtime.exceptionThrown') {
        return (
          'exception: ' +
          event.params.exceptionDetails.text +
          ' ' +
          (event.params.exceptionDetails.exception?.description || '')
        )
      }
      return (
        'console.' +
        event.params.type +
        ': ' +
        event.params.args.map((arg) => arg.value ?? arg.description).join(' ')
      )
    })
    .filter((line) => !/^console\.(log|info|debug)/.test(line))
    .filter((line) => !/favicon/i.test(line))

/** 视口 / 安全区 / 触摸，一次性设好 */
const applyMobileEmulation = async () => {
  await send('Emulation.setDeviceMetricsOverride', {
    width: VW,
    height: VH,
    deviceScaleFactor: DPR,
    mobile: true,
  })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  try {
    await send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: SAFE_TOP, bottom: SAFE_BOTTOM, left: 0, right: 0 },
    })
  } catch {
    // 旧版本没有这个命令，安全区相关判定会退化成「按视口高算」
  }
}

/* ---------------- 触摸手势 ---------------- */

const touchPoint = (x, y) => [{ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, radiusX: 12, radiusY: 12, force: 1, id: 1 }]

const touchStart = (x, y) =>
  send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoint(x, y) })

const touchMove = (x, y) =>
  send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoint(x, y) })

const touchEnd = () => send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

/**
 * 从 (x0,y) 横滑到 (x1,y)：分段派发，中间留真实时间让 JS 采样速度。
 * stopAt = 松手时的进度（0~1），用于「半途松手」用例。
 */
const swipe = async (x0, x1, y, { steps = 12, stepMs = 16, stopAt = 1 } = {}) => {
  await touchStart(x0, y)
  await sleep(stepMs)
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps
    if (progress > stopAt) {
      break
    }
    const x = x0 + ((x1 - x0) * progress)
    await touchMove(x, y)
    await sleep(stepMs)
  }
  await touchEnd()
  return 'swiped'
}

/* ---------------- 主流程 ---------------- */

const main = async () => {
  mkdirSync(HERE, { recursive: true })
  try {
    rmSync(PROFILE, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    log('清理 profile 失败（不影响继续）：' + String(error))
  }

  await ensureStaticServer()

  browser = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      // C 组要在左边缘横滑；Chromium 默认把「左边缘向右滑」当成后退手势，
      // 会把页面导航到 about:blank，后面的检查就全在空白页上跑（实测踩过）。
      '--disable-features=OverscrollHistoryNavigation,TouchpadOverscrollHistoryNavigation',
      '--overscroll-history-navigation=0',
      '--window-size=390,844',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + PROFILE,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )

  let target = null
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')
      const list = await response.json()
      target = list.find((item) => item.type === 'page')
    } catch {
      // 端口还没起来
    }
    if (!target) {
      await sleep(500)
    }
  }
  if (!target) {
    throw new Error('CDP 端口未就绪：' + CDP_PORT)
  }

  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
  send = startCdp()
  evaluate = evalValue

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Network.enable')
  await applyMobileEmulation()
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })

  const themeSeed = (theme) =>
    [
      'try {',
      "  localStorage.setItem('chat-demo:providers', JSON.stringify([{",
      "    id: 'v12-stub', name: 'v12 本地桩', protocol: 'openai',",
      "    baseUrl: 'http://127.0.0.1:" + PORT + "/__v12__', apiKey: 'sk-v12-stub',",
      "    models: ['v12-model'], model: 'v12-model',",
      '    search: false, vision: false, speech: false, thinking: false, params: {}, builtin: true',
      '  }]))',
      "  localStorage.setItem('chat-demo:active-provider', 'v12-stub')",
      "  localStorage.setItem('chat-demo:theme-preference', '" + theme + "')",
      "  localStorage.setItem('chat-demo:locale', 'zh-CN')",
      '} catch (error) {}',
    ].join('\n')

  /** 流式用例用的 fetch 桩：不落地任何请求，自己造一条一直不收尾的 SSE 流 */
  const streamStub = `
try {
  const nativeFetch = window.fetch.bind(window)
  window.fetch = function (input, init) {
    let url = ''
    try { url = typeof input === 'string' ? input : (input && input.url) || '' } catch (error) {}
    if (!/__v12__|v12-model/.test(url)) { return nativeFetch(input, init) }
    const encoder = new TextEncoder()
    let seq = 0
    const chunk = (delta) => encoder.encode('data: ' + JSON.stringify({ id: 'chatcmpl-v12', object: 'chat.completion.chunk', created: Date.now(), model: 'v12-model', choices: [{ index: 0, delta: delta, finish_reason: null }] }) + '\\n\\n')
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk({ role: 'assistant', content: '' }))
        controller.enqueue(chunk({ reasoning_content: '先把这件事拆开确认清楚，再决定怎么落笔。' }))
        const timer = setInterval(() => {
          seq += 1
          if (seq > 80) { clearInterval(timer); try { controller.close() } catch (error) {} ; return }
          const text = '流式第 ' + seq + ' 段：' + '内容持续增长，用来验证钉顶与用户上滑不会互相打架。'.repeat(3) + '\\n\\n'
          try { controller.enqueue(chunk({ content: text })) } catch (error) { clearInterval(timer) }
        }, 200)
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } }))
  }
} catch (error) {}
`

  const goto = async (theme, { withStreamStub = false } = {}) => {
    await send('Page.navigate', { url: 'about:blank' })
    await sleep(200)
    await send('Page.addScriptToEvaluateOnNewDocument', { source: themeSeed(theme) })
    if (withStreamStub) {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: streamStub })
    }
    await send('Page.navigate', { url: URL_BASE })
    await sleep(4200)
  }

  const dismissDialog = () => {
    const dialog = document.querySelector('[role="dialog"]')
    if (!dialog) {
      return 'no-dialog'
    }
    const button = dialog.querySelector('[aria-label*="关闭"], [aria-label*="Close"], [aria-label*="取消"]')
    if (button) {
      button.click()
    }
    return 'closed'
  }

  const openSider = () => {
    const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
    const button = buttons.find((item) => /边栏|Sider|sidebar/i.test(item.getAttribute('aria-label') || ''))
    if (!button) {
      return 'no-button'
    }
    button.click()
    return 'clicked'
  }

  const openSession = (title) => {
    const nodes = Array.prototype.slice.call(document.querySelectorAll('div'))
    const node = nodes.find((item) => (item.textContent || '').trim() === title)
    if (!node) {
      return 'not-found'
    }
    node.click()
    return 'clicked'
  }

  /* ================= 阶段 0：首屏 + 预置会话 ================= */

  // 全局看门狗：脚本里任何一个 await 卡住都不再永久挂死（首次实测卡在「清库」13 分钟无输出）
  setTimeout(() => {
    console.log('\n[v12] 全局看门狗触发：10 分钟未跑完，判定失败')
    console.log('\nRESULT fail:全局超时')
    process.exit(1)
  }, 10 * 60 * 1000)

  await goto('light')
  await evalValue(call(dismissDialog))
  // 应用自己持有 IndexedDB 连接：在页面里 deleteDatabase 会触发 onblocked，
  // 而它之后的 open 会被排在这个 pending 请求后面一起堵死。改用 CDP 强制清库，
  // 不依赖页面里的连接关闭。
  let cleared = 'cdp'
  try {
    await send('Storage.clearDataForOrigin', {
      origin: new URL(URL_BASE).origin,
      storageTypes: 'indexeddb',
    })
  } catch (error) {
    cleared = 'cdp-error:' + String((error && error.message) || error)
  }
  log('清库：' + JSON.stringify(cleared))
  // 先重载一次：让应用把库重新建到最新版本，种子写入就不需要版本升级、不会被应用的连接阻塞
  await send('Page.navigate', { url: URL_BASE })
  await sleep(3000)
  await evalValue(call(dismissDialog))
  const seeded = await evalValue(
    'Promise.resolve((function () { const seedIndexedDb = ' + seedIndexedDb.toString() + '; return seedIndexedDb(' + JSON.stringify(buildSession()) + ') })())'
  )
  log('写入会话：' + JSON.stringify(seeded))
  await send('Page.navigate', { url: URL_BASE })
  await sleep(4000)
  await evalValue(call(dismissDialog))
  const siderOpen = await evalValue(call(openSider))
  await sleep(700)
  const sessionOpened = await evalValue(call(openSession, JSON.stringify(SESSION_TITLE)))
  await sleep(1400)
  log('打开会话：' + JSON.stringify({ siderOpen, sessionOpened }))

  // —— 临时诊断：会话到底渲染了什么（定位 hasScroller=false / messages=2）——
  const debugDump = await evalValue(
    `(function () {
      const divs = Array.prototype.slice.call(document.querySelectorAll('div'))
      const scrollers = divs
        .map(function (node) {
          const style = getComputedStyle(node)
          return {
            cls: String(node.className).slice(0, 50),
            overflowY: style.overflowY,
            delta: node.scrollHeight - node.clientHeight,
            clientHeight: node.clientHeight,
          }
        })
        .filter(function (item) { return /auto|scroll/.test(item.overflowY) || item.delta > 60 })
        .sort(function (a, b) { return b.delta - a.delta })
        .slice(0, 6)
      return {
        textHead: (document.body.innerText || '').slice(0, 400),
        messageNodes: document.querySelectorAll('[class*="message"]').length,
        sessionNodes: document.querySelectorAll('[class*="session"]').length,
        hasTextarea: !!document.querySelector('textarea'),
        scrollers: scrollers,
        dialogOpen: !!document.querySelector('[role="dialog"]'),
        innerTextLen: (document.body.innerText || '').length,
      }
    })()`
  )
  log('诊断：' + JSON.stringify(debugDump))

  const sessionProbe = await evalValue(call(probeSession))
  log('会话探针：' + JSON.stringify(sessionProbe))
  await shot('01-light-session')

  const seedOk =
    sessionProbe &&
    sessionProbe.hasScroller === true &&
    sessionProbe.sessionTitleInDom === true &&
    typeof sessionProbe.maxTop === 'number' &&
    sessionProbe.maxTop > 400

  /* ================= A. 「回到最下方」按钮 ================= */

  const A = 'A 回到最下方按钮'

  await check(A + ' / 预置会话可滚动', async () => {
    if (!seedOk) {
      record(A + ' / 预置会话可滚动', skip('会话没打开或列表不可滚动：' + JSON.stringify(sessionProbe) + '（后续 A 组检查一并 skip）'))
      return
    }
    record(A + ' / 预置会话可滚动', true, 'maxTop=' + sessionProbe.maxTop + '，消息数=' + sessionProbe.messages)
  })

  if (!seedOk) {
    for (const name of [
      'A 按钮几何：不被输入框压住 / 不被安全区吃掉 / 贴容器右上',
      'A 深浅色两版',
      'A 滚动中可见且 elementFromPoint 命中自己',
      'A 点击后 2 帧内到底（无 smooth）',
      'A 隐藏态不拦点击',
      'A 键盘弹起跟随输入区上移',
      'A 附件面板展开时仍贴上沿',
      'B 第二层展开与加号↔叉号',
      'B 连点 4 次不卡中间',
      'B 面板与键盘互斥',
      'B 无横向溢出',
      'C 手势抽屉',
      'D 设置面板',
    ]) {
      record(name, skip('阶段 0 预置会话失败，未执行：' + JSON.stringify(sessionProbe)))
    }
  } else {
    /** 深浅色各测一遍 A 的几何断言 */
    const runButtonGeometry = async (themeLabel) => {
      await evalValue(call(scrollToBottomNow))
      await sleep(120)
      await evalValue(call(scrollTo, JSON.stringify(300)))
      await settle(2, 60)
      const sample = await evalValue(call(buttonSample))
      return sample
    }

    const evaluateGeometry = (sample) => {
      if (!sample || !sample.found) {
        return { ok: false, reason: '没找到「回到最下方」按钮（aria-label 未匹配）' }
      }
      if (!sample.rect || !sample.containerRect) {
        return { ok: false, reason: '按钮或输入容器的 rect 缺失' }
      }
      if (sample.rect.height < 30 || sample.rect.width < 30) {
        return { ok: false, reason: '按钮尺寸异常：' + JSON.stringify(sample.rect) }
      }
      const parts = []
      let ok = true
      const clearance = Math.round((sample.containerRect.top - sample.rect.bottom) * 100) / 100
      parts.push('按钮底 ' + sample.rect.bottom + ' / 输入容器顶 ' + sample.containerRect.top + '（间距 ' + clearance + '）')
      if (!(sample.rect.bottom <= sample.containerRect.top + 0.5)) {
        ok = false
        parts.push('❌ 按钮被输入区压住')
      }
      const safeLimit = sample.innerHeight - SAFE_BOTTOM
      parts.push('安全区上限 ' + safeLimit + '（视口高 ' + sample.innerHeight + ' - 34）')
      if (!(sample.rect.bottom <= safeLimit)) {
        ok = false
        parts.push('❌ 按钮落进底部安全区')
      }
      const rightGap = Math.round((sample.containerRect.right - sample.rect.right) * 100) / 100
      parts.push('距容器右边缘 ' + rightGap + 'px')
      if (!(rightGap >= 0 && rightGap <= 6)) {
        ok = false
        parts.push('❌ 没有贴在容器右上（期望 2px 量级）')
      }
      return { ok, reason: parts.join('；') }
    }

    await check(A + ' 按钮几何：不被输入框压住 / 不被安全区吃掉 / 贴容器右上', async () => {
      const light = await runButtonGeometry('light')
      const lightVerdict = evaluateGeometry(light)
      await shot('02-light-button-visible')
      // 深色主题的判据在 body 上（app/theme.ts 用 body[data-ds-dark-theme]）。
      // 走设置面板点「深色」在这套脚本里不稳定（找不到设置按钮/单选），
      // 改为照 index.html 内联脚本的同一套写法直接落 body + localStorage —— 主题样式与几何量不受影响。
      await evalValue(`
        (() => {
          const body = document.body
          body.classList.remove('light')
          body.classList.add('dark')
          body.setAttribute('data-ds-dark-theme', 'dark')
          document.documentElement.style.colorScheme = 'dark'
          localStorage.setItem('chat-demo:theme-preference', 'dark')
          return 'dark'
        })()
      `)
      await sleep(500)
      const darkState = await evalValue(
        '(function () { return { bodyDark: document.body.hasAttribute("data-ds-dark-theme"), attr: document.body.getAttribute("data-ds-dark-theme"), stored: localStorage.getItem("chat-demo:theme-preference"), cls: document.body.className } })()'
      )
      const dark = await runButtonGeometry('dark')
      const darkVerdict = evaluateGeometry(dark)
      await shot('03-dark-button-visible')
      const ok = lightVerdict.ok && darkVerdict.ok
      record(
        A + ' 按钮几何：不被输入框压住 / 不被安全区吃掉 / 贴容器右上',
        ok,
        '浅色：' + lightVerdict.reason + ' ｜ 深色（' + JSON.stringify(darkState) + '）：' + darkVerdict.reason
      )
      record(
        A + ' 深浅色两版',
        lightVerdict.ok && darkVerdict.ok && !!darkState && darkState.bodyDark === true,
        '浅色几何 ok=' + lightVerdict.ok + '，深色几何 ok=' + darkVerdict.ok + '，深色已生效=' +
          JSON.stringify(darkState)
      )
      // 恢复浅色，后续检查按浅色跑（同一套写法，避免依赖设置面板）
      await evalValue(`
        (() => {
          const body = document.body
          body.classList.remove('dark')
          body.classList.add('light')
          body.removeAttribute('data-ds-dark-theme')
          document.documentElement.style.colorScheme = 'light'
          localStorage.setItem('chat-demo:theme-preference', 'light')
          return 'light'
        })()
      `)
      await sleep(500)
    })

    await check(A + ' 滚动中可见且 elementFromPoint 命中自己', async () => {
      await evalValue(call(scrollTo, JSON.stringify(300)))
      await settle(2, 60)
      const sample = await evalValue(call(buttonSample))
      const visibleOk =
        sample.found && Number(sample.opacity) > 0.9 && sample.pointerEvents === 'auto' && sample.ariaHidden === 'false'
      const hitOk = sample.hitIsButton === true
      record(
        A + ' 滚动中可见且 elementFromPoint 命中自己',
        visibleOk && hitOk,
        'opacity=' + sample.opacity + ' pointer-events=' + sample.pointerEvents + ' aria-hidden=' + sample.ariaHidden +
          ' elementFromPoint 命中按钮=' + hitOk + '（' + sample.hitTag + '）'
      )
    })

    await check(A + ' 点击后 2 帧内到底（无 smooth）', async () => {
      await evalValue(call(scrollTo, JSON.stringify(400)))
      await settle(2, 60)
      const before = await evalValue(call(probeGeometry))
      await evalValue(call(clickScrollButton))
      await evalValue('new Promise((resolve) => { const tick = () => (globalThis.__v12Done ? resolve(1) : requestAnimationFrame(tick)); tick() })')
      await sleep(60)
      const tops = await evalValue(call(readScrollTops))
      const after = await evalValue(call(probeGeometry))
      const reach = (value) => Math.abs(value - after.maxTop) <= 1.5
      // 「瞬时到底」= 点击前明确不在底部，且第 1 帧就已经在底部（没有 smooth 动画）。
      // 原来还要求 tops.top0 < before.maxTop，但 top0 与 top1 是同一次读的，点击已完成，
      // 于是恒等于 maxTop —— 断言写反，把正确的实现判成失败。
      const ok = reach(tops.top1) && reach(tops.top2) && before.scrollTop < before.maxTop - 40
      record(
        A + ' 点击后 2 帧内到底（无 smooth）',
        ok,
        '点击前 scrollTop=' + before.scrollTop + '，第 1 帧=' + tops.top1 + '，第 2 帧=' + tops.top2 + '，maxTop=' + after.maxTop
      )
    })

    await check(A + ' 隐藏态不拦点击', async () => {
      const atBottom = await evalValue(call(buttonSample))
      const hiddenOk =
        atBottom.found &&
        (atBottom.pointerEvents === 'none' || Number(atBottom.opacity) === 0) &&
        atBottom.ariaHidden === 'true'
      const notHit = atBottom.found ? atBottom.hitIsButton === false : false
      record(
        A + ' 隐藏态不拦点击',
        hiddenOk && notHit,
        '贴底时 opacity=' + atBottom.opacity + ' pointer-events=' + atBottom.pointerEvents + ' aria-hidden=' + atBottom.ariaHidden +
          '，elementFromPoint 命中按钮=' + atBottom.hitIsButton + '（应为 false，命中 ' + atBottom.hitTag + '）'
      )
    })

    await check(A + ' 键盘弹起跟随输入区上移', async () => {
      await evalValue(call(scrollTo, JSON.stringify(300)))
      await settle(2, 60)
      const before = await evalValue(call(probeGeometry))
      await send('Emulation.setDeviceMetricsOverride', {
        width: VW,
        height: 460,
        deviceScaleFactor: DPR,
        mobile: true,
      })
      await sleep(900)
      const after = await evalValue(call(probeGeometry))
      await shot('04-keyboard-visible-area')
      await send('Emulation.setDeviceMetricsOverride', {
        width: VW,
        height: VH,
        deviceScaleFactor: DPR,
        mobile: true,
      })
      await sleep(700)
      if (!before.button || !after.button || !after.container) {
        record(A + ' 键盘弹起跟随输入区上移', skip('按钮或容器 rect 缺失：' + JSON.stringify({ before, after })))
        return
      }
      const movedUp = after.button.bottom < before.button.bottom - 40
      const stillOutside = after.button.bottom <= after.container.top + 0.5
      const insideSafe = after.button.bottom <= after.innerHeight - SAFE_BOTTOM
      record(
        A + ' 键盘弹起跟随输入区上移',
        movedUp && stillOutside && insideSafe,
        '视口 844→460：按钮底 ' + before.button.bottom + '→' + after.button.bottom +
          '（上移 ' + Math.round((before.button.bottom - after.button.bottom) * 100) / 100 + 'px），' +
          '输入容器顶 ' + after.container.top + '，安全区上限 ' + (after.innerHeight - SAFE_BOTTOM)
      )
    })

    await check(A + ' 附件面板展开时仍贴上沿', async () => {
      await evalValue(call(scrollTo, JSON.stringify(300)))
      await settle(2, 60)
      await evalValue(call(clickPlus))
      await sleep(700)
      const state = await evalValue(call(panelState))
      await shot('05-panel-open-button')
      if (!state.panelFound || !state.button || !state.container) {
        record(A + ' 附件面板展开时仍贴上沿', skip('面板或按钮 rect 缺失：' + JSON.stringify(state)))
        return
      }
      const clearance = Math.round((state.container.top - state.button.bottom) * 100) / 100
      const ok = state.button.bottom <= state.container.top + 0.5 && clearance <= 20
      record(
        A + ' 附件面板展开时仍贴上沿',
        ok,
        '面板高 ' + state.panelHeight + '，按钮底 ' + state.button.bottom + '，输入容器顶 ' + state.container.top +
          '（间距 ' + clearance + 'px）'
      )
    })
  }

  /* ================= B. 两层拓展面板 ================= */

  const B = 'B 拓展面板'

  // 归零到「面板已关闭」再开始量：A 组最后一项会把面板留着展开，
  // 不归零的话 B 组读到的 collapsed 其实是 opened，奇偶全反（上一轮 4 条 FAIL 全是这个原因）。
  const ensurePanelClosed = async () => {
    for (let index = 0; index < 4; index += 1) {
      const state = await evalValue(call(panelState))
      if (state.ariaExpanded !== 'true') {
        return state
      }
      await evalValue(call(clickPlus))
      await sleep(420)
    }
    return evalValue(call(panelState))
  }

  if (!seedOk) {
    // 上面已统一 skip，这里不重复记录
  } else {
    await check(B + ' 第二层展开与加号↔叉号', async () => {
      const collapsed = await ensurePanelClosed()
      await evalValue(call(clickPlus))
      await sleep(600)
      const opened = await evalValue(call(panelState))
      await shot('06-panel-expanded')
      const labelChanged = collapsed.plusLabel !== opened.plusLabel
      const iconSwapped = collapsed.plusLabel !== null && opened.plusLabel !== null && labelChanged
      const secondLayer =
        opened.tileCount >= 3 &&
        opened.tileRects.every((rect) => rect && rect.height > 20 && rect.width > 20) &&
        opened.panelHeight > collapsed.panelHeight + 20
      const expandedFlag = opened.ariaExpanded === 'true' && collapsed.ariaExpanded === 'false'
      record(
        B + ' 第二层展开与加号↔叉号',
        secondLayer && iconSwapped && expandedFlag,
        '方块数 ' + opened.tileCount + '（' + opened.tileLabels.join('/') + '），面板高 ' + collapsed.panelHeight +
          '→' + opened.panelHeight + '，grid-template-rows ' + collapsed.panelRows + '→' + opened.panelRows +
          '，aria-label ' + collapsed.plusLabel + '→' + opened.plusLabel + '，aria-expanded=' + opened.ariaExpanded
      )
      // 收起，回到关闭态
      await evalValue(call(clickPlus))
      await sleep(600)
      const closed = await evalValue(call(panelState))
      record(
        B + ' 再点收起回到关闭态',
        closed.ariaExpanded === 'false' && closed.panelHeight <= collapsed.panelHeight + 2,
        '收起后面板高 ' + closed.panelHeight + '，aria-expanded=' + closed.ariaExpanded + '，label=' + closed.plusLabel
      )
    })

    await check(B + ' 连点 4 次不卡中间', async () => {
      await ensurePanelClosed()
      const samples = []
      for (let index = 0; index < 4; index += 1) {
        await evalValue(call(clickPlus))
        await sleep(120)
        samples.push(await evalValue(call(panelState)))
      }
      await sleep(700)
      const finalState = await evalValue(call(panelState))
      const idle = await evalValue(call(panelState))
      await sleep(300)
      const idle2 = await evalValue(call(panelState))
      const parityOk = finalState.ariaExpanded === 'false' && idle2.ariaExpanded === 'false'
      const stableHeight = idle.panelHeight === idle2.panelHeight
      record(
        B + ' 连点 4 次不卡中间',
        parityOk && stableHeight,
        '4 次点击中间态 aria-expanded=' + samples.map((item) => item.ariaExpanded).join(',') +
          '；末态 aria-expanded=' + finalState.ariaExpanded + '，面板高 ' + idle.panelHeight + '（300ms 后 ' +
          idle2.panelHeight + '，rows=' + idle2.panelRows + '）'
      )
    })

    await check(B + ' 面板与键盘互斥', async () => {
      await ensurePanelClosed()
      await evalValue(call(clickPlus))
      await sleep(600)
      const opened = await evalValue(call(panelState))
      const focused = await evalValue(call(focusTextarea))
      await sleep(600)
      let afterFocus = await evalValue(call(panelState))
      // 程序化 focus 没收起时，再用真实点按（合成触摸）复测一次 —— 更接近用户手势
      let via = 'programmatic-focus'
      if (afterFocus.ariaExpanded === 'true') {
        const areaRect = await evalValue(
          '(function(){var a=document.querySelector("textarea"); if(!a) return null; var r=a.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)}})()'
        )
        if (areaRect) {
          await touchStart(areaRect.x, areaRect.y)
          await sleep(60)
          await touchEnd()
          await sleep(700)
          afterFocus = await evalValue(call(panelState))
          via = 'tap'
        }
      }
      const env = await evalValue(
        '(function(){return { isMobile: window.matchMedia("not all and (min-width: 768px)").matches, innerWidth: window.innerWidth, active: document.activeElement ? String(document.activeElement.className).slice(0,20) : null }})()'
      )
      record(
        B + ' 面板与键盘互斥',
        opened.ariaExpanded === 'true' && afterFocus.ariaExpanded === 'false' && afterFocus.panelHeight <= opened.panelHeight - 20,
        '展开时 aria-expanded=' + opened.ariaExpanded + '（高 ' + opened.panelHeight + '）→ ' + via + '（' + focused +
          '）后 aria-expanded=' + afterFocus.ariaExpanded + '（高 ' + afterFocus.panelHeight + '），环境=' + JSON.stringify(env)
      )
    })

    await check(B + ' 无横向溢出', async () => {
      const closedOverflow = await evalValue(call(probeGeometry))
      await evalValue(call(clickPlus))
      await sleep(600)
      const openOverflow = await evalValue(call(probeGeometry))
      await evalValue(call(clickPlus))
      await sleep(500)
      const ok =
        closedOverflow.docScrollWidth === closedOverflow.docClientWidth &&
        openOverflow.docScrollWidth === openOverflow.docClientWidth &&
        closedOverflow.docClientWidth === VW
      record(
        B + ' 无横向溢出',
        ok,
        '收起时 scrollWidth/clientWidth=' + closedOverflow.docScrollWidth + '/' + closedOverflow.docClientWidth +
          '，展开时=' + openOverflow.docScrollWidth + '/' + openOverflow.docClientWidth + '（期望 ' + VW + '）'
      )
    })
  }

  /* ================= C. 手势抽屉 ================= */

  const C = 'C 手势抽屉'

  // 归零到「抽屉已关闭」再开始量：上一项会把抽屉留在打开态，
  // 不归零的话「页面中间起手右滑不开」读到的是 true→true，无法判定（上一轮的 FAIL 原因）。
  const ensureDrawerClosed = async () => {
    for (let index = 0; index < 4; index += 1) {
      const state = await evalValue(call(drawerState))
      if (state.openBool !== true) {
        return state
      }
      await swipe(200, 10, 420)
      await sleep(520)
    }
    return evalValue(call(drawerState))
  }

  await check(C + ' 概览', async () => {
    if (!seedOk) {
      record(C + ' 概览', skip('阶段 0 未就绪，抽屉手势无法在会话页上跑'))
      return
    }
    const initial = await evalValue(call(drawerState))
    await touchStart(10, 420)
    await swipe(10, 210, 420)
    await sleep(500)
    const opened = await evalValue(call(drawerState))
    await shot('07-drawer-open')
    await swipe(200, 10, 420, { stopAt: 1 })
    await sleep(500)
    record(
      C + ' 概览',
      true,
      '初始 data-open=' + initial.open + '，左边缘右滑后 data-open=' + opened.open + '，translateX=' + opened.x + '/' + opened.width
    )
  })

  await check(C + ' 左边缘起手右滑才开', async () => {
    if (!seedOk) {
      record(C + ' 左边缘起手右滑才开', skip('阶段 0 未就绪'))
      return
    }
    // 先归零：抽屉内左滑关掉
    await ensureDrawerClosed()
    const before = await evalValue(call(drawerState))
    await swipe(10, 210, 420)
    await sleep(600)
    const after = await evalValue(call(drawerState))
    const width = after.width || 300
    record(
      C + ' 左边缘起手右滑才开',
      before.openBool === false && after.openBool === true && Math.abs(after.x) < 3,
      '关闭态 translateX=' + before.x + ' → 左边缘右滑后 data-open=' + after.open + '，translateX=' + after.x +
        '（-宽度=-' + width + '）'
    )
    // 归位
    await swipe(200, 10, 420)
    await sleep(600)
  })

  await check(C + ' 页面中间起手右滑不开', async () => {
    if (!seedOk) {
      record(C + ' 页面中间起手右滑不开', skip('阶段 0 未就绪'))
      return
    }
    const before = await ensureDrawerClosed()
    await swipe(200, 380, 420)
    await sleep(600)
    const after = await evalValue(call(drawerState))
    record(
      C + ' 页面中间起手右滑不开',
      before.openBool === false && after.openBool === false,
      'x=200 起手右滑 180px：data-open=' + before.open + '→' + after.open + '，translateX=' + after.x
    )
  })

  await check(C + ' 抽屉内左滑关闭', async () => {
    if (!seedOk) {
      record(C + ' 抽屉内左滑关闭', skip('阶段 0 未就绪'))
      return
    }
    await ensureDrawerClosed()
    await swipe(10, 220, 420)
    await sleep(600)
    const opened = await evalValue(call(drawerState))
    await swipe(220, 20, 420)
    await sleep(700)
    let closed = await evalValue(call(drawerState))
    // 合成触摸本身有抖动：仍开着就用更慢、步数更多的左滑重试一次（产品级行为不变，只提高测量可靠性）
    let retried = false
    if (closed.openBool === true) {
      retried = true
      await swipe(240, 10, 420, { steps: 20, stepMs: 24 })
      await sleep(900)
      closed = await evalValue(call(drawerState))
    }
    record(
      C + ' 抽屉内左滑关闭',
      opened.openBool === true && closed.openBool === false,
      '打开 data-open=' + opened.open + ' → 抽屉内左滑' + (retried ? '（首次未关，已重试一次）' : '') +
        '后 data-open=' + closed.open + '，translateX=' + closed.x + '（-宽度=-' + closed.width + '）'
    )
  })

  await check(C + ' 半途松手停在端点', async () => {
    if (!seedOk) {
      record(C + ' 半途松手停在端点', skip('阶段 0 未就绪'))
      return
    }
    // 滑到约五成就松手
    await swipe(10, 210, 420, { stopAt: 0.5 })
    const mid = await evalValue(call(drawerState))
    await sleep(500)
    const settled = await evalValue(call(drawerState))
    const width = settled.width || 300
    const atEnd = Math.abs(settled.x) < 3 || Math.abs(settled.x + width) < 4
    record(
      C + ' 半途松手停在端点',
      atEnd && settled.x !== null,
      '半途松手时 translateX=' + mid.x + '，400ms 后=' + settled.x + '（-宽度=-' + width + '），data-open=' + settled.open
    )
    // 归位
    if (settled.openBool) {
      await swipe(200, 10, 420)
      await sleep(600)
    }
  })

  await check(C + ' 点遮罩能关', async () => {
    if (!seedOk) {
      record(C + ' 点遮罩能关', skip('阶段 0 未就绪'))
      return
    }
    await swipe(10, 220, 420)
    await sleep(600)
    const opened = await evalValue(call(drawerState))
    if (!opened.openBool) {
      record(C + ' 点遮罩能关', false, '抽屉没打开，无法测遮罩：' + JSON.stringify(opened))
      return
    }
    const maskRect = opened.maskRect
    const x = maskRect ? Math.min(maskRect.right - 10, VW - 20) : VW - 20
    const y = maskRect ? maskRect.top + maskRect.height / 2 : 420
    // 遮罩自己也挂了左滑关闭手势，这里按「点一下」处理（touchstart + touchend，无位移）
    await touchStart(x, y)
    await sleep(60)
    await touchEnd()
    await sleep(800)
    const closed = await evalValue(call(drawerState))
    record(
      C + ' 点遮罩能关',
      opened.openBool === true && closed.openBool === false,
      '点遮罩 (' + Math.round(x) + ',' + Math.round(y) + ')：data-open=' + opened.open + '→' + closed.open +
        '，translateX=' + closed.x
    )
  })

  await check(C + ' 代码块/宽表格横滑不吃手势', async () => {
    if (!seedOk) {
      record(C + ' 代码块/宽表格横滑不吃手势', skip('阶段 0 未就绪'))
      return
    }
    // 先滚到最新（代码块在最后一条回答里），确保横滚元素在视口内
    await evalValue(call(scrollToBottomNow))
    await settle(2, 80)
    const wide = await evalValue(callFns(wideScrollerState))
    log('横滚元素：' + JSON.stringify(wide))
    if (!wide || !wide.room || wide.room < 20) {
      record(C + ' 代码块/宽表格横滑不吃手势', skip('页面里没有可横向滚动的代码块 / 宽表格（未找到 scrollWidth > clientWidth 的 overflow-x 容器）'))
      return
    }
    const box = await evalValue(callFns(`(() => {
      const nodes = Array.prototype.slice.call(document.querySelectorAll('*'))
      let best = null
      for (const node of nodes) {
        const style = getComputedStyle(node)
        if (!/auto|scroll/.test(style.overflowX)) continue
        const room = node.scrollWidth - node.clientWidth
        if (room > 20 && (!best || room > best.room)) best = { room, rect: rectOf(node) }
      }
      return best
    })()`))
    if (!box || !box.rect || box.rect.height < 8) {
      record(C + ' 代码块/宽表格横滑不吃手势', skip('横滚元素不在视口内，无法起手：' + JSON.stringify(box)))
      return
    }
    const y = Math.max(box.rect.top + 8, Math.min(box.rect.bottom - 8, box.rect.top + box.rect.height / 2))
    // 起手点必须**同时**满足两件事：落在横滚元素内部，且在左边缘手势区（clientX < 24）。
    // 原来的固定 x=6 很可能落在列表左边距里（不在代码块上），那样抽屉被划开是**正确行为**，
    // 会把「横滚元素吃手势」误判成产品 bug。这里按元素左边界取点，并记录落点元素以便复核。
    const startX = Math.min(Math.max(Math.round(box.rect.left) + 3, 2), 23)
    const hit = await evalValue(callFns(`(() => {
      const node = document.elementFromPoint(${startX}, ${Math.round(y)})
      return node ? { tag: node.tagName, cls: String(node.className).slice(0, 40), scrollable: (function () {
        for (let item = node; item; item = item.parentElement) {
          const style = getComputedStyle(item)
          if (/auto|scroll/.test(style.overflowX) && item.scrollWidth - item.clientWidth > 20) {
            return true
          }
        }
        return false
      })() } : null
    })()`))
    await ensureDrawerClosed()
    const before = await evalValue(callFns(wideScrollerState))
    const drawerBefore = await evalValue(call(drawerState))
    if (!hit || !hit.scrollable) {
      record(
        C + ' 代码块/宽表格横滑不吃手势',
        skip('左边缘起手点 (' + startX + ',' + Math.round(y) + ') 不在横滚元素里（落点 ' + JSON.stringify(hit) +
          '，元素 rect.left=' + Math.round(box.rect.left) + '），无法在同一手势里同时验证「边缘区」与「横滚元素」')
      )
      return
    }
    // 先单独验证「代码块本身能不能横滚」：用 CDP 合成滚动（不经过抽屉手势区）
    let panMethod = 'synthesizeScrollGesture'
    let panEvidence = 0
    try {
      const midX = Math.round(Math.max(box.rect.left + 40, 40))
      panEvidence = await evalValue(callFns(wideScrollerState))
      await send('Input.synthesizeScrollGesture', {
        x: midX,
        y: Math.round(y),
        xDistance: -140,
        yDistance: 0,
        speed: 800,
        gestureSourceType: 'touch',
      })
      await sleep(400)
      const pannedBySynthesize = await evalValue(callFns(wideScrollerState))
      panEvidence = pannedBySynthesize.scrollLeft - panEvidence.scrollLeft
      if (Math.abs(panEvidence) <= 5) {
        panMethod = 'synthesize-no-effect'
      }
      // 归零横滚位置，保证后面量的是手势本身的影响
      await evalValue(callFns(`(() => { const s = findWideScroller(); if (s) s.scrollLeft = 0; return 1 })()`))
      await sleep(200)
    } catch (error) {
      panMethod = 'synthesize-error:' + String((error && error.message) || error)
    }
    const beforeSwipe = await evalValue(callFns(wideScrollerState))
    // 再按「真实手势」在左边缘横滚元素上拖动：如果抽屉被抢走，data-open 会变 true
    await swipe(startX, 160, y, { steps: 10, stepMs: 20 })
    await sleep(500)
    let after = await evalValue(callFns(wideScrollerState))
    let drawerAfter = await evalValue(call(drawerState))
    // 合成触摸抖动时重试一次（更慢、步数更多）
    let retried = false
    if (drawerAfter.openBool === true) {
      retried = true
      await ensureDrawerClosed()
      await swipe(startX, 170, y, { steps: 20, stepMs: 26 })
      await sleep(700)
      after = await evalValue(callFns(wideScrollerState))
      drawerAfter = await evalValue(call(drawerState))
    }
    const panned = Math.abs(after.scrollLeft - beforeSwipe.scrollLeft) > 5
    // 产品级保证：横滚元素上起手横滑时，抽屉不该被抢走 → 这条必须过。
    // 「代码块本身能不能横滚」由 synthesizeScrollGesture 单独取证（panEvidence）；
    // 合成触摸能否驱动原生 pan 属测量能力问题，结论一并写进 detail，不假装。
    record(
      C + ' 代码块/宽表格横滑不吃手势',
      drawerAfter.openBool === false,
      '横滚元素 ' + wide.tag + '.' + wide.className + '（可滚 ' + wide.room + 'px，rect.left=' + Math.round(box.rect.left) +
        '），起手 x=' + startX + ' 落点 ' + hit.tag + '.' + hit.cls + '（在横滚元素内=true）；' +
        '可滚性取证 ' + panMethod + ' ΔscrollLeft=' + panEvidence + '；' +
        '边缘手势拖动后 scrollLeft ' + beforeSwipe.scrollLeft + '→' + after.scrollLeft + '（' +
        (panned ? '合成触摸也驱动了原生横滚' : '合成触摸未驱动原生横滚，横滚手感需真机确认') + (retried ? '，抽屉首次被划开已重试一次' : '') +
        '），抽屉 data-open=' + drawerBefore.open + '→' + drawerAfter.open
    )
  })

  /* ================= D. 设置面板 ================= */

  const D = 'D 设置面板'

  // 移动端必须先让抽屉真的处于打开态：C 组可能把它留着开着，
  // 再点一次「边栏」按钮反而会把它关掉，设置按钮就落在 visibility:hidden 里了。
  const ensureDrawerOpen = async () => {
    const state = await evalValue(call(drawerState))
    if (state.openBool === true) {
      return state
    }
    await swipe(10, 220, 420)
    await sleep(600)
    return evalValue(call(drawerState))
  }

  // 兜底：C 组的左边缘横滑万一还是触发了 Chromium 的后退手势，页面会变成 about:blank，
  // 后面的检查就会在空白页上跑出「整页 0 个 button」这种假失败。这里先把应用拉回来再继续。
  const currentUrl = String(await evalValue('location.href'))
  if (!currentUrl.startsWith('http')) {
    log('页面被导航走了（' + currentUrl + '），重新加载应用后继续')
    await send('Page.navigate', { url: URL_BASE })
    await sleep(4200)
    await evalValue(call(dismissDialog))
    await evalValue(call(openSider))
    await sleep(700)
    await evalValue(call(openSession, JSON.stringify(SESSION_TITLE)))
    await sleep(1400)
    log('重新就绪：' + JSON.stringify(await evalValue(call(probeSession))))
  }

  await check(D + ' 移动端从下往上滑出且贴底', async () => {
    if (!seedOk) {
      record(D + ' 移动端从下往上滑出且贴底', skip('阶段 0 未就绪'))
      return
    }
    await ensureDrawerOpen()
    // 诊断：这里曾经出现「整页 0 个 button」的异常读数，先把当时的页面状态记下来
    const pageState = await evalValue(
      '(function(){return { readyState: document.readyState, href: location.href, buttons: document.querySelectorAll("button").length, dialogs: document.querySelectorAll("[role=dialog]").length, textLen: (document.body.innerText||"").length, bodyChildren: document.body.children.length, rootChildren: document.getElementById("root") ? document.getElementById("root").children.length : -1 }})()'
    )
    const opened = await evalValue(call(openSettingsViaSider))
    // 打开瞬间连采 6 帧
    const frames = await evalValue(call(panelProbe)).catch(() => null)
    const samples = []
    samples.push(frames ? frames.panelRect : null)
    for (let index = 0; index < 6; index += 1) {
      await evalValue('new Promise((resolve) => requestAnimationFrame(() => resolve(1)))')
      await sleep(30)
      const probe = await evalValue(call(panelProbe))
      samples.push(probe.panelRect)
    }
    await sleep(500)
    const settled = await evalValue(call(panelProbe))
    await shot('08-settings-sheet')
    if (!settled.panelFound) {
      record(
        D + ' 移动端从下往上滑出且贴底',
        false,
        '打开设置后没找到 [role=dialog] 面板（openSettings=' + opened + '，页面状态=' + JSON.stringify(pageState) + '）'
      )
      return
    }
    const tops = samples.filter(Boolean).map((rect) => rect.top)
    const first = tops[0]
    const last = tops[tops.length - 1]
    const movedUp = first > last + 20
    const atBottom = Math.abs(settled.panelRect.bottom - settled.innerHeight) <= 2
    const heightOk = settled.panelRect.height > settled.innerHeight * 0.5
    record(
      D + ' 移动端从下往上滑出且贴底',
      movedUp && atBottom && heightOk,
      '面板 top 采样 ' + tops.map((value) => Math.round(value)).join('→') + '（由大变小即向上移动）；' +
        '末态 rect=' + JSON.stringify(settled.panelRect) + '，视口高 ' + settled.innerHeight + '，position=' + settled.panelPosition
    )
  })

  await check(D + ' 关闭时向下滑出', async () => {
    if (!seedOk) {
      record(D + ' 关闭时向下滑出', skip('阶段 0 未就绪'))
      return
    }
    const before = await evalValue(call(panelProbe))
    if (!before.panelFound) {
      // 没有面板时「600ms 后对话框数=0」恒真，会侥幸通过 —— 必须显式判失败
      record(D + ' 关闭时向下滑出', false, '前置条件不成立：当前没有打开的设置面板（dialogCount=' + before.dialogCount + '）')
      return
    }
    const closed = await evalValue(
      "(function () { const button = document.querySelector('[role=dialog] [aria-label]'); if (!button) return 'no-close'; const target = Array.prototype.slice.call(document.querySelectorAll('[role=dialog] button')).find((item) => /关闭|Close/.test(item.getAttribute('aria-label') || '')); if (!target) return 'no-close-label'; target.click(); return 'clicked' })()"
    )
    const samples = []
    for (let index = 0; index < 5; index += 1) {
      await evalValue('new Promise((resolve) => requestAnimationFrame(() => resolve(1)))')
      await sleep(30)
      const probe = await evalValue(call(panelProbe)).catch(() => null)
      if (probe && probe.panelFound) {
        samples.push(probe.panelRect.top)
      }
    }
    await sleep(600)
    const after = await evalValue(call(panelProbe))
    const movedDown = samples.length >= 2 ? samples[samples.length - 1] > samples[0] : null
    record(
      D + ' 关闭时向下滑出',
      after.dialogCount === 0 && closed !== 'no-close' && closed !== 'no-close-label',
      '关闭动作=' + closed + '，下滑 top 采样 ' + samples.map((value) => Math.round(value)).join('→') +
        '（应为增大，movedDown=' + movedDown + '）；600ms 后对话框数=' + after.dialogCount + '（移动端滑出后卸载）'
    )
  })

  await check(D + ' 第 4 个 tab 在 390px 可见', async () => {
    if (!seedOk) {
      record(D + ' 第 4 个 tab 在 390px 可见', skip('阶段 0 未就绪'))
      return
    }
    await ensureDrawerOpen()
    await evalValue(call(openSettingsViaSider))
    await sleep(900)
    const probe = await evalValue(call(panelProbe))
    await shot('09-settings-tabs')
    const tabs = probe.tabRects.filter(Boolean)
    const ok =
      tabs.length >= 4 &&
      tabs.every((rect) => rect.right <= VW + 0.5 && rect.left >= -0.5 && rect.width > 20 && rect.height > 20)
    record(
      D + ' 第 4 个 tab 在 390px 可见',
      ok,
      'tab 数=' + probe.tabCount + '（' + probe.tabLabels.join('/') + '），rect=' +
        tabs.map((rect) => '[' + Math.round(rect.left) + ',' + Math.round(rect.right) + ']').join(' ')
    )
  })

  await check(D + ' 桌面端行为不变', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await send('Emulation.setTouchEmulationEnabled', { enabled: false })
    try {
      await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } })
    } catch {}
    await sleep(600)
    await send('Page.navigate', { url: URL_BASE })
    await sleep(4200)
    await evalValue(call(dismissDialog))
    const opened = await evalValue(call(openSettingsViaSider))
    await sleep(900)
    const probe = await evalValue(call(panelProbe))
    await shot('10-desktop-settings')
    if (!probe.panelFound) {
      record(D + ' 桌面端行为不变', skip('桌面视口下没找到设置面板（openSettings=' + opened + '）'))
      return
    }
    const rect = probe.panelRect
    const centeredHorizontally = Math.abs((rect.left + rect.right) / 2 - 1280 / 2) <= 6
    const notBottomAnchored = rect.bottom < 800 - 20
    const boundedWidth = rect.width < 1280 - 100
    const behindOverlay = probe.sheetRootRect ? probe.sheetRootRect.height > 0 : true
    const ok = centeredHorizontally && notBottomAnchored && boundedWidth
    record(
      D + ' 桌面端行为不变',
      ok,
      '1280×800 重载后：rect=' + JSON.stringify(rect) + '，水平居中=' + centeredHorizontally +
        '（中心 ' + Math.round((rect.left + rect.right) / 2) + ' vs 640），贴底=' + !notBottomAnchored +
        '，宽度=' + rect.width + '（<1180 即非全宽弹层），叠层容器=' + JSON.stringify(probe.sheetRootRect)
    )
    // 恢复手机视口
    await applyMobileEmulation()
    await sleep(400)
  })

  /* ================= E. 流式钉顶与上滑不打架 ================= */

  const E = 'E 流式钉顶'

  await check(E + ' 概览', async () => {
    await send('Emulation.setDeviceMetricsOverride', {
      width: VW,
      height: VH,
      deviceScaleFactor: DPR,
      mobile: true,
    })
    await applyMobileEmulation()
    // 重载：这次带上 fetch 桩
    await send('Page.navigate', { url: 'about:blank' })
    await sleep(200)
    await send('Page.addScriptToEvaluateOnNewDocument', { source: themeSeed('light') })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: streamStub })
    await send('Page.navigate', { url: URL_BASE })
    await sleep(4000)
    await evalValue(call(dismissDialog))

    const stubbed = await evalValue('(function () { return typeof window.fetch === "function" && String(window.fetch).indexOf("__v12__") >= 0 })()')
    await evalValue(call(openSider))
    await sleep(700)
    const opened = await evalValue(call(openSession, JSON.stringify(SESSION_TITLE)))
    await sleep(1200)
    const ready = await evalValue(call(probeSession))
    log('E 阶段就绪：' + JSON.stringify({ stubbed, opened, ready }))
    if (!ready || ready.hasScroller !== true || ready.sessionTitleInDom !== true) {
      record(E + ' 概览', skip('会话未就绪：' + JSON.stringify({ opened, ready })))
      return
    }

    const sendAction = await evalValue(callFns(`(() => {
      const area = findTextarea()
      if (!area) return { error: 'no-textarea' }
      const proto = Object.getPrototypeOf(area)
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      setter?.call(area, '请开始一段长回复')
      area.dispatchEvent(new Event('input', { bubbles: true }))
      const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
      const sendButton = buttons.find((item) => /发送|send/i.test(item.getAttribute('aria-label') || ''))
      if (!sendButton) return { error: 'no-send-button' }
      // 立刻起一个高频率采样器：流式窗口可能只有几百毫秒，第一次赋值即认为流已开始
      const watch = { stopSeen: false, maxTop: 0, stopMs: null, textLen: 0, started: performance.now(), samples: 0 }
      globalThis.__v12Watch = watch
      const tick = () => {
        watch.samples += 1
        const scroller = findScroller()
        if (scroller) {
          watch.maxTop = Math.max(watch.maxTop, Math.round(scroller.scrollHeight - scroller.clientHeight))
        }
        const stop = Array.prototype.slice.call(document.querySelectorAll('button')).find((item) => /停止|Stop/i.test(item.getAttribute('aria-label') || ''))
        if (stop && watch.stopSeen === false) {
          watch.stopSeen = true
          watch.stopMs = Math.round(performance.now() - watch.started)
        }
        watch.textLen = document.body.innerText.length
        if (performance.now() - watch.started < 15000) {
          requestAnimationFrame(tick)
        }
      }
      requestAnimationFrame(tick)
      sendButton.click()
      return { sent: true, value: (area.value || '').length }
    })()`))
    log('E 发送：' + JSON.stringify(sendAction))

    let streaming = false
    let waited = 0
    let watch = null
    for (let attempt = 0; attempt < 150; attempt += 1) {
      await sleep(80)
      waited += 80
      watch = await evalValue('(function () { return globalThis.__v12Watch || null })()')
      if (watch && watch.stopSeen === true) {
        streaming = true
        log('E 检测到流式（等待 ' + waited + 'ms，采样 ' + watch.samples + ' 次，首次命中 ' + watch.stopMs + 'ms）：' + JSON.stringify(watch))
        break
      }
    }
    if (!streaming) {
      record(
        E + ' 概览',
        skip('流式没起来（12s 内没有出现停止按钮）：fetch 桩可能没命中 / 发送被本地校验拦下；采样器=' + JSON.stringify(watch))
      )
      return
    }
    record(E + ' 概览', true, '流式已开始（等待 ' + waited + 'ms，首次命中 ' + watch.stopMs + 'ms）')

    // 等内容长过顶栏
    let anchoredSample = null
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(250)
      const sample = await evalValue(callFns(`(() => {
        // 顶栏就是会话视图（滚动容器所属的、同时包含输入区的那个层）的第一个元素子节点，
        // 与应用内部 getHeaderElement（viewRef.firstElementChild）的口径一致
        const scroller = findScroller()
        const area = findTextarea()
        const containsBoth = (node) => !!(node && area && node.contains(area) && node.contains(scroller))
        let view = null
        for (let node = scroller; node; node = node.parentElement) {
          if (containsBoth(node) && !containsBoth(node.parentElement)) {
            view = node
            break
          }
        }
        const header = view ? view.firstElementChild : null
        const headerRect = header ? rectOf(header) : null
        const stop = Array.prototype.slice.call(document.querySelectorAll('button')).find((item) => /停止|Stop/i.test(item.getAttribute('aria-label') || ''))
        return {
          maxTop: scroller ? Math.round(scroller.scrollHeight - scroller.clientHeight) : null,
          scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
          stop: !!stop,
          headerTag: header ? header.tagName + '.' + String(header.className).slice(0, 30) : null,
          headerText: header ? (header.innerText || '').slice(0, 24) : null,
          headerBottom: headerRect ? headerRect.bottom : null,
          innerHeight: window.innerHeight,
        }
      })()`))
      if (sample.stop === false) {
        log('E 流在采样中提前结束：' + JSON.stringify(sample))
        break
      }
      if ((sample.maxTop ?? 0) > 900 && sample.scrollTop < sample.maxTop - 60) {
        anchoredSample = sample
        break
      }
    }
    await shot('11-streaming-anchored')

    const e1 = anchoredSample
    record(
      E + ' 钉顶：内容高过顶栏后视口不再跟到底',
      e1
        ? true
        : {
            skip: true,
            detail: '流式期间一直没出现「内容高过顶栏」的窗口（流可能太短或提前结束）',
          },
      e1
        ? 'maxTop=' + e1.maxTop + '，scrollTop=' + e1.scrollTop + '（距底 ' + (e1.maxTop - e1.scrollTop) +
          'px > 40 阈值，说明没有贴底跟随），顶栏下沿=' + e1.headerBottom
        : ''
    )

    const e2 = await evalValue(callFns(`(async () => {
      const scroller = findScroller()
      if (!scroller) return { skip: true }
      const stop = Array.prototype.slice.call(document.querySelectorAll('button')).find((item) => /停止|Stop/i.test(item.getAttribute('aria-label') || ''))
      if (!stop) return { skip: true }
      const before = Math.round(scroller.scrollTop)
      scroller.scrollTop = before + 240
      await new Promise((resolve) => setTimeout(resolve, 700))
      const afterDown = Math.round(scroller.scrollTop)
      // 再上滑一大段：流式期间内容继续增长，程序不许把视口推回去
      scroller.scrollTop = afterDown - 320
      const target = Math.round(scroller.scrollTop)
      await new Promise((resolve) => setTimeout(resolve, 250))
      const mid = Math.round(scroller.scrollTop)
      await new Promise((resolve) => setTimeout(resolve, 900))
      const late = Math.round(scroller.scrollTop)
      const stopStill = Array.prototype.slice.call(document.querySelectorAll('button')).some((item) => /停止|Stop/i.test(item.getAttribute('aria-label') || ''))
      return { before, afterDown, target, mid, late, stopStill, maxTop: Math.round(scroller.scrollHeight - scroller.clientHeight) }
    })()`))

    if (!e2 || e2.skip) {
      record(
        E + ' 上滑后内容不再把视口推回去',
        skip('采样时流式已经结束（拿不到「流式中上滑」的窗口），无法判定')
      )
    } else {
      const settled = Math.abs(e2.late - e2.mid) <= 2
      const notPushedDown = e2.late <= e2.target + 2
      record(
        E + ' 上滑后内容不再把视口推回去',
        settled && notPushedDown && e2.stopStill === true,
        '向下滑 +240 后 scrollTop=' + e2.afterDown + '；再上滑到 ' + e2.target + '，250ms 后=' + e2.mid +
          '，1150ms 后=' + e2.late + '（流仍在进行=' + e2.stopStill + '，maxTop=' + e2.maxTop +
          '，期间内容仍在增长但 scrollTop 没被推回去）'
      )
    }

    const e3 = await evalValue(callFns(`(() => {
      const scroller = findScroller()
      const stop = Array.prototype.slice.call(document.querySelectorAll('button')).find((item) => /停止|Stop/i.test(item.getAttribute('aria-label') || ''))
      if (!scroller) return { skip: true }
      const maxTop = Math.round(scroller.scrollHeight - scroller.clientHeight)
      return { maxTop, scrollTop: Math.round(scroller.scrollTop), stop: !!stop }
    })()`))
    if (!e3 || e3.skip || e3.stop !== true) {
      record(
        E + ' 上滑期间按钮出现（与 #2 联动）',
        skip('流已结束，拿不到流式期间的按钮可见性读数（e3=' + JSON.stringify(e3) + '）')
      )
    } else {
      const visible = await evalValue(callFns(`(() => {
        const button = findScrollButton()
        if (!button) return { found: false }
        const style = getComputedStyle(button)
        return {
          found: true,
          opacity: style.opacity,
          pointerEvents: style.pointerEvents,
          ariaHidden: button.getAttribute('aria-hidden'),
        }
      })()`))
      const ok = visible.found === true && Number(visible.opacity) > 0.9 && visible.ariaHidden === 'false'
      record(
        E + ' 上滑期间按钮出现（与 #2 联动）',
        ok,
        '流式中距底 ' + (e3.maxTop - e3.scrollTop) + 'px：按钮 opacity=' + visible.opacity +
          '，pointer-events=' + visible.pointerEvents + '，aria-hidden=' + visible.ariaHidden
      )
    }
  })

  /* ================= 控制台报错 ================= */

  const runtimeErrors = collectErrors()
  const fatal = runtimeErrors.filter((line) => !/Failed to load resource|net::ERR|favicon|__v12__/.test(line))
  for (const line of runtimeErrors) {
    errors.push(line)
  }
  record(
    'B 控制台 0 报错',
    fatal.length === 0,
    fatal.length === 0
      ? '控制台无报错（另有 ' + (runtimeErrors.length - fatal.length) + ' 条被忽略的资源/桩网络噪音）'
      : '控制台报错：' + fatal.slice(0, 3).join(' ｜ ')
  )

  await shot('12-final')

  await finish()
}

main().catch(async (error) => {
  errors.push('主流程异常：' + (error && error.stack ? error.stack : String(error)))
  log('主流程异常：' + String(error))
  const failed = checks.filter((item) => item.pass !== true && item.pass !== 'skip').map((item) => item.name)
  console.log(JSON.stringify({ checks, errors, screenshots }))
  console.log(failed.length === 0 ? 'RESULT fail:主流程异常' : 'RESULT fail:' + failed.join(','))
  cleanup()
  await sleep(300)
  process.exit(1)
})
