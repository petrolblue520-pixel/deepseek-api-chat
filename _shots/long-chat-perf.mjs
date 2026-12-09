/**
 * 长对话「发完消息、等回答那段时间卡顿」定位探针（第一步：只测不改，产品码一行没动）
 *
 * 用法（项目根目录，指挥官自己跑）：
 *   node _shots/long-chat-perf.mjs                   # 默认打单文件网页版（file://）
 *   node _shots/long-chat-perf.mjs --form=dist      # 打局域网 dist（http://127.0.0.1:9741）
 *   node _shots/long-chat-perf.mjs --page=<url>     # 换页面（比如 dev 包：函数名没被压缩，归因能落到组件名）
 *   node _shots/long-chat-perf.mjs --counts=40,160,400 --repeat=3 --chunkMs=45 --chunks=140
 *   node _shots/long-chat-perf.mjs --check=1        # 只跑三道源码自检，不起浏览器
 *   node _shots/long-chat-perf.mjs --keep-profile=1 # 保留 user-data-dir（默认跑完删掉）
 *   node _shots/long-chat-perf.mjs --raw-profile=1  # 每幕另存一份原始 CDP Profile
 *   node _shots/long-chat-perf.mjs --window=150     # 产品当前只渲染末尾多少条（MESSAGE_WINDOW_SIZE），行数硬判用它
 *
 * 三档历史长度（默认 40 / 160 / 400 条真内容：长段落 + 行内与块级公式 + 代码块 + 至少一条带图片附件卡），
 * 每档各发一条消息走完整流式回答。判据是**放大比**（最大 N ÷ 最小 N），绝对值只作参考；
 * 每档跑 --repeat 次（默认 3）取中位数，并给出 min / max / 变异系数。
 *
 * 每档给的数：
 *   1 打开该会话首屏：点击 → 消息行挂满（页面内 rAF 判定，不把 CDP 往返算进去）+ 期间长任务 + 布局/样式/脚本耗时 + DOM 规模
 *   2 发送 → 第一个字出现：页面内 keydown(Enter) → 最后一条回答的 .ds-markdown 首次有文字
 *   3 每个 chunk：到达 → 落帧延迟 p50/p95/max（+ 逐 chunk 原始数）与整段流式的每 chunk 平均主线程/布局/样式/脚本耗时
 *   4 等回答期间的长任务数、最长长任务、长任务占空比、帧间隔 p50/p95/max
 *   5 流式期间打字延迟（CDP 真按键；页面内记 keydown → 输入框值真变样的那一帧）+ 发送前的空闲打字基线
 *   6 CDP Profiler 自耗时归因（函数名 + 文件:行；单文件产物是压缩名，要组件名请用 --page 打 dev 包）
 *
 * 防假绿：
 *   (a) 起浏览器之前三道源码自检：TDZ 先用后声明 / ASI 换行陷阱 / 页面侧函数只能经 inPage、pollPage 进页面
 *   (b) 每幕 about:blank 重载 + window.__probeDoc 随机号确认是新文档，并确认 SEED 装的 window.__perf 在
 *   (c) 硬判「历史条数真注进去了」：IndexedDB 回读条数 == N，DOM 消息行数 == 预期（含窗口截断与「更早」入口行）
 *   (d) 逐 chunk、逐帧、逐长任务的原始数据全留在 _shots/long-chat-perf-result.json
 *
 * 全程只连本地 mock SSE（服务商 baseUrl 写死 127.0.0.1，注入前先断言一遍），不发真请求、不碰真实 Key、绝不碰系统剪贴板。
 * 端口：CDP 9731 / dist 静态站 9741 / mock 9742（避开 9271 9451 9571 9581 9591 9631 9632 9633 9711 9721 9917 9951 9961 9975 9985 9995 8124）。
 */
import { spawn } from 'node:child_process'
import fs, { existsSync, writeFileSync } from 'node:fs'
import zlib from 'node:zlib'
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
const CDP_PORT = Number(argOf('cdp', 9731))
const MOCK_PORT = Number(argOf('mock', 9742))
const STATIC_PORT = Number(argOf('static', 9741))
const FORM = argOf('form', 'single')
const CHECK_ONLY = argOf('check', '') === '1'
const KEEP_PROFILE = argOf('keep-profile', '') === '1'
const COUNTS = String(argOf('counts', '40,160,400'))
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0)
const REPEAT = Math.max(1, Number(argOf('repeat', '3')))
const CHUNKS = Math.max(8, Number(argOf('chunks', '140')))
const CHUNK_MS = Math.max(1, Number(argOf('chunkMs', '45')))
const TYPING_KEYS = Math.max(2, Number(argOf('typingKeys', '8')))
const WINDOW_SIZE = Number(argOf('window', '150'))
const RAW_PROFILE = argOf('raw-profile', '') === '1'
const CPU_THROTTLE = Math.max(1, Number(argOf('cpu', '1')))
/** 探针自耗对照幕的空跑时长：不发请求，同样的观察者与帧记录器 */
const IDLE_MS = Math.max(2000, Number(argOf('idleMs', '8000')))
const VIEW = argOf('viewport', 'desktop') === 'mobile'
  ? { name: 'mobile', width: 390, height: 844, mobile: true, touch: true, dsf: 3 }
  : { name: 'desktop', width: 1280, height: 800, mobile: false, touch: false, dsf: 1 }
const stamp = Date.now()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const PAGE = argOf(
  'page',
  FORM === 'dist'
    ? 'http://127.0.0.1:' + STATIC_PORT + '/index.html'
    : pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
)
const TITLE_PREFIX = '长对话性能探针-'
/** 页面侧全局的样子：Node 侧回调里出现它就是走错门 */
const PAGE_SIDE = /\b(?:document|window|indexedDB|localStorage|navigator|location)\s*\./

