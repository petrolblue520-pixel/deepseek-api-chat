/**
 * 「导入过大历史后，发完消息整页卡死（浏览器报『此页面没有响应』）」的复现与定位脚本（一次性，不属于交付物）。
 *
 * 做法：真浏览器打开**单文件网页版**（file://），先用本地 mock 网关正常发一条消息，让应用自己
 * 建出一条**结构正确**的会话，然后把这条会话按应用自己的 IndexedDB 结构克隆成：
 *   - 1 个「巨大导入会话」（默认 3000 条消息，模拟一个很长的导入对话）
 *   - 1500 个普通会话 × 12 条消息（合计约 2.1 万条，模拟「上万条」的大历史）
 * 之后分场景测量主线程占用（CDP Performance 指标 + 心跳最大间隔），定位卡在哪一步。
 *
 * 场景：
 *   S0 空闲基线（2000 会话、不动作）
 *   S1 打开巨大会话（渲染 3000 条消息）
 *   S2 在巨大会话里发一条消息（重点：发完就卡死）
 *   S3 新建会话里发消息（小会话对照）
 *   S4 打开设置 → 费用统计（全库统计，loadAllSessions + 逐条 summarize）
 *   S5 窄窗口（700x640）打开巨大会话并发送（用户实际窗口状态）
 *
 * 跑法：node _shots/freeze-scale-check.mjs [--big=3000] [--sessions=1500] [--per=12] [--keep]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const PORT = 9251
const MOCK_PORT = 9921
const PAGE = pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
const argv = process.argv.slice(2)
const argNum = (name, fallback) => {
  const hit = argv.find((item) => item.startsWith('--' + name + '='))
  return hit ? Number(hit.slice(name.length + 3)) : fallback
}
const BIG = argNum('big', 3000)
const SESSIONS = argNum('sessions', 1500)
const PER = argNum('per', 12)
const KEEP = argv.includes('--keep')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })

// ---------------- 本地 mock 服务商（OpenAI 兼容，带 reasoning_content 流） ----------------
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
      parts.push(
        'data: ' +
          JSON.stringify({
            id: 'c1',
            choices: [{ index: 0, delta: { reasoning_content: `思考片段${i}。` } }],
          })
      )
      parts.push('')
    }
    for (let i = 0; i < 20; i += 1) {
      parts.push(
        'data: ' +
          JSON.stringify({
            id: 'c1',
            choices: [{ index: 0, delta: { content: `这是第 ${i} 段回答内容。` } }],
          })
      )
      parts.push('')
    }
    parts.push(
      'data: ' +
        JSON.stringify({
          id: 'c1',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })
    )
    parts.push('')
    parts.push(
      'data: ' +
        JSON.stringify({
          id: 'c1',
          choices: [],
          usage: { prompt_tokens: 1200, completion_tokens: 300 },
        })
    )
    parts.push('')
    parts.push('data: [DONE]')
    parts.push('')
    res.end(parts.join('\n'))
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

// ---------------- 浏览器 ----------------
const profileDir = path.join(OUT, 'freeze-profile')
if (!KEEP) rmSync(profileDir, { recursive: true, force: true })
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
let evaluateTimeouts = 0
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

const evaluate = async (expression, timeoutMs = 20000) => {
  const message = await send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    timeoutMs
  )
  if (message.__timeout) {
    evaluateTimeouts += 1
    return { __frozen: true }
  }
  if (message.result?.exceptionDetails) {
    return { __error: message.result.exceptionDetails.text }
  }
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
// 心跳 + 帧率 + 长任务探针：主线程被占住时心跳间隔会拉长
window.__hb = { last: performance.now(), max: 0, count: 0, long: 0, raf: 0, maxRaf: 0 };
setInterval(function () {
  var now = performance.now();
  var gap = now - window.__hb.last;
  window.__hb.last = now;
  window.__hb.count += 1;
  window.__hb.max = Math.max(window.__hb.max, gap);
}, 20);
(function tick(prev) {
  return function () {
    var now = performance.now();
    if (prev) window.__hb.maxRaf = Math.max(window.__hb.maxRaf, now - prev);
    window.__hb.raf += 1;
    requestAnimationFrame(tick(now));
  };
})()();
try {
  new PerformanceObserver(function (list) {
    for (const entry of list.getEntries()) if (entry.duration > 500) window.__hb.long += 1;
  }).observe({ entryTypes: ['longtask'] });
} catch (error) {}
// IndexedDB 写入探针：put 里包含结构化克隆的同步开销，正是「写一整条大会话」的代价
window.__idb = { count: 0, totalMs: 0, maxMs: 0, maxKey: '' };
try {
  const rawPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    const started = performance.now();
    const result = key === undefined ? rawPut.call(this, value) : rawPut.call(this, value, key);
    const cost = performance.now() - started;
    window.__idb.count += 1;
    window.__idb.totalMs += cost;
    if (cost > window.__idb.maxMs) {
      window.__idb.maxMs = cost;
      window.__idb.maxKey = this.name + ':' + (value && value.id ? String(value.id).slice(0, 24) : '?');
    }
    return result;
  };
} catch (error) {}
window.__hbReset = function () { window.__hb.max = 0; window.__hb.count = 0; window.__hb.long = 0; window.__hb.raf = 0; window.__hb.maxRaf = 0; window.__hb.last = performance.now(); window.__idb = { count: 0, totalMs: 0, maxMs: 0, maxKey: '' }; return true };
`,
})

const setViewport = (width, height, mobile) =>
  send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })

const metrics = async () => {
  const message = await send('Performance.getMetrics')
  const out = {}
  for (const item of message.result?.metrics ?? []) out[item.name] = item.value
  return out
}
const delta = (before, after) => ({
  task: +(after.TaskDuration - before.TaskDuration).toFixed(2),
  script: +(after.ScriptDuration - before.ScriptDuration).toFixed(2),
  layout: +(after.LayoutDuration - before.LayoutDuration).toFixed(2),
  style: +(after.RecalcStyleDuration - before.RecalcStyleDuration).toFixed(2),
  heapMB: Math.round((after.JSHeapUsedSize ?? 0) / 1048576),
})

const load = async (waitMs = 6000) => {
  await send('Page.navigate', { url: PAGE })
  await sleep(waitMs)
}

/** 按标题点会话行（侧栏 / 移动抽屉都能用），返回是否点到 */
const clickSessionByTitle = (title) =>
  evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('[class*="item-"]')).filter((row) =>
      row.querySelector('[class*="title-"]')
    );
    const hit = rows.find((row) => row.textContent && row.textContent.includes(${JSON.stringify(title)}));
    if (!hit) {
      return { clicked: false, candidates: rows.length, first: rows[0] ? rows[0].textContent.slice(0, 30) : null };
    }
    hit.click();
    return { clicked: true, text: hit.textContent.slice(0, 20) };
  })()`)

/** 顶栏「打开侧边栏」按钮（移动布局） */
const openMobileDrawer = () =>
  evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button[aria-label]')).find((item) =>
      (item.getAttribute('aria-label') || '').includes('侧边栏')
    );
    if (!button) {
      const fallback = document.querySelector('[class*="header-"] button');
      if (fallback) { fallback.click(); return 'fallback-clicked'; }
      return 'not-found';
    }
    button.click();
    return 'clicked';
  })()`)

