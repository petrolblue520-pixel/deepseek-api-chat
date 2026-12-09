/**
 * 「正在思考」标题钉顶探针（ReplyArea.module.css 的 .title：position sticky + top 0 + 不透明背景）
 *
 * 用法（项目根目录，指挥官跑）：
 *   node _shots/thinking-sticky-e2e.mjs                # 打单文件网页版（file://）
 *   node _shots/thinking-sticky-e2e.mjs --form=dist    # 打局域网 dist（http://127.0.0.1:9753）
 *   node _shots/thinking-sticky-e2e.mjs --page=<url>   # 换页面（dev 包同理）
 *   node _shots/thinking-sticky-e2e.mjs --check=1      # 只跑四道源码自检，不起浏览器、不占端口
 *   node _shots/thinking-sticky-e2e.mjs --keep-profile=1
 *   node _shots/thinking-sticky-e2e.mjs --chunkMs=30 --thinkingParts=140   # 流式窗口更长，A 更好取数
 *   node _shots/thinking-sticky-e2e.mjs --answerParts=40                    # 答案段数：C 要「块之下 >= 一屏」才可达
 *   截图：_shots/thinking-sticky-follow-desktop.png 与 -mobile.png（每次跑覆盖，跑完直接看）
 *   结果：_shots/thinking-sticky-e2e-result.json（含 fatal / skipped / 每一次原始读数）
 *
 * 判据（每条都往 JSON 里写 ok / FAIL 与原始数，没有「看上去对」的软判据；证不了的就判红）：
 *   前提 思考块够长：.area 高度 >= 2 倍视口高（否则「钉住」与「脱离」两个阶段根本观察不到）
 *   前提 C 可达：思考块之下的内容 >= 一屏高。上一遍答案只有 46 字、块下只剩 530px，桌面上「整块
 *       顶出去」物理上到不了 —— 那是 mock 的锅；现在 mock 吐 40 段答案，并把可达性先量出来
 *   G   共存 消息行 computed contain 仍含 layout（不许靠拆掉上轮 contain 性能修复换来 sticky）
 *   A   看得见（只管这一件事；取数在思考还在流式途中，shimmerOn 为真）：|title.top - 滚动层 top|
 *       <= 2px 且 elementFromPoint(标题中心) 落在标题内部 —— 这就是用户要的「放在最上方，一直看得见」。
 *       这一瞬间 App 自己把消息顶在视口上沿（实测 areaTop == scrollerTop、scrollTop 才 128），
 *       areaAboveBy 天然为 0，故不在 A 里判：「被顶上去之后仍钉住」由 B 条证，别把 A 当成证了全部
 *   B   被顶起后仍钉住：CDP 真 mouseWheel 每步 0.3 屏往下滚，只要 .area 底边还在滚动层内，每个采样
 *       都要 areaAboveBy > 8（这块确实被顶上去了）、|delta| <= 2px、且仍可命中；合格样本不足 2 个判红
 *   C   顶到脱离：滚轮步数按「块底边离上沿还有多远 + 一屏」动态算（上限 200 步，不写死 26），整块滚出
 *       顶部后 title.bottom <= 滚动层 top（跟着走，不许悬在顶上），且标题中心已经命中不到标题
 *   出发区间（D / B / C 各自独立定位）：解析式算目标 scrollTop = areaDocTop + areaHeight -
 *       0.7 * clientHeight（块底边落在视口 70% 处，正是「钉住且块底可见」），再朝它滚真滚轮事件，
 *       步数 = |目标 - 当前| / 0.3 屏（上限 200）。绝不用 scrollTop = x 赋值代替滚轮 —— 那是 B 条
 *       存在的意义。容差带取 0.5 ~ 0.7 屏（过冲实测桌面 141px / 移动端 122px，卡 0.6 会被顶出区间）；
 *       粗定位落在区间外就细搜：真滚轮 0.05 屏一步，先往上 20 步（过冲只会往下冲出去），不进再往下
 *       10 步兜一次，一步一量、一步一判区间。再定位不成就把 目标 / 实测 / 差 / 块底边相对视口顶 /
 *       视口高 五个数原样写进 JSON 交给指挥官
 *   D   钉住时点击可折叠：真鼠标点击标题 → .area 子节点 2→1（步骤列表卸载）、答案正文仍在且非空、
 *       「不跳」按夹动感知分两种硬判：折叠后仍可滚 -> 总高度减量 == 块高减量 ±2px；已被夹动 ->
 *       scrollTop 只允许落在 min(折叠前 scrollTop, scrollHeight - clientHeight) ±2px，并记 clamped。
 *       再点一次展开回 2 个子节点，展开后 computed 仍 sticky / top 0 且仍可命中。
 *       开跑前先过流式静止闸（shimmer 掉 + 连续两次采样 scrollHeight / answerChars 都不再变）：
 *       踩着还在播的答案点折叠，量的就是活动中的量，那条不变式当场必崩（上一遍差 1350px 就是这么来的）。
 *       两击的前提不一样：第一击（折叠）要求那一刻是钉住态；第二击（展开）只要求「点得着」——
 *       折叠后 .area 只剩 34px、sticky 无块可钉、标题自己下来一截（delta -352）是正确行为，
 *       拿第一击的前提去要求它就是把「点歪」判成「折叠坏了」。两击的中心点都是点前现取、点前先验命中。
 *       answerTopShift 是折叠本身应有的位移，只作信息位，不为它写特例
 *   E   主题：prefers-color-scheme 真假两态各验一次标题背景 alpha === 1，且与底色同源
 *       （滚动层自身是透明的，「与背景同色」只能对着色源判：取 --dsw-alias-bg-base 的解析值 + 身后最近的不透明祖先）
 *   F   移动端：375x667 触屏视口重发一条，A / B / C 再跑一遍（断点里滚动层从 .container 换成 .scroll）
 *
 * 防假绿：
 *   (a) 起浏览器之前四道源码自检：SEED 能编译 / 页面侧函数只能经 inPage、pollPage 进页面 /
 *       SEED 里不出现真实网关域名 / 源码里不出现剪贴板 API
 *   (b) about:blank 换一份新文档 + window.__probeDoc 随机号确认新文档，且服务商 baseUrl 必须以本地 mock 开头
 *   (c) 结果全量落 _shots/thinking-sticky-e2e-result.json（每条判据的 rect / 颜色 / 采样序列都在，
 *       含每一次读数的完整 rect / 颜色，崩在哪一步都看得见当时量到了什么）
 *   (d) 每条用例独立跑：上一条判红或抛异常都不带走下一条；跑不了的记 skipped 并写明原因。
 *       主流程外面一层 try：任何异常都先把已跑到的用例、栈、原始 rect 与颜色读数写进 JSON 再非 0 退出
 *       —— 判红可以，看不见红不行
 *   (e) 滚动位置一律由真滚轮事件走出来：解析式只负责「算出该滚多少步」，不负责把 scrollTop 写上去。
 *       探针里出现 scrollTop = x 就等于把 B 条（真滚轮下仍钉住）偷偷删掉，禁止。
 *   (f) 思考进行中的跟随态各存一张截图（桌面 / 移动端 PNG 落 _shots/），供人眼复核「压在正文上面」
 *       与下沿那条 1px 分隔线的轻重（探针不自动判线宽颜色，那种审美判据交给眼睛）
 *
 * 全程只连本地 mock SSE（服务商 baseUrl 写死 127.0.0.1，注入前先断言一遍），不发真请求、不碰真实 Key；
 * 打字用 CDP 合成输入（Input.insertText，不落值就退化成逐键 dispatchKeyEvent），绝不调用剪贴板 API；
 * 下载围栏照旧（silenceDownloads），user-data-dir 跑完自己删（--keep-profile=1 保留）。
 * 端口：CDP 9751 / mock 9752 / 静态站 9753（避开性能探针的 9731 9741 9742）。
 */