// ---------- 0. 三道源码自检（起浏览器之前，抄 pdf-pages-e2e 那三段） ----------
const innermostCallOf = (text, index) => {
  let depth = 0
  for (let i = index - 1; i >= 0; i -= 1) {
    const char = text[i]
    if (char === String.fromCharCode(41)) {
      depth += 1
    } else if (char === String.fromCharCode(40)) {
      if (depth === 0) {
        const before = text.slice(Math.max(0, i - 32), i).trimEnd()
        const hit = /([A-Za-z0-9_$.]*)$/.exec(before)
        return hit ? hit[1] : String()
      }
      depth -= 1
    }
  }
  return String()
}
/** 页面侧函数（名字全大写）只允许出现在 inPage(...) / pollPage(...) 的参数位上 */
const auditPageSideCalls = () => {
  const self = fs.readFileSync(new URL(import.meta.url), 'utf8')
  const rows = self.split(EOL)
  const closing = String.fromCharCode(125)
  const names = []
  rows.forEach((line, at) => {
    const def = /^const ([A-Z][A-Z0-9_]*) = (?:async )?[(]/.exec(line)
    if (!def) {
      return
    }
    let body = line
    for (let i = at + 1; i < rows.length; i += 1) {
      body += EOL + rows[i]
      const trimmed = rows[i].trim()
      if (trimmed.charAt(0) === closing || trimmed === String.fromCharCode(125, 41)) {
        break
      }
    }
    if (PAGE_SIDE.test(body) || body.indexOf('createImageBitmap') >= 0 || body.indexOf('fetch(') >= 0) {
      names.push(def[1])
    }
  })
  const bad = []
  let checked = 0
  names.forEach((name) => {
    const finder = new RegExp('(?<![A-Za-z0-9_$.])' + name + '(?![A-Za-z0-9_$])', 'g')
    let match = finder.exec(self)
    while (match) {
      const line = self.slice(0, match.index).split(EOL).length
      const row = String(rows[line - 1] || '')
      const isDefinition = row.indexOf('const ' + name + ' = ') === 0
      const isComment = row.trim().charAt(0) === '*' || row.trim().indexOf('//') === 0
      if (!isDefinition && !isComment) {
        checked += 1
        const caller = innermostCallOf(self, match.index)
        if (caller !== 'inPage' && caller !== 'pollPage') {
          bad.push(name + ' 在第 ' + line + ' 行被 ' + (caller || '不在任何调用里') + ' 拿着，没走 inPage/pollPage')
        }
      }
      match = finder.exec(self)
    }
  })
  return { names, checked, bad }
}
/** 把字符串与注释挖成空格（长度与行号不变），免得把注释里提到的名字当成引用 */
const scrubSource = (text) => {
  const QUOTE = String.fromCharCode(39)
  const DQUOTE = String.fromCharCode(34)
  const BACKTICK = String.fromCharCode(96)
  const SLASH = String.fromCharCode(47)
  const STAR = String.fromCharCode(42)
  const out = []
  let state = 'code'
  for (const line of text.split(EOL)) {
    let buffer = String()
    let i = 0
    while (i < line.length) {
      const char = line[i]
      const next = line[i + 1]
      if (state === 'code') {
        if (char === SLASH && next === SLASH) {
          state = 'line'
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        if (char === SLASH && next === STAR) {
          state = 'block'
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        if (char === QUOTE || char === DQUOTE || char === BACKTICK) {
          state = char === QUOTE ? 'sq' : char === DQUOTE ? 'dq' : 'tq'
          buffer += String.fromCharCode(32)
          i += 1
          continue
        }
        buffer += char
        i += 1
        continue
      }
      if (state === 'line') {
        buffer += String.fromCharCode(32)
        i += 1
        continue
      }
      if (state === 'block') {
        if (char === STAR && next === SLASH) {
          state = 'code'
          buffer += String.fromCharCode(32, 32)
          i += 2
          continue
        }
        buffer += String.fromCharCode(32)
        i += 1
        continue
      }
      if (char === String.fromCharCode(92)) {
        buffer += String.fromCharCode(32, 32)
        i += 2
        continue
      }
      const closer = state === 'sq' ? QUOTE : state === 'dq' ? DQUOTE : BACKTICK
      if (char === closer) {
        state = 'code'
      }
      buffer += String.fromCharCode(32)
      i += 1
    }
    if (state === 'line') {
      state = 'code'
    }
    out.push(buffer)
  }
  return out.join(EOL)
}
const parenDepthOf = (text) => {
  let depth = 0
  for (const char of text) {
    if (char === String.fromCharCode(40)) {
      depth += 1
    } else if (char === String.fromCharCode(41)) {
      depth -= 1
    }
  }
  return depth
}
const lineUsesName = (text, name) => {
  const finder = new RegExp('(?<![A-Za-z0-9_$.])' + name + '(?![A-Za-z0-9_$])', 'g')
  let match = finder.exec(text)
  while (match) {
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + name.length)
    const isPropertyKey = after.charAt(after.search(/[^ ]/)) === String.fromCharCode(58)
    const isParameterSlot = /[({]$/.test(before.trimEnd()) && parenDepthOf(before) >= 2
    if (!isPropertyKey && !isParameterSlot) {
      return true
    }
    match = finder.exec(text)
  }
  return false
}
const bindingNamesBefore = (unitRows, limitOffset) => {
  const names = new Set()
  for (let offset = 0; offset < limitOffset; offset += 1) {
    const text = unitRows[offset]
    const finder = new RegExp('(?<![A-Za-z0-9_$.])([A-Za-z0-9_$]+)(?![A-Za-z0-9_$])', 'g')
    let match = finder.exec(text)
    while (match) {
      const before = text.slice(0, match.index)
      if (/[({]$/.test(before.trimEnd()) && parenDepthOf(before) >= 2) {
        names.add(match[1])
      }
      match = finder.exec(text)
    }
  }
  return names
}
/** const / let 在同一个顶层单元内被先用后声明 → 判红（node --check 抓不到，进了浏览器才炸） */
const auditBlockScopedUses = () => {
  const self = fs.readFileSync(new URL(import.meta.url), 'utf8')
  const rows = scrubSource(self).split(EOL)
  const starts = []
  rows.forEach((line, at) => {
    if (/^[^ ]/.test(line)) {
      starts.push(at)
    }
  })
  let functions = 0
  let declared = 0
  let skippedMulti = 0
  let skippedShadow = 0
  const bad = []
  starts.forEach((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : rows.length
    const unit = rows.slice(start, end)
    const body = unit.join(EOL)
    if (body.indexOf('=>') < 0 && body.indexOf('function') < 0) {
      return
    }
    functions += 1
    const places = new Map()
    unit.forEach((line, offset) => {
      const text = line.trim()
      const hit = /^(?:const|let)[ ]+([A-Za-z0-9_$]+)/.exec(text)
      if (!hit || hit[1].charAt(0) === String.fromCharCode(91) || text.indexOf('for ') === 0) {
        return
      }
      const list = places.get(hit[1]) || []
      list.push(start + offset)
      places.set(hit[1], list)
    })
    places.forEach((lines, name) => {
      declared += 1
      if (lines.length > 1) {
        skippedMulti += 1
        return
      }
      if (lines.length > 0 && bindingNamesBefore(unit, lines[0] - start).has(name)) {
        skippedShadow += 1
        return
      }
      for (let offset = 0; offset < lines[0] - start; offset += 1) {
        if (lineUsesName(unit[offset], name)) {
          bad.push(name + ' 在第 ' + (start + offset + 1) + ' 行就被用了，可它是第 ' + (lines[0] + 1) + ' 行才声明的（同一个顶层单元内先用后声明）')
          break
        }
      }
    })
  })
  return { functions, declared, skippedMulti, skippedShadow, bad }
}
/** 无分号风格下「上一行是完整表达式 + 下一行以 [ ( 反引号 + - 开头」会被读成下标或调用 → 判红 */
const auditAsiHazards = () => {
  const self = scrubSource(fs.readFileSync(new URL(import.meta.url), 'utf8')).split(EOL)
  const bad = []
  let inComment = false
  self.forEach((line, at) => {
    const trimmed = line.trim()
    if (inComment) {
      if (trimmed.indexOf(String.fromCharCode(42, 47)) >= 0) {
        inComment = false
      }
      return
    }
    if (trimmed.indexOf(String.fromCharCode(47, 42)) === 0) {
      inComment = trimmed.indexOf(String.fromCharCode(42, 47)) < 0
      return
    }
    if (at === 0 || trimmed.length === 0) {
      return
    }
    const previous = self[at - 1].trimEnd()
    if (previous.length === 0) {
      return
    }
    const tail = previous.charAt(previous.length - 1)
    const endsComplete = /[A-Za-z0-9_$)\]}]/.test(tail)
    const first = trimmed.charAt(0)
    const startsContinuation =
      first === String.fromCharCode(91) ||
      first === String.fromCharCode(40) ||
      first === String.fromCharCode(96) ||
      first === String.fromCharCode(43) ||
      first === String.fromCharCode(45)
    if (endsComplete && startsContinuation) {
      bad.push('第 ' + (at + 1) + ' 行以 ' + first + ' 开头，可上一行（第 ' + at + ' 行）是完整表达式，会被读成下标或调用')
    }
  })
  return { bad }
}
const sideAudit = auditPageSideCalls()
const tdzAudit = auditBlockScopedUses()
if (tdzAudit.bad.length) {
  console.log('TDZ 先用后声明，探针直接退出：')
  tdzAudit.bad.forEach((line) => console.log('  ' + line))
  process.exit(1)
}
console.log('TDZ 自查：' + tdzAudit.functions + ' 个含函数的顶层单元、' + tdzAudit.declared + ' 条 const/let（同名多次跳过 ' + tdzAudit.skippedMulti + '、形参遮蔽跳过 ' + tdzAudit.skippedShadow + '），0 处先用后声明')
const asiAudit = auditAsiHazards()
if (asiAudit.bad.length) {
  console.log('ASI 隐患（无分号风格下会被读成下标/调用），探针直接退出：')
  asiAudit.bad.forEach((line) => console.log('  ' + line))
  process.exit(1)
}
console.log('ASI 自查：0 处「上一行完整表达式 + 下一行以 [ ( 反引号 + - 开头」')
if (sideAudit.bad.length) {
  console.log('页面侧函数送错门，探针不起浏览器直接退出：')
  sideAudit.bad.forEach((line) => console.log('  ' + line))
  process.exit(1)
}
console.log('自检：页面侧函数 ' + sideAudit.names.length + ' 个、非定义处引用 ' + sideAudit.checked + ' 处，全部经 inPage / pollPage')

// ---------- 1. 真内容模板（历史消息与流式回答）+ 一张真 PNG ----------
const BSL = String.fromCharCode(92)
const PARAGRAPH = '这一段用来说明流式渲染每次重算都要付的代价：解析器要从头扫到尾，重建整棵语法树，再把每段文本、每个公式、每个代码块重新生成一次节点，父组件跟着一起走一遍协调，浏览器还要重算这一段的高度。'
const MATHS = [
  'E=mc' + String.fromCharCode(94) + '2',
  BSL + 'sigma' + String.fromCharCode(94) + '2 = ' + BSL + 'frac{1}{n}' + BSL + 'sum (x_i - ' + BSL + 'mu)' + String.fromCharCode(94) + '2',
  BSL + 'nabla' + BSL + 'cdot ' + BSL + 'mathbf{B} = 0',
  BSL + 'frac{' + BSL + 'partial u}{' + BSL + 'partial t} + u' + BSL + 'frac{' + BSL + 'partial u}{' + BSL + 'partial x} = 0',
  BSL + 'oint_C ' + BSL + 'mathbf{F}' + BSL + 'cdot d' + BSL + 'mathbf{r} = ' + BSL + 'iint_S (' + BSL + 'nabla' + BSL + 'times ' + BSL + 'mathbf{F})' + BSL + 'cdot d' + BSL + 'mathbf{S}',
]
const CODE_SNIPPET = [
  'const flush = (rows) => {',
  '  const out = new Map()',
  '  for (const row of rows) {',
  '    const hit = out.get(row.id)',
  '    out.set(row.id, hit === undefined ? row.value : hit + row.value)',
  '  }',
  '  return out',
  '}',
].join(EOL)
const FENCE = String.fromCharCode(96).repeat(3)
/** 历史回答：每 2 条一个行内公式、每 7 条一个块级公式、每 4 条一个代码块，其余是长段落 */
const historyAnswer = (index) => {
  const rows = [PARAGRAPH + PARAGRAPH.slice(0, 60)]
  if (index % 2 === 1) {
    rows.push('', '公式举例 $' + MATHS[index % MATHS.length] + '$，这一条走 KaTeX 行内渲染。')
  }
  if (index % 7 === 3) {
    rows.push('', '$$' + MATHS[(index + 1) % MATHS.length] + '$$')
  }
  if (index % 4 === 2) {
    rows.push('', '代码：', '', FENCE + 'javascript', CODE_SNIPPET, FENCE)
  }
  rows.push('', '小结：这是第 ' + index + ' 条历史回答，长度与真对话里的中等回答相当。')
  return rows.join(EOL)
}
const historyQuestion = (index) => '探针提问 ' + index + '：请把' + PARAGRAPH.slice(0, 24) + '这件事讲清楚，第 ' + index + ' 次。'
/** 流式回答全文（三档完全一样，只有历史条数不同）：标题 + 长段落 + 行内公式 + 块级公式 + 列表 + 代码块 */
const ANSWER_FULL = [
  '## 探针回答',
  '',
  PARAGRAPH + PARAGRAPH,
  '',
  '行内公式 $' + MATHS[2] + '$ 与 $' + MATHS[4] + '$ 每次放行都跟着重排一次。',
  '',
  '$$' + MATHS[1] + '$$',
  '',
  '- 第一条：整份历史每帧都要被遍历一遍',
  '- 第二条：只有正在流式的这条内容在变长',
  '',
  '代码块：',
  '',
  FENCE + 'javascript',
  CODE_SNIPPET,
  FENCE,
  '',
  PARAGRAPH + PARAGRAPH + PARAGRAPH,
].join(EOL)
const splitParts = (text, count) => {
  const size = Math.max(1, Math.ceil(text.length / count))
  const rows = []
  for (let i = 0; i < text.length; i += size) {
    rows.push(text.slice(i, i + size))
  }
  return rows
}
const ANSWER_PARTS = splitParts(ANSWER_FULL, CHUNKS)
/** 自己拼一张合法 1×1 PNG（不靠硬记的 base64）：历史里那条附件卡的原件，只走本机 IndexedDB */
const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let k = 0; k < 8; k += 1) {
      crc = crc % 2 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}
const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
const makePng = () => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = zlib.deflateSync(Buffer.from([0, 40, 120, 200, 255]))
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', raw), pngChunk('IEND', Buffer.alloc(0))])
}
const PNG = makePng()
const PNG_BASE64 = PNG.toString('base64')

// ---------- 2. 本地 mock 服务商（OpenAI 兼容 + Anthropic 同端口）+ 可选 dist 静态站 ----------
const log = []
let chunkTrace = []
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
    let parsed = null
    try {
      parsed = JSON.parse(raw.toString('utf8'))
    } catch (error) {
      parsed = null
    }
    const rows = parsed && Array.isArray(parsed.messages) ? parsed.messages : []
    log.push({
      url: req.url,
      bytes: raw.length,
      at: Date.now(),
      messages: rows.length || null,
      promptChars: rows.reduce((sum, item) => sum + String(typeof item.content === 'string' ? item.content : JSON.stringify(item.content || '')).length, 0),
    })
    if (String(req.url).includes('/chat/completions')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const line = (obj) => res.write('data: ' + JSON.stringify(obj) + EOL + EOL)
      line({ id: 'c1', model: PROVIDER.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      for (const part of ANSWER_PARTS) {
        await sleep(CHUNK_MS)
        chunkTrace.push({ at: Date.now(), chars: part.length })
        line({ id: 'c1', choices: [{ index: 0, delta: { content: part } }] })
      }
      line({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      line({ id: 'c1', choices: [], usage: { prompt_tokens: 4000, completion_tokens: 600 } })
      res.write('data: [DONE]' + EOL + EOL)
      res.end()
      return
    }
    if (String(req.url).includes('/v1/messages')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const frame = (name, obj) => res.write('event: ' + name + EOL + 'data: ' + JSON.stringify(obj) + EOL + EOL)
      frame('message_start', { type: 'message_start', message: { id: 'm1', model: PROVIDER.model, usage: { input_tokens: 4000, output_tokens: 0 } } })
      frame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      for (const part of ANSWER_PARTS) {
        await sleep(CHUNK_MS)
        chunkTrace.push({ at: Date.now(), chars: part.length })
        frame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })
      }
      frame('content_block_stop', { type: 'content_block_stop', index: 0 })
      frame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 600 } })
      frame('message_stop', { type: 'message_stop' })
      res.end()
      return
    }
    if (String(req.url).includes('/files')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'file-mock', status: 'processed' }))
      return
    }
    if (String(req.url).includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: PROVIDER.model }] }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})
