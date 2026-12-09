/**
 * 「只渲染末尾一屏」的浏览器验收（一次性探针，不属于交付物）。
 *
 * 打开**单文件网页版**（file://），用本地 mock 服务商先发一条种子消息，拿到应用自己写的、
 * 结构正确的会话记录，克隆成一条 4000 条的导入会话，然后验收：
 *   1. 打开巨大会话：只渲染 150 条、有「显示更早的消息」+ 剩余条数、
 *      主线程冻结从秒级降到几百毫秒、DOM 节点数从 7.7 万降到万级；
 *   2. 点「显示更早的消息」：条数 +150、剩余 -150、视口里那条消息不动、没被拽到底部；
 *   3. 在巨大会话里发消息：能发出去、能流式回来、停在底部、冻结仍然很短；
 *   4. 会话搜索跳转到窗口外的一条老消息：自动扩窗并高亮，不弹「消息不存在」；
 *   5. 普通短会话不受影响：全部渲染、没有入口按钮。
 *
 * 跑法：node _shots/freeze-window-check.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9261
const MOCK_PORT = 9931
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const BIG = 4000
const WINDOW_SIZE = 150
const MARKER = '唯一标记ZQ7'
/** 标记放在第 3000 条（偶数下标 = 用户消息，正文才是搜索读的那份文本），且远在窗口之外 */
const MARKER_INDEX = 3000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

const checks = []
const check = (ok, label, detail) => {
  checks.push({ ok: !!ok, label, detail })
  console.log(`${ok ? '  ok  ' : '  FAIL'}  ${label}${detail === undefined ? '' : `（实测 ${JSON.stringify(detail)}）`}`)
}

let requests = 0
const mock = http.createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    requests += 1
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const parts = []
    for (let i = 0; i < 6; i += 1) {
      parts.push('data: ' + JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { reasoning_content: `思考${i}。` } }] }), '')
    }
    for (let i = 0; i < 25; i += 1) {
      parts.push('data: ' + JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: `第 ${i} 段回答。` } }] }), '')
    }
    parts.push('data: ' + JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }), '')
    parts.push('data: ' + JSON.stringify({ id: 'c1', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 300 } }), '')
    parts.push('data: [DONE]', '')
    res.end(parts.join('\n'))
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const profileDir = path.join(OUT, 'freeze-window-profile')
rmSync(profileDir, { recursive: true, force: true })
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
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
    // 等端口
  }
  if (!target) await sleep(500)
}
if (!target) {
  console.log('调试端口未就绪')
  browser.kill()
  mock.close()
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
const send = (method, params = {}, timeoutMs = 20000) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve({ __timeout: true, method })
    }, timeoutMs)
    pending.set(id, (message) => {
      clearTimeout(timer)
      resolve(message)
    })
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

