/**
 * 一次性端到端校验：图片先由「官方」转写，再交给「学校」回答。
 * 用本地 mock 同时扮演 Anthropic 兼容的官方与 OpenAI 兼容的学校，不需要真实 Key。
 * 不属于交付物。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版\\_shots'
const PORT = 9227
const MOCK_PORT = 9911
const URL = 'http://localhost:8099/'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

mkdirSync(OUT, { recursive: true })
const imagePath = path.join(OUT, 'e2e-image.png')
// 1×1 纯色 PNG，够触发图片分支
writeFileSync(
  imagePath,
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
)

// ---------- mock 服务 ----------
const log = []
let fileSeq = 0
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-api-key, anthropic-beta, Accept'
  )
  res.setHeader('Access-Control-Max-Age', '600')
}
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    log.push({ method: req.method, url: req.url, body })
    if (req.url === '/anthropic/v1/files') {
      fileSeq += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: `file-${fileSeq}`, type: 'file', bytes: 1 }))
      return
    }
    if (req.url === '/anthropic/v1/messages') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const usage = {
        input_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 12,
      }
      const events = [
        ['message_start', { type: 'message_start', message: { id: 'msg-1', model: 'deepseek-flash', usage: { ...usage, output_tokens: 0 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '图 1：这是一张测试图片，白底黑字写着 HELLO。' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
        ['message_stop', { type: 'message_stop' }],
      ]
      for (const [event, payload] of events) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
      }
      res.end()
      return
    }
    if (req.url === '/school/v1/chat/completions') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      res.write(
        `data: ${JSON.stringify({ id: 'c1', model: 'deepseek-flash', choices: [{ index: 0, delta: { role: 'assistant', content: '我从图片转写里看到 HELLO。' } }] })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({ id: 'c1', choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 } })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

// ---------- 浏览器 ----------
const browser = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(OUT, 'digest-profile')}`,
    'about:blank',
  ],
  { stdio: 'ignore' }
)
const fail = (error) => {
  console.log(JSON.stringify({ ok: false, error }, null, 2))
  browser.kill()
  mock.close()
  process.exit(1)
}
let target = null
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
    target = (await response.json()).find((item) => item.type === 'page')
  } catch {
    // 等调试端口
  }
  if (!target) {
    await sleep(500)
  }
}
if (!target) {
  fail('调试端口未就绪')
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
const events = []
let nextId = 0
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
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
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

await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
try {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'deepseek-official', name: 'DeepSeek 官方', protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}', apiKey: 'sk-official',
      models: ['deepseek-flash'], model: 'deepseek-flash',
      search: true, vision: true, speech: false, thinking: false, params: {}, builtin: true },
    { id: 'school', name: '学校集群', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:${MOCK_PORT}/school/v1', apiKey: 'sk-school',
      models: ['deepseek-flash'], model: 'deepseek-flash',
      search: false, vision: false, speech: false, thinking: false,
      params: {}, delegateId: 'deepseek-official', builtin: true }
  ]))
  localStorage.setItem('chat-demo:active-provider', 'school')
  // 第四版起学校集群默认「图片输入」打开（图片直发学校）；这个脚本要测的是**关掉开关后的转写兜底**，
  // 所以按第四版落盘 + vision:false 起步，否则迁移会把图片输入打开、根本不会走转写
  localStorage.setItem('chat-demo:providers-schema', '4')
} catch (error) {}
`,
})
await send('Page.navigate', { url: URL })
await sleep(4500)

// 选中图片（隐藏的 file input），等上传任务跑起来
const documentNode = await send('DOM.getDocument', { depth: -1 })
const fileInput = await send('DOM.querySelector', {
  nodeId: documentNode.result.root.nodeId,
  selector: 'input[type="file"]',
})
if (!fileInput.result?.nodeId) {
  fail('找不到文件输入框')
}
await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: fileInput.result.nodeId })
await sleep(1200)
let previews = await evaluate(
  `document.querySelectorAll('img[src^="blob:"]').length`
)
if (previews === 0) {
  // 某些版本 setFileInputFiles 不派发 change，手动补一次
  await evaluate(
    `document.querySelector('input[type="file"]').dispatchEvent(new Event('change', { bubbles: true }))`
  )
  await sleep(1200)
  previews = await evaluate(`document.querySelectorAll('img[src^="blob:"]').length`)
}

// 填问题并发送
await evaluate(`(() => {
  const textarea = document.querySelector('textarea')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, '这张图里是什么？')
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(500)
await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)
await sleep(4500)
const bodyText = await evaluate(`document.body.innerText.replace(/\\n+/g, ' | ')`)

// 重新生成：转写应命中缓存，不再调用官方
await evaluate(`document.querySelector('button[aria-label="重新生成"]')?.click()`)
await sleep(3500)
const afterRegenerate = {
  officialFiles: log.filter((entry) => entry.url === '/anthropic/v1/files').length,
  officialMessages: log.filter((entry) => entry.url === '/anthropic/v1/messages').length,
  schoolChats: log.filter((entry) => entry.url === '/school/v1/chat/completions').length,
}

// 打开智能搜索：整轮官方，学校不再被调用
await evaluate(`document.querySelector('button[aria-label="智能搜索"]')?.click()`)
await sleep(300)
await evaluate(`(() => {
  const textarea = document.querySelector('textarea')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, '今天有什么新闻？')
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(400)
await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)
await sleep(4000)
const searchText = await evaluate(`document.body.innerText.replace(/\\n+/g, ' | ')`)

const officialMessages = log.filter((entry) => entry.url === '/anthropic/v1/messages')
const officialFiles = log.filter((entry) => entry.url === '/anthropic/v1/files')
const schoolChats = log.filter((entry) => entry.url === '/school/v1/chat/completions')
const digestBody = officialMessages[0] ? JSON.parse(officialMessages[0].body) : null
const schoolBody = schoolChats[0] ? JSON.parse(schoolChats[0].body) : null
const searchBody = officialMessages[1] ? JSON.parse(officialMessages[1].body) : null
const lastUser = schoolBody?.messages?.filter((message) => message.role === 'user').at(-1)
const schoolContent =
  typeof lastUser?.content === 'string'
    ? lastUser.content
    : JSON.stringify(lastUser?.content ?? '')
const searchTools = (searchBody?.tools ?? []).map((tool) => tool.type)

const errors = events
  .filter(
    (event) =>
      event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded'
  )
  .map((event) =>
    event.method === 'Log.entryAdded'
      ? `${event.params.entry.level}: ${event.params.entry.text}`
      : `exception: ${event.params.exceptionDetails.text}`
  )
  .filter((line) => !line.startsWith('verbose:'))

console.log(
  JSON.stringify(
    {
      ok: true,
      previews,
      replyText: bodyText?.includes('我从图片转写里看到 HELLO。'),
      costShown: bodyText?.includes('￥'),
      digestNote: bodyText?.includes('【图片转写】') ?? null,
      counts: {
        officialFiles: officialFiles.length,
        officialMessages: officialMessages.length,
        schoolChats: schoolChats.length,
      },
      afterRegenerate,
      digest: digestBody
        ? {
            system: String(digestBody.system).slice(0, 20),
            maxTokens: digestBody.max_tokens,
            imageBlock: digestBody.messages?.[0]?.content?.[0],
            tools: digestBody.tools ?? null,
          }
        : null,
      school: schoolBody
        ? {
            hasDigest: schoolContent.includes('【图片转写】'),
            hasAnswerText: schoolContent.includes('HELLO'),
            hasQuestion: schoolContent.includes('这张图里是什么'),
            hasImageUrl: JSON.stringify(schoolBody).includes('image_url'),
            messages: schoolBody.messages?.map((message) => message.role),
          }
        : null,
      search: searchBody
        ? {
            note: searchText?.includes('代答'),
            hasWebSearchTool: searchTools.includes('deepseek_web_search'),
            hasQuestion: JSON.stringify(searchBody).includes('今天有什么新闻'),
            tools: searchTools,
          }
        : null,
      errors,
    },
    null,
    2
  )
)
ws.close()
browser.kill()
mock.close()