if (!CHECK_ONLY) {
  await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))
}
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
  if (!CHECK_ONLY) {
    await new Promise((resolve) => staticServer.listen(STATIC_PORT, '127.0.0.1', resolve))
  }
}

// ---------- 3. 服务商假配置（只有本地 mock 地址，绝无真实 Key）+ 每份新文档的 SEED ----------
const PROVIDER_MODEL = 'deepseek-flash'
const PROVIDER = {
  id: 'perf-school',
  name: '探针本地集群',
  protocol: 'openai',
  baseUrl: MOCK + '/school/v1',
  apiKey: 'sk-mock-only',
  models: [PROVIDER_MODEL],
  model: PROVIDER_MODEL,
  search: false,
  document: false,
  vision: true,
  thinking: false,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: false,
  params: {},
  delegateId: 'perf-school',
  builtin: true,
}
const providersLiteral = JSON.stringify(JSON.stringify([PROVIDER]))
/**
 * 每份新文档重新落盘：随机 __probeDoc（新文档凭证）+ 只指本地 mock 的服务商 +
 * 两个**事件驱动**的记录器：长任务 PerformanceObserver、按键与输入监听。
 * 这里**没有任何每帧轮询**：上一版在 rAF 里每帧查 DOM，400 行那一幕探针自耗约 1.2 秒，
 * 等于自己造出了「行数放大」（指挥官 2026-12-02 判红作废）。现在挂行判定、首字判定、
 * 停止按钮判定全改成 MutationObserver（命中立刻 disconnect），帧时间戳只在 ARM_FRAMES
 * 武装的窗口里记，且每帧只读 performance.now()，一次 DOM 都不查。
 * 打字延迟用 CDP 合成按键（Input.dispatchKeyEvent），不经系统剪贴板，探针也绝不调用剪贴板 API。
 */
const SEED = [
  'window.__probeDoc = Math.random().toFixed(6);',
  'window.__perf = { doc: window.__probeDoc, long: [], keys: [], typeRows: [], frames: [], marks: {}, framesOn: false, pendingKeys: [], pendingInput: null, mountObserver: null, charObserver: null, endObserver: null, composerRow: null };',
  'try { localStorage.clear(); } catch (error) {}',
  'try {',
  '  localStorage.setItem("chat-demo:providers", ' + providersLiteral + ');',
  '  localStorage.setItem("chat-demo:active-provider", "' + PROVIDER.id + '");',
  '  localStorage.setItem("chat-demo:providers-schema", "6");',
  '  localStorage.setItem("chat-demo:locale", "zh-CN");',
  '} catch (error) {}',
  'try { new PerformanceObserver(function (list) {',
  '  var entries = list.getEntries();',
  '  for (var i = 0; i < entries.length; i += 1) {',
  '    window.__perf.long.push({ t: +entries[i].startTime.toFixed(1), d: +entries[i].duration.toFixed(1) });',
  '  }',
  '}).observe({ entryTypes: ["longtask"] }); } catch (error) {}',
  'document.addEventListener("keydown", function (event) {',
  '  var perf = window.__perf;',
  '  var now = +performance.now().toFixed(1);',
  '  perf.keys.push({ t: now, key: event.key });',
  '  if (event.key !== "Enter" && event.key !== "Unidentified") perf.pendingKeys.push(now);',
  '}, true);',
  'document.addEventListener("input", function (event) {',
  '  var perf = window.__perf;',
  '  var target = event.target;',
  '  if (!target || target.tagName !== "TEXTAREA" || !perf.pendingKeys.length) return;',
  '  perf.pendingInput = { k: perf.pendingKeys.shift(), i: +performance.now().toFixed(1), f: 0 };',
  '}, true);',
].join(EOL)

/** 注入脚本编译自查：SEED 里一个语法错，浏览器里只会表现为「什么都没发生」 */
const seedCheck = (() => {
  try {
    new Function(SEED)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  }
})()
if (!seedCheck.ok) {
  console.log('SEED 注入脚本编译不过，探针直接退出：' + seedCheck.error)
  process.exit(1)
}
console.log('SEED 自查：注入脚本可编译，' + SEED.length + ' 字符')
if (CHECK_ONLY) {
  console.log('--check=1 通过：三道自检 + SEED 编译自查都过了，没起浏览器、没占端口')
  process.exit(0)
}

// ---------- 4. 浏览器与 CDP ----------
const profileDir = path.join(OUT, 'long-chat-perf-profile-' + stamp)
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
/** 默认跑完就删自己的 profile（--keep-profile=1 保留） */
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
const die = async (error) => {
  console.log(JSON.stringify({ ok: false, page: PAGE, error: String(error) }, null, 2))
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
const events = []
let nextId = 0
ws.addEventListener('message', (raw) => {
  const message = JSON.parse(String(raw.data))
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  } else if (message.method) {
    events.push(message)
  }
})
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
const send = (method, params) =>
  new Promise((resolve) => {
    const id = (nextId += 1)
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params: params || {} }))
  })
// 下载围栏：连上 CDP 的第一条命令，绝不让文件落进用户的下载目录
const fence = await silenceDownloads(send)
await send('Runtime.enable')
await send('Page.enable')
await send('Performance.enable')
await send('Profiler.enable')
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })
await send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE })

/** 页面侧唯一通道：函数体原样进 Runtime.evaluate，永远不在 Node 里执行 */
const inPage = async (fn, args) => {
  const expression = '(' + fn.toString() + ')(' + (args || []).map((value) => JSON.stringify(value)).join(',') + ')'
  const message = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  const result = message.result || {}
  if (result.exceptionDetails) {
    return { __error: result.exceptionDetails.text, __desc: (result.exceptionDetails.exception || {}).description }
  }
  return result.result ? result.result.value : undefined
}
/** Node 侧轮询：回调里出现页面侧对象就是送错门，当场抛错 */
const waitFor = async (label, fn, predicate, maxMs, stepMs) => {
  if (typeof fn === 'function' && PAGE_SIDE.test(fn.toString())) {
    throw new Error('探针走错门：「' + label + '」的回调引用了页面侧对象，应该用 pollPage 走 Runtime.evaluate')
  }
  const limit = Date.now() + (maxMs || 15000)
  let value = await fn()
  while (!predicate(value) && Date.now() < limit) {
    await sleep(stepMs || 200)
    value = await fn()
  }
  return value
}
/** 页面侧轮询：每一轮都经 inPage 进浏览器 */
const pollPage = async (label, fn, predicate, maxMs, stepMs) => {
  if (typeof fn !== 'function') {
    throw new Error('探针用错了：pollPage(' + label + ') 要的是页面侧函数本身')
  }
  const limit = Date.now() + (maxMs || 15000)
  let value = await inPage(fn)
  while (!predicate(value) && Date.now() < limit) {
    await sleep(stepMs || 200)
    value = await inPage(fn)
  }
  return value
}
const consoleErrors = () =>
  events
    .filter((item) => item.method === 'Runtime.consoleAPICalled' && item.params.type === 'error')
    .map((item) => (item.params.args || []).map((arg) => String(arg.value || arg.description || arg.type)).join(' '))
    .concat(
      events
        .filter((item) => item.method === 'Runtime.exceptionThrown')
        .map((item) => String(((item.params || {}).exceptionDetails || {}).exception || '').slice(0, 220))
    )
    .filter((text) => text.length > 0 && text.indexOf('favicon') < 0)