import { spawn } from 'node:child_process'
import fs, { existsSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const BS = String.fromCharCode(92)
const ROOT = ['E:', 'work111', '_________computer', 'code', 'deepseek手机版api版'].join(BS)
const EDGE = ['C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'].join(BS)
const OUT = path.join(ROOT, '_shots')
const EOL = String.fromCharCode(10)
const argOf = (name, dflt) => {
  const hit = process.argv.find((item) => item.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}
const CDP_PORT = Number(argOf('cdp', 9751))
const MOCK_PORT = Number(argOf('mock', 9752))
const STATIC_PORT = Number(argOf('static', 9753))
const FORM = argOf('form', 'single')
const CHECK_ONLY = argOf('check', '') === '1'
const KEEP_PROFILE = argOf('keep-profile', '') === '1'
const CHUNK_MS = Math.max(1, Number(argOf('chunkMs', '30')))
const THINKING_PARTS = Math.max(8, Number(argOf('thinkingParts', '140')))
const THINKING_CHARS = Math.max(10, Number(argOf('thinkingChars', '62')))
const ANSWER_PARTS = Math.max(4, Number(argOf('answerParts', '40')))
const PAGE = argOf(
  'page',
  FORM === 'dist'
    ? 'http://127.0.0.1:' + STATIC_PORT + '/index.html'
    : pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
)
const stamp = Date.now()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const DESKTOP = { width: 1280, height: 800, mobile: false, touch: false, dsf: 1 }
const MOBILE = { width: 375, height: 667, mobile: true, touch: true, dsf: 3 }
const QUESTION = '帮我把这段思考过程完整写出来，我要看长推理'

// ---------- 0. 四道源码自检（起浏览器之前） ----------
const SELF_SOURCE = fs.readFileSync(new URL(import.meta.url), 'utf8')
const PAGE_FNS = ['APP_READY', 'READ_DOC', 'FOCUS_INPUT', 'READ_INPUT', 'CLICK_SEND', 'AREA_HEIGHT', 'MEASURE']
const checks = []
const check = (name, ok, detail) => {
  checks.push({ name: name, ok: !!ok, detail: detail === undefined ? null : detail })
  console.log((ok ? '  ok  ' : '  FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
  return !!ok
}
/** 取 index 处最内层调用的函数名：判断一个引用是不是当参数送进了 inPage / pollPage */
const innermostCallOf = (text, index) => {
  let depth = 0
  for (let at = index - 1; at >= 0; at -= 1) {
    const char = text[at]
    if (char === ')') {
      depth += 1
    } else if (char === '(') {
      if (depth === 0) {
        const before = text.slice(Math.max(0, at - 32), at).trimEnd()
        const hit = /([A-Za-z0-9_$.]*)$/.exec(before)
        return hit ? hit[1] : ''
      }
      depth -= 1
    }
  }
  return ''
}
const pageFnsRange = (() => {
  const from = SELF_SOURCE.indexOf('const PAGE_FNS = [')
  return { from: from, to: from < 0 ? -1 : SELF_SOURCE.indexOf(']', from) }
})()
/** 页面侧函数只能经 inPage / pollPage 进页面：出现在别处就是 Node 侧摸 DOM，走错门 */
const routingCheck = () => {
  const bad = []
  for (const name of PAGE_FNS) {
    let at = SELF_SOURCE.indexOf(name)
    while (at >= 0) {
      const lineStart = SELF_SOURCE.lastIndexOf(EOL, at) + 1
      const line = SELF_SOURCE.slice(lineStart, at)
      const prev = SELF_SOURCE.slice(Math.max(0, at - 1), at)
      const inList = pageFnsRange.from >= 0 && at > pageFnsRange.from && at < pageFnsRange.to
      const call = innermostCallOf(SELF_SOURCE, at)
      const routed = call === 'inPage' || call === 'pollPage'
      const isDefinition = /^\s*const $/.test(line)
      if (!routed && !inList && !isDefinition && !/[A-Za-z0-9_$]/.test(prev)) {
        bad.push(name + ' 出现在：' + (line + prev).trim().slice(0, 48))
      }
      at = SELF_SOURCE.indexOf(name, at + name.length)
    }
  }
  return bad
}
/** 地址闸（源码级）：SEED 里只允许本地 mock 地址，绝不允许真实网关域名 */
const BANNED_HOSTS = ['api.deepseek.com', 'dashscope', 'anthropic.com', 'api.openai.com']
/**
 * 检测的是真调用（navigator.clipboard / document.execCommand / writeText( / readText(），
 * 词本身拆开写：写成整词会让这道自检永远命中自己那一行（第一版就是这么红的）。
 */
const CLIP_WORDS = ['navigator.' + 'clipboard', 'document.' + 'execCommand', 'write' + 'Text(', 'read' + 'Text(']
const clipboardUsed = () => {
  const lines = SELF_SOURCE.split(EOL)
  for (let index = 0; index < lines.length; index += 1) {
    // 只看真代码：注释行里写到的 API 名不会执行（上面那段说明注释就是这么把自己判红的）
    if (lines[index].indexOf('CLIP_WORDS') >= 0 || /^\s*(\/\/|\*|\/\*)/.test(lines[index])) {
      continue
    }
    for (const word of CLIP_WORDS) {
      if (lines[index].indexOf(word) >= 0) {
        return { line: index + 1, text: lines[index].trim().slice(0, 60) }
      }
    }
  }
  return null
}
const seedCompile = () => {
  try {
    new Function(SEED)
    return { ok: true, chars: SEED.length }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  }
}
// ---------- 1. 思考正文与回答正文 ----------
const thinkingPart = (index) => {
  const head = '第 ' + (index + 1) + ' 步：先把题目里的条件逐条拆开，确认哪些是已知量、哪些是要求的目标量，'
  const middle = '再把它们之间的关系写成等式，注意不要提前把结论当成条件用；'
  const tail = '这一步检查单位与量纲是否自洽，顺便排除两个明显的反例，避免后面白算。'
  return (head + middle + tail).slice(0, index % 3 === 0 ? THINKING_CHARS : THINKING_CHARS + 12)
}
const THINKING_LIST = Array.from({ length: THINKING_PARTS }, (_, index) => thinkingPart(index))
/**
 * 答案正文：每片一段（自带空行分隔）。上一遍答案只有 46 字，思考块 4457px 高而块之下只剩 530px，
 * 桌面上「整块滚出顶部」物理上就到不了 —— C 观察不到是 mock 的锅，不是实现的锅，那就把 mock 做够长。
 */
const answerPart = (index) => {
  const head = '第 ' + (index + 1) + ' 点，把前面推理里用到的每个条件回读一遍，写清它在这一步被怎么用，'
  const middle = '再把最容易混淆的两处并排列出来，说明它们在什么情况下会给出不同结果；'
  const tail = '最后给这一小段一个结论，并留一条可照做的自检，读者能自己验一遍。'
  return head + middle + tail + EOL + EOL
}
const ANSWER_LIST = Array.from({ length: ANSWER_PARTS }, (_, index) => answerPart(index))
const THINKING_FULL_CHARS = THINKING_LIST.reduce((sum, item) => sum + item.length, 0)

// ---------- 2. 本地 mock 服务商（只 OpenAI 兼容，只指本地）+ 可选 dist 静态站 ----------
const mockLog = []
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-beta, Accept')
  res.setHeader('Access-Control-Max-Age', '600')
}
const mock = http.createServer((req, res) => {
  const buffers = []
  req.on('data', (piece) => buffers.push(piece))
  req.on('end', async () => {
    const raw = Buffer.concat(buffers)
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    let rows = []
    try {
      const parsed = JSON.parse(raw.toString('utf8'))
      rows = Array.isArray(parsed.messages) ? parsed.messages : []
    } catch (error) {
      rows = []
    }
    mockLog.push({ url: req.url, bytes: raw.length, at: Date.now(), messages: rows.length || null })
    if (String(req.url).indexOf('/models') >= 0) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: PROVIDER_MODEL }] }))
      return
    }
    if (String(req.url).indexOf('/chat/completions') < 0) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const line = (obj) => res.write('data: ' + JSON.stringify(obj) + EOL + EOL)
    line({ id: 'c1', model: PROVIDER_MODEL, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
    // 思考的网关口径是 delta.reasoning_content（解析见 src/services/api/reasoning.ts）
    for (const part of THINKING_LIST) {
      await sleep(CHUNK_MS)
      line({ id: 'c1', choices: [{ index: 0, delta: { reasoning_content: part } }] })
    }
    for (const part of ANSWER_LIST) {
      await sleep(CHUNK_MS)
      line({ id: 'c1', choices: [{ index: 0, delta: { content: part } }] })
    }
    line({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    line({ id: 'c1', choices: [], usage: { prompt_tokens: 200, completion_tokens: 900 } })
    res.write('data: [DONE]' + EOL + EOL)
    res.end()
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))
const MOCK = 'http://127.0.0.1:' + MOCK_PORT
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
}
let staticServer = null
if (FORM === 'dist') {
  const distDir = path.resolve(ROOT, String(argOf('dist', path.join('official-chat-demo', 'dist'))))
  if (!existsSync(path.join(distDir, 'index.html'))) {
    console.log('找不到 ' + path.join(distDir, 'index.html') + '：--form=dist 要先有一份生产构建')
    process.exit(1)
  }
  staticServer = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0])
    const relative = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '')
    const file = path.join(distDir, relative)
    if (!file.startsWith(distDir) || !existsSync(file)) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(fs.readFileSync(file))
  })
  await new Promise((resolve) => staticServer.listen(STATIC_PORT, '127.0.0.1', resolve))
}