/** 按可见文字点按钮 */
const clickButtonByText = (text) =>
  evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find(
      (item) => item.textContent && item.textContent.trim() === ${JSON.stringify(text)}
    );
    if (!button) {
      const labels = Array.from(document.querySelectorAll('button')).map((item) => (item.textContent || '').trim()).filter(Boolean).slice(0, 12);
      return { clicked: false, labels };
    }
    button.click();
    return { clicked: true };
  })()`)

const composerBox = () =>
  evaluate(`(() => {
    const area = document.querySelector('textarea');
    if (!area) return null;
    const rect = area.getBoundingClientRect();
    return { x: Math.round(rect.left + 30), y: Math.round((rect.top + rect.bottom) / 2), top: Math.round(rect.top) };
  })()`)

const click = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(200)
}

const pressEnter = () =>
  send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: '\r',
    unmodifiedText: '\r',
  }).then(() =>
    send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    })
  )

const state = () =>
  evaluate(
    `({
      messages: document.querySelectorAll('[data-message-id]').length,
      nodes: document.getElementsByTagName('*').length,
      hasComposer: !!document.querySelector('textarea'),
      bodyHead: (document.body.innerText || '').slice(0, 80),
      hb: window.__hb ? { max: Math.round(window.__hb.max), long: window.__hb.long, raf: window.__hb.raf, maxRaf: Math.round(window.__hb.maxRaf) } : null,
      idb: window.__idb ? { count: window.__idb.count, totalMs: Math.round(window.__idb.totalMs), maxMs: Math.round(window.__idb.maxMs), maxKey: window.__idb.maxKey } : null,
    })`,
    25000
  )

/** 等输入框出现（大历史渲染要好几秒，不能点完就查） */
const waitForComposer = async (timeoutMs = 30000) => {
  const started = Date.now()
  for (;;) {
    const box = await composerBox()
    if (box && !box.__frozen) {
      return { box, waitedMs: Date.now() - started }
    }
    if (Date.now() - started > timeoutMs) {
      return { box: null, waitedMs: Date.now() - started, gaveUp: true }
    }
    await sleep(400)
  }
}

/** 一个场景：先重置心跳，跑动作，再量窗口内的主线程占用 */
const measure = async (label, action, waitMs) => {
  await evaluate('window.__hbReset && window.__hbReset()')
  const before = await metrics()
  const started = Date.now()
  const actionResult = await action()
  await sleep(waitMs)
  const after = await metrics()
  const finalState = await state()
  return {
    label,
    wallSeconds: +((Date.now() - started) / 1000).toFixed(1),
    cpu: delta(before, after),
    heartbeat: finalState?.hb ?? null,
    idbWrites: finalState?.idb ?? null,
    dom: { messages: finalState?.messages, nodes: finalState?.nodes },
    frozen: actionResult?.__frozen === true || finalState?.__frozen === true,
    action: actionResult,
  }
}

const result = { ok: true, config: { bigMessages: BIG, sessions: SESSIONS, perSession: PER }, phases: [] }

// ---------------- 准备：先用应用自己发一条，得到结构正确的会话 ----------------
await setViewport(1280, 800, false)
await load(6500)
const seedBox = await composerBox()
await click(seedBox.x, seedBox.y)
await send('Input.insertText', { text: '种子消息' })
await pressEnter()
await sleep(5000)
const seeded = await evaluate(
  `(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('chat-demo');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const sessions = await new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', 'readonly');
      const request = tx.objectStore('sessions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return { count: sessions.length, sample: sessions[0] ? JSON.stringify(sessions[0]).slice(0, 400) : null };
  })()`,
  30000
)

/** 把一条真实会话克隆成大历史（字段结构完全照抄应用自己的记录） */
const buildBigHistory = async () => {
  return evaluate(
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
      if (!real) return { error: '没有可克隆的会话' };
      const realSummary = (await getAll(db, 'sessionSummaries'))[0];
      const text = '这是一条导入的历史消息，内容用来撑体积并让 markdown 渲染有活干。**加粗**、\`行内代码\`、以及列表：\\n- 一\\n- 二\\n';
      // 用应用自己写出来的消息当模板深拷贝，字段结构与版本才完全一致（手写字段会让渲染崩）
      const userTemplate = real.messages.find((message) => message.role === 'user');
      const assistantTemplate = real.messages.find((message) => message.role === 'assistant');
      if (!userTemplate || !assistantTemplate) return { error: '种子会话里没有消息模板' };
      const clone = (value) => JSON.parse(JSON.stringify(value));
      const makeMessages = (count, prefix) => {
        const out = [];
        for (let i = 0; i < count; i++) {
          const isUser = i % 2 === 0;
          const base = clone(isUser ? userTemplate : assistantTemplate);
          base.id = prefix + '-m' + i;
          base.content = (isUser ? '提问 ' : '回答 ') + i + '：' + text;
          base.createdAt = 1763000000000 + i;
          base.parentId = i === 0 ? null : prefix + '-m' + (i - 1);
          base.selectedChildId = i === count - 1 ? undefined : prefix + '-m' + (i + 1);
          if (!isUser) {
            base.status = 'done';
            delete base.usage;
            delete base.cost;
          }
          out.push(base);
        }
        return out;
      };
      const now = Date.now();
      const big = Object.assign({}, real, {
        id: 'big-1',
        title: ${JSON.stringify('巨大导入会话')},
        createdAt: now - 100000,
        updatedAt: now,
        rootMessageId: 'big-m0',
        messages: makeMessages(${BIG}, 'big'),
      });
      const bigSummary = Object.assign({}, realSummary, {
        id: 'big-1',
        title: ${JSON.stringify('巨大导入会话')},
        createdAt: now - 100000,
        updatedAt: now,
        messageCount: ${BIG},
        fileIds: [],
      });
      const write = (records, summaries) => new Promise((resolve, reject) => {
        const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite');
        const sessionStore = tx.objectStore('sessions');
        const summaryStore = tx.objectStore('sessionSummaries');
        for (const record of records) sessionStore.put(record);
        for (const record of summaries) summaryStore.put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      const started = performance.now();
      await write([big], [bigSummary]);
      let made = 0;
      let batch = [];
      let batchSummaries = [];
      for (let s = 0; s < ${SESSIONS}; s++) {
        const id = 'hist-' + s;
        const messages = makeMessages(${PER}, id);
        batch.push(Object.assign({}, real, {
          id: id,
          title: '导入历史 ' + s,
          createdAt: now - 200000 - s,
          updatedAt: now - 1 - s,
          rootMessageId: id + '-m0',
          messages: messages,
        }));
        batchSummaries.push(Object.assign({}, realSummary, {
          id: id,
          title: '导入历史 ' + s,
          createdAt: now - 200000 - s,
          updatedAt: now - 1 - s,
          messageCount: ${PER},
          fileIds: [],
        }));
        if (batch.length >= 100) {
          await write(batch, batchSummaries);
          made += batch.length;
          batch = [];
          batchSummaries = [];
        }
      }
      if (batch.length) {
        await write(batch, batchSummaries);
        made += batch.length;
      }
      const sessions = await getAll(db, 'sessions');
      const bytes = sessions.reduce((sum, session) => sum + JSON.stringify(session).length, 0);
      return {
        wroteSeconds: +((performance.now() - started) / 1000).toFixed(1),
        sessions: sessions.length,
        messages: sessions.reduce((sum, session) => sum + session.messages.length, 0),
        approxMB: +(bytes / 1048576).toFixed(1),
        bigMessages: big.messages.length,
        made: made + 1,
        sample: real.messages[0] ? Object.keys(real.messages[0]) : null,
      };
    })()`,
    120000
  )
}