// ---------- 5. 页面侧函数（全大写，只能经 inPage / pollPage） ----------
const READ_DOC = () => ({
  doc: String(window.__probeDoc || 'none'),
  hasPerf: !!window.__perf,
  href: String(location.href).slice(0, 130),
  providers: (() => {
    try {
      const rows = JSON.parse(localStorage.getItem('chat-demo:providers') || '[]')
      return rows.map((row) => String(row.protocol) + '@' + String(row.baseUrl))
    } catch (error) {
      return ['unreadable']
    }
  })(),
  active: String(localStorage.getItem('chat-demo:active-provider') || ''),
})
const APP_READY = () => ({ ta: !!document.querySelector('textarea'), divs: document.querySelectorAll('div').length, title: String(document.title || '').slice(0, 40) })
/** 把一整条会话写进 IndexedDB（结构照 services/chat/types.ts 与 db.ts：sessions / sessionSummaries / files） */
const SEED_SESSION = async (spec, rows, base64) => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const stores = Array.prototype.slice.call(db.objectStoreNames)
  if (stores.indexOf('sessions') < 0 || stores.indexOf('sessionSummaries') < 0) {
    return { ok: false, error: '应用还没建库', stores: stores }
  }
  let blob = null
  if (base64) {
    try {
      blob = await (await fetch('data:image/png;base64,' + base64)).blob()
    } catch (error) {
      blob = null
    }
  }
  const now = Date.now()
  const messages = []
  const idOf = (index) => 'm-' + spec.tag + '-' + index
  for (let i = 0; i < rows.length; i += 1) {
    const next = i + 1 < rows.length ? idOf(i + 1) : undefined
    const branch = { parentId: i === 0 ? null : idOf(i - 1), selectedChildId: next }
    if (i % 2 === 0) {
      const withFile = !!blob && i === spec.attachmentIndex
      messages.push(Object.assign(branch, {
        id: idOf(i),
        role: 'user',
        content: rows[i],
        files: withFile ? [{ id: spec.fileId, serverId: null, name: '探针图片.png', size: blob.size, isImage: true, mimeType: 'image/png' }] : [],
        createdAt: now - (rows.length - i) * 1000,
      }))
    } else {
      messages.push(Object.assign(branch, {
        id: idOf(i),
        role: 'assistant',
        model: spec.model,
        providerId: spec.providerId,
        thinking: false,
        search: false,
        prefix: true,
        status: 'done',
        stopReason: 'end_turn',
        blocks: [{ type: 'text', text: rows[i] }],
        createdAt: now - (rows.length - i) * 1000,
      }))
    }
  }
  const session = {
    id: spec.id,
    title: spec.title,
    createdAt: now - rows.length * 1000,
    updatedAt: now - 400,
    rootMessageId: rows.length ? idOf(0) : null,
    messages: messages,
  }
  const summary = { id: spec.id, title: spec.title, createdAt: session.createdAt, updatedAt: session.updatedAt, fileIds: blob ? [spec.fileId] : [] }
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
    transaction.objectStore('sessions').put(session)
    transaction.objectStore('sessionSummaries').put(summary)
    if (blob) {
      transaction.objectStore('files').put({ id: spec.fileId, blob: blob })
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
  return { ok: true, written: messages.length, stores: stores, version: db.version, bytes: JSON.stringify(session).length, blob: !!blob, blobSize: blob ? blob.size : 0 }
}
/** 硬判「历史条数真注进去了」：从 IndexedDB 回读 */
const READ_SESSION_COUNT = async (id) => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('chat-demo')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const session = await new Promise((resolve, reject) => {
    const transaction = db.transaction('sessions', 'readonly')
    const request = transaction.objectStore('sessions').get(id)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const messages = session && session.messages ? session.messages : []
  return { id: id, found: !!session, count: messages.length, title: session ? session.title : null, bytes: JSON.stringify(session || {}).length }
}
/** 按标题定位会话列表里那一行（标题节点是叶子且不在 main 里；main 里那个是同名的标题栏） */
const LOCATE_SESSION = (title) => {
  const rows = Array.prototype.slice.call(document.querySelectorAll('div'))
  const hit = rows.filter((row) => row.children.length === 0 && (row.textContent || '') === title && !row.closest('main'))[0]
  if (!hit || !hit.parentElement) {
    return { found: false, rows: rows.length }
  }
  const rect = hit.parentElement.getBoundingClientRect()
  // 点标题那一侧，别点行中心：右侧 hover 才出现的操作区里点了不算选中这一条
  return { found: true, x: Math.round(rect.left + Math.min(28, rect.width / 2)), y: Math.round(rect.top + rect.height / 2) }
}
/** 首屏计时起点（页面内起，避免把 CDP 往返算进首屏）+ 挂行阈值 */
/** 挂行判定：只在 DOM 真变化时被叫醒，挂够行数立刻 disconnect —— 不轮询。
 *  计数走 MutationRecord 的 addedNodes / removedNodes，一次 querySelector 都不做
 *  （只在发现消息列那一次查一下 childElementCount 做基准），免得探针自己吃进 openMs。 */
const ARM_OPEN = (rows) => {
  const perf = window.__perf
  perf.marks.openStart = +performance.now().toFixed(1)
  let column = null
  let columnObserver = null
  let bodyObserver = null
  let counter = 0
  let earlier = 0
  const finish = () => {
    if (perf.marks.mounted || counter - earlier < rows) {
      return
    }
    perf.marks.mounted = +performance.now().toFixed(1)
    bodyObserver.disconnect()
    if (columnObserver) {
      columnObserver.disconnect()
    }
    perf.mountObserver = null
  }
  const watchColumn = () => {
    const anchor = document.querySelector('[data-message-id]')
    column = anchor ? anchor.parentElement : null
    if (!column) {
      return
    }
    counter = column.childElementCount
    earlier = column.querySelector('[data-load-earlier]') ? 1 : 0
    columnObserver = new MutationObserver((records) => {
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i]
        counter += record.addedNodes.length - record.removedNodes.length
        for (let j = 0; j < record.addedNodes.length; j += 1) {
          const node = record.addedNodes[j]
          if (node && node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-load-earlier')) {
            earlier = 1
          }
        }
      }
      finish()
    })
    columnObserver.observe(column, { childList: true })
  }
  bodyObserver = new MutationObserver(() => {
    if (!column) {
      watchColumn()
    }
    finish()
  })
  bodyObserver.observe(document.body, { childList: true, subtree: true })
  perf.mountObserver = {
    disconnect: () => {
      bodyObserver.disconnect()
      if (columnObserver) {
        columnObserver.disconnect()
      }
    },
  }
  return perf.marks.openStart
}
/** DOM 规模读数：N 放大比与「行数放大比」的直接证据 */
const DOM_STATS = () => {
  const anchor = document.querySelector('[data-message-id]')
  const column = anchor ? anchor.parentElement : null
  const scroller = column ? column.parentElement : null
  const earlier = document.querySelector('[data-load-earlier]')
  const images = Array.prototype.slice.call(document.querySelectorAll('img'))
  return {
    nodes: document.querySelectorAll('*').length,
    rows: column ? column.childElementCount - (earlier ? 1 : 0) : 0,
    assistants: document.querySelectorAll('[data-message-id]').length,
    markdowns: document.querySelectorAll('.ds-markdown').length,
    katex: document.querySelectorAll('.katex').length,
    code: document.querySelectorAll('pre code').length,
    imgs: images.length,
    imgsLoaded: images.filter((img) => img.naturalWidth > 0).length,
    earlier: !!earlier,
    earlierHint: earlier && earlier.parentElement ? String(earlier.parentElement.textContent || '').slice(0, 40) : '',
    scrollHeight: scroller ? scroller.scrollHeight : 0,
    distance: scroller ? Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) : -1,
  }
}
/** 点「显示更早的消息」（windowCount 只增不减，这就是指挥官补的那一幕） */
const CLICK_LOAD_EARLIER = () => {
  const button = document.querySelector('[data-load-earlier]')
  if (!button) {
    return { clicked: false, reason: '没有更早的了' }
  }
  button.click()
  return { clicked: true }
}
const SCROLL_STATE = () => {
  const anchor = document.querySelector('[data-message-id]')
  const column = anchor ? anchor.parentElement : null
  const scroller = column ? column.parentElement : null
  if (!scroller) {
    return { rows: 0, distance: -1 }
  }
  return {
    rows: column.childElementCount - (scroller.querySelector('[data-load-earlier]') ? 1 : 0),
    distance: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight),
  }
}
/** 只回 marks：等首字 / 等结束的轮询走这个，序列化量小，页面侧零 DOM 查询 */
const PERF_MARKS = () => {
  const perf = window.__perf || { marks: {}, pendingKeys: [] }
  return { marks: perf.marks, framesOn: !!perf.framesOn, pendingKeys: (perf.pendingKeys || []).length }
}
/** 长任务只在幕边界取一次 */
const PERF_LONG = () => {
  const perf = window.__perf || { long: [] }
  return perf.long.slice(-600)
}
/** 原始数据整段取一次（帧时间戳 / 打字配对 / 按键）；不在测量窗口内轮询这个 */
const PERF_DATA = () => {
  const perf = window.__perf || { long: [], keys: [], typeRows: [], frames: [], marks: {} }
  return {
    marks: perf.marks,
    long: perf.long.slice(-600),
    keys: perf.keys.slice(-300),
    frames: perf.frames.slice(-6000),
    typeRows: perf.typeRows.slice(-200),
  }
}
const PAGE_NOW = () => performance.now()
const FOCUS_COMPOSER = () => {
  const area = document.querySelector('textarea')
  if (!area) {
    return 'no-textarea'
  }
  area.focus()
  return document.activeElement === area ? 'focused' : 'focus-failed'
}
/** 填正文用原生 setter + input 事件（React 受控输入走 onChange）；逐键延迟另用 CDP 真按键测 */
const TYPE_COMPOSER = (value) => {
  const area = document.querySelector('textarea')
  if (!area) {
    return 'no-textarea'
  }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(area, value)
  area.dispatchEvent(new Event('input', { bubbles: true }))
  return String(area.value.length)
}
const COMPOSER_STATE = () => {
  const area = document.querySelector('textarea')
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const stop = buttons.filter((button) => ((button.getAttribute('aria-label') || '') + (button.title || '')).indexOf('停止') >= 0)[0]
  return { len: area ? area.value.length : -1, stop: !!stop }
}
/** 记下输入区那一行（发送 / 停止按钮所在的父节点），流式结束判定只在这一棵小子树上挂观察者 */
const ARM_COMPOSER = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  let row = null
  for (let i = 0; i < buttons.length; i += 1) {
    const text = (buttons[i].getAttribute('aria-label') || '') + (buttons[i].title || '')
    if (text.indexOf('发送') >= 0 || text.indexOf('停止') >= 0) {
      row = buttons[i].parentElement
      break
    }
  }
  if (!row) {
    return { ok: false, reason: '找不到发送或停止按钮' }
  }
  window.__perf.composerRow = row
  return { ok: true, nodes: row.querySelectorAll('*').length }
}
/** 帧时间戳记录器：每帧只做 performance.now() 与 push，一次 DOM 都不查；
 *  它自己的开销由「探针自耗对照幕」量出来再从每 chunk 指标里扣掉 */