// ---------- 3. 服务商假配置（只有本地 mock 地址，绝无真实 Key）+ 新文档 SEED ----------
const PROVIDER_MODEL = 'deepseek-flash'
const PROVIDER = {
  id: 'sticky-school',
  name: '探针本地集群',
  protocol: 'openai',
  baseUrl: MOCK + '/sticky/v1',
  apiKey: 'sk-mock-only',
  models: [PROVIDER_MODEL],
  model: PROVIDER_MODEL,
  search: false,
  document: false,
  vision: false,
  thinking: true,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: false,
  params: {},
  delegateId: 'sticky-school',
  builtin: true,
}
const providersLiteral = JSON.stringify(JSON.stringify([PROVIDER]))
/**
 * 新文档凭证 + 只指本地 mock 的服务商。
 * 主题偏好「故意不写」：留给 prefers-color-scheme 模拟去切，判据 E 走的才是应用自己的 theme.ts 路径。
 */
const SEED = [
  'window.__probeDoc = Math.random().toFixed(6);',
  'window.__probe = { doc: window.__probeDoc };',
  'try { localStorage.clear(); } catch (error) {}',
  'try {',
  '  localStorage.setItem("chat-demo:providers", ' + providersLiteral + ');',
  '  localStorage.setItem("chat-demo:active-provider", "' + PROVIDER.id + '");',
  '  localStorage.setItem("chat-demo:providers-schema", "6");',
  '  localStorage.setItem("chat-demo:locale", "zh-CN");',
  '} catch (error) {}',
].join(EOL)
if (CHECK_ONLY) {
  const compiled = seedCompile()
  check('SEED 注入脚本能编译（一个语法错在浏览器里只会表现为什么都没发生）', compiled.ok, compiled)
  const routing = routingCheck()
  check('页面侧函数全部只经 inPage / pollPage 进页面', routing.length === 0, routing)
  const hosts = BANNED_HOSTS.filter((host) => SEED.indexOf(host) >= 0)
  check('SEED 里没有真实网关域名，服务商只指本地 mock', hosts.length === 0, hosts)
  check('源码里不出现剪贴板 API（打字走 CDP 合成输入）', clipboardUsed() === null, clipboardUsed())
  console.log('--check=1 ' + (checks.every((item) => item.ok) ? '通过：四道源码自检都过了，没起浏览器、没占端口' : '失败'))
  process.exit(checks.every((item) => item.ok) ? 0 : 1)
}

const compiled = seedCompile()
if (!compiled.ok) {
  console.log('SEED 注入脚本编译不过，探针直接退出：' + compiled.error)
  process.exit(1)
}
const routing = routingCheck()
if (routing.length > 0) {
  console.log('页面侧函数走错门（没经 inPage / pollPage）：' + routing.join(' | '))
  process.exit(1)
}
const bannedHit = BANNED_HOSTS.filter((host) => SEED.indexOf(host) >= 0)
if (bannedHit.length > 0) {
  console.log('SEED 里出现真实网关域名，有真请求风险：' + bannedHit.join(','))
  process.exit(1)
}
if (clipboardUsed() !== null) {
  console.log('源码里出现剪贴板 API，本探针不允许')
  process.exit(1)
}
console.log('SEED 自查：注入脚本可编译，' + compiled.chars + ' 字符；四道源码自检都过')

// ---------- 4. 浏览器与 CDP ----------
const profileDir = path.join(OUT, 'thinking-sticky-profile-' + stamp)
const launchBrowser = () =>
  spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--allow-file-access-from-files',
      '--mute-audio',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + profileDir,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
let browser = launchBrowser()
const closeAll = () => {
  try {
    browser.kill()
  } catch (error) {}
  mock.close()
  if (staticServer) {
    staticServer.close()
  }
}
const removeProfile = async () => {
  if (KEEP_PROFILE) {
    return { kept: true, removed: false, dir: profileDir }
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true })
    } catch (error) {}
    if (!existsSync(profileDir)) {
      return { kept: false, removed: true, dir: profileDir }
    }
    await sleep(700)
  }
  return { kept: false, removed: !existsSync(profileDir), dir: profileDir }
}
const RESULT_PATH = path.join(OUT, 'thinking-sticky-e2e-result.json')
const phases = {}
const writeResult = (extra) => {
  try {
    fs.writeFileSync(
      RESULT_PATH,
      JSON.stringify(
        Object.assign(
          { ok: checks.every((item) => item.ok), page: PAGE, form: FORM, cdp: CDP_PORT, mock: MOCK_PORT, stamp: stamp, checks: checks, phases: phases, mockLog: mockLog },
          extra || {}
        ),
        null,
        2
      )
    )
  } catch (error) {
    console.log('结果写不下去：' + String(error))
  }
}
const die = async (error) => {
  console.log(JSON.stringify({ ok: false, page: PAGE, error: String(error) }, null, 2))
  writeResult({ crashed: String(error) })
  closeAll()
  const cleanup = await removeProfile()
  console.log('user-data-dir：' + (cleanup.removed ? '已删除' : '删除失败，手动删 ' + cleanup.dir))
  process.exit(1)
}
let target = null
const pollTarget = async () => {
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
      const list = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list').then((response) => response.json())
      target = list.find((item) => item.type === 'page')
    } catch (error) {}
    if (!target) {
      await sleep(500)
    }
  }
  return target
}
await pollTarget()
if (!target) {
  console.log('调试端口 30 秒没就绪，杀掉重开一次再等 30 秒')
  try {
    browser.kill()
  } catch (error) {}
  await sleep(2000)
  browser = launchBrowser()
  await pollTarget()
}
if (!target) {
  await die('调试端口未就绪（重开一次仍未就绪）')
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
const pending = new Map()
let nextId = 0
ws.addEventListener('message', (raw) => {
  const message = JSON.parse(String(raw.data))
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
const send = (method, params) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params: params || {} }))
  })
/** 下载围栏：连上 CDP 的第一条命令，绝不让文件落进用户的下载目录 */
const fence = await silenceDownloads(send)
await send('Runtime.enable')
await send('Page.enable')
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })

/** 页面侧唯一通道：函数体原样进 Runtime.evaluate，永远不在 Node 里执行 */
const inPage = async (fn, args) => {
  const expression = '(' + fn.toString() + ')(' + (args || []).map((value) => JSON.stringify(value)).join(',') + ')'
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  const resultValue = message.result || {}
  if (resultValue.exceptionDetails) {
    return { __error: resultValue.exceptionDetails.text, __desc: (resultValue.exceptionDetails.exception || {}).description }
  }
  return resultValue.result ? resultValue.result.value : undefined
}
/** 页面内轮询：取值和判定都在页面里，Node 侧只等 */
const pollPage = async (label, fn, predicateSource, maxMs, stepMs) => {
  const deadline = Date.now() + maxMs
  let last = null
  while (Date.now() < deadline) {
    last = await inPage(fn)
    if (new Function('value', 'return (' + predicateSource + ')')(last)) {
      return { value: last, waited: true, label: label }
    }
    await sleep(stepMs || 150)
  }
  return { value: last, waited: false, label: label }
}