result.seed = seeded
result.build = await buildBigHistory()

// ---------------- S0 空闲基线 ----------------
await load(8000)
result.phases.push(await measure('S0 空闲基线（2000 会话，不动）', async () => true, 5000))

// ---------------- S1 打开巨大会话（渲染 3000 条消息） ----------------
const s1 = await measure(
  'S1 打开巨大会话（渲染 ' + BIG + ' 条消息）',
  async () => {
    const clicked = await clickSessionByTitle('巨大导入会话')
    await sleep(300)
    return clicked
  },
  8000
)
result.phases.push(s1)

// ---------------- S2 在巨大会话里发消息（重点） ----------------
result.phases.push(
  await measure(
    'S2 巨大会话里发消息（发完是否卡死）',
    async () => {
      const waited = await waitForComposer(40000)
      if (!waited.box) return { error: '没有输入框', waited }
      await click(waited.box.x, waited.box.y)
      await send('Input.insertText', { text: '大历史里的一条新提问' })
      await pressEnter()
      return { waitedMs: waited.waitedMs, sent: true }
    },
    15000
  )
)

// ---------------- S3 新建会话里发消息（对照：小会话） ----------------
result.phases.push(
  await measure(
    'S3 新建会话里发消息（小会话对照）',
    async () => {
      const clicked = await clickButtonByText('开启新对话')
      await sleep(1200)
      const waited = await waitForComposer(20000)
      if (!waited.box) return { clicked, error: '没有输入框', waited }
      await click(waited.box.x, waited.box.y)
      await send('Input.insertText', { text: '小会话的一条提问' })
      await pressEnter()
      return { clicked, waitedMs: waited.waitedMs, sent: true }
    },
    12000
  )
)