const evaluate = async (expression, timeoutMs = 25000) => {
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs)
  if (message.__timeout) return { __frozen: true }
  if (message.result?.exceptionDetails) return { __error: message.result.exceptionDetails.text }
  return message.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Performance.enable')
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'p1', name: '本地 mock', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/v1', apiKey: 'sk-mock',
      models: ['m1'], model: 'm1', search: false, vision: false, thinking: true, params: {} }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:providers-schema', '3')
  localStorage.setItem('chat-demo:locale', 'zh-CN')
} catch (error) {}
window.__hb = { last: performance.now(), max: 0, count: 0, long: 0 };
setInterval(function () {
  var now = performance.now();
  var gap = now - window.__hb.last;
  window.__hb.last = now;
  window.__hb.count += 1;
  window.__hb.max = Math.max(window.__hb.max, gap);
}, 20);
try {
  new PerformanceObserver(function (list) {
    for (const entry of list.getEntries()) if (entry.duration > 500) window.__hb.long += 1;
  }).observe({ entryTypes: ['longtask'] });
} catch (error) {}
window.__hbReset = function () { window.__hb.max = 0; window.__hb.long = 0; window.__hb.last = performance.now(); return true };
`,
})

await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

const metrics = async () => {
  const message = await send('Performance.getMetrics')
  const out = {}
  for (const item of message.result?.metrics ?? []) out[item.name] = item.value
  return out
}
const delta = (before, after) => ({
  task: +(after.TaskDuration - before.TaskDuration).toFixed(2),
  script: +(after.ScriptDuration - before.ScriptDuration).toFixed(2),
})
const load = async (waitMs = 6500) => {
  await send('Page.navigate', { url: PAGE })
  await sleep(waitMs)
}

/** 当前列表状态：渲染了多少条、剩余多少、入口按钮在不在、DOM 节点数、是否贴底 */
const listState = () =>
  evaluate(`(() => {
    const button = document.querySelector('[data-load-earlier="true"]');
    const hint = button && button.parentElement ? button.parentElement.textContent : '';
    const textarea = document.querySelector('textarea');
    return {
      rendered: document.querySelectorAll('[data-message-id]').length,
      nodes: document.getElementsByTagName('*').length,
      buttonText: button ? button.textContent : null,
      hint: hint || null,
      hasTextarea: !!textarea,
      ids: Array.from(document.querySelectorAll('[data-message-id]')).map((node) => node.getAttribute('data-message-id')).filter((id) => id && !id.startsWith('__')).slice(0, 3),
      lastIds: Array.from(document.querySelectorAll('[data-message-id]')).map((node) => node.getAttribute('data-message-id')).slice(-2),
    };
  })()`)

const clickSessionByTitle = (title) =>
  evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('[class*="item-"]')).filter((row) => row.querySelector('[class*="title-"]'));
    const hit = rows.find((row) => row.textContent && row.textContent.includes(${JSON.stringify(title)}));
    if (!hit) return { clicked: false, candidates: rows.length };
    hit.click();
    return { clicked: true };
  })()`)

const composerBox = () =>
  evaluate(`(() => {
    const area = document.querySelector('textarea');
    if (!area) return null;
    const rect = area.getBoundingClientRect();
    return { x: Math.round(rect.left + 30), y: Math.round((rect.top + rect.bottom) / 2) };
  })()`)

const click = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(150)
}

const pressEnter = async () => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
}

/** 视口顶部第一条消息：翻页前后应当是同一条，否则就是视口被顶掉了 */
const anchorId = () =>
  evaluate(`(() => {
    const scroll = document.querySelector('[class*="container-"]') || document.querySelector('[class*="scroll-"]');
    if (!scroll) return null;
    const rect = scroll.getBoundingClientRect();
    const nodes = Array.from(document.querySelectorAll('[data-message-id]'));
    const first = nodes.find((node) => node.getBoundingClientRect().bottom > rect.top + 2);
    return {
      id: first ? first.getAttribute('data-message-id') : null,
      scrollTop: Math.round(scroll.scrollTop),
      scrollHeight: Math.round(scroll.scrollHeight),
      clientHeight: Math.round(scroll.clientHeight),
      atBottom: scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4,
    };
  })()`)

/** 会话搜索面板状态：结果条数 + 状态文案（扫完了没有、有没有命中） */
const searchState = () =>
  evaluate(`(() => {
    const input = document.querySelector('input[aria-label="搜索全部对话"]');
    const status = document.querySelector('[role="status"]');
    return {
      hasInput: !!input,
      query: input ? input.value : null,
      results: document.querySelectorAll('button[data-active]').length,
      status: status ? status.textContent : null,
    };
  })()`)

// ---------------- 准备：种子会话 + 克隆成 4000 条 ----------------
await load()
let box = await composerBox()
await click(box.x, box.y)
await send('Input.insertText', { text: '种子消息' })
await pressEnter()
await sleep(5000)