// ---------- 5. 页面侧函数（全大写，只能经 inPage / pollPage） ----------
const APP_READY = () => {
  return { ta: !!document.querySelector('textarea') }
}
const READ_DOC = () => {
  const list = []
  try {
    const raw = JSON.parse(localStorage.getItem('chat-demo:providers') || '[]')
    for (let index = 0; index < raw.length; index += 1) {
      list.push((raw[index].protocol || '?') + '@' + (raw[index].baseUrl || ''))
    }
  } catch (error) {}
  return {
    doc: String(window.__probeDoc || 'none'),
    seeded: !!window.__probe,
    providers: list,
    theme: localStorage.getItem('chat-demo:theme-preference') || 'system',
    dark: document.body.classList.contains('dark'),
  }
}
const FOCUS_INPUT = () => {
  const ta = document.querySelector('textarea')
  if (!ta) {
    return 'no-textarea'
  }
  ta.focus()
  return 'focused'
}
const READ_INPUT = () => {
  const ta = document.querySelector('textarea')
  return ta ? String(ta.value || '') : '__no-textarea__'
}
const CLICK_SEND = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const hit = buttons.filter((button) =>
    ((button.getAttribute('aria-label') || '') + (button.title || '') + (button.innerText || '')).indexOf('发送') >= 0
  )[0]
  if (!hit) {
    return 'no-send-button'
  }
  if (hit.disabled) {
    return 'send-disabled'
  }
  hit.click()
  return 'clicked'
}
/** 最后一条回答里那块思考区的整体高度（钉住的那个标题的父盒子） */
const AREA_HEIGHT = () => {
  const rows = document.querySelectorAll('[data-message-id]')
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const divs = rows[index].querySelectorAll('div')
    for (let at = 0; at < divs.length; at += 1) {
      if (window.getComputedStyle(divs[at]).position === 'sticky') {
        return { height: Math.round(divs[at].parentElement.getBoundingClientRect().height) }
      }
    }
  }
  return { height: 0 }
}
/** 一次把该量的都量完：标题、它所属的思考块、最近的滚动祖先、命中测试与颜色 */
const MEASURE = () => {
  const alphaOf = (color) => {
    const text = String(color || '')
    if (text === '' || text === 'none' || text === 'transparent') {
      return 0
    }
    const nums = text.match(/[0-9.]+/g)
    if (!nums) {
      return null
    }
    if (nums.length >= 4) {
      return Number(nums[3])
    }
    return 1
  }
  const rows = document.querySelectorAll('[data-message-id]')
  if (!rows.length) {
    return { none: 'no-message-row' }
  }
  const row = rows[rows.length - 1]
  const divs = row.querySelectorAll('div')
  let title = null
  for (let index = 0; index < divs.length; index += 1) {
    // 取文档序第一个 sticky 的 div：思考标题在任何表格吸顶之前
    if (window.getComputedStyle(divs[index]).position === 'sticky') {
      title = divs[index]
      break
    }
  }
  if (!title) {
    return { none: 'no-sticky-title', rows: rows.length }
  }
  const area = title.parentElement
  // 最近的滚动祖先只按 overflow-y 认，不再要求「此刻真的能滚」：折叠之后思考步骤被摘掉一大截，
  // 滚动层很可能正好滚不动了，那是一条正常读数，不是「找不到滚动层」（第一版就崩在这里）。
  let scroller = title.parentElement
  while (scroller && scroller !== document.body) {
    const style = window.getComputedStyle(scroller)
    if (/(auto|scroll)/.test(style.overflowY)) {
      break
    }
    scroller = scroller.parentElement
  }
  if (!scroller || scroller === document.body) {
    return { none: 'no-scroll-ancestor' }
  }
  // 身后最近的不透明祖先：滚动层自身是透明的，「背景不透明、与底色一致」只能对着色源判
  let behind = scroller
  let behindBg = 'none'
  while (behind && behind !== document.documentElement) {
    const color = window.getComputedStyle(behind).backgroundColor
    if (alphaOf(color) === 1) {
      behindBg = color
      break
    }
    behind = behind.parentElement
  }
  const swatch = document.createElement('div')
  swatch.style.backgroundColor = 'var(--dsw-alias-bg-base)'
  document.body.appendChild(swatch)
  const tokenBg = window.getComputedStyle(swatch).backgroundColor
  document.body.removeChild(swatch)
  const titleRect = title.getBoundingClientRect()
  const scrollerRect = scroller.getBoundingClientRect()
  const areaRect = area.getBoundingClientRect()
  const cx = Math.round(titleRect.left + titleRect.width / 2)
  const cy = Math.round(titleRect.top + titleRect.height / 2)
  const hit = document.elementFromPoint(cx, cy)
  const answer = row.querySelector('.ds-assistant-message-main-content')
  const answerRect = answer ? answer.getBoundingClientRect() : null
  const round = (value) => Math.round(value * 10) / 10
  return {
    rowContain: String(window.getComputedStyle(row).contain || ''),
    titleText: (title.textContent || '').trim().slice(0, 20),
    // 流光的 class 挂在标题文案上：这是「思考还在流式途中」最稳的结构性信号，不看字样
    shimmerOn: title.querySelector('[class*="shimmer"]') !== null,
    areaChildren: area.childElementCount,
    areaHeight: round(areaRect.height),
    areaTop: round(areaRect.top),
    areaBottom: round(areaRect.bottom),
    titleTop: round(titleRect.top),
    titleBottom: round(titleRect.bottom),
    titleCenter: { x: cx, y: cy },
    titleBg: window.getComputedStyle(title).backgroundColor,
    titleBgAlpha: alphaOf(window.getComputedStyle(title).backgroundColor),
    tokenBg: tokenBg,
    behindBg: behindBg,
    sticky: window.getComputedStyle(title).position,
    stickyTop: window.getComputedStyle(title).top,
    stickyZIndex: window.getComputedStyle(title).zIndex,
    scrollerClass: String(scroller.className || '').slice(0, 28),
    scrollable: scroller.scrollHeight > scroller.clientHeight + 1,
    // 思考块底边之下还剩多少内容（含答案）：不到一屏高，「整块滚出顶部」就是不可达状态，C 无从观察
    spaceBelowArea: Math.round(scroller.scrollHeight - (areaRect.bottom - scrollerRect.top + scroller.scrollTop)),
    // 块顶边在滚动内容里的偏移：有了它就能解析式算目标 scrollTop，不用再盲试格子
    areaDocTop: Math.round(areaRect.top - scrollerRect.top + scroller.scrollTop),
    scrollerTop: round(scrollerRect.top),
    scrollHeight: scroller.scrollHeight,
    scrollTop: round(scroller.scrollTop),
    clientHeight: scroller.clientHeight,
    distanceToBottom: round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight),
    hitInside: !!hit && (hit === title || title.contains(hit)),
    hitTag: hit ? String(hit.tagName) + '.' + String(hit.className || '').slice(0, 18) : 'none',
    answerExists: !!answer,
    answerChars: answer ? String(answer.textContent || '').trim().length : 0,
    answerTop: answerRect ? round(answerRect.top) : null,
    viewportHeight: window.innerHeight,
  }
}

// ---------- 6. 动作 ----------
const setView = async (view) => {
  await send('Emulation.setDeviceMetricsOverride', {
    width: view.width,
    height: view.height,
    deviceScaleFactor: view.dsf,
    mobile: view.mobile,
  })
  await send('Emulation.setTouchEmulationEnabled', { enabled: view.touch, maxTouchPoints: view.touch ? 5 : 0 })
}
/** 真鼠标点击：不走 element.click()，命中的就是屏幕上那个像素上的元素 */
const clickAt = async (center) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: center.x, y: center.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: center.x, y: center.y, button: 'left', clickCount: 1, buttons: 1 })
  await sleep(60)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: center.x, y: center.y, button: 'left', clickCount: 1 })
}
/** 真滚轮：CDP Input.dispatchMouseEvent 的 mouseWheel，不是 JS 写 scrollTop */
const wheel = async (deltaY, view) => {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: Math.round(view.width / 2),
    y: Math.round(view.height / 2),
    deltaX: 0,
    deltaY: deltaY,
  })
  await sleep(260)
}
const typeQuestion = async () => {
  const focus = await inPage(FOCUS_INPUT)
  if (focus !== 'focused') {
    throw new Error('找不到输入框，发不出消息：' + String(focus))
  }
  await send('Input.insertText', { text: QUESTION })
  let value = await inPage(READ_INPUT)
  if (!value || value.length < 4) {
    for (const char of QUESTION) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: char, text: char })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: char })
    }
    value = await inPage(READ_INPUT)
  }
  if (!value || value.length < 4) {
    throw new Error('输入框没收到文本，发不出消息：' + String(value))
  }
  return value
}
const sendMessage = async () => {
  await typeQuestion()
  const clicked = await inPage(CLICK_SEND)
  if (clicked !== 'clicked') {
    // 桌面 Enter 直接发送；移动端 Enter 是换行，上面点按钮那条路才是正路
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: String.fromCharCode(13), windowsVirtualKeyCode: 13 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const appeared = await pollPage('AREA_APPEARS', AREA_HEIGHT, 'value && value.height > 40', 30000, 200)
  if (!appeared.waited) {
    throw new Error('发送后没出现思考块（.area 高度始终不大于 40）：' + JSON.stringify(appeared.value).slice(0, 240))
  }
  return { clicked: clicked, area: appeared.value }
}
const openFresh = async () => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(400)
  await setView(DESKTOP)
  await send('Page.navigate', { url: PAGE })
  await sleep(1500)
  const ready = await pollPage('APP_READY', APP_READY, 'value && value.ta === true', 40000, 300)
  const doc = await inPage(READ_DOC)
  const onlyMock =
    Array.isArray(doc && doc.providers) &&
    doc.providers.length > 0 &&
    doc.providers.every((item) => String(item).slice(String(item).indexOf('@') + 1).indexOf(MOCK + '/') === 0)
  return { ready: ready, doc: doc, onlyMock: onlyMock }
}

/** 一次读数能不能用：不能用的绝不参与判据，也绝不抛异常把后面的用例一起带走 */
const usable = (value) =>
  !!value && !value.none && !value.__error && typeof value.titleTop === 'number' && typeof value.scrollerTop === 'number'