const ARM_FRAMES = () => {
  const perf = window.__perf
  perf.frames = []
  perf.typeRows = []
  if (!perf.framesOn) {
    perf.framesOn = true
    const tick = function () {
      const box = window.__perf
      if (!box.framesOn) {
        return
      }
      const now = +performance.now().toFixed(1)
      box.frames.push(now)
      if (box.frames.length > 6000) {
        box.frames.shift()
      }
      if (box.pendingInput) {
        box.pendingInput.f = now
        box.typeRows.push(box.pendingInput)
        box.pendingInput = null
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  return +performance.now().toFixed(1)
}
/** 停帧 + 摘掉所有观察者：幕与幕之间绝不留着跑 */
const STOP_OBSERVERS = () => {
  const perf = window.__perf
  perf.framesOn = false
  const names = ['mountObserver', 'charObserver', 'endObserver']
  names.forEach((name) => {
    if (perf[name]) {
      try {
        perf[name].disconnect()
      } catch (error) {}
      perf[name] = null
    }
  })
  return 'stopped'
}
/** 流式窗口开录，全程零每帧 DOM 查询：
 *  首字 = 最后一条消息行里第一次出现「有字的 .ds-markdown」（命中立刻 disconnect）；
 *  结束 = 输入区那一行里「停止」按钮消失（只盯那棵小子树的 childList / aria-label / title）。*/
const ARM_STREAM = () => {
  const perf = window.__perf
  perf.marks.sendArm = +performance.now().toFixed(1)
  const anchor = document.querySelector('[data-message-id]')
  const column = anchor ? anchor.parentElement : null
  if (!column) {
    return { ok: false, error: '找不到消息列' }
  }
  const charObserver = new MutationObserver(() => {
    if (perf.marks.firstChar) {
      return
    }
    const lastRow = column.lastElementChild
    const body = lastRow ? lastRow.querySelector('.ds-markdown') : null
    if (body && (body.textContent || '').length > 0) {
      perf.marks.firstChar = +performance.now().toFixed(1)
      charObserver.disconnect()
      perf.charObserver = null
    }
  })
  charObserver.observe(column, { childList: true, subtree: true })
  perf.charObserver = charObserver
  const composerRow = perf.composerRow
  if (composerRow) {
    const hasStop = () => {
      const list = composerRow.querySelectorAll('button')
      for (let i = 0; i < list.length; i += 1) {
        if (((list[i].getAttribute('aria-label') || '') + (list[i].title || '')).indexOf('停止') >= 0) {
          return true
        }
      }
      return false
    }
    const endObserver = new MutationObserver(() => {
      if (!perf.marks.stopSeen) {
        if (hasStop()) {
          perf.marks.stopSeen = +performance.now().toFixed(1)
        }
        return
      }
      if (!perf.marks.streamEnd && perf.marks.firstChar && !hasStop()) {
        perf.marks.streamEnd = +performance.now().toFixed(1)
        endObserver.disconnect()
        perf.endObserver = null
      }
    })
    endObserver.observe(composerRow, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'title'] })
    perf.endObserver = endObserver
  }
  return { ok: true, at: perf.marks.sendArm, composer: !!composerRow }
}
/** 清掉上一段采样，别把空闲段混进流式段 */
const ERASE_FRAMES = () => {
  const perf = window.__perf
  perf.frames = []
  perf.typeRows = []
  perf.keys = []
  perf.long = []
  perf.pendingKeys = []
  perf.pendingInput = null
  perf.marks = {}
  return 'erased'
}

// ---------- 6. 度量小工具 ----------
const stats = (list) => {
  const rows = list.filter((item) => Number.isFinite(item)).sort((a, b) => a - b)
  if (rows.length === 0) {
    return { n: 0, min: null, p50: null, p95: null, max: null, mean: null, sd: null, cv: null }
  }
  const at = (q) => rows[Math.min(rows.length - 1, Math.floor(q * (rows.length - 1)))]
  const mean = rows.reduce((sum, item) => sum + item, 0) / rows.length
  const sd = Math.sqrt(rows.reduce((sum, item) => sum + (item - mean) * (item - mean), 0) / rows.length)
  return {
    n: rows.length,
    min: +rows[0].toFixed(2),
    p50: +at(0.5).toFixed(2),
    p95: +at(0.95).toFixed(2),
    max: +rows[rows.length - 1].toFixed(2),
    mean: +mean.toFixed(2),
    sd: +sd.toFixed(2),
    cv: mean > 0 ? +(sd / mean).toFixed(3) : null,
  }
}
const median = (list) => {
  const rows = list.filter((item) => Number.isFinite(item)).sort((a, b) => a - b)
  if (rows.length === 0) {
    return null
  }
  const mid = Math.floor((rows.length - 1) / 2)
  return +(rows.length % 2 ? rows[mid] : (rows[mid] + rows[mid + 1]) / 2).toFixed(3)
}
const ratio = (top, bottom) => (typeof top === 'number' && typeof bottom === 'number' && bottom > 0 && top > 0 ? +(top / bottom).toFixed(2) : null)
const DURATION_KEYS = ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration']
const ABS_KEYS = ['Nodes', 'LayoutObjects', 'JSHeapUsedSize']
const getMetrics = async () => {
  const message = await send('Performance.getMetrics', {})
  const rows = (message.result || {}).metrics || []
  const out = {}
  rows.forEach((row) => {
    out[row.name] = row.value
  })
  return out
}
/** 耗时类给区间增量（ms / 次），规模类给末态绝对值 */
const metricsDelta = (before, after) => {
  const out = {}
  DURATION_KEYS.forEach((key) => {
    if (typeof after[key] === 'number' && typeof before[key] === 'number') {
      out[key] = +((after[key] - before[key]) * 1000).toFixed(2)
    }
  })
  const COUNT_KEYS = ['LayoutCount', 'RecalcStyleCount']
  COUNT_KEYS.forEach((key) => {
    if (typeof after[key] === 'number' && typeof before[key] === 'number') {
      out[key] = Math.round(after[key] - before[key])
    }
  })
  ABS_KEYS.forEach((key) => {
    if (typeof after[key] === 'number') {
      out[key] = +after[key].toFixed(0)
    }
  })
  return out
}
/** Node 时钟 → 页面时钟的偏移：3 次采样取中位（mock 的 chunk 时刻要映射到页面时间轴） */
const clockOffset = async () => {
  const samples = []
  for (let i = 0; i < 3; i += 1) {
    const before = Date.now()
    const pageNow = await inPage(PAGE_NOW)
    const after = Date.now()
    if (typeof pageNow === 'number') {
      samples.push(before + (after - before) / 2 - pageNow)
    }
    await sleep(60)
  }
  return median(samples)
}
const longTasksIn = (rows, from, to) => rows.filter((row) => row.t >= from - row.d && row.t <= to)
/** 打字延迟：keydown 时间 → 输入框值真变样后的第一帧（页面内判定，不含 CDP 往返） */
/** 打字延迟：keydown(k) → input(i) → 下一帧(f)。数据全来自事件与帧时间戳，页面侧没有轮询 */
const typingLatencies = (rows, from, to) => {
  return (rows || [])
    .filter((row) => row && row.k >= from && row.k <= to && row.f > 0)
    .map((row) => +(row.f - row.k).toFixed(2))
}
/** 只到 input 落 DOM 的那一段（不含等帧），和上一行合起来能看出「卡在渲染还是卡在输入」 */
const typingInputLatencies = (rows, from, to) => {
  return (rows || [])
    .filter((row) => row && row.k >= from && row.k <= to)
    .map((row) => +(row.i - row.k).toFixed(2))
}
/** Profiler 自耗时归因：按「函数名 @ 文件:行」聚合，再按文件归类（生产包是压缩名，如实标注） */
const aggregateProfile = (profile) => {
  const nodes = profile.nodes || []
  const byId = new Map()
  nodes.forEach((node) => byId.set(node.id, node))
  const self = new Map()
  const byFile = new Map()
  let total = 0
  const samples = profile.samples || []
  const deltas = profile.timeDeltas || []
  for (let i = 0; i < samples.length; i += 1) {
    const node = byId.get(samples[i])
    const delta = deltas[i] || 0
    if (!node || delta <= 0) {
      continue
    }
    const frame = node.callFrame || {}
    const raw = String(frame.url || '')
    const cut = raw.indexOf('official-chat-demo')
    const file = cut >= 0 ? raw.slice(cut) : raw.slice(-64)
    const key = (frame.functionName || '(anonymous)') + ' @ ' + (file || '(inline)') + ':' + (Number(frame.lineNumber) + 1)
    self.set(key, (self.get(key) || 0) + delta / 1000)
    byFile.set(file || '(inline)', (byFile.get(file || '(inline)') || 0) + delta / 1000)
    total += delta / 1000
  }
  const top = Array.from(self.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map((row) => ({ ms: +row[1].toFixed(2), at: row[0] }))
  const files = Array.from(byFile.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map((row) => ({ ms: +row[1].toFixed(2), file: row[0] }))
  return { totalMs: +total.toFixed(2), samples: samples.length, interval: 200, top: top, files: files, note: '单文件产物与 dist 都是压缩名，要函数名请 --page 指 dev 包' }
}
const buildRows = (count) => {
  const rows = []
  for (let i = 0; i < count; i += 1) {
    rows.push(i % 2 === 0 ? historyQuestion(i) : historyAnswer(i))
  }
  return rows
}

// ---------- 7. 场景矩阵 ----------
const STEP = Number(argOf('step', '150'))
const WIDE_TARGET = Number(argOf('wideWindow', '600'))
// 产品侧的封顶（messageWindow.ts MESSAGE_WINDOW_MAX = 首屏 × 3）：往前翻只削超过上限的部分，
// 所这一幕测的就是**最坏挂载行数** = min(历史条数, 上限)。
// 历史条数不大于上限时封顶无从观察，会明确打一行提示（要验封顶得 --counts 大于上限）。
const WINDOW_MAX = Number(argOf('windowMax', String(WINDOW_SIZE * 3)))
const WIDE_SCOPE = String(argOf('wide', 'max'))
const MAX_COUNT = Math.max.apply(null, COUNTS)
/**
 * 「显示更早的消息」这一幕（2026-12-02 改写过一次）：
 * 第一版期望「点开的行数一直留着、滚回底部也不掉」，第二版期望「滚回底部收回 150」—— 都被否了，
 * 因为后一条会把用户翻出来的内容从脚下抽走。产品现在的行为是**只封顶不收回**（boundWindowCount），
 * 所以这一幕的期望值是稳定停在上限，既不许掉回首屏，也不许越过上限。
 */
const wideApplies = (count) => {
  if (WIDE_SCOPE === 'off' || count <= WINDOW_SIZE) {
    return false
  }
  if (WIDE_SCOPE === 'all') {
    return true
  }
  if (WIDE_SCOPE === 'max') {
    return count === MAX_COUNT
  }
  return WIDE_SCOPE.split(',').map((item) => Number(item)).indexOf(count) >= 0
}
const ACTS = []
for (let rep = 1; rep <= REPEAT; rep += 1) {
  for (const count of COUNTS) {
    ACTS.push({ rep: rep, count: count, variant: 'base' })
    if (wideApplies(count)) {
      ACTS.push({ rep: rep, count: count, variant: 'wide' })
    }
  }
}
const titleOf = (item) => TITLE_PREFIX + item.count + '-r' + item.rep + (item.variant === 'wide' ? '-宽窗' : '')
const idOf = (item) => 'perf-n' + item.count + 'r' + item.rep + (item.variant === 'wide' ? 'w' : '')
const rowsOf = (count, windowCount) => Math.min(count, windowCount)
/** 移动端 Enter 是换行，发送要点按钮；桌面直接 Enter */
const CLICK_SEND = () => {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('button'))
  const hit = buttons.filter((button) => ((button.getAttribute('aria-label') || '') + (button.title || '') + (button.innerText || '')).indexOf('发送') >= 0)[0]
  if (!hit) {
    return 'no-send-button'
  }
  if (hit.disabled) {
    return 'send-disabled'
  }
  hit.click()
  return 'clicked'
}
const result = {
  ok: true,
  page: PAGE,
  form: FORM,
  cdp: CDP_PORT,
  mock: MOCK_PORT,
  staticPort: FORM === 'dist' ? STATIC_PORT : null,
  stamp: stamp,
  config: {
    counts: COUNTS,
    repeat: REPEAT,
    chunks: CHUNKS,
    chunkMs: CHUNK_MS,
    windowSize: WINDOW_SIZE,
    windowMax: WINDOW_MAX,
    step: STEP,
    wideScope: WIDE_SCOPE,
    wideTarget: WIDE_TARGET,
    typingKeys: TYPING_KEYS, idleMs: IDLE_MS, selfCostAct: true, observers: 'mutation-only',
    viewport: VIEW.name,
    cpuThrottle: CPU_THROTTLE,
    answerChars: ANSWER_FULL.length,
    answerParts: ANSWER_PARTS.length,
  },
  downloadFence: fence,
  seeds: [],
  acts: [],
  byKey: {},
  amplification: {},
  windowAmplification: {},
  perRep: {},
  attribution: {},
  failures: [],
}
const fail = (label, reading) => {
  result.failures.push(label + ' | ' + JSON.stringify(reading).slice(0, 400))
  console.log('  FAIL ' + label + ' | ' + JSON.stringify(reading).slice(0, 400))
}
const pass = (label) => console.log('  ok  ' + label)
let lastDoc = null
/** 每一幕都 about:blank 换一份新文档，并核对 __probeDoc 随机号 + SEED 装上了 + 服务商只指本地 mock */
const openFresh = async () => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(400)
  await send('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: VIEW.dsf, mobile: VIEW.mobile })
  await send('Emulation.setTouchEmulationEnabled', { enabled: VIEW.touch, maxTouchPoints: VIEW.touch ? 5 : 0 })
  await send('Page.navigate', { url: PAGE })
  await sleep(1200)
  const ready = await pollPage('APP_READY', APP_READY, (value) => !!value && value.ta === true, 40000, 300)
  const doc = await inPage(READ_DOC)
  const fresh = !!doc && doc.doc !== 'none' && doc.doc !== lastDoc && doc.hasPerf === true
  if (doc && doc.doc !== 'none') {
    lastDoc = doc.doc
  }
  // 服务商地址闸：先剥掉 READ_DOC 拼上去的 protocol@ 前缀，再要求 baseUrl 以本地 mock 地址开头；
  // providers 空数组也判不通过。放宽成「包含 127.0.0.1 就放行」等于把这道闸拆了，不许。
  const onlyMock = Array.isArray(doc && doc.providers) && doc.providers.length > 0 && doc.providers.every((item) => {
    const text = String(item)
    const url = text.slice(text.indexOf('@') + 1)
    return url.indexOf(MOCK + '/') === 0
  })
  return { ready: ready, doc: doc, fresh: fresh, onlyMock: onlyMock }
}
console.log('【注历史】' + COUNTS.join(' / ') + ' 条，共 ' + ACTS.length + ' 幕（含宽窗幕），每幕一条独立会话写进 IndexedDB')
const opener = await openFresh()
if (!opener.fresh) {
  await die('注入那一幕就不是新文档或 SEED 没装上：' + JSON.stringify(opener.doc))
}
if (!opener.onlyMock) {
  await die('服务商地址不是本地 mock，有真请求风险：' + JSON.stringify(opener.doc && opener.doc.providers))
}
pass('注入幕：新文档凭证 ' + (opener.doc && opener.doc.doc) + '，服务商只指 ' + MOCK)
for (const item of ACTS) {
  const spec = { id: idOf(item), tag: idOf(item), title: titleOf(item), model: PROVIDER_MODEL, providerId: PROVIDER.id, fileId: 'f-' + idOf(item), attachmentIndex: item.count % 2 === 0 ? item.count - 2 : item.count - 1 }
  const written = await inPage(SEED_SESSION, [spec, buildRows(item.count), PNG_BASE64])
  const read = await inPage(READ_SESSION_COUNT, [spec.id])
  result.seeds.push({ id: spec.id, title: spec.title, count: item.count, variant: item.variant, write: written, read: read })
  if (!written || written.ok !== true) {
    await die('IndexedDB 写入失败：' + JSON.stringify(written))
  }
  if (!read || read.count !== item.count) {
    await die('历史条数没注进去（' + spec.title + ' 期望 ' + item.count + '，回读 ' + JSON.stringify(read) + '）')
  }
  if (!written.blob) {
    await die('附件原件没写进去，历史里没有附件卡：' + JSON.stringify(written))
  }
  pass('写入并回读 ' + spec.title + '：' + read.count + ' 条 / ' + read.bytes + ' B / 图片 ' + written.blobSize + ' B（库 v' + written.version + '）')
}

// ---------- 8. 每一幕的完整测量 ----------
const CENTER = { x: Math.round(VIEW.width / 2), y: Math.round(VIEW.height / 2) }
const press = (key, code, text, vk) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: key, code: code, text: text, unmodifiedText: text, windowsVirtualKeyCode: vk })
const release = (key, code, vk) => send('Input.dispatchKeyEvent', { type: 'keyUp', key: key, code: code, windowsVirtualKeyCode: vk })
const typeBurst = async (count) => {
  for (let i = 0; i < count; i += 1) {
    await press('a', 'KeyA', 'a', 65)
    await release('a', 'KeyA', 65)
    await sleep(90)
  }
}
for (const item of ACTS) {
  const label = titleOf(item)
  const expectedOpenRows = rowsOf(item.count, WINDOW_SIZE)
  // 封顶生效时最多挂 min(count, WINDOW_MAX) 行；WIDE_TARGET 只决定点几下（要把请求窗口推过上限）
  const capRows = rowsOf(item.count, WINDOW_MAX)
  const wideTarget = capRows
  const capObservable = item.count > WINDOW_MAX
  console.log('【' + label + '】历史 ' + item.count + ' 条；打开期望 ' + expectedOpenRows + ' 行' + (item.variant === 'wide' ? '，再点「显示更早」到期望 ' + wideTarget + ' 行' : ''))
  const act = { variant: item.variant, count: item.count, rep: item.rep, id: idOf(item), title: label, expectedOpenRows: expectedOpenRows, wideTargetRows: item.variant === 'wide' ? wideTarget : null }
  events.length = 0
  const opened = await openFresh()
  act.newDocument = { doc: opened.doc && opened.doc.doc, fresh: opened.fresh, onlyMock: opened.onlyMock }
  if (!opened.fresh) {
    fail(label + '：不是新文档或 SEED 没装上', opened.doc)
    result.acts.push(act)
    continue
  }
  if (!opened.onlyMock) {
    fail(label + '：服务商不是本地 mock', opened.doc && opened.doc.providers)
  }
  const offset = await clockOffset()
  act.clockOffsetMs = offset
  const located = await inPage(LOCATE_SESSION, [label])
  if (!located || !located.found) {
    fail(label + '：会话列表里找不到这一条', located)
    result.acts.push(act)
    continue
  }
  // 8.1 打开该会话首屏
  const openBefore = await getMetrics()
  await inPage(ARM_OPEN, [expectedOpenRows])
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: located.x, y: located.y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: located.x, y: located.y, button: 'left', buttons: 0, clickCount: 1 })
  await pollPage('MOUNT', PERF_MARKS, (value) => !!(value && value.marks && value.marks.mounted), 90000, 250)
  await inPage(STOP_OBSERVERS)
  await sleep(400)
  const openAfter = await getMetrics()
  const openTail = await inPage(PERF_MARKS)
  const openLongRaw = await inPage(PERF_LONG)
  const domOpen = await inPage(DOM_STATS)
  const openLong = longTasksIn(openLongRaw, (openTail.marks.openStart || 0) - 50, (openTail.marks.mounted || openTail.marks.openStart || 0) + 400)
  act.open = {
    ms: openTail.marks.mounted && openTail.marks.openStart ? +(openTail.marks.mounted - openTail.marks.openStart).toFixed(1) : null,
    dom: domOpen,
    longTasks: openLong.length,
    longestMs: openLong.length ? Math.max.apply(null, openLong.map((row) => row.d)) : 0,
    longTaskDurations: openLong.map((row) => row.d),
    metrics: metricsDelta(openBefore, openAfter),
  }
  if (!openTail.marks.mounted) {
    fail(label + '：首屏挂行没判到（消息行没渲染出来？）', openTail.marks)
  }
  if (domOpen.rows !== expectedOpenRows) {
    fail(label + '：DOM 消息行数与预期不符（窗口化没按预期生效）', { rows: domOpen.rows, expected: expectedOpenRows })
  }
  const seededCount = await inPage(READ_SESSION_COUNT, [idOf(item)])
  act.hardVerify = { idbCount: seededCount && seededCount.count, domRows: domOpen.rows, expected: expectedOpenRows }
  if (!seededCount || seededCount.count !== item.count) {
    fail(label + '：IndexedDB 回读条数不等于注入条数', seededCount)
  }
  if (domOpen.imgs < 1 || domOpen.imgsLoaded < 1) {
    fail(label + '：历史里的附件卡没渲染出真图片', { imgs: domOpen.imgs, loaded: domOpen.imgsLoaded })
  }
  pass('首屏 ' + act.open.ms + ' ms：行 ' + domOpen.rows + ' / DOM 节点 ' + domOpen.nodes + ' / 公式 ' + domOpen.katex + ' / 代码块 ' + domOpen.code + ' / 图 ' + domOpen.imgsLoaded + '/' + domOpen.imgs + ' / 更早入口 ' + (domOpen.earlier ? domOpen.earlierHint : '无'))
  // 8.2 宽窗幕：点「显示更早的消息」把 windowCount 抬上去，再滚回最下方
  if (item.variant === 'wide') {
    const wideBefore = await getMetrics()
    const wideStart = await inPage(PAGE_NOW)
    let clicks = 0
    // 点到「请求的窗口」越过上限为止：封顶之后行数就不再涨，再多点只会白等
    while (clicks < 12 && WINDOW_SIZE + clicks * STEP < WINDOW_MAX + STEP) {
      const before = await inPage(SCROLL_STATE)
      const clicked = await inPage(CLICK_LOAD_EARLIER)
      if (!clicked || !clicked.clicked) {
        break
      }
      clicks += 1
      // 越过上限之后行数不再涨（那正是封顶生效的样子），所以等待条件写成
      // 「比上一次多」或「已经停在上限」，否则最后一次点击会白等到超时
      await pollPage(
        'WIDE_ROWS',
        SCROLL_STATE,
        (value) => !!value && (value.rows > before.rows || value.rows >= capRows),
        25000,
        200
      )
    }
    await sleep(500)
    const domWide = await inPage(DOM_STATS)
    let wheels = 0
    while (wheels < 40) {
      const state = await inPage(SCROLL_STATE)
      if (state.distance <= 3) {
        break
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: CENTER.x, y: CENTER.y, deltaX: 0, deltaY: 2500 })
      wheels += 1
      await sleep(120)
    }
    await sleep(700)
    const wideAfter = await getMetrics()
    const wideTail = await inPage(PERF_LONG)
    const wideEnd = await inPage(PAGE_NOW)
    const wideLong = longTasksIn(wideTail, wideStart, wideEnd)
    const domAtBottom = await inPage(DOM_STATS)
    act.wide = {
      clicks: clicks,
      windowCountRequested: WINDOW_SIZE + clicks * STEP,
      windowMax: WINDOW_MAX,
      targetRows: wideTarget,
      capObservable: capObservable,
      domAfterClicks: domWide,
      domAtBottom: domAtBottom,
      wheels: wheels,
      longTasks: wideLong.length,
      longestMs: wideLong.length ? Math.max.apply(null, wideLong.map((row) => row.d)) : 0,
      metrics: metricsDelta(wideBefore, wideAfter),
    }
    // 哨兵一：用户显式翻出来的行不许被抽回首屏（2026-12-02 的「点了没反应 / 刚展开又缩回去」）
    if (clicks > 1 && domAtBottom.rows <= WINDOW_SIZE) {
      fail(label + '：翻出来的行被收回了（贴底不该收回窗口）', { rows: domAtBottom.rows, clicks: clicks, windowSize: WINDOW_SIZE })
    }
    // 哨兵二：最坏挂载行数是有界常量，越上限就是封顶没生效
    if (domAtBottom.rows > capRows) {
      fail(label + '：挂载行数越过上限（boundWindowCount 没生效）', { rows: domAtBottom.rows, capRows: capRows, windowMax: WINDOW_MAX })
    }
    if (Math.abs(domAtBottom.rows - capRows) > 1) {
      fail(label + '：最坏挂载行数没稳定在上限', { rows: domAtBottom.rows, capRows: capRows, clicks: clicks, count: item.count })
    }
    if (!capObservable) {
      console.log('  注意：这一幕历史只有 ' + item.count + ' 条，不大于上限 ' + WINDOW_MAX + '，封顶无从观察 ——'
        + ' 这几行测的是全挂载 ' + capRows + ' 行；要验封顶请把 --counts 抬到上限之上（例如 600）。')
    }
    if (domAtBottom.distance > 8) {
      fail(label + '：扩窗后没滚回最下方（跟随模式对不上，流式测量不可比）', domAtBottom)
    }
    pass('最坏挂载行数：点 ' + clicks + ' 次（请求窗口 ' + act.wide.windowCountRequested + '）→ 稳定挂 ' + domAtBottom.rows + ' 行（上限 ' + capRows + '）'
      + '，DOM 节点 ' + domAtBottom.nodes + '，滚轮 ' + wheels + ' 次，距离底部 ' + domAtBottom.distance)
  }
  const domStreamBase = item.variant === 'wide' ? act.wide.domAtBottom : domOpen
  // 8.3 空闲打字基线（同一会话、发送之前）；帧时间戳记录器也在这段武装
  await inPage(STOP_OBSERVERS)
  await inPage(ERASE_FRAMES)
  await inPage(ARM_FRAMES)
  act.focus = await inPage(FOCUS_COMPOSER)
  const idleFrom = await inPage(PAGE_NOW)
  await typeBurst(TYPING_KEYS)
  const idleTo = await inPage(PAGE_NOW)
  await sleep(300)
  const idleData = await inPage(PERF_DATA)
  const idleLat = typingLatencies(idleData.typeRows, idleFrom, idleTo)
  act.idleTyping = {
    latencies: idleLat,
    inputLatencies: typingInputLatencies(idleData.typeRows, idleFrom, idleTo),
    stats: stats(idleLat),
    samples: idleLat.length,
  }
  if (idleLat.length < Math.ceil(TYPING_KEYS / 2)) {
    fail(label + '：空闲打字基线样本太少（keydown 与 input 没配上对）', idleData.typeRows.slice(-6))
  }
  pass('空闲打字 ' + idleLat.length + '/' + TYPING_KEYS + ' 键：p50 ' + stats(idleLat).p50 + ' ms（其中到 input 落 DOM 为止 ' + stats(act.idleTyping.inputLatencies).p50 + ' ms），max ' + stats(idleLat).max + ' ms')
  // 8.4 探针自耗对照幕：同一页面、同样的观察者与帧记录器，**不发请求**空跑 IDLE_MS
  const selfWallBefore = Date.now()
  const selfBefore = await getMetrics()
  const selfStart = await inPage(PAGE_NOW)
  const composerArm = await inPage(ARM_COMPOSER)
  await inPage(ARM_FRAMES)
  await sleep(IDLE_MS)
  const selfEnd = await inPage(PAGE_NOW)
  const selfData = await inPage(PERF_DATA)
  const selfAfter = await getMetrics()
  const selfWallMs = Date.now() - selfWallBefore
  await inPage(STOP_OBSERVERS)
  const selfWindowMs = +(selfEnd - selfStart).toFixed(1)
  const selfDelta = metricsDelta(selfBefore, selfAfter)
  const selfLong = longTasksIn(selfData.long, selfStart, selfEnd)
  // metricsDelta 已经换算成毫秒了，这里再乘 1000 就会把 234 ms 记成 234730 ms（上一轮净扣减全变 0 就是这个）
  const msOf = (delta, key) => (delta[key] === undefined ? null : +Number(delta[key]).toFixed(1))
  const rateOf = (ms) => (selfWindowMs > 0 && typeof ms === 'number' ? +(ms / (selfWindowMs / 1000)).toFixed(3) : null)
  act.selfCost = {
    windowMs: selfWindowMs,
    wallMs: selfWallMs,
    frames: selfData.frames.length,
    taskMs: msOf(selfDelta, 'TaskDuration'),
    scriptMs: msOf(selfDelta, 'ScriptDuration'),
    layoutMs: msOf(selfDelta, 'LayoutDuration'),
    recalcMs: msOf(selfDelta, 'RecalcStyleDuration'),
    longTasks: selfLong.length,
    composerArm: composerArm,
  }
  act.selfCost.taskMsPerSecond = rateOf(act.selfCost.taskMs)
  act.selfCost.scriptMsPerSecond = rateOf(act.selfCost.scriptMs)
  act.selfCost.layoutMsPerSecond = rateOf(act.selfCost.layoutMs)
  act.selfCost.recalcMsPerSecond = rateOf(act.selfCost.recalcMs)
  if (typeof act.selfCost.taskMs === 'number' && act.selfCost.taskMs > selfWindowMs) {
    fail(label + '：探针自耗大于这段的墙钟时长，换算一定又错了', act.selfCost)
  }
  if (selfData.frames.length < 30) {
    fail(label + '：自耗对照幕里帧记录器几乎没跑，扣减不可信', selfData.frames.length)
  }
  pass('探针自耗对照（不发请求空跑 ' + selfWindowMs + ' ms，帧记录器全程在跑，' + selfData.frames.length + ' 帧）：主线程 ' + act.selfCost.taskMs + ' ms = ' + act.selfCost.taskMsPerSecond + ' ms/s')
  // 8.5 发送 → 完整流式（Profiler 全程采样，中途插入真按键）
  const draft = '探针提问：这条 ' + item.count + ' 条历史的会话第 ' + item.rep + ' 次追问，请把卡顿这件事解释一遍。'
  act.typed = await inPage(TYPE_COMPOSER, [draft])
  const composer = await inPage(COMPOSER_STATE)
  if (!composer || composer.len <= 0) {
    fail(label + '：输入框没填上内容', composer)
    result.acts.push(act)
    continue
  }
  await inPage(FOCUS_COMPOSER)
  await inPage(ERASE_FRAMES)
  chunkTrace = []
  const logFrom = log.length
  events.length = 0
  await send('Profiler.setSamplingInterval', { interval: 200 })
  await send('Profiler.start')
  const streamWallBefore = Date.now()
  const streamBefore = await getMetrics()
  const armed = await inPage(ARM_STREAM)
  if (!armed || !armed.ok) {
    fail(label + '：流式观察者没装上（消息列没找到）', armed)
    result.acts.push(act)
    continue
  }
  act.sendArm = armed.at
  if (!armed.composer) {
    fail(label + '：「停止生成」按钮所在容器没记下，流式结束只能靠 mock 兜底', armed)
  }
  await inPage(ARM_FRAMES)
  if (VIEW.mobile) {
    act.sendWay = await inPage(CLICK_SEND)
  } else {
    await press('Enter', 'Enter', String.fromCharCode(13), 13)
    await release('Enter', 'Enter', 13)
    act.sendWay = 'enter'
  }
  await waitFor('MOCK_REQUEST', () => log.length, (value) => value > logFrom, 25000, 100)
  await sleep(Math.max(400, Math.round((CHUNKS * CHUNK_MS) / 2)))
  const typeFrom = await inPage(PAGE_NOW)
  await inPage(FOCUS_COMPOSER)
  await typeBurst(TYPING_KEYS)
  const typeTo = await inPage(PAGE_NOW)
  await pollPage('STREAM_END', PERF_MARKS, (value) => !!(value && value.marks && value.marks.streamEnd), 90000, 200)
  const stopResult = await send('Profiler.stop')
  const streamAfter = await getMetrics()
  const streamWallMs = Date.now() - streamWallBefore
  const tail = await inPage(PERF_DATA)
  await inPage(STOP_OBSERVERS)
  const marks = tail.marks || {}
  const requests = log.slice(logFrom).filter((row) => String(row.url).indexOf('/chat/completions') >= 0 || String(row.url).indexOf('/v1/messages') >= 0)
  act.request = requests
  if (!marks.firstChar) {
    fail(label + '：第一个字一直没出现（流式没跑起来）', { marks: marks, requests: requests.slice(0, 2), sendWay: act.sendWay })
    result.acts.push(act)
    continue
  }
  let streamEndVia = 'observer'
  let streamEndAt = marks.streamEnd || null
  if (!streamEndAt) {
    const lastChunk = chunkTrace.length ? chunkTrace[chunkTrace.length - 1] : null
    if (lastChunk) {
      streamEndAt = +(lastChunk.at - offset + 300).toFixed(1)
      streamEndVia = 'mock-fallback'
    }
    fail(label + '：「停止生成」按钮消失没判到，流式结束改用 mock 写完时刻兜底', marks)
  }
  const frames = tail.frames || []
  const gaps = []
  for (let i = 1; i < frames.length; i += 1) {
    gaps.push(+(frames[i] - frames[i - 1]).toFixed(2))
  }
  const lands = []
  const spans = []
  for (const chunk of chunkTrace) {
    const pageAt = chunk.at - offset
    for (let i = 0; i < frames.length; i += 1) {
      if (frames[i] >= pageAt) {
        lands.push(+(frames[i] - pageAt).toFixed(2))
        spans.push(i + 1 < frames.length ? +(frames[i + 1] - frames[i]).toFixed(2) : null)
        break
      }
    }
  }
  const windowLong = longTasksIn(tail.long, (marks.firstChar || 0) - 400, streamEndAt)
  const busyMs = windowLong.reduce((sum, row) => sum + row.d, 0)
  const windowMs = streamEndAt && marks.firstChar ? streamEndAt - marks.firstChar : 0
  const enterKeys = (tail.keys || []).filter((row) => row.key === 'Enter')
  const enterAt = enterKeys.length ? enterKeys[enterKeys.length - 1].t : null
  const chunks = chunkTrace.length
  const grossMs = (key) => (streamAfter[key] === undefined ? null : +((streamAfter[key] - streamBefore[key]) * 1000).toFixed(2))
  const keysOf = { TaskDuration: 'task', ScriptDuration: 'script', LayoutDuration: 'layout', RecalcStyleDuration: 'recalc' }
  const gross = {}
  const net = {}
  const selfShare = {}
  Object.keys(keysOf).forEach((key) => {
    gross[key] = grossMs(key)
    const rate = act.selfCost ? act.selfCost[keysOf[key] + 'MsPerSecond'] : null
    const dirt = typeof rate === 'number' ? +((rate * streamWallMs) / 1000).toFixed(2) : null
    selfShare[key] = dirt
    net[key] = gross[key] === null || dirt === null ? null : +Math.max(0, gross[key] - dirt).toFixed(2)
  })
  const perChunk = (value) => (chunks && typeof value === 'number' ? +(value / chunks).toFixed(3) : null)
  const typingRows = tail.typeRows || []
  act.stream = {
    chunks: chunks,
    requestMessages: requests.length ? requests[requests.length - 1].messages : null,
    requestBytes: requests.length ? requests[requests.length - 1].bytes : null,
    requestPromptChars: requests.length ? requests[requests.length - 1].promptChars : null,
    sendToFirstCharMs: enterAt !== null ? +(marks.firstChar - enterAt).toFixed(1) : null,
    sendToFirstCharVia: 'last-row-ds-markdown-first-nonempty',
    streamEndVia: streamEndVia,
    streamWindowMs: +windowMs.toFixed(1),
    metricsWindowMs: streamWallMs,
    rowsMounted: domStreamBase.rows,
    domNodes: domStreamBase.nodes,
    katexNodes: domStreamBase.katex,
    frameGapStats: stats(gaps),
    chunkLandStats: stats(lands),
    chunkFrameSpanStats: stats(spans),
    perChunkAverageMs: perChunk(windowMs),
    grossMetrics: gross,
    selfCostShareMs: selfShare,
    netMetrics: net,
    // 毛值 = Performance.getMetrics 差；净值 = 毛值 - 探针自耗速率 × 这一幕的墙钟时长
    perChunkTaskMs: perChunk(gross.TaskDuration),
    perChunkLayoutMs: perChunk(gross.LayoutDuration),
    perChunkRecalcMs: perChunk(gross.RecalcStyleDuration),
    perChunkScriptMs: perChunk(gross.ScriptDuration),
    perChunkTaskMsNet: perChunk(net.TaskDuration),
    perChunkLayoutMsNet: perChunk(net.LayoutDuration),
    perChunkRecalcMsNet: perChunk(net.RecalcStyleDuration),
    perChunkScriptMsNet: perChunk(net.ScriptDuration),
    longTaskCount: windowLong.length,
    longTaskMaxMs: windowLong.length ? Math.max.apply(null, windowLong.map((row) => row.d)) : 0,
    longTaskP50Ms: stats(windowLong.map((row) => row.d)).p50,
    longTaskBusyRatio: windowMs > 0 ? +(busyMs / windowMs).toFixed(3) : null,
    typing: typingLatencies(typingRows, typeFrom, typeTo),
    typingStats: stats(typingLatencies(typingRows, typeFrom, typeTo)),
    typingInputStats: stats(typingInputLatencies(typingRows, typeFrom, typeTo)),
    metrics: metricsDelta(streamBefore, streamAfter),
    marks: marks,
    profiler: stopResult && stopResult.result && stopResult.result.profile ? aggregateProfile(stopResult.result.profile) : null,
    profilerError: stopResult && stopResult.error ? JSON.stringify(stopResult.error) : null,
    chunkTrace: chunkTrace.map((chunk) => ({ at: chunk.at, pageAt: +(chunk.at - offset).toFixed(1), chars: chunk.chars })),
    chunkLands: lands,
    chunkFrameSpans: spans,
    framesRaw: frames,
    typeRowsRaw: typingRows,
    longTasksRaw: windowLong,
  }
  if (act.stream.perChunkTaskMs === null) {
    fail(label + '：Performance.getMetrics 没拿到 TaskDuration，每 chunk 平均主线程耗时缺失', streamAfter)
  }
  if (act.stream.perChunkTaskMsNet === null) {
    fail(label + '：探针自耗没量到，扣减后的每 chunk 主线程耗时缺失', act.selfCost)
  }
  if (RAW_PROFILE && stopResult && stopResult.result && stopResult.result.profile) {
    const file = 'long-chat-perf-profile-n' + item.count + '-r' + item.rep + '-' + item.variant + '.json'
    writeFileSync(path.join(OUT, file), JSON.stringify(stopResult.result.profile))
    act.stream.rawProfileFile = file
  }
  if (item.rep === 1) {
    const image = await send('Page.captureScreenshot', { format: 'png' })
    if (image.result && image.result.data) {
      const file = 'long-chat-perf-n' + item.count + '-' + item.variant + '.png'
      writeFileSync(path.join(OUT, file), Buffer.from(image.result.data, 'base64'))
      act.screenshot = file
    }
  }
  act.consoleErrors = consoleErrors()
  if (act.consoleErrors.length) {
    fail(label + '：控制台有报错', act.consoleErrors.slice(0, 3))
  }
  pass('等回答 ' + act.stream.streamWindowMs + ' ms：发送→首字 ' + act.stream.sendToFirstCharMs + ' ms（' + act.stream.sendToFirstCharVia + '）')
  pass('  每 chunk 主线程 毛 ' + act.stream.perChunkTaskMs + ' ms / 扣探针自耗后 ' + act.stream.perChunkTaskMsNet + ' ms（探针在这一幕占 ' + act.stream.selfCostShareMs.TaskDuration + ' ms）')
  pass('  帧间隔 p50 ' + act.stream.frameGapStats.p50 + ' / p95 ' + act.stream.frameGapStats.p95 + ' / max ' + act.stream.frameGapStats.max + ' ms；chunk 到达→下一帧 p95 ' + act.stream.chunkLandStats.p95 + ' ms；长任务 ' + act.stream.longTaskCount + ' 个（最长 ' + act.stream.longTaskMaxMs + ' ms，占空 ' + act.stream.longTaskBusyRatio + '）')
  pass('  打字 p50 ' + act.stream.typingStats.p50 + ' ms（空闲基线 ' + act.idleTyping.stats.p50 + ' ms）；帧记录器 ' + frames.length + ' 帧')
  result.acts.push(act)
}