// ---------------- S4 打开设置 → 费用统计（全库统计） ----------------
result.phases.push(
  await measure(
    'S4 打开设置弹窗（含费用统计的全库扫描）',
    async () => {
      const opened = await clickButtonByText('设置')
      await sleep(800)
      const tab = await evaluate(`(() => {
        const node = Array.from(document.querySelectorAll('button, div')).find((item) => item.textContent && item.textContent.trim() === '费用统计');
        if (node) { node.click(); return 'tab-clicked'; }
        return 'tab-not-found';
      })()`)
      return { opened, tab }
    },
    12000
  )
)

// ---------------- S5 窄窗口（700x640）打开巨大会话并发送 ----------------
await setViewport(700, 640, false)
await load(7000)
result.phases.push(
  await measure(
    'S5 窄窗口：打开巨大会话',
    async () => {
      const openDrawer = await openMobileDrawer()
      await sleep(1200)
      const clicked = await clickSessionByTitle('巨大导入会话')
      return { openDrawer, clicked }
    },
    8000
  )
)
result.phases.push(
  await measure(
    'S5b 窄窗口：在大历史里发消息',
    async () => {
      const waited = await waitForComposer(40000)
      if (!waited.box) return { error: '没有输入框', waited }
      await click(waited.box.x, waited.box.y)
      await send('Input.insertText', { text: '窄窗口大历史提问' })
      await pressEnter()
      return { waitedMs: waited.waitedMs, sent: true }
    },
    15000
  )
)

result.evaluateTimeouts = evaluateTimeouts
result.requests = requests
result.errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' ||
      (event.method === 'Log.entryAdded' && event.params.entry.level === 'error')
  )
  .map((event) =>
    event.method === 'Runtime.exceptionThrown'
      ? 'exception: ' + (event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text || '').slice(0, 300)
      : event.params.entry.text.slice(0, 300)
  )
  .slice(0, 10)
result.ok = result.phases.every((phase) => !phase.frozen)

console.log(JSON.stringify(result, null, 2))
writeFileSync(path.join(OUT, 'freeze-scale-report.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')
ws.close()
browser.kill()
mock.close()