/** 每条判据摸过的原始读数都留一份：崩了也要在 JSON 里看得见当时量到了什么 */
const record = (tag, value) => {
  if (!phases.readings) {
    phases.readings = []
  }
  phases.readings.push({ tag: tag, at: Date.now(), value: value })
  return value
}
/** 跳过不是通过：照样记一条不通过 + 为什么没跑（判红可以，看不见红不行） */
const markSkipped = (label, reason) => {
  checks.push({ name: label, ok: false, skipped: true, detail: { reason: String(reason).slice(0, 400) } })
  console.log('  SKIP ' + label + ' —— ' + String(reason).slice(0, 220))
  return false
}
/** 一条用例里出的异常不许带走后面的用例：就地记红，继续下一条 */
const attempt = async (label, fn) => {
  console.log('【' + label + '】')
  try {
    return await fn()
  } catch (error) {
    const text = String((error && error.stack) || (error && error.message) || error)
    phases['异常_' + label] = text.split(EOL).slice(0, 8).join(EOL)
    markSkipped(label, '探针在这一步抛异常（已就地记下栈顶）：' + text.split(EOL).slice(0, 3).join(' / '))
    return null
  }
}
/**
 * 钉住的硬形状（lead 2026-12-02 定的形式）：
 *   .area 顶边在滚动层上沿之上 8px 以上（标题的静止位置早被顶上去了）
 *   且 |title.top - 滚动层 top| <= 2px（标题自己没跟着走，留在上沿）
 * 两条同时成立才叫钉住 —— 只看第二条的话，「页面正好停在顶部」也平凡成立，证明不了任何事。
 */
const pinnedProof = (value) => ({
  pinned: value.areaTop < value.scrollerTop - 8 && Math.abs(value.titleTop - value.scrollerTop) <= 2,
  areaAboveBy: Math.round((value.scrollerTop - value.areaTop) * 10) / 10,
  delta: Math.round((value.titleTop - value.scrollerTop) * 10) / 10,
})
/** 截图存档：lead 要亲眼看「正在思考」压在正文上面，以及下沿那条 1px 分隔线的轻重 */
const shoot = async (name, note) => {
  const file = path.join(OUT, name)
  try {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    const data = shot && shot.result ? shot.result.data : null
    if (!data) {
      check('截图落盘 ' + name, false, { note: note, raw: String(JSON.stringify((shot && shot.error) || 'no-data')).slice(0, 200) })
      return null
    }
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
    check('截图落盘 ' + name, true, { note: note, bytes: Buffer.from(data, 'base64').length })
    return file
  } catch (error) {
    check('截图落盘 ' + name, false, { note: note, error: String(error) })
    return null
  }
}
/**
 * 解析式定位「钉住且块底可见」那条出发区间 —— 上一遍 24 步盲试格子，长答案下根本走不到，B/C 双双 SKIP。
 * 块顶边在内容里的偏移 areaDocTop、块高 areaHeight、滚动层视口高 clientHeight 全都量得到，于是直接算：
 *   要让块底边落在视口 70% 处  ->  目标 scrollTop = areaDocTop + areaHeight - 0.7 * clientHeight
 * 到位这一步仍然只用真滚轮事件（Input.dispatchMouseEvent mouseWheel）一步步滚：
 * B 条要的就是真滚轮，禁止 scrollTop = x 直接赋值 —— 那等于把 B 存在的意义删掉。
 * 算出来的目标与实测差多少一律进 JSON：这次再 SKIP，指挥官拿这两个数就能自己写只测 C 的最小探针。
 */
const BAND_TARGET = 0.7
// 容差带 0.5 ~ 0.7 屏（指挥官 2026-12-02 拍死）：这条区间唯一的目的是保证「开滚时块底边还在视口里
// + 标题已被顶起」，0.5 屏就够；原来卡 0.6 是没必要的紧 —— 粗定位实测过冲桌面 141px / 移动端 122px，
// 0.6 会被这点过冲直接顶出区间。0.5 一侧留 0.15 屏（约 110px）、0.7 一侧留 0.2 屏，正好吃掉这量级。
const BAND_EDGE = 0.5
const driveToPinnedBand = async (view, tag) => {
  const first = record(tag + ' 定位前', await inPage(MEASURE))
  if (!usable(first) || typeof first.areaDocTop !== 'number' || !first.clientHeight) {
    return { ok: false, value: first, plan: null, reason: '量不到标题 / 滚动层 / 块在内容里的偏移：' + String((first && (first.none || first.__error)) || first).slice(0, 160) }
  }
  const rawTarget = Math.round(first.areaDocTop + first.areaHeight - first.clientHeight * BAND_TARGET)
  const target = Math.max(0, Math.min(rawTarget, first.scrollHeight - first.clientHeight))
  const step = Math.round(view.height * 0.3)
  const fine = Math.max(8, Math.round(view.height * 0.05))
  const plan = {
    areaDocTop: first.areaDocTop,
    areaHeight: first.areaHeight,
    clientHeight: first.clientHeight,
    scrollHeight: first.scrollHeight,
    从: first.scrollTop,
    目标: target,
    未夹紧目标: rawTarget,
    每步: step,
    细搜步长: fine,
    容差带: '块底边相对视口顶 >= ' + Math.round(view.height * BAND_EDGE) + 'px（0.5 屏），目标落在 ' + Math.round(view.height * BAND_TARGET) + 'px（0.7 屏）',
    计划步数: Math.min(200, Math.ceil(Math.abs(target - first.scrollTop) / Math.max(1, step))),
  }
  record(tag + ' 定位计划', plan)
  const bandOk = (value) => {
    const proof = pinnedProof(value)
    return { ok: proof.pinned && value.areaBottom >= value.scrollerTop + Math.round(view.height * BAND_EDGE), proof: proof }
  }
  const 差 = (value) => Math.round(value.scrollTop - target)
  const 相对 = (value) => Math.round(value.areaBottom - value.scrollerTop)
  let value = first
  for (let round2 = 0; round2 < 3; round2 += 1) {
    const distance = target - value.scrollTop
    const rounds = Math.min(200, Math.ceil(Math.abs(distance) / Math.max(1, step)))
    for (let index2 = 0; index2 < rounds; index2 += 1) {
      await wheel(distance > 0 ? step : -step, view)
    }
    value = record(tag + ' 定位后#' + round2, await inPage(MEASURE))
    if (!usable(value)) {
      return { ok: false, value: value, plan: plan, reason: '滚完之后量不到标题或滚动层：' + String((value && (value.none || value.__error)) || value).slice(0, 160) }
    }
    const judged = bandOk(value)
    if (judged.ok) {
      return { ok: true, value: value, proof: judged.proof, plan: plan, 目标与实测差: 差(value), 块底边相对视口顶: 相对(value) }
    }
    // 差得还多就再来一轮（平滑滚动 / 滚动锚定偶尔吞掉末尾几步）；已贴到目标还不合规，交给下面的细搜
    if (Math.abs(value.scrollTop - target) <= Math.max(step, 40)) {
      break
    }
  }
  /**
   * 细搜：真滚轮 0.05 屏一步（约 37px）先往上 20 步 —— 过冲只会把块底边往下带出区间，
   * 所以要往回退；20 步到头还不进，再往下走 10 步兜一次（防方向判反）。
   * 一步一量、一步一判区间；全程不出现 scrollTop 赋值。
   */
  const trail = []
  const creep = async (direction, times, label) => {
    for (let index3 = 0; index3 < times; index3 += 1) {
      await wheel(direction * fine, view)
      const next = record(tag + ' 细搜' + label + '#' + index3, await inPage(MEASURE))
      if (!usable(next)) {
        return { done: 'broken', value: next }
      }
      value = next
      trail.push({ 方向: label, 步: index3, scrollTop: next.scrollTop, 块底边相对视口顶: 相对(next), 视口高: next.clientHeight })
      const judged = bandOk(next)
      if (judged.ok) {
        return { done: 'in', proof: judged.proof }
      }
    }
    return { done: 'out' }
  }
  let hunt = await creep(-1, 20, '上')
  if (hunt.done === 'broken') {
    return { ok: false, value: value, plan: plan, 细搜轨迹: trail, reason: '细搜往上时量不到标题或滚动层' }
  }
  if (hunt.done !== 'in') {
    hunt = await creep(1, 10, '下')
    if (hunt.done === 'broken') {
      return { ok: false, value: value, plan: plan, 细搜轨迹: trail, reason: '细搜往下时量不到标题或滚动层' }
    }
  }
  if (hunt.done === 'in') {
    return { ok: true, value: value, proof: hunt.proof, plan: plan, 目标与实测差: 差(value), 块底边相对视口顶: 相对(value), 细搜步数: trail.length }
  }
  // 定位不成的四个数原样交出去：目标 / 实测 / 差 / 当时块底边与视口高
  return {
    ok: false,
    value: value,
    plan: plan,
    目标: target,
    实测: value.scrollTop,
    差: 差(value),
    当时块底边相对视口顶: 相对(value),
    视口高: value.clientHeight,
    细搜轨迹: trail,
    reason: '目标 scrollTop=' + target + '，实测 ' + value.scrollTop + '（差 ' + 差(value) + '）；块底边相对视口顶 ' + 相对(value) + 'px，要求 >= ' + Math.round(view.height * BAND_EDGE) + 'px；粗定位 3 轮 + 细搜上 20 步下 10 步都没进区间',
  }
}
/**
 * 真滚轮把标题滚到「点得着」的位置，只判可命中、不要求钉住：折叠之后 .area 只剩 34px，
 * sticky 无块可钉、标题自己下来一截（上一遍 delta=-352）是正确行为，第二击（展开）
 * 就是要在这种位置上点 —— 所以它不能沿用第一击的钉住态前提。
 */