const build = await evaluate(
  `(async () => {
    const open = () => new Promise((resolve, reject) => {
      const request = indexedDB.open('chat-demo');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const getAll = (db, store) => new Promise((resolve, reject) => {
      const request = db.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await open();
    const real = (await getAll(db, 'sessions'))[0];
    const realSummary = (await getAll(db, 'sessionSummaries'))[0];
    if (!real) return { error: '没有种子会话' };
    const userTemplate = real.messages.find((message) => message.role === 'user');
    const assistantTemplate = real.messages.find((message) => message.role === 'assistant');
    if (!userTemplate || !assistantTemplate) return { error: '没有消息模板' };
    const text = '导入的历史消息，**加粗**、\`行内代码\`，用来撑体积并让 markdown 有活干。\\n- 一\\n- 二\\n';
    const messages = [];
    for (let i = 0; i < ${BIG}; i++) {
      const isUser = i % 2 === 0;
      const base = JSON.parse(JSON.stringify(isUser ? userTemplate : assistantTemplate));
      base.id = 'big-m' + i;
      base.content = (isUser ? '提问 ' : '回答 ') + i + '：' + (i === ${MARKER_INDEX} ? ${JSON.stringify(MARKER)} + ' ' : '') + text;
      base.createdAt = 1763000000000 + i;
      base.parentId = i === 0 ? null : 'big-m' + (i - 1);
      base.selectedChildId = i === ${BIG} - 1 ? undefined : 'big-m' + (i + 1);
      if (!isUser) { base.status = 'done'; delete base.usage; delete base.cost; }
      messages.push(base);
    }
    const now = Date.now();
    const big = Object.assign({}, real, {
      id: 'big-1', title: '巨大会话', createdAt: now - 100000, updatedAt: now,
      rootMessageId: 'big-m0', messages: messages,
    });
    const bigSummary = Object.assign({}, realSummary, {
      id: 'big-1', title: '巨大会话', createdAt: now - 100000, updatedAt: now,
      messageCount: ${BIG}, fileIds: [],
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite');
      tx.objectStore('sessions').put(big);
      tx.objectStore('sessionSummaries').put(bigSummary);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
    return { ok: true, messages: messages.length };
  })()`,
  120000
)
check(build?.ok === true, '克隆出 4000 条的导入会话', build)

// ---------------- 1. 打开巨大会话 ----------------
await load(7000)
await evaluate('window.__hbReset()')
const beforeOpen = await metrics()
const opened = await clickSessionByTitle('巨大会话')
await sleep(4000)
const afterOpen = await metrics()
const openState = await listState()
const openCpu = delta(beforeOpen, afterOpen)
const openHb = await evaluate('({ max: Math.round(window.__hb.max), long: window.__hb.long })')

console.log('\n[1] 打开 4000 条的会话')
console.log('   ', JSON.stringify({ opened, cpu: openCpu, heartbeat: openHb, state: openState }))
check(opened?.clicked === true, '点到巨大会话', opened)
check(openState?.rendered === WINDOW_SIZE, `只渲染末尾 ${WINDOW_SIZE} 条`, openState?.rendered)
check(openHb?.max < 1200, '打开时的主线程冻结 < 1.2s（改前同规模 2.7s / 12000 条 11s）', openHb?.max)
check(openHb?.long === 0, '没有超过 500ms 的长任务', openHb?.long)
check((openState?.nodes ?? 0) < 25000, 'DOM 节点数 < 2.5 万（改前 3000 条就 7.7 万）', openState?.nodes)
check(typeof openState?.buttonText === 'string' && openState.buttonText.includes('显示更早'), '顶部有「显示更早的消息」入口', openState?.buttonText)
check(
  typeof openState?.hint === 'string' && openState.hint.includes(String(BIG - WINDOW_SIZE)),
  `入口上写明还剩 ${BIG - WINDOW_SIZE} 条`,
  openState?.hint
)
check(openState?.lastIds?.at(-1) === `big-m${BIG - 1}`, '最后一条仍然是会话最后一条（贴底能看到最新）', openState?.lastIds)
check(openState?.ids?.[0] === `big-m${BIG - WINDOW_SIZE}`, '渲染的是末尾连续一段', openState?.ids)