// ---------- 9. 汇总：每档取中位数 + 放大比（判据） ----------
const PATHS = {
  openMs: ['open', 'ms'],
  openNodes: ['open', 'dom', 'nodes'],
  openRows: ['open', 'dom', 'rows'],
  openLongTasks: ['open', 'longTasks'],
  openLongestMs: ['open', 'longestMs'],
  openLayoutMs: ['open', 'metrics', 'LayoutDuration'],
  openRecalcMs: ['open', 'metrics', 'RecalcStyleDuration'],
  openScriptMs: ['open', 'metrics', 'ScriptDuration'],
  streamRows: ['stream', 'rowsMounted'],
  streamNodes: ['stream', 'domNodes'],
  katexNodes: ['stream', 'katexNodes'],
  sendToFirstCharMs: ['stream', 'sendToFirstCharMs'],
  requestBytes: ['stream', 'requestBytes'],
  requestMessages: ['stream', 'requestMessages'],
  streamWindowMs: ['stream', 'streamWindowMs'],
  frameGapP50: ['stream', 'frameGapStats', 'p50'],
  frameGapP95: ['stream', 'frameGapStats', 'p95'],
  frameGapMax: ['stream', 'frameGapStats', 'max'],
  chunkLandP50: ['stream', 'chunkLandStats', 'p50'],
  chunkLandP95: ['stream', 'chunkLandStats', 'p95'],
  chunkLandMax: ['stream', 'chunkLandStats', 'max'],
  chunkFrameSpanP95: ['stream', 'chunkFrameSpanStats', 'p95'],
  perChunkTaskMs: ['stream', 'perChunkTaskMs'],
  perChunkLayoutMs: ['stream', 'perChunkLayoutMs'],
  perChunkRecalcMs: ['stream', 'perChunkRecalcMs'],
  perChunkScriptMs: ['stream', 'perChunkScriptMs'],
  perChunkTaskMsNet: ['stream', 'perChunkTaskMsNet'],
  perChunkLayoutMsNet: ['stream', 'perChunkLayoutMsNet'],
  perChunkRecalcMsNet: ['stream', 'perChunkRecalcMsNet'],
  perChunkScriptMsNet: ['stream', 'perChunkScriptMsNet'],
  selfCostTaskMsPerSecond: ['selfCost', 'taskMsPerSecond'],
  selfCostShareTaskMs: ['stream', 'selfCostShareMs', 'TaskDuration'],
  typingInputP50: ['stream', 'typingInputStats', 'p50'],
  metricsWindowMs: ['stream', 'metricsWindowMs'],
  longTaskCount: ['stream', 'longTaskCount'],
  longTaskMaxMs: ['stream', 'longTaskMaxMs'],
  longTaskBusyRatio: ['stream', 'longTaskBusyRatio'],
  typingP50: ['stream', 'typingStats', 'p50'],
  typingP95: ['stream', 'typingStats', 'p95'],
  typingMax: ['stream', 'typingStats', 'max'],
  idleTypingP50: ['idleTyping', 'stats', 'p50'],
  streamLayoutMs: ['stream', 'metrics', 'LayoutDuration'],
  streamRecalcMs: ['stream', 'metrics', 'RecalcStyleDuration'],
  streamScriptMs: ['stream', 'metrics', 'ScriptDuration'],
  streamTaskMs: ['stream', 'metrics', 'TaskDuration'],
}
const metricOf = (act, pathList) => {
  let value = act
  for (const key of pathList) {
    if (value === null || value === undefined) {
      return null
    }
    value = value[key]
  }
  return typeof value === 'number' ? value : null
}
const keyOf = (count, variant) => count + '@' + variant
const groups = new Map()
result.acts.forEach((act) => {
  const key = keyOf(act.count, act.variant)
  if (!groups.has(key)) {
    groups.set(key, [])
  }
  groups.get(key).push(act)
})
groups.forEach((acts, key) => {
  const row = { key: key, count: acts[0].count, variant: acts[0].variant, runs: acts.length, median: {}, spread: {} }
  Object.keys(PATHS).forEach((name) => {
    const values = acts.map((act) => metricOf(act, PATHS[name]))
    row.median[name] = median(values)
    row.spread[name] = stats(values)
  })
  row.typingSampleCount = acts.reduce((sum, act) => sum + ((act.stream && act.stream.typing) || []).length, 0)
  result.byKey[key] = row
})
const baseKeys = COUNTS.map((count) => keyOf(count, 'base'))
const lowKey = baseKeys[0]
const highKey = baseKeys[baseKeys.length - 1]
if (result.byKey[lowKey] && result.byKey[highKey]) {
  const out = {}
  Object.keys(PATHS).forEach((name) => {
    out[name] = ratio(result.byKey[highKey].median[name], result.byKey[lowKey].median[name])
  })
  result.amplification = { high: highKey, low: lowKey, ratio: out }
}
COUNTS.forEach((count) => {
  const base = result.byKey[keyOf(count, 'base')]
  const wide = result.byKey[keyOf(count, 'wide')]
  if (base && wide) {
    const out = {}
    Object.keys(PATHS).forEach((name) => {
      out[name] = ratio(wide.median[name], base.median[name])
    })
    result.windowAmplification[count] = {
      baseRows: base.median.streamRows,
      wideRows: wide.median.streamRows,
      ratio: out,
    }
  }
})
groups.forEach((acts, key) => {
  result.perRep[key] = acts.map((act) => ({
    rep: act.rep,
    openMs: metricOf(act, PATHS.openMs),
    rows: metricOf(act, PATHS.streamRows),
    domNodes: metricOf(act, PATHS.streamNodes),
    sendToFirstCharMs: metricOf(act, PATHS.sendToFirstCharMs),
    frameGapP95: metricOf(act, PATHS.frameGapP95),
    chunkLandP95: metricOf(act, PATHS.chunkLandP95),
    perChunkTaskMs: metricOf(act, PATHS.perChunkTaskMs),
    perChunkTaskMsNet: metricOf(act, PATHS.perChunkTaskMsNet),
    longTaskCount: metricOf(act, PATHS.longTaskCount),
    typingP50: metricOf(act, PATHS.typingP50),
  }))
})
groups.forEach((acts, key) => {
  const merged = new Map()
  acts.forEach((act) => {
    const profiler = act.stream && act.stream.profiler
    if (!profiler) {
      return
    }
    profiler.top.forEach((row) => merged.set(row.at, (merged.get(row.at) || 0) + row.ms))
  })
  result.attribution[key] = Array.from(merged.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map((row) => ({ ms: +row[1].toFixed(2), at: row[0] }))
})
result.consoleErrors = consoleErrors()
result.ok = result.failures.length === 0
writeFileSync(path.join(OUT, 'long-chat-perf-result.json'), JSON.stringify(result, null, 1))
console.log(EOL + '结果已写 _shots/long-chat-perf-result.json（逐 chunk / 逐帧 / 逐长任务的原始数据在 acts[].stream 里）')
console.log('每幕中位数：')
groups.forEach((acts, key) => {
  const row = result.byKey[key]
  console.log('  ' + key + ' 行=' + row.median.streamRows + ' 节点=' + row.median.streamNodes + ' 首字=' + row.median.sendToFirstCharMs + 'ms 帧p95=' + row.median.frameGapP95 + 'ms 每chunk主线程 毛=' + row.median.perChunkTaskMs + '/净=' + row.median.perChunkTaskMsNet + 'ms 长任务=' + row.median.longTaskCount + ' 打字p50=' + row.median.typingP50 + 'ms 自耗=' + row.median.selfCostTaskMsPerSecond + 'ms/s (打字样本 ' + row.typingSampleCount + ')')
})
console.log('条数放大比 ' + highKey + ' / ' + lowKey + '（Net 结尾的键已扣掉探针自耗，判据看这些）：' + JSON.stringify(result.amplification.ratio || {}))
console.log('  探针自耗（ms/秒主线程）：' + JSON.stringify(Object.keys(result.byKey).reduce((acc, key) => { acc[key] = result.byKey[key].median.selfCostTaskMsPerSecond; return acc }, {})))
Object.keys(result.windowAmplification).forEach((count) => {
  const hit = result.windowAmplification[count]
  console.log('行数放大比（同 N=' + count + '，宽窗 ' + hit.wideRows + ' 行 vs 基线 ' + hit.baseRows + ' 行）：' + JSON.stringify(hit.ratio))
})
console.log('Profiler 自耗时归因（压缩名，只看相对量级）：')
Object.keys(result.attribution).forEach((key) => {
  console.log('  ' + key + ' → ' + result.attribution[key].slice(0, 8).map((row) => row.ms + 'ms ' + row.at).join(' | '))
})
closeAll()
const cleanup = await removeProfile()
console.log('user-data-dir：' + (cleanup.kept ? '按要求保留 ' : cleanup.removed ? '已删除 ' : '删除失败，手动删 ') + cleanup.dir)
if (!result.ok) {
  console.log(EOL + '判红 ' + result.failures.length + ' 条：')
  result.failures.forEach((row) => console.log('  - ' + row))
  process.exit(1)
}
console.log('全部判据通过（探针只报数，不改产品码）')