const scrollUntilHittable = async (view, tag) => {
  let last = null
  for (let step2 = 0; step2 < 16; step2 += 1) {
    const value = record(tag + ' 找可命中点#' + step2, await inPage(MEASURE))
    if (!usable(value)) {
      return { ok: false, value: value, reason: '量不到标题或滚动层' }
    }
    last = value
    if (value.hitInside === true) {
      return { ok: true, value: value, steps: step2 }
    }
    await wheel(value.titleTop < value.scrollerTop ? -Math.round(view.height * 0.3) : Math.round(view.height * 0.3), view)
  }
  return { ok: false, value: last, reason: '16 步真滚轮仍没让标题中心可命中' }
}
/**
 * 真点击标题：中心点每次点击之前现取（点击之后 React 重渲染，元素身份与位置都会变），
 * 点之前先确认那个点真命中标题 —— 命不中就判红带出当时 rect，绝不把「点歪了」当成「折叠坏了」。
 */
const clickTitle = async (tag, view) => {
  const found = await scrollUntilHittable(view, tag)
  const before = found.value
  const center = usable(before) ? before.titleCenter : null
  if (!found.ok || !center || typeof center.x !== 'number' || typeof center.y !== 'number') {
    check(tag + '：目标点命不中标题，不点击（判红带当时读数；这是点歪，不是折叠功能坏）', false, {
      reason: found.reason || '中心点缺失',
      titleTop: before && before.titleTop,
      titleBottom: before && before.titleBottom,
      scrollerTop: before && before.scrollerTop,
      center: before && before.titleCenter,
      原始读数: before,
    })
    return null
  }
  await clickAt(center)
  await sleep(450)
  const after = record(tag + ' 点击后', await inPage(MEASURE))
  return { before: before, after: after }
}
/**
 * 等流式彻底结束：shimmer 掉了（不再流式）且连续两次采样 scrollHeight 与 answerChars 都不再变。
 * 上一遍就是踩着还在播的 40 段答案点了折叠，答案在长的同时抵消掉 1350px，那条不变式当场必崩。
 * 间隔取 150ms 而不是字面「一帧」：mock 每 30ms 一片，16ms 的一帧正好会撞进两片之间的空档，
 * 把还在长的流式读成静止 —— 那正是这一条要防的事。
 */
const waitForStreamSettled = async (tag) => {
  const growth = []
  let prev = null
  for (let at = 0; at < 160; at += 1) {
    const value = await inPage(MEASURE)
    if (usable(value)) {
      growth.push({ chars: value.answerChars, scrollHeight: value.scrollHeight, shimmerOn: value.shimmerOn })
      if (value.shimmerOn === false && prev !== null && prev.scrollHeight === value.scrollHeight && prev.answerChars === value.answerChars && value.answerChars > 4) {
        return { ok: true, value: value, growth: growth.slice(-10), waited: at }
      }
      prev = value
    }
    await sleep(150)
  }
  return { ok: false, value: null, growth: growth.slice(-10), waited: 160 }
}

// ---------- 7. 开跑 ----------
console.log('【页面】' + PAGE)
const opened = await openFresh()
if (!opened.ready || !opened.ready.value || opened.ready.value.ta !== true) {
  await die('页面 40 秒没就绪：' + JSON.stringify(opened.ready))
}
if (!opened.doc || opened.doc.doc === 'none' || opened.doc.seeded !== true) {
  await die('不是新文档或 SEED 没装上：' + JSON.stringify(opened.doc))
}
if (!opened.onlyMock) {
  await die('服务商地址不是本地 mock，有真请求风险：' + JSON.stringify(opened.doc && opened.doc.providers))
}
if (opened.doc.theme !== 'system') {
  await die('主题偏好不是 system，判据 E 的 prefers-color-scheme 模拟会被手动偏好盖掉：' + opened.doc.theme)
}
check('新文档凭证 + 服务商只指本地 mock + 主题跟随系统', true, { doc: opened.doc.doc, providers: opened.doc.providers })

/**
 * 下面每一条用例都独立跑：上一条判红或炸了，下一条照跑；跑不了的标 skipped 并写原因。
 * 整段外面还有一层 try：任何没被 attempt 接住的异常都必须先落 JSON 再以非 0 退出
 * —— 判红可以，看不见红不行。
 */