// ---------------- 2. 点「显示更早的消息」 ----------------
console.log('\n[2] 往前翻一屏')
// 先真的滚到顶：程序写 scrollTop + 一次真实滚轮事件，让控制器按用户接管处理
await evaluate(`(() => {
  const scroll = document.querySelector('[class*="container-"]') || document.querySelector('[class*="scroll-"]');
  if (scroll) scroll.scrollTop = 0;
  return scroll ? scroll.scrollTop : null;
})()`)
await sleep(300)
await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -8 })
await sleep(500)
const anchorBefore = await anchorId()
await evaluate('window.__hbReset()')
const beforeMore = await metrics()
const clickedMore = await evaluate(`(() => {
  const button = document.querySelector('[data-load-earlier="true"]');
  if (!button) return { clicked: false };
  button.click();
  return { clicked: true };
})()`)
await sleep(1500)
const afterMore = await metrics()
const moreState = await listState()
const anchorAfter = await anchorId()
const moreCpu = delta(beforeMore, afterMore)
const moreHb = await evaluate('({ max: Math.round(window.__hb.max), long: window.__hb.long })')
console.log(
  '   ',
  JSON.stringify({ clickedMore, cpu: moreCpu, heartbeat: moreHb, before: anchorBefore, after: anchorAfter, state: moreState })
)
check(clickedMore?.clicked === true, '点到「显示更早的消息」', clickedMore)
check(moreState?.rendered === WINDOW_SIZE * 2, `渲染条数 +${WINDOW_SIZE}`, moreState?.rendered)
check(moreState?.ids?.[0] === `big-m${BIG - WINDOW_SIZE * 2}`, '新渲染的一段接在原来那段前面', moreState?.ids)
check(
  typeof moreState?.hint === 'string' && moreState.hint.includes(String(BIG - WINDOW_SIZE * 2)),
  '剩余条数同步减少',
  moreState?.hint
)
const indexOfMessage = (id) => Number(String(id ?? '').replace('big-m', ''))
const gapBefore = (anchorBefore?.scrollTop ?? 0) - (anchorBefore?.scrollHeight ?? 0)
const gapAfter = (anchorAfter?.scrollTop ?? 0) - (anchorAfter?.scrollHeight ?? 0)
check(
  Math.abs(gapAfter - gapBefore) <= 8,
  '翻页后视口停在同一处内容（距底部距离不变，误差 ≤ 8px）',
  { gapBefore, gapAfter, addedHeight: (anchorAfter?.scrollHeight ?? 0) - (anchorBefore?.scrollHeight ?? 0) }
)
check(
  Math.abs(indexOfMessage(anchorAfter?.id) - indexOfMessage(anchorBefore?.id)) <= 2,
  '视口顶部那条消息仍在原位附近（没有跳页）',
  { before: anchorBefore?.id, after: anchorAfter?.id, delta: indexOfMessage(anchorAfter?.id) - indexOfMessage(anchorBefore?.id) }
)
check(anchorAfter?.atBottom === false, '翻页没有被拽回底部', anchorAfter)
check(moreHb?.max < 1200, '翻页时的主线程冻结 < 1.2s', moreHb?.max)

// ---------------- 3. 在巨大会话里发消息 ----------------
console.log('\n[3] 在巨大会话里发消息')
const requestBefore = requests
await evaluate('window.__hbReset()')
const beforeSend = await metrics()
box = await composerBox()
await click(box.x, box.y)
await send('Input.insertText', { text: '巨大会话里的一条新提问' })
await pressEnter()
await sleep(9000)
const afterSend = await metrics()
const sendHb = await evaluate('({ max: Math.round(window.__hb.max), long: window.__hb.long })')
const sendState = await anchorId()
const sendList = await listState()
const sendCpu = delta(beforeSend, afterSend)
const bodyText = await evaluate(`document.body.innerText.includes('停止')`)
const renderedText = await evaluate(
  `(() => {
    const nodes = Array.from(document.querySelectorAll('[data-message-id]'));
    const last = nodes[nodes.length - 1];
    return last ? last.textContent.slice(0, 60) : null;
  })()`
)
console.log(
  '   ',
  JSON.stringify({ requests: `${requestBefore}→${requests}`, cpu: sendCpu, heartbeat: sendHb, scroll: sendState, list: sendList, streaming: bodyText, lastText: renderedText })
)
check(requests === requestBefore + 1, '请求发出去了（mock 只收到一次）', { before: requestBefore, after: requests })
check(sendState?.atBottom === true, '发完停在底部（还能看到最新那条）', sendState)
check(sendHb?.max < 1500, '发送时的主线程冻结 < 1.5s（改前 3000 条 0.9s、12000 条 3.9s）', sendHb?.max)
check(
  sendList?.rendered === WINDOW_SIZE * 2 &&
    !String(sendList?.lastIds?.at(-1) ?? '').startsWith('big-m'),
  '新提问与回答渲染在最底部（窗口总数不变，挤掉最早两条）',
  { rendered: sendList?.rendered, lastIds: sendList?.lastIds }
)
check(typeof renderedText === 'string' && renderedText.includes('段回答'), '流式回答已经渲染出来', renderedText)
check(bodyText === false, '流已经结束（没有残留的停止按钮）', bodyText)