let fatalError = null
try {
  // ===== 桌面：A（流式途中钉住）=====
  await attempt('桌面 A 流式途中钉住', async () => {
    const sent = record('桌面 发送结果', await sendMessage())
    const need = DESKTOP.height * 2
    /**
     * A 的取数窗口必须在思考还在流式途中：那时 .area 底边就贴在视口下沿，
     * 等答案写完再量，标题文案已经变成「已思考（用时 N 秒）」，测的就不是这一条了。
     * 判据：够长 + 流光还在（shimmerOn 是 .shimmer 那个 class 在不在，不看字样）。
     */
    const sample = await pollPage(
      'STREAMING_DESKTOP',
      MEASURE,
      'value && !value.none && value.areaHeight >= ' + need + ' && value.shimmerOn === true',
      45000,
      120
    )
    const value = record('桌面 A 读数', sample.value)
    phases.desktopFirst = value
    check(
      '前提：桌面思考块在流式途中就够长（.area 高度 >= 2 倍视口高 ' + need + 'px 且流光还在）',
      sample.waited && usable(value),
      {
        waited: sample.waited,
        height: value && value.areaHeight,
        need: need,
        shimmerOn: value && value.shimmerOn,
        titleText: value && value.titleText,
        thinkingChars: THINKING_FULL_CHARS,
        parts: THINKING_LIST.length,
        send: sent,
      }
    )
    if (!usable(value)) {
      markSkipped('桌面 A 钉住（含命中）', '流式途中没量到「够长且还在流式」的思考块：' + String((value && (value.none || value.__error)) || '没有读数').slice(0, 160))
      return
    }
    check('G 共存：消息行 computed contain 仍含 layout（不是拆掉上轮性能修复换来的）', /layout/.test(value.rowContain), {
      contain: value.rowContain,
    })
    check(
      '钉住的确实是思考标题（computed sticky / top 0 / 文案挂着流光 class）',
      value.sticky === 'sticky' && value.stickyTop === '0px' && value.shimmerOn === true,
      { position: value.sticky, top: value.stickyTop, zIndex: value.stickyZIndex, text: value.titleText }
    )
    /**
     * A 只管一件事：思考还在流式途中（shimmerOn）时标题贴在滚动层上沿且可命中 ——
     * 这就是用户要的「放在最上方，一直看得见」。这一瞬间 App 自己把这条消息顶在视口上沿
     * （实测 areaTop == scrollerTop、scrollTop 只有 128），areaAboveBy 天然为 0，
     * 拿 >8 硬判会把「本来就看得见」判红。「被顶上去之后仍钉住」是另一件事，由 B 条证。
     */
    check(
      'A 钉住（思考进行中）：|title.top - 滚动层 top| <= 2px 且标题可命中 —— 被顶起后仍钉住见 B 条，别把 A 当全部',
      value.shimmerOn === true && Math.abs(value.titleTop - value.scrollerTop) <= 2 && value.hitInside === true,
      {
        delta: Math.round((value.titleTop - value.scrollerTop) * 10) / 10,
        shimmerOn: value.shimmerOn,
        areaAboveBy: Math.round((value.scrollerTop - value.areaTop) * 10) / 10,
        titleTop: value.titleTop,
        titleTop: value.titleTop,
        scrollerTop: value.scrollerTop,
        titleText: value.titleText,
        scrollerClass: value.scrollerClass,
        距底只作信息: value.distanceToBottom,
      }
    )
    check('A 命中：elementFromPoint(标题中心) 落在标题内部（真看得见、真点得着）', value.hitInside === true, {
      center: value.titleCenter,
      hit: value.hitTag,
    })
    await shoot('thinking-sticky-follow-desktop.png', '桌面思考进行中的跟随态：看「正在思考」压在正文上面，以及下沿那条 1px 分隔线的轻重')
  })

  // ===== 桌面：D（钉住态真点击折叠 / 展开）=====
  await attempt('桌面 D 钉住态折叠', async () => {
    /**
     * 开跑前必须等流式彻底结束：上一遍就是踩着还在播的 40 段答案点折叠，答案在长的同时把折叠
     * 掉的高度抵消掉 1350px，那条不变式当场必崩。判据：shimmer 掉了 且 连续两次采样
     * scrollHeight 与 answerChars 都不再变；等不到就判红并把 answerChars 增长序列带进 JSON。
     */
    const settled = await waitForStreamSettled('桌面 D 折叠')
    check('桌面 D 折叠 前提：流式彻底结束（shimmer 掉 + 连续两次采样 scrollHeight / answerChars 都不变）', settled.ok, {
      answerChars: settled.value && settled.value.answerChars,
      scrollHeight: settled.value && settled.value.scrollHeight,
      等了几轮: settled.waited,
      采样尾部: settled.growth,
    })
    if (!settled.ok) {
      markSkipped('桌面 D 折叠（含展开）', '等不到流式静止，量到的会是活动中的量；answerChars 增长序列见上面那条 detail')
      return
    }
    const band = await driveToPinnedBand(DESKTOP, '桌面 D')
    if (!band.ok) {
      markSkipped('桌面 D 折叠（含展开）', band.reason)
      return
    }
    check(
      'D 前提：折叠前那一刻是钉住态（area 顶边在上沿之上、标题留在上沿、且可命中）',
      band.proof.pinned && band.value.hitInside === true,
      { areaAboveBy: band.proof.areaAboveBy, delta: band.proof.delta, hitInside: band.value.hitInside, text: band.value.titleText, 定位计划: band.plan, 目标与实测差: band.目标与实测差 }
    )
    const collapse = await clickTitle('桌面 D 第一次点击（折叠）', DESKTOP)
    if (!collapse || !usable(collapse.after)) {
      markSkipped('桌面 D 折叠断言（子节点 2→1 / 正文仍在 / 不跳）', '点击后没拿到可用读数：' + JSON.stringify(collapse && collapse.after).slice(0, 240))
      return
    }
    check('D 折叠：真点击后思考步骤卸载（.area 子节点 2 → 1）', collapse.before.areaChildren === 2 && collapse.after.areaChildren === 1, {
      before: collapse.before.areaChildren,
      after: collapse.after.areaChildren,
    })
    check('D 正文没丢：折叠后答案正文仍在且非空', collapse.after.answerExists === true && collapse.after.answerChars > 4, {
      charsAfter: collapse.after.answerChars,
      charsBefore: collapse.before.answerChars,
      answerTopBefore: collapse.before.answerTop,
      answerTopAfter: collapse.after.answerTop,
    })
    const scrollDrop = Math.round((collapse.before.scrollHeight - collapse.after.scrollHeight) * 10) / 10
    const areaDrop = Math.round((collapse.before.areaHeight - collapse.after.areaHeight) * 10) / 10
    /**
     * 「不跳」分两种情形，混成一条必然误判：折叠后内容仍比视口长 —— 总高度减量该等于块高减量；
     * 折叠后内容比视口短 —— scrollTop 被浏览器夹到合法最大值（上一遍 480 → 0、差 308 就是这么来的），
     * 这时该判的是「只被夹到 min(折叠前 scrollTop, scrollHeight - clientHeight)，没有额外乱跳」。
     */
    const afterRange = collapse.after.scrollHeight - collapse.after.clientHeight
    const clamped = !(afterRange > 0)
    if (!clamped) {
      check('D 不跳（折叠后仍可滚）：滚动层总高度减少量与 .area 高度减少量相差 <= 2px（只有思考块被摘掉）', Math.abs(scrollDrop - areaDrop) <= 2, {
        clamped: false,
        scrollHeightDrop: scrollDrop,
        areaHeightDrop: areaDrop,
        scrollTopBefore: collapse.before.scrollTop,
        scrollTopAfter: collapse.after.scrollTop,
        // 用户点了折叠，下方内容本就该上移整块思考高度：这个数只作信息位，不为它写任何特例
      })
    } else {
      const legalMax = Math.max(0, afterRange)
      const expected = Math.min(Number(collapse.before.scrollTop || 0), legalMax)
      check('D 不跳（折叠后被夹动）：scrollTop 只允许被夹到 min(折叠前 scrollTop, scrollHeight - clientHeight)，误差 <= 2px', Math.abs(Number(collapse.after.scrollTop || 0) - expected) <= 2, {
        clamped: true,
        scrollTopBefore: collapse.before.scrollTop,
        scrollTopAfter: collapse.after.scrollTop,
        合法上限: legalMax,
        应停在: expected,
        scrollHeightDrop: scrollDrop,
        areaHeightDrop: areaDrop,
        差值只作信息: Math.round((scrollDrop - areaDrop) * 10) / 10,
        answerTopShift: Math.round((Number(collapse.after.answerTop || 0) - Number(collapse.before.answerTop || 0)) * 10) / 10,
      })
    }
    // 第二击（展开）：折叠后 .area 只剩 34px，sticky 无块可钉、标题自己下来一截是正确行为，
    // 所以这一击只要求「点得着」，不沿用第一击的钉住态前提；坐标也是点前现取的。
    const expand = await clickTitle('桌面 D 第二次点击（展开）', DESKTOP)
    if (!expand || !usable(expand.after)) {
      markSkipped('桌面 D 展开回 2 个子节点', '第二次点击后没拿到可用读数：' + JSON.stringify(expand && expand.after).slice(0, 240))
      return
    }
    check('D 反悔：再点一次思考步骤重新展开（子节点回到 2）', expand.after.areaChildren === 2, {
      areaChildren: expand.after.areaChildren,
      areaHeight: expand.after.areaHeight,
    })
    check(
      'D 折叠展开都没把钉住本身弄坏（computed 仍 sticky / top 0，且标题仍可命中）',
      expand.after.sticky === 'sticky' && expand.after.stickyTop === '0px' && expand.after.hitInside === true,
      { position: expand.after.sticky, top: expand.after.stickyTop, hitInside: expand.after.hitInside, delta: Math.round((expand.after.titleTop - expand.after.scrollerTop) * 10) / 10 }
    )
  })

  /** B / C：真滚轮往下滚，先看「块还在视口内时是否一直钉住」，再看「顶出去就跟着走」 */
  const runScrollPhase = async (view, tag) => {
    const samples = []
    let released = false
    let steps = 0
    const step = Math.round(view.height * 0.3)
    // 步数不写死：第一步先量「块底边离滚动层上沿还有多远 + 一屏余量」，按 0.3 屏一步给够（上限 200 步）
    let maxSteps = 200
    let plan = null
    while (steps < maxSteps) {
      const value = record(tag + ' B/C 采样#' + steps, await inPage(MEASURE))
      if (!usable(value)) {
        markSkipped(tag + ' B 真滚轮下滚仍钉住', '第 ' + steps + ' 步量不到标题或滚动层：' + String((value && (value.none || value.__error)) || value).slice(0, 160))
        return samples
      }
      samples.push({
        step: steps,
        delta: Math.round((value.titleTop - value.scrollerTop) * 10) / 10,
        areaTop: value.areaTop,
        areaBottom: value.areaBottom,
        scrollerTop: value.scrollerTop,
        titleTop: value.titleTop,
        titleBottom: value.titleBottom,
        areaAboveBy: Math.round((value.scrollerTop - value.areaTop) * 10) / 10,
        hitInside: value.hitInside,
        scrollTop: value.scrollTop,
        areaVisible: value.areaBottom > value.scrollerTop + 2,
      })
      if (value.areaBottom <= value.scrollerTop + 2) {
        released = true
        break
      }
      if (steps === 0) {
        const need = Math.max(0, Math.ceil((value.areaBottom - value.scrollerTop + value.clientHeight) / step))
        maxSteps = Math.min(200, need + 3)
        plan = { 还需滚: Math.round(value.areaBottom - value.scrollerTop), 每步: step, 计划步数: maxSteps, 视口高: value.clientHeight, scrollHeight: value.scrollHeight }
        record(tag + ' C 滚轮计划', plan)
      }
      await wheel(step, view)
      steps += 1
    }
    const inside = samples.filter((item) => item.areaVisible)
    // areaAboveBy > 8 是「这块确实被顶上去了」的证据：没有它，delta <= 2 与「页面正好停在顶部」无法区分
    const bad = inside.filter((item) => Math.abs(item.delta) > 2 || item.hitInside !== true || item.areaAboveBy <= 8)
    check(tag + ' B 被顶起后仍钉住：块还在视口内时每个采样 areaAboveBy > 8 且 |delta| <= 2 且可命中', inside.length >= 2 && bad.length === 0, {
      合格样本: inside.length,
      不合格: bad.length,
      不合格明细: bad.slice(0, 4),
      全部采样: samples,
    })
    if (!released) {
      const last = samples[samples.length - 1]
      check(tag + ' C 顶到脱离：' + maxSteps + ' 步真滚轮内没让思考块整块滚出顶部（观察不到脱离阶段）', false, {
        steps: steps,
        maxSteps: maxSteps,
        plan: plan,
        当时块底边: last && last.areaBottom,
        当时滚动层顶: last && last.scrollerTop,
        说明: "块底边还在滚动层上沿之下就是没滚到头；若同档那条「答案区够长」前提也判红，是 mock 答案太短，不是钉住失效",
      })
      return samples
    }
    const out = record(tag + ' C 脱离后', await inPage(MEASURE))
    if (!usable(out)) {
      markSkipped(tag + ' C 顶到脱离', '脱离之后量不到标题或滚动层：' + String((out && (out.none || out.__error)) || out).slice(0, 160))
      return samples
    }
    check(tag + ' C 顶到脱离：整块滚出顶部后 title.bottom <= 滚动层 top（跟着走，不悬着）且命中不到标题', out.titleBottom <= out.scrollerTop + 1 && out.hitInside === false, {
      titleBottom: out.titleBottom,
      scrollerTop: out.scrollerTop,
      areaBottom: out.areaBottom,
      hitInside: out.hitInside,
      hit: out.hitTag,
      steps: steps,
    })
    return samples
  }

  // ===== 桌面：B / C =====
  await attempt('桌面 B/C 真滚轮下滚与顶到脱离', async () => {
    const band = await driveToPinnedBand(DESKTOP, '桌面 B/C')
    if (!band.ok) {
      markSkipped('桌面 B 真滚轮下滚仍钉住', band.reason)
      markSkipped('桌面 C 顶到脱离', '与 B 同一个出发区间没找到，滚轮没开跑')
      return
    }
    check('桌面 C 前提：思考块之下的内容 >= 一屏高（「整块顶出去」是可达状态；不够就是 mock 答案太短，不是实现问题）', band.value.spaceBelowArea >= band.value.clientHeight, {
      spaceBelowArea: band.value.spaceBelowArea,
      clientHeight: band.value.clientHeight,
      areaHeight: band.value.areaHeight,
      answerChars: band.value.answerChars,
      scrollHeight: band.value.scrollHeight,
      定位计划: band.plan,
    })
    await runScrollPhase(DESKTOP, '桌面')
  })

  /** 主题：翻 prefers-color-scheme 让应用自己的 theme.ts 切深浅色（不写 DOM、不重载） */
  const themeCheck = async (value) => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: value }] })
    await sleep(800)
    const shot = record('桌面 E ' + value, await inPage(MEASURE))
    const doc = await inPage(READ_DOC)
    if (!usable(shot)) {
      markSkipped('桌面 E ' + value + ' 标题底色', '量不到标题或滚动层：' + String((shot && (shot.none || shot.__error)) || shot).slice(0, 160))
      return
    }
    check('桌面 E ' + value + '：标题背景 alpha === 1（不透明，压得住下面滚过去的正文）', shot.titleBgAlpha === 1, {
      titleBg: shot.titleBg,
      alpha: shot.titleBgAlpha,
      bodyDarkClass: doc.dark,
    })
    check('桌面 E ' + value + '：标题背景与底色同源（等于 --dsw-alias-bg-base，也等于身后最近的不透明祖先）', String(shot.titleBg) === String(shot.tokenBg) && String(shot.titleBg) === String(shot.behindBg), {
      titleBg: shot.titleBg,
      tokenBg: shot.tokenBg,
      behindBg: shot.behindBg,
    })
  }

  // ===== 桌面：E 深浅色 =====
  await attempt('桌面 E 主题两态', async () => {
    await themeCheck('dark')
    await themeCheck('light')
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  })

  // ===== 移动端 375x667 触屏：A / B / C 各跑一遍（断点里滚动层从 .container 换成 .scroll）=====
  await attempt('移动端 A 流式途中钉住', async () => {
    await setView(MOBILE)
    await sleep(700)
    record('移动端 发送结果', await sendMessage())
    const need = MOBILE.height * 2
    const sample = await pollPage(
      'STREAMING_MOBILE',
      MEASURE,
      'value && !value.none && value.areaHeight >= ' + need + ' && value.shimmerOn === true',
      45000,
      120
    )
    const value = record('移动端 A 读数', sample.value)
    phases.mobileFirst = value
    check('前提：移动端思考块在流式途中就够长（.area 高度 >= 2 倍视口高 ' + need + 'px 且流光还在）', sample.waited && usable(value), {
      waited: sample.waited,
      height: value && value.areaHeight,
      need: need,
      shimmerOn: value && value.shimmerOn,
      titleText: value && value.titleText,
    })
    if (!usable(value)) {
      markSkipped('移动端 A 钉住（含命中 / 共存）', '流式途中没量到「够长且还在流式」的思考块：' + String((value && (value.none || value.__error)) || '没有读数').slice(0, 160))
      return
    }
    check('F A 移动端钉住（思考进行中）：|title.top - 滚动层 top| <= 2px 且可命中（滚动层是断点里那一层）—— 被顶起后仍钉住见移动端 B 条', value.shimmerOn === true && Math.abs(value.titleTop - value.scrollerTop) <= 2 && value.hitInside === true, {
      delta: Math.round((value.titleTop - value.scrollerTop) * 10) / 10,
      shimmerOn: value.shimmerOn,
      areaAboveBy: Math.round((value.scrollerTop - value.areaTop) * 10) / 10,
      scrollerClass: value.scrollerClass,
      viewportHeight: value.viewportHeight,
      距底只作信息: value.distanceToBottom,
    })
    check('F A 移动端命中：标题中心可命中（375 宽触屏下也没被正文盖住）', value.hitInside === true, { center: value.titleCenter, hit: value.hitTag })
    check('F G 移动端共存：消息行 computed contain 仍含 layout', /layout/.test(value.rowContain), { contain: value.rowContain })
    await shoot('thinking-sticky-follow-mobile.png', '移动端 375x667 思考进行中的跟随态：同上，看压在正文上面与下沿 1px 线的轻重')
  })

  await attempt('移动端 B/C 真滚轮下滚与顶到脱离', async () => {
    // 移动端滚轮也要在流式静止之后开跑，否则是在跟自动跟随抢滚动条，B/C 的读数没有意义
    const settled = await waitForStreamSettled('移动端 B/C')
    check('移动端 B/C 前提：流式彻底结束（shimmer 掉 + 连续两次采样 scrollHeight / answerChars 都不变）', settled.ok, {
      answerChars: settled.value && settled.value.answerChars,
      等了几轮: settled.waited,
      采样尾部: settled.growth,
    })
    const band = await driveToPinnedBand(MOBILE, '移动端 B/C')
    if (!band.ok) {
      markSkipped('移动端 B 真滚轮下滚仍钉住', band.reason)
      markSkipped('移动端 C 顶到脱离', '与 B 同一个出发区间没找到，滚轮没开跑')
      return
    }
    check('移动端 C 前提：思考块之下的内容 >= 一屏高（375 宽的断点下同样要可达）', band.value.spaceBelowArea >= band.value.clientHeight, {
      spaceBelowArea: band.value.spaceBelowArea,
      clientHeight: band.value.clientHeight,
      areaHeight: band.value.areaHeight,
      answerChars: band.value.answerChars,
      定位计划: band.plan,
    })
    await runScrollPhase(MOBILE, '移动端')
  })
} catch (error) {
  fatalError = {
    message: String((error && error.message) || error),
    stack: String((error && error.stack) || '').split(EOL).slice(0, 10).join(EOL),
  }
  console.log('主流程异常（已落 JSON 后以非 0 退出）：' + fatalError.message)
  console.log(fatalError.stack)
}

// ---------- 8. 收尾：无论跑到哪一步、有没有炸，都落盘 ----------
const failed = checks.filter((item) => !item.ok)
const skipped = checks.filter((item) => item.skipped)
writeResult({
  fatal: fatalError,
  config: {
    chunkMs: CHUNK_MS,
    thinkingParts: THINKING_LIST.length,
    thinkingChars: THINKING_FULL_CHARS,
    answerParts: ANSWER_LIST.length,
    desktop: DESKTOP,
    mobile: MOBILE,
    form: FORM,
  },
  requests: mockLog.length,
})
console.log(EOL + '判据：共 ' + checks.length + ' 条，通过 ' + (checks.length - failed.length) + ' 条，未通过 ' + failed.length + ' 条（其中标 skipped ' + skipped.length + ' 条）')
for (const item of failed) {
  console.log('  未通过' + (item.skipped ? '（skipped）' : '') + '：' + item.name)
}
if (fatalError) {
  console.log('  异常：' + fatalError.message)
}
console.log('结果：' + RESULT_PATH)
closeAll()
const cleanup = await removeProfile()
console.log('user-data-dir：' + (cleanup.kept ? '按要求保留 ' : cleanup.removed ? '已删除 ' : '删除失败，手动删 ') + cleanup.dir)
process.exit(failed.length === 0 && !fatalError ? 0 : 1)