// ---------------- 4. 普通短会话不受影响 ----------------
console.log('\n[4] 普通短会话不窗口化')
const shortOpened = await clickSessionByTitle('种子消息')
await sleep(2500)
const shortState = await listState()
console.log('   ', JSON.stringify({ shortOpened, shortState }))
check(shortState?.buttonText === null, '短会话没有「显示更早的消息」入口', shortState?.buttonText)
check((shortState?.rendered ?? 0) < WINDOW_SIZE && (shortState?.rendered ?? 0) > 0, '短会话消息全渲染', shortState?.rendered)

// ---------------- 5. 从别的会话搜索过来，跳到窗口外的老消息 ----------------
console.log('\n[5] 会话搜索跳到窗口外的老消息（跨会话，和用户实际用法一致）')
const searchOpened = await evaluate(`(() => {
  const button = Array.from(document.querySelectorAll('button')).find((item) => (item.getAttribute('aria-expanded') !== null) && item.className && String(item.className).includes('search'));
  if (button) { button.click(); return 'clicked'; }
  const fallback = Array.from(document.querySelectorAll('button')).find((item) => item.textContent && item.textContent.trim().includes('搜索'));
  if (fallback) { fallback.click(); return 'fallback'; }
  return 'not-found';
})()`)
await sleep(700)
const typed = await evaluate(`(() => {
  const input = document.querySelector('input[aria-label="搜索全部对话"]');
  if (!input) return { found: false };
  input.focus();
  return { found: true };
})()`)
if (typed?.found) {
  await send('Input.insertText', { text: MARKER })
  // 搜索是边扫边出结果的，等它命中（或扫完）再按回车
  let search = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await sleep(1000)
    search = await searchState()
    if ((search?.results ?? 0) > 0) break
  }
  await pressEnter()
  await sleep(4000)
  const jumped = await evaluate(`(() => {
    const node = document.querySelector('[data-message-id="big-m${MARKER_INDEX}"]');
    return {
      present: !!node,
      highlighted: node ? node.className.includes('messageJumpHighlight') : false,
      toast: document.body.innerText.includes('没有找到这条消息'),
      rendered: document.querySelectorAll('[data-message-id]').length,
      title: document.body.innerText.slice(0, 20),
    };
  })()`)
  console.log('   ', JSON.stringify({ searchOpened, search, jumped }))
  check((search?.results ?? 0) > 0, '搜索命中了那条老消息', search)
  check(jumped?.present === true, '跳转后目标消息已渲染（窗口自动扩到目标）', jumped)
  check(jumped?.toast === false, '没有误报「没有找到这条消息」', jumped?.toast)
  check((jumped?.rendered ?? 0) > WINDOW_SIZE * 2, '窗口确实为跳转扩大了', jumped?.rendered)
} else {
  check(false, '找得到会话搜索输入框', typed)
}

const failed = checks.filter((item) => !item.ok)
console.log(`\n窗口化验收：PASS ${checks.length - failed.length} / FAIL ${failed.length}`)
for (const item of failed) console.log(`  FAIL  ${item.label}（实测 ${JSON.stringify(item.detail)}）`)
const errors = events
  .filter((event) => event.method === 'Runtime.exceptionThrown' || (event.method === 'Log.entryAdded' && event.params.entry.level === 'error'))
  .map((event) =>
    event.method === 'Runtime.exceptionThrown'
      ? 'exception: ' + (event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text || '').slice(0, 200)
      : event.params.entry.text.slice(0, 200)
  )
  .slice(0, 6)
if (errors.length) console.log('页面报错：', errors)
writeFileSync(
  path.join(OUT, 'freeze-window-report.json'),
  JSON.stringify({ checks, errors, requests }, null, 2) + '\n',
  'utf8'
)
ws.close()
browser.kill()
mock.close()
process.exitCode = failed.length === 0 ? 0 : 1
