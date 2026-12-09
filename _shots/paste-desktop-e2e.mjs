/**
 * 粘贴长文本转 txt 附件、输入框不许留原文 —— 真浏览器端到端探针（第一轮）
 *
 * 用法（**项目根目录**直接跑，别套 powershell -File，套壳会让 CDP 端口起不来）：
 *   node _shots/paste-desktop-e2e.mjs                # 打默认单文件 DeepSeek-API-网页版.html
 *   node _shots/paste-desktop-e2e.mjs --check=1      # 只跑三道源码自检，不起浏览器
 *   node _shots/paste-desktop-e2e.mjs --form=dist    # 打 dist（本地 http://127.0.0.1:9721）
 *   node _shots/paste-desktop-e2e.mjs --page=<url>   # 指定别的产物
 *   node _shots/paste-desktop-e2e.mjs --mobile=0     # 跳过 390×844 那条「只报告、不动判据」的过场
 *   node _shots/paste-desktop-e2e.mjs --keep-profile=1   # 留着这次的浏览器 profile（默认跑完自己删）
 *   node _shots/paste-desktop-e2e.mjs --allow-no-trusted=1  # trusted 跑不动时不退出，D / F 降级成弱证据
 *
 * 桌面 1280×800 是硬判据：
 * 幕〇 **机制自证，两条引擎各按各自的性质判**（上一版要求两条都「真插入」，那是设计错误，实测永远满足不了）：
 *   · trusted：Node 侧 Set-Clipboard 写**系统剪贴板**（动用户剪贴板：进场先存、结束原样还，硬要求）
 *     + Emulation.setFocusEmulationEnabled + Page.bringToFront + Input.dispatchKeyEvent 发真 Ctrl+V。
 *     走浏览器输入管线，Blink 当真实用户输入 → paste 事件 isTrusted=true 且**默认动作必须真插入**；
 *     这条不成立默认退出码 2（探针连模拟真粘贴的能力都没有，D / F 的「不许吞字」就没证据可谈）。
 *   · synthetic：CDP 侧造 ClipboardEvent + DataTransfer 派发到真 textarea。未受信事件按 Blink 安全规则
 *     **永远不触发默认插入**（实测 prevented:false、事件到达、正文正确），故只要求「事件真到达真输入框且
 *     clipboardData 带正文」，插入与否不是它的判据。A/B/C/E 靠 preventDefault（插入不发生正是修复生效的样子），
 *     D（短文本不许转附件）/ F（闸门不许吞字）本质是「默认动作要真进框」→ 必须 trusted，跑不动就降级 + weakened:true。
 *  幕一 空框粘 1.7 KB 的 C++（几十行、带 ifdef/endif）：附件数 +1、卡片名取到首行、
 *      输入框**不含**粘贴内容（按首行 / 中间行 / 末行三个子串判，不整串比对）、控制台 0 报错。
 *  幕二 框里先敲 HEAD_MARK 再粘同一段：**HEAD_MARK 必须还在**，且仍不含粘贴内容、光标停在插入点 ——
 *      这条防的是「把用户已敲的字一起清掉」这种坏修法，空框场景肉眼根本看不出来。
 *
 * 390×844 只跑同一套并报告（粘贴那段代码桌面/移动同源，会不会一起变就在这里出数），不动判据。
 * 全程不打真实请求：服务商指向本地没人监听的端口，粘贴这条链路本就不该出网络请求。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs, { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const ROOT = 'E:\\work111\\_________computer\\code\\deepseek手机版api版'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const OUT = path.join(ROOT, '_shots')
const FIX_SOURCE = path.join(ROOT, 'official-chat-demo', 'src', 'components', 'chatInput', 'ChatInput.tsx')
const argOf = (name, dflt) => {
  const hit = process.argv.find((item) => item.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}
// 端口避开 9271 / 9451 / 9571 / 9581 / 9591 / 9917 / 9951 / 9961 / 9975 / 9985 / 9995 / 8124 / 9631 / 9632 / 9633
const CDP_PORT = Number(argOf('cdp', 9711))
const STATIC_PORT = Number(argOf('static', 9721))
const DEAD_API = 'http://127.0.0.1:' + Number(argOf('deadapi', 9731))
const FORM = argOf('form', 'single')
const WANT_MOBILE = argOf('mobile', '1') !== '0'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now()
/** 页面侧全局的样子：Node 侧回调里出现它就是走错门（自检会查，pollPage/waitFor 也会拦） */
const PAGE_SIDE = /\b(?:document|window|indexedDB|localStorage|navigator|location)\s*\./

// ---------- 1. 载荷：照用户那份现场造一段 1.7 KB 的 C++ ----------
const HEAD_MARK = 'HEAD_MARK_7Q'
const PASTE_HEAD = '// PASTE_HEAD_4A7C 这段整段粘进输入框，它应该只进附件，不该留在框里'
const PASTE_MID = 'const int PROBE_MID_5B8D = 20261202;'
const PASTE_TAIL = '#endif  // PASTE_TAIL_9C21'
const cppLines = []
cppLines.push(PASTE_HEAD)
cppLines.push('#include <bits/stdc++.h>')
cppLines.push('using namespace std;')
cppLines.push('')
cppLines.push('#define PROBE_N 97')
cppLines.push('#ifdef PROBE_LOCAL')
cppLines.push('static const double PROBE_EPS = 1e-9;')
cppLines.push('#endif')
cppLines.push('')
cppLines.push('int main() {')
cppLines.push('  ios::sync_with_stdio(false);')
cppLines.push('  cin.tie(nullptr);')
cppLines.push('  long long sum = 0;')
cppLines.push('  ' + PASTE_MID)
for (let i = 0; i < 44; i += 1) {
  cppLines.push('  for (int j = 0; j < ' + (i + 1) + '; ++j) sum += (j * PROBE_N) % 131; // 第 ' + (i + 1) + ' 行')
}
cppLines.push('  cout << sum + PROBE_EPS << endl;')
cppLines.push('  return 0;')
cppLines.push('}')
cppLines.push('')
cppLines.push(PASTE_TAIL)
const CPP = cppLines.join('\n')
const CPP_CODEPOINTS = Array.from(CPP).length
const CPP_BYTES = Buffer.byteLength(CPP, 'utf8')
/** 输入框「不含粘贴内容」按三段独立子串判：整串比对会被换行 / 空白误伤 */
const SUBS = [
  { name: '首行', text: PASTE_HEAD.slice(0, 28) },
  { name: '中间行', text: PASTE_MID },
  { name: '末行', text: PASTE_TAIL },
  { name: 'endif', text: '#endif' },
]
const MECH_TEXT = 'MECH_7C41 这条只用来证明浏览器默认粘贴真的会往框里插字'

// ---------- 2. 服务商：OpenAI 兼容协议 → 粘贴这条链路根本不该上传 ----------
const provider = (over) =>
  Object.assign(
    {
      id: 'probe',
      name: '探针（OpenAI 兼容）',
      protocol: 'openai',
      baseUrl: DEAD_API + '/v1',
      apiKey: 'sk-probe-not-used',
      models: ['probe-model'],
      model: 'probe-model',
      search: false,
      document: false,
      vision: false,
      thinking: false,
      visionDelegate: false,
      documentDelegate: false,
      pdfPages: true,
      params: {},
      builtin: true,
    },
    over
  )
const NOKEY = provider({ id: 'nokey', name: '探针（没配 Key）', apiKey: '' })
const providersLiteral = JSON.stringify(JSON.stringify([provider({}), NOKEY]))
const SEED_LINES = [
  'try {',
  '  window.__probeDoc = Math.random().toFixed(6);',
  '  localStorage.clear();',
  '  try { indexedDB.deleteDatabase("chat-demo"); } catch (e2) {}',
  '  var active = ((location.hash || "").match(/active=([a-z-]+)/) || [])[1] || "probe";',
  '  localStorage.setItem("chat-demo:providers", ' + providersLiteral + ');',
  '  localStorage.setItem("chat-demo:active-provider", active);',
  '  localStorage.setItem("chat-demo:providers-schema", "6");',
  '  localStorage.setItem("chat-demo:locale", "zh-CN");',
  '} catch (error) {}',
]
/**
 * 页面侧助手的唯一实现：整段以源码形态注入每份新文档（Node 侧永不执行它）。
 * 写成函数再 toString 的好处：这份文件本身就要过 node --check，助手代码一起被检查。
 */
const PAGE_HELPERS = function () {
  var PLACEHOLDER = '请输入消息'
  var log = []
  var mark = 0
  var composer = function () {
    var all = Array.prototype.slice.call(document.querySelectorAll('textarea'))
    var hits = all.filter(function (el) {
      return (el.getAttribute('placeholder') || '').indexOf(PLACEHOLDER) >= 0
    })
    return hits[0] || null
  }
  // document 冒泡阶段的监听跑在 React 根容器之后，读到的 defaultPrevented 才是产品处理器的结果
  document.addEventListener('paste', function (event) {
    var target = event.target
    var area = target && target.tagName === 'TEXTAREA' ? target : null
    var dt = event.clipboardData
    log.push({
      trusted: !!event.isTrusted,
      cancelable: !!event.cancelable,
      prevented: !!event.defaultPrevented,
      plain: dt ? String(dt.getData('text/plain') || '').length : -1,
      files: dt && dt.files ? dt.files.length : -1,
      onComposer: !!area,
      valueAtEvent: area ? String(area.value).length : -1,
    })
  }, false)
  var box = function () {
    return document.querySelector('[class*="attachments-"]')
  }
  var cards = function () {
    var host = box()
    if (!host) {
      return { count: 0, cardDivs: 0, names: [], texts: [], restore: 0, restoreByLabel: 0 }
    }
    // 主判据读 FileCard 的 caption；texts 是每张卡片整块文字，类名 scope 万一变了还有这个来源
    var kids = Array.prototype.slice.call(host.querySelectorAll(':scope > div'))
    var texts = kids.map(function (el) {
      return String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').slice(0, 60)
    })
    var names = Array.prototype.slice
      .call(host.querySelectorAll('[class*="caption-"]'))
      .map(function (el) {
        return String(el.textContent || '')
      })
    var labeled = Array.prototype.slice
      .call(host.querySelectorAll('button'))
      .filter(function (el) {
        return (el.getAttribute('aria-label') || '').indexOf('粘贴原文至输入框') >= 0
      })
    return {
      count: host.querySelectorAll(':scope > div').length,
      cardDivs: host.querySelectorAll('[class*="card-"]').length,
      names: names,
      texts: texts,
      restore: host.querySelectorAll('[class*="pasteBack-"]').length,
      restoreByLabel: labeled.length,
    }
  }
  var state = function () {
    var area = composer()
    var c = cards()
    return {
      found: !!area,
      value: area ? String(area.value) : null,
      length: area ? String(area.value).length : -1,
      selStart: area ? area.selectionStart : -1,
      selEnd: area ? area.selectionEnd : -1,
      focused: !!area && document.activeElement === area,
      cards: c.count,
      cardDivs: c.cardDivs,
      names: c.names,
      texts: c.texts,
      restore: c.restore,
      restoreByLabel: c.restoreByLabel,
      dialog: !!document.querySelector('[role="dialog"]'),
      bodyText: String(document.body.innerText || '').slice(0, 400),
      doc: String(window.__probeDoc || 'none'),
    }
  }
  var type = function (value) {
    var area = composer()
    if (!area) {
      return 'no-composer'
    }
    var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(area, value)
    area.dispatchEvent(new Event('input', { bubbles: true }))
    return 'typed'
  }
  var run = function (area, text, start, end, mode) {
    if (!area) {
      return Promise.resolve({ ok: false, why: 'no-area' })
    }
    mark = log.length
    area.focus()
    if (typeof start === 'number') {
      area.setSelectionRange(start, end)
    }
    if (mode === 'synthetic') {
      if (typeof DataTransfer !== 'function' || typeof ClipboardEvent !== 'function') {
        return Promise.resolve({ ok: false, why: 'no-DataTransfer' })
      }
      var dt = new DataTransfer()
      dt.setData('text/plain', text)
      var ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      var notPrevented = area.dispatchEvent(ev)
      return Promise.resolve({ ok: true, mode: mode, notPrevented: notPrevented, events: log.slice(mark) })
    }
    // trusted 不在页面里做：headless 下 navigator.clipboard 因「Document is not focused」必拒（实测），
    // 真粘贴改由 Node 侧写系统剪贴板 + Input.dispatchKeyEvent 发真 Ctrl+V（见 trustedPaste）。
    return Promise.resolve({ ok: false, why: 'trusted 由 Node 侧真按键负责，页面侧这条只走 synthetic' })
  }
  var scratchArea = function () {
    var area = document.getElementById('__pp_scratch')
    if (!area) {
      area = document.createElement('textarea')
      area.id = '__pp_scratch'
      area.setAttribute('style', 'position:fixed;left:-2400px;top:0;width:240px;height:120px')
      document.body.appendChild(area)
    }
    return area
  }
  var scratch = function (text, mode) {
    var area = scratchArea()
    area.value = ''
    return run(area, text, 0, 0, mode).then(function (row) {
      row.valueLen = String(area.value).length
      row.hit = String(area.value).indexOf('MECH_7C41') >= 0
      row.handlerCalled = !!(row.events && row.events.length)
      return row
    })
  }
  // trusted 那一遍的节奏由 Node 控制（写剪贴板 → 真 Ctrl+V），页面侧只管备好框与回读
  var scratchPrep = function () {
    var area = scratchArea()
    area.value = ''
    mark = log.length
    area.focus()
    area.setSelectionRange(0, 0)
    return 'ready'
  }
  var scratchRead = function () {
    var area = scratchArea()
    return {
      valueLen: String(area.value).length,
      hit: String(area.value).indexOf('MECH_7C41') >= 0,
      head: String(area.value).slice(0, 40),
      handlerCalled: log.length > mark,
      events: log.slice(mark),
    }
  }
  var focusComposer = function (start, end) {
    var area = composer()
    if (!area) {
      return 'no-composer'
    }
    area.focus()
    if (typeof start === 'number') {
      area.setSelectionRange(start, end)
    }
    return 'ready'
  }
  return {
    state: state,
    type: type,
    paste: function (text, start, end, mode) {
      return run(composer(), text, start, end, mode)
    },
    scratch: scratch,
    scratchPrep: scratchPrep,
    scratchRead: scratchRead,
    focusComposer: focusComposer,
    clickRestore: function (index) {
      var host = box()
      var hits = host ? Array.prototype.slice.call(host.querySelectorAll('[class*="pasteBack-"]')) : []
      var hit = hits[Number(index) || 0]
      if (!hit) {
        return 'no-restore-button'
      }
      hit.click()
      return 'clicked'
    },
    log: function () {
      return log.slice(-6)
    },
    clearLog: function () {
      log.length = 0
      return 0
    },
  }
}
const SEED = SEED_LINES.join('\n') + '\n' + 'window.__pp=(' + PAGE_HELPERS.toString() + ')()'

// ---------- 3. 三道源码自检（起浏览器**之前**，抄 _shots/pdf-pages-e2e.mjs 那套） ----------
const EOL = String.fromCharCode(10)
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
      const trimmedRow = row.trim()
      const isDefinition = trimmedRow.indexOf('const ' + name + ' = ') === 0
      const isComment = trimmedRow.charAt(0) === '*' || trimmedRow.indexOf('//') === 0
      if (!isDefinition && !isComment) {
        checked += 1
        const caller = innermostCallOf(self, match.index)
        if (caller !== 'inPage' && caller !== 'pollPage') {
          bad.push(name + ' 在第 ' + line + ' 行被 ' + caller + ' 拿着，没走 inPage/pollPage')
        }
      }
      match = finder.exec(self)
    }
  })
  return { names, checked, bad }
}
/** 把字符串与注释挖成空格（长度不变、行号不变），免得把注释里提到的变量名当成引用 */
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
/**
 * TDZ 自查：const / let 在**同一个顶层单元内**被引用的位置早于它的声明行 → 退出码 1。
 * 单元按「第 0 列开始算一个新单元」切：本文件排版固定（顶层语句从第 0 列开始，续行都缩进），
 * 这样切不会把 await import(...) 那种多行语句切成两半。
 */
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
/**
 * 这一行是不是真的把这个名字当变量用了：对象字面量里的「name: 1」只是键、
 * 括号 / 箭头里的 name 是**形参**（那是另一层作用域，声明从参数表那一刻才开始），都不算引用。
 * 不排这两类，probe(name) 与 async (event) => 都会报假阳性。
 */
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
/** 一行之内的 (...)=> 形参名（按括号配对回溯到那个 (，别把实参当形参） */
const arrowParamNames = (line) => {
  const names = []
  let idx = line.indexOf('=>')
  while (idx >= 0) {
    if (/\)[ ]*$/.test(line.slice(0, idx))) {
      let depth = 0
      for (let i = idx - 1; i >= 0; i -= 1) {
        const char = line[i]
        if (char === String.fromCharCode(41)) {
          depth += 1
        } else if (char === String.fromCharCode(40)) {
          if (depth === 0) {
            line
              .slice(i + 1, idx)
              .split(/[^A-Za-z0-9_$]+/)
              .filter((part) => /^[A-Za-z0-9_$]+$/.test(part))
              .forEach((part) => names.push(part))
            break
          }
          depth -= 1
        }
      }
    }
    idx = line.indexOf('=>', idx + 2)
  }
  return names
}
/**
 * 这个名字在第 offset 行之前是不是「绑定名」而不是「引用」：箭头形参表、function 形参表、解构目标。
 * donor 那份「括号里出现过就算形参」的松口径实测会漏掉 console.log(X) 与 if (X) 两种真先用后声明
 * （变异自检跑出来的），所以这份探针收紧成按括号配对认真解析形参表；_shots/pdf-pages-e2e.mjs 一个字没动。
 */
const isParamBinding = (rows, offset, name) => {
  const DOLLAR = String.fromCharCode(36)
  const EQUAL = String.fromCharCode(61)
  const escaped = name.split(DOLLAR).join('\\' + DOLLAR)
  const asFunctionParam = new RegExp('function[^(]*\\([^)]*[,)][ ]*' + escaped + '[A-Za-z0-9_$]*(?![A-Za-z0-9_$])')
  for (let at = 0; at < offset; at += 1) {
    const line = rows[at]
    if (arrowParamNames(line).indexOf(name) >= 0 || asFunctionParam.test(line)) {
      return true
    }
    if (/^(?:const|let)[ ]+[[{]/.test(line.trim()) && line.split(EQUAL)[0].indexOf(name) >= 0) {
      return true
    }
  }
  return false
}

const auditBlockScopedUses = () => {
  const self = fs.readFileSync(new URL(import.meta.url), 'utf8')
  const rows = scrubSource(self).split(EOL)
  const starts = []
  rows.forEach((line, at) => {
    if (/^[^ ]/.test(line)) {
      starts.push(at)
    }
  })
  const bad = []
  let functions = 0
  let declared = 0
  let skippedMulti = 0
  let skippedShadow = 0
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
      const hit = /^(?:const|let)[ ]+([A-Za-z0-9_$]+)/.exec(line.trim())
      if (!hit || hit[1].charAt(0) === String.fromCharCode(91) || line.trim().indexOf('for ') === 0) {
        return
      }
      const list = places.get(hit[1]) || []
      list.push(start + offset)
      places.set(hit[1], list)
    })
    places.forEach((atLines, name) => {
      declared += 1
      if (atLines.length > 1) {
        skippedMulti += 1
        return
      }
      if (isParamBinding(unit, atLines[0] - start, name)) {
        skippedShadow += 1
        return
      }
      for (let offset = 0; offset < atLines[0] - start; offset += 1) {
        if (lineUsesName(unit[offset], name)) {
          bad.push(name + ' 在第 ' + (start + offset + 1) + ' 行就被用了，可它是第 ' + (atLines[0] + 1) + ' 行才声明的')
          break
        }
      }
    })
  })
  return { functions, declared, skippedMulti, skippedShadow, bad }
}
/**
 * ASI 隐患自检：上一行是完整表达式收尾（字母 / 数字 / ) / ]），下一行却以下标 / 调用 / 一元
 * 那几个符号开头 —— 无分号风格下这会被读成「上一行末尾那个值的下标 / 调用」，跑起来就是
 * 「undefined 不能读 xxx」，跟真正的产品缺陷长得一模一样。
 */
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
    const endsComplete = /[A-Za-z0-9_$)\}]/.test(tail)
    const head = trimmed.charAt(0)
    const startsContinuation =
      head === String.fromCharCode(91) ||
      head === String.fromCharCode(40) ||
      head === String.fromCharCode(96) ||
      head === String.fromCharCode(43) ||
      head === String.fromCharCode(45)
    if (endsComplete && startsContinuation) {
      bad.push('第 ' + (at + 1) + ' 行以 ' + head + ' 开头，可上一行（第 ' + at + ' 行）是完整表达式，会被读成下标或调用')
    }
  })
  return { bad }
}

const sideAudit = auditPageSideCalls()
const tdzAudit = auditBlockScopedUses()
const asiAudit = auditAsiHazards()
if (tdzAudit.bad.length) {
  console.log('const/let 先用后声明（TDZ），探针直接退出：')
  tdzAudit.bad.forEach((row) => console.log('  ' + row))
  process.exit(1)
}
if (asiAudit.bad.length) {
  console.log('ASI 隐患（无分号风格下会被读成下标 / 调用），探针直接退出：')
  asiAudit.bad.forEach((row) => console.log('  ' + row))
  process.exit(1)
}
if (sideAudit.bad.length) {
  console.log('页面侧函数送错门，探针不起浏览器直接退出：')
  sideAudit.bad.forEach((row) => console.log('  ' + row))
  process.exit(1)
}
console.log('自检 1 TDZ：' + tdzAudit.functions + ' 个函数体、' + tdzAudit.declared + ' 条 const/let 声明，0 处先用后声明')
console.log('自检 2 ASI：0 处「上一行完整表达式 + 下一行以 [ ( 反引号 + - 开头」')
console.log('自检 3 走错门：页面侧函数 ' + sideAudit.names.length + ' 个、非定义处引用 ' + sideAudit.checked + ' 处，全部经 inPage/pollPage')
if (argOf('check', '') === '1') {
  console.log('--check=1：只跑三道源码自检，不起浏览器')
  process.exit(0)
}

// ---------- 4. 要打的那份产物（默认就是用户一直在用的那一份单文件，不再有任何实验版） ----------
const ARTIFACT = path.join(ROOT, 'DeepSeek-API-网页版.html')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
let staticServer = null
if (FORM === 'dist') {
  const distDir = path.resolve(ROOT, argOf('dist', 'official-chat-demo/dist'))
  if (!existsSync(path.join(distDir, 'index.html'))) {
    console.log('找不到 ' + path.join(distDir, 'index.html') + '，先跑一次生产构建')
    process.exit(1)
  }
  staticServer = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0].split('#')[0])
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '')
    const file = path.join(distDir, rel)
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
const PAGE = argOf(
  'page',
  FORM === 'dist' ? 'http://127.0.0.1:' + STATIC_PORT + '/index.html' : pathToFileURL(ARTIFACT).href
)
/**
 * 产物新鲜度：幕一那句判据只有在「产物比修复源码新」时才成立，否则测的是旧构建 ——
 * 用户第一次那张截图就是被旧产物 + 旧草稿坑的，这道门不许凭人脑记。
 */
const crypto = await import('node:crypto')
const fixMtime = statSync(FIX_SOURCE).mtime
let artifactInfo = null
if (PAGE.indexOf('file:') === 0) {
  const hitPath = decodeURIComponent(new URL(PAGE).pathname).replace(/^\/([A-Za-z]:)/, '$1')
  if (!existsSync(hitPath)) {
    console.log('找不到产物：' + hitPath)
    process.exit(1)
  }
  const st = statSync(hitPath)
  artifactInfo = {
    file: hitPath,
    bytes: st.size,
    mtime: st.mtime.toISOString(),
    sha256: crypto.createHash('sha256').update(fs.readFileSync(hitPath)).digest('hex').slice(0, 12),
    fixSourceMtime: fixMtime.toISOString(),
    builtAfterFix: st.mtime.getTime() > fixMtime.getTime(),
  }
  console.log('[产物] ' + hitPath)
  console.log(
    '[产物] ' + st.size + ' B @' + st.mtime.toISOString() + ' sha256:' + artifactInfo.sha256 +
    ' 比修复源码（' + fixMtime.toISOString() + '）新 = ' + artifactInfo.builtAfterFix
  )
}

// ---------- 5. 浏览器 ----------
const profileDirs = []
const KEEP_PROFILE = argOf('keep-profile', '0') === '1'
const ALLOW_NO_TRUSTED = argOf('allow-no-trusted', '0') === '1'
/**
 * --no-clipboard=1：**一个字节都不碰系统剪贴板**（用户明确要求时用）。
 * trusted 引擎的三条腿全靠 Node 侧 pwsh 读写剪贴板，所以在唯一的咽喉 runPwsh 上直接封死：
 * trusted 必然判不成立，配合 --allow-no-trusted=1 走完 A/B/C/E（synthetic 强判据），D / F 自动降级标 weakened。
 */
const NO_CLIPBOARD = argOf('no-clipboard', '0') === '1'
const launchBrowser = (retry) => {
  const dir = path.join(OUT, 'paste-desktop-profile-' + stamp + (retry ? '-retry' : ''))
  profileDirs.push(dir)
  return spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--allow-file-access-from-files',
      '--mute-audio',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + dir,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
}
let browser = launchBrowser(false)
const closeAll = () => {
  try {
    browser.kill()
  } catch {}
  if (staticServer) {
    staticServer.close()
  }
}
/** 今天刚清掉 146 个历史 profile / 3.4 GB —— 默认跑完删自己的，要留才加 --keep-profile=1 */
const cleanupProfiles = () => {
  if (KEEP_PROFILE) {
    console.log('[profile] --keep-profile=1，留着 ' + profileDirs.join(' '))
    return
  }
  profileDirs.forEach((dir) => {
    if (!existsSync(dir)) {
      return
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 })
      console.log('[profile] 已删 ' + dir)
    } catch (error) {
      console.log('[profile] 没删掉，手动删 ' + dir + '：' + error.message)
    }
  })
}
const getJson = async (url) => {
  const response = await fetch(url)
  return response.json()
}
let ws = null
let nextId = 1
const pending = new Map()
const events = []
let targetSession = null
const send = (method, params, sessionId) => {
  const id = nextId
  nextId += 1
  const payload = { id, method, params: params || {} }
  if (sessionId || targetSession) {
    payload.sessionId = sessionId || targetSession
  }
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify(payload))
  })
}
const pollTarget = async () => {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await getJson('http://127.0.0.1:' + CDP_PORT + '/json/list')
      const target = list.filter((item) => item.type === 'page' && item.webSocketDebuggerUrl)[0]
      if (target) {
        const socket = new WebSocket(target.webSocketDebuggerUrl)
        await new Promise((resolve, reject) => {
          socket.addEventListener('open', resolve, { once: true })
          socket.addEventListener('error', reject, { once: true })
        })
        socket.addEventListener('message', (msg) => {
          const data = JSON.parse(String(msg.data))
          if (data.id && pending.has(data.id)) {
            const box = pending.get(data.id)
            pending.delete(data.id)
            if (data.error) {
              box.reject(new Error(JSON.stringify(data.error)))
            } else {
              box.resolve(data.result)
            }
          } else if (data.method) {
            events.push(data)
          }
        })
        return { target, ws: socket }
      }
    } catch {}
    await sleep(400)
  }
  throw new Error('Edge CDP 没起来（端口 ' + CDP_PORT + '）')
}
const opened = await pollTarget().catch(async (error) => {
  console.log('首连失败（' + error.message + '），换 profile 再拉一次')
  try {
    browser.kill()
  } catch {}
  browser = launchBrowser(true)
  return pollTarget()
})
ws = opened.ws
console.log('[CDP] ' + opened.target.url)
/** 下载围栏：连上之后的第一条命令就把下载钉进 _shots/_download-sink，别把文件拉进用户下载目录 */
await silenceDownloads(send)
await send('Runtime.enable')
await send('Page.enable')
await send('DOM.enable')
/** 剪贴板读权限：让「真剪贴板 + execCommand('paste')」这条最忠实的路在 headless 下也能走通 */
let permissionGrant = null
try {
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
  permissionGrant = 'granted(全部来源)'
} catch (error) {
  permissionGrant = 'failed: ' + error.message
}
console.log('[剪贴板权限] ' + permissionGrant)
/** 每份新文档都先落服务商 + 清 IndexedDB + 挂页面侧助手（SEED 在应用脚本之前跑） */
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })
await send('Target.createTarget', { url: 'about:blank' })

// ---------- 6. 读数与断言 ----------
const failures = []
/** 判据：hard=true 计入退出码；false 只报告（移动端那一遍） */
const judge = (hard, label, condition, reading) => {
  if (condition) {
    console.log('  ok  ' + label)
    return true
  }
  if (hard) {
    console.log('  FAIL ' + label + ' → ' + JSON.stringify(reading).slice(0, 400))
    failures.push(label)
  } else {
    console.log('  注意（只报告，不计入判据） ' + label + ' → ' + JSON.stringify(reading).slice(0, 400))
  }
  return !!condition
}
const inPage = async (fn, args) => {
  const expression = '(' + fn.toString() + ')' + '(' + (args || []).map((value) => JSON.stringify(value)).join(',') + ')'
  const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (out.exceptionDetails) {
    throw new Error('页面侧异常：' + JSON.stringify(out.exceptionDetails).slice(0, 500))
  }
  return out.result && out.result.value
}
/** Node 侧等待：回调只许读 Node 进程里的东西，抓到页面侧全局就抛错（上一版就是在这里崩的） */
const waitFor = async (label, fn, predicate, maxMs, stepMs) => {
  const code = String(fn)
  if (PAGE_SIDE.test(code)) {
    throw new Error('探针走错门：「' + label + '」的回调引用了页面侧对象，应该走 inPage / pollPage')
  }
  const startedAt = Date.now()
  let last = null
  while (Date.now() - startedAt < maxMs) {
    last = await fn()
    if (predicate(last)) {
      return last
    }
    await sleep(stepMs || 400)
  }
  return last
}
/** 页面侧轮询：回调交给 Runtime.evaluate，Node 侧只判断结果 */
const pollPage = async (label, fn, predicate, maxMs, stepMs) => {
  if (typeof fn !== 'function') {
    throw new Error('探针用错了：pollPage(' + label + ') 要的是页面侧函数本身')
  }
  const startedAt = Date.now()
  let last = null
  while (Date.now() - startedAt < maxMs) {
    last = await inPage(fn)
    if (predicate(last)) {
      return last
    }
    await sleep(stepMs || 300)
  }
  return last
}
const rowsOf = (list) =>
  list
    .filter((item) => item.method === 'Runtime.consoleAPICalled')
    .map((item) => ({
      type: String(((item.params || {}).type) || ''),
      text: ((item.params || {}).args || [])
        .map((arg) => String(arg.value === undefined ? arg.description || arg.type : arg.value))
        .join(' '),
    }))
    .concat(
      list
        .filter((item) => item.method === 'Runtime.exceptionThrown')
        .map((item) => ({ type: 'error', text: JSON.stringify((item.params || {}).exceptionDetails || {}).slice(0, 240) }))
    )
const errorsSince = (mark) =>
  rowsOf(events.slice(mark)).filter((row) => row.type === 'error' && row.text.indexOf('favicon') < 0)
/** 这份单文件同时带着 PDF 整页转图：粘贴这一幕里若冒 pdf 相关噪音，单独捞出来报（两处改动叠加的相互作用） */
const pdfNoiseSince = (mark) => rowsOf(events.slice(mark)).filter((row) => /pdf|页转图|整页/i.test(row.text))
const shot = async (name) => {
  const out = await send('Page.captureScreenshot', { format: 'png' })
  const file = path.join(OUT, name + '.png')
  writeFileSync(file, Buffer.from(out.data, 'base64'))
  console.log('  截图 ' + name + '.png')
}
/**
 * trusted 引擎的三条腿（全部 Node 侧、全部同步，保证任何退出路径都能把剪贴板还原回去）：
 * 写系统剪贴板 → 焦点仿真 + bringToFront → Input.dispatchKeyEvent 发真 Ctrl+V。
 * 不用 navigator.clipboard：headless 页面没有焦点，那条 API 必拒 NotAllowedError（实测）。
 */
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-Command']
const runPwsh = (command) => {
  // 封死剪贴板时连进程都不 spawn：这条探针里 runPwsh 的六个调用点全是剪贴板操作，没有别的用途
  if (NO_CLIPBOARD) {
    return { status: -1, stdout: '', stderr: 'no-clipboard=1：按用户要求不碰系统剪贴板' }
  }
  const exes = ['pwsh.exe', 'powershell.exe']
  for (let i = 0; i < exes.length; i += 1) {
    const r = spawnSync(exes[i], PS_ARGS.concat(command), { encoding: 'utf8', timeout: 30000, windowsHide: true })
    if (r.error && r.error.code === 'ENOENT') {
      continue
    }
    return r
  }
  return { status: -1, stdout: '', stderr: 'pwsh.exe / powershell.exe 都找不到' }
}
const sha8 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 8)
/** 读剪贴板只回长度与 sha8，正文不进日志（那是用户自己的剪贴板） */
const clipRead = () => {
  const r = runPwsh('$s = Get-Clipboard -Raw; $img = $null; try { $img = Get-Clipboard -Format Image } catch {}; $tag = $(if ($null -ne $img) { "IMG" } else { "noimg" }); if ($null -eq $s) { Write-Output ("EMPTY|" + $tag) } else { Write-Output ("TEXT|" + $tag + "|" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s))) }')
  const line = String(r.stdout || '').split(String.fromCharCode(10)).filter((row) => row.trim().length > 0).pop() || ''
  const parts = line.trim().split('|')
  if (parts[0] === 'TEXT' && parts.length >= 3) {
    const text = Buffer.from(parts.slice(2).join('|'), 'base64').toString('utf8')
    return { kind: 'text', hasImage: parts[1] === 'IMG', text }
  }
  if (parts[0] === 'EMPTY') {
    return { kind: 'empty', hasImage: parts[1] === 'IMG', text: '' }
  }
  return { kind: 'unknown', hasImage: false, text: '', why: String(r.stderr || line).trim().slice(0, 160) }
}
/** 写剪贴板走临时文件，绕开命令行引号与中文；Set-Clipboard 会补尾部换行，比较时统一交给 normText 归一 */
const clipWrite = (text) => {
  const tmp = path.join(os.tmpdir(), 'paste-probe-clip-' + stamp + '.txt')
  writeFileSync(tmp, String(text), 'utf8')
  const r = runPwsh("$t = [IO.File]::ReadAllText('" + tmp + "', [Text.Encoding]::UTF8).TrimEnd([char]13, [char]10); Set-Clipboard -Value $t")
  try {
    fs.rmSync(tmp, { force: true })
  } catch {}
  return { status: r.status === 0, err: String(r.stderr || '').trim().slice(0, 200) }
}
const clipClear = () => runPwsh('Clear-Clipboard')
/** 剪贴板里可能是图片（实测用户当前就是：EMPTY|IMG）：探针只能还原文字，所以动手前先把图存成 PNG，别让人家东西凭空没了 */
const clipDumpImage = (tag) => {
  const file = path.join(OUT, 'clipboard-backup-' + stamp + '-' + tag + '.png')
  const r = runPwsh("$img = $null; try { $img = Get-Clipboard -Format Image } catch {}; if ($null -ne $img) { $img.Save('" + file + "'); Write-Output 'SAVED' } else { Write-Output 'NOIMG' }")
  return { saved: String(r.stdout || '').trim().indexOf('SAVED') >= 0, file }
}
/** Ctrl+V 三段：rawKeyDown → char → keyUp（modifiers 2 = Ctrl，VK 86 = V） */
const pressControlV = async () => {
  const base = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: 2 }
  await send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, base))
  await send('Input.dispatchKeyEvent', Object.assign({ type: 'char', text: 'v' }, base))
  await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base))
}
/** 一次真粘贴：写系统剪贴板 → 抢焦点 → 真 Ctrl+V；target 决定粘到哪个框（'scratch' 或 'composer'） */
const trustedPaste = async (text, target, start, end) => {
  const wrote = clipWrite(text)
  if (!wrote.status) {
    return { ok: false, why: 'Set-Clipboard 失败：' + wrote.err }
  }
  const back = clipRead()
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await send('Page.bringToFront')
  let prep = 'skip'
  if (target === 'scratch') {
    prep = await inPage(SCRATCH_PREP)
  } else {
    prep = await inPage(FOCUS_COMPOSER, [start, end])
  }
  await sleep(200)
  await pressControlV()
  await sleep(520)
  return { ok: true, via: 'ctrl+v', clipLength: back.text.length, clipSha8: sha8(back.text), prep }
}
/** 真粘贴要过系统剪贴板：CRLF 与 Set-Clipboard 补的尾部换行先归一再比 */
const normText = (value) =>
  String(value === null || value === undefined ? '' : value).split('\r\n').join('\n').replace(/[\r\n]+$/, '')

// ---------- 7. 页面侧操作与读数（只经 inPage / pollPage 送进页面） ----------
const READ_DOC = () => String(window.__probeDoc || 'none')
const READ_STATE = () => window.__pp.state()
const TYPE_TEXT = (value) => window.__pp.type(value)
const RUN_PASTE = (text, start, end, mode) => window.__pp.paste(text, start, end, mode)
const SCRATCH_TEST = (text, mode) => window.__pp.scratch(text, mode)
const CLICK_RESTORE = (index) => window.__pp.clickRestore(index)
const SCRATCH_PREP = () => window.__pp.scratchPrep()
const SCRATCH_READ = () => window.__pp.scratchRead()
const FOCUS_COMPOSER = (start, end) => window.__pp.focusComposer(start, end)
const READ_PASTE_LOG = () => window.__pp.log()
const CLEAR_PASTE_LOG = () => window.__pp.clearLog()
const CLICK_NEW_CHAT = () => {
  const nodes = Array.prototype.slice.call(document.querySelectorAll('button,a,[role=button]'))
  const hit = nodes.filter((node) => ((node.getAttribute('aria-label') || '') + (node.innerText || '')).indexOf('开启新对话') >= 0)[0]
  if (!hit) {
    return 'no-new-chat'
  }
  hit.click()
  return 'new-chat'
}
const DESKTOP = { width: 1280, height: 800, dpr: 1, mobile: false, touch: false }
const PHONE = { width: 390, height: 844, dpr: 3, mobile: true, touch: true }
const SHORT_TEXT = '这一段只有几十个字，应该照旧留在输入框里，不该变成附件卡片。'
const USER_LINES = '这一段是用户自己敲的第一行\n' + '这一段是用户自己敲的第二行\n'
const HEAD_TEXT = HEAD_MARK + '\n' + USER_LINES
const MID_TEXT = '头一段话在这里\n尾一段话在这里\n'
/** 跨幕换配置一律 about:blank 换一份新文档，再用 __probeDoc 随机号确认真的换了 */
let lastDoc = 'none'
const openFresh = async (view, active) => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(320)
  const anchored = PAGE.indexOf('#') >= 0 ? PAGE : PAGE + '#'
  await send('Page.navigate', { url: anchored + 'active=' + active })
  await sleep(4200)
  await send('Emulation.setDeviceMetricsOverride', { width: view.width, height: view.height, deviceScaleFactor: view.dpr, mobile: view.mobile })
  await send('Emulation.setTouchEmulationEnabled', view.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
  await sleep(500)
  const newChat = await inPage(CLICK_NEW_CHAT)
  await sleep(400)
  const doc = await inPage(READ_DOC)
  const fresh = doc !== 'none' && doc !== lastDoc
  lastDoc = doc
  return { doc, fresh, newChat }
}
const residueOf = (value) => SUBS.filter((row) => String(value).indexOf(row.text) >= 0).map((row) => row.name)
const result = {
  ok: true,
  startedAt: new Date(stamp).toISOString(),
  page: PAGE,
  form: FORM,
  cdp: CDP_PORT,
  artifact: artifactInfo,
  clipboardPermission: permissionGrant,
  pasteText: { bytes: CPP_BYTES, codepoints: CPP_CODEPOINTS, lines: cppLines.length, head: SUBS[0].text, mid: SUBS[1].text, tail: SUBS[2].text },
  shortText: SHORT_TEXT,
  headText: HEAD_TEXT,
  mechanism: [],
  enginesUsable: [],
  main: null,
  acts: [],
  pdfNoise: [],
  failures: [],
  clipboard: { backup: null, restored: null },
  weakened: {},
  mechanismAbort: null,
}
const note = (row) => {
  result.acts.push(row)
  console.log('  读数 ' + JSON.stringify(row).slice(0, 620))
  return row
}

// ---------- 7b. trusted 的三条腿之二之三：动用户剪贴板必须先存后还（硬要求），profile 默认跑完就删 ----------
const trustedComposerPaste = async (text, start, end) => trustedPaste(text, 'composer', start, end)
const trustedScratchPaste = async (text) => {
  const meta = await trustedPaste(text, 'scratch', 0, 0)
  if (!meta.ok) {
    return meta
  }
  const row = await inPage(SCRATCH_READ)
  const event = row && row.events && row.events.length ? row.events[row.events.length - 1] : null
  return { ok: true, meta, row, event, hit: !!(row && row.hit) }
}
/** synthetic 走页面侧派发，trusted 走 Node 侧真按键 —— 各幕只管调这个，不关心引擎 */
const pasteIntoComposer = async (engine, text, start, end) =>
  engine === 'trusted' ? trustedComposerPaste(text, start, end) : inPage(RUN_PASTE, [text, start, end, engine])
/** trusted 的成立条件：事件可信 + scratch 里真的出现探针写进剪贴板的那串字 */
const TRU_OK_BASE = (row, event) => !!(row && event && event.trusted === true && row.hit && row.valueLen > 0)
const writeResult = () =>
  writeFileSync(path.join(OUT, 'paste-desktop-e2e-result.json'), JSON.stringify(result, null, 1), 'utf8')
/** 剪贴板是用户的：进场先原样存下来，任何退出路径（含崩溃）都要还回去 */
const clipBackup = clipRead()
result.clipboard.backup = {
  kind: clipBackup.kind,
  length: clipBackup.text.length,
  sha8: sha8(clipBackup.text),
  hasImage: clipBackup.hasImage,
  why: clipBackup.why || null,
}
let imageDump = null
if (clipBackup.hasImage) {
  imageDump = clipDumpImage('original')
  console.log('[剪贴板] ⚠ 用户剪贴板里有图片：探针只能还原**文字**，图片已尽力存成 ' + (imageDump.saved ? imageDump.file : '**没存下来**') + '（还原文字后图片位置会被覆盖，需要的话从那个 PNG 重新复制）')
}
result.clipboard.backup.textFile = null
result.clipboard.backup.imagePng = imageDump ? imageDump.file : null
result.clipboard.backup.imageSaved = imageDump ? imageDump.saved : null
console.log(
  '[剪贴板] 已存下用户原内容：kind=' + clipBackup.kind + ' 长度=' + clipBackup.text.length + ' sha8=' + sha8(clipBackup.text)
)
/** 备份正文落盘（只在原来确有文字时），还原时按文件读，避免命令行引号与中文问题 */
const clipBackupFile = clipBackup.kind === 'text' ? path.join(os.tmpdir(), 'paste-probe-clip-backup-' + stamp + '.txt') : null
if (clipBackupFile) {
  writeFileSync(clipBackupFile, clipBackup.text, 'utf8')
}
let clipRestored = false
const restoreClipboard = () => {
  if (clipRestored || clipBackup.kind === 'unknown') {
    return
  }
  clipRestored = true
  const imgFile = imageDump && imageDump.saved ? imageDump.file : null
  const textPart = clipBackupFile ? "if (Test-Path '" + clipBackupFile + "') { $text = [IO.File]::ReadAllText('" + clipBackupFile + "', [Text.Encoding]::UTF8) }" : ''
  const imgPart = imgFile ? "if (Test-Path '" + imgFile + "') { $img = [System.Drawing.Bitmap]::new([IO.File]::ReadAllBytes('" + imgFile + "')) }" : ''
  const script = "$ErrorActionPreference='SilentlyContinue'; Add-Type -AssemblyName System.Windows.Forms; $text = $null; $img = $null; " + textPart + '; ' + imgPart +
    "; if ($null -eq $text -and $null -eq $img) { Clear-Clipboard; Write-Output 'CLEARED'; exit }; try { $d = New-Object System.Windows.Forms.DataObject; if ($null -ne $text) { $d.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $text) }; if ($null -ne $img) { $d.SetData([System.Windows.Forms.DataFormats]::Bitmap, $img) }; [System.Windows.Forms.Clipboard]::SetDataObject($d, $true); Write-Output 'DATAOBJECT' } catch { if ($null -ne $img) { [System.Windows.Forms.Clipboard]::SetImage($img); Write-Output 'IMAGEONLY' } elseif ($null -ne $text) { Set-Clipboard -Value $text; Write-Output 'TEXTONLY' } else { Clear-Clipboard; Write-Output 'CLEARED' } }"
  const done = runPwsh(script)
  const now = clipRead()
  const sameText = now.kind === clipBackup.kind && sha8(now.text) === sha8(clipBackup.text)
  const sameImage = now.hasImage === clipBackup.hasImage
  const same = sameText && sameImage
  result.clipboard.restored = {
    how: String(done.stdout || '').trim(),
    kind: now.kind,
    length: now.text.length,
    sha8: sha8(now.text),
    hasImage: now.hasImage,
    textVerified: sameText,
    imageVerified: sameImage,
    verified: same,
  }
  console.log('[剪贴板] 还原（' + result.clipboard.restored.how + '）' + (same ? '，读回核对一致' : '，**读回核对不一致，请手工检查剪贴板**') + '：kind=' + now.kind + ' 长度=' + now.text.length + ' 图片=' + now.hasImage)
  if (same && imgFile) {
    try {
      fs.rmSync(imgFile, { force: true })
    } catch {}
  }
  if (clipBackupFile) {
    try {
      fs.rmSync(clipBackupFile, { force: true })
    } catch {}
  }
  if (!same && imgFile) {
    console.log('[剪贴板] 原图留在 ' + imgFile + '，需要的话从它重新复制')
  }
  writeResult()
}
process.on('exit', () => {
  restoreClipboard()
  cleanupProfiles()
})
const finishWith = async (code) => {
  await send('Browser.close').catch(() => {})
  closeAll()
  await sleep(900)
  restoreClipboard()
  cleanupProfiles()
  process.exit(code)
}

// ---------- 8. 幕〇：机制自证，两条引擎各按自己的性质判（别再要求「两条都真插入」，那条永远满足不了） ----------
console.log('[桌面 幕〇] 机制自证：synthetic 只验「事件到达真输入框」，trusted 必须「真的插进去了」')
const opened0 = await openFresh(DESKTOP, 'probe')
judge(true, '[桌面 幕〇] 拿到的是新文档（__probeDoc 与上一幕不同）', opened0.fresh, opened0)
const synRow = await inPage(SCRATCH_TEST, [MECH_TEXT, 'synthetic'])
const synEvent = synRow && synRow.events && synRow.events.length ? synRow.events[synRow.events.length - 1] : null
const SYN_OK = !!(synEvent && synEvent.onComposer === true && synEvent.plain === MECH_TEXT.length && synEvent.prevented === false)
result.mechanism.push({ mode: 'synthetic', 判据: 'paste 事件到达真 textarea 且 clipboardData 带正文（未受信事件不要求默认插入）', row: synRow, event: synEvent, usable: SYN_OK })
console.log('  synthetic → ' + JSON.stringify({ 事件到达: SYN_OK, 探针框里出现内容: !!(synRow && synRow.hit), 事件: synEvent }))
judge(true, '[桌面 幕〇] synthetic：事件真到达探针自己的 textarea 且带着正文（插入不发生是 Blink 的规则，不是判据）', SYN_OK, synRow)
const truRow = await trustedScratchPaste(MECH_TEXT)
const truEvent = truRow && truRow.event ? truRow.event : null
const truValue = truRow && truRow.row ? truRow.row : null
const TRU_OK = !!(TRU_OK_BASE(truValue, truEvent))
result.mechanism.push({ mode: 'trusted', 判据: 'isTrusted=true 且 scratch textarea 里真出现内容', meta: truRow && truRow.meta, row: truValue, event: truEvent, usable: TRU_OK })
console.log('  trusted → ' + JSON.stringify(truRow).slice(0, 460))
judge(true, '[桌面 幕〇] trusted：真系统剪贴板 + 真 Ctrl+V 之后 scratch 里真的出现内容', TRU_OK, truRow)
const ENGINES = { synthetic: SYN_OK, trusted: TRU_OK }
result.enginesUsable = [SYN_OK ? 'synthetic' : null, TRU_OK ? 'trusted' : null].filter((row) => !!row)
result.main = 'A/B/C/E=synthetic，D/F=' + (TRU_OK ? 'trusted' : 'synthetic（弱证据）')
await shot('paste-desktop-00-mechanism')
if (!SYN_OK || !TRU_OK) {
  const why = []
  if (!SYN_OK) {
    why.push('synthetic 的 paste 事件没到达真 textarea —— 幕A/B/C/E 全部不可信')
  }
  if (!TRU_OK) {
    why.push('trusted 真按键没能真插入 —— D/F 只能走弱证据')
  }
  result.mechanismAbort = why.join('；')
  if (!SYN_OK || !ALLOW_NO_TRUSTED) {
    result.failures.push('机制自证失败：' + result.mechanismAbort)
    result.ok = false
    writeResult()
    console.log('\n机制不成立：' + result.mechanismAbort + '\n退出码 2（绝不当成通过）。想让 D/F 降级跑完就加 --allow-no-trusted=1。')
    await finishWith(2)
  }
  result.weakened.D = true
  result.weakened.F = true
  console.log('  ⚠ ' + result.mechanismAbort + ' —— 按 --allow-no-trusted=1 继续，D / F 标 weakened:true')
}

// ---------- 9. 幕 A：空框粘长文 ----------
const runA = async (engine, hard) => {
  const tag = '[' + (hard ? '桌面' : '移动') + ' 幕A 空框粘长文/' + engine + ']'
  console.log(tag)
  const openedAct = await openFresh(hard ? DESKTOP : PHONE, 'probe')
  judge(hard, tag + ' 新文档守卫', openedAct.fresh, openedAct)
  const clean = await inPage(READ_STATE)
  note({ tag, 起点: { valueLength: clean.length, cards: clean.cards, dialog: clean.dialog } })
  judge(hard, tag + ' 起点干净：输入框空、附件 0、没有弹窗', clean.found && clean.value === '' && clean.cards === 0 && !clean.dialog, clean)
  const mark = events.length
  await inPage(CLEAR_PASTE_LOG)
  const dispatched = await pasteIntoComposer(engine, CPP, 0, 0)
  const after = await pollPage(tag, READ_STATE, (value) => !!value && value.cards >= 1, 9000, 250)
  const logs = await inPage(READ_PASTE_LOG)
  const last = logs.length ? logs[logs.length - 1] : null
  note({ tag, 粘贴后: { valueLength: after.length, value: after.value, cards: after.cards, cardDivs: after.cardDivs, names: after.names, restore: after.restore, caret: [after.selStart, after.selEnd], 事件: last, 派发: dispatched } })
  judge(hard, tag + ' 附件卡片 +1', after.cards === clean.cards + 1, { before: clean.cards, after: after.cards })
  const cardText = after.names.join('|') + '|' + (after.texts || []).join('|')
  judge(hard, tag + ' 卡片上看得见首行当文件名且是 .txt', cardText.indexOf('PASTE_HEAD_4A7C') >= 0 && cardText.indexOf('.txt') >= 0, { names: after.names, texts: after.texts })
  const residue = residueOf(after.value)
  judge(hard, tag + ' 输入框不含粘贴内容（首行 / 中间行 / 末行 / #endif 都没命中）', residue.length === 0, { 命中: residue, valueLength: after.length })
  judge(hard, tag + ' 输入框彻底是空的', after.value === '', { valueLength: after.length })
  judge(hard, tag + ' 卡片上有「粘贴原文至输入框」退路', after.restore >= 1 && after.restoreByLabel >= 1, { restore: after.restore, restoreByLabel: after.restoreByLabel })
  judge(hard, tag + ' 粘贴事件被拦住（defaultPrevented）且落在输入框上、没带文件', !!last && last.prevented === true && last.onComposer === true && last.files === 0, last)
  if (engine === 'trusted') {
    judge(hard, tag + ' 事件是可信的（isTrusted=true，真 Ctrl+V 进来的）', !!last && last.trusted === true, last)
  }
  judge(hard, tag + ' 事件带的正文字数 = ' + CPP_CODEPOINTS, !!last && last.plain === CPP_CODEPOINTS, last)
  const errs = errorsSince(mark)
  judge(hard, tag + ' 控制台 0 报错', errs.length === 0, errs)
  const noise = pdfNoiseSince(mark)
  if (noise.length) {
    result.pdfNoise.push({ tag, rows: noise })
    console.log('  ⚠ pdfPages 相关控制台噪音（照实报，不动判据） ' + JSON.stringify(noise).slice(0, 400))
  }
  await shot('paste-' + (hard ? 'desktop' : 'mobile') + '-A-' + engine)
  return after
}

// ---------- 10. 幕 B：框里已有用户敲的字再粘（本轮最重要的一条） ----------
const runB = async (engine, hard) => {
  const tag = '[' + (hard ? '桌面' : '移动') + ' 幕B 已有文字再粘/' + engine + ']'
  console.log(tag)
  const openedAct = await openFresh(hard ? DESKTOP : PHONE, 'probe')
  judge(hard, tag + ' 新文档守卫', openedAct.fresh, openedAct)
  await inPage(TYPE_TEXT, [HEAD_TEXT])
  await sleep(500)
  const before = await inPage(READ_STATE)
  note({ tag, 粘贴前: { value: before.value, valueLength: before.length, cards: before.cards } })
  judge(hard, tag + ' 粘贴前框里是用户敲的那几行', before.value === HEAD_TEXT && before.cards === 0, before)
  const at = before.value.length
  const mark = events.length
  await inPage(CLEAR_PASTE_LOG)
  await pasteIntoComposer(engine, CPP, at, at)
  const after = await pollPage(tag, READ_STATE, (value) => !!value && value.cards >= 1, 9000, 250)
  note({ tag, 粘贴后: { value: after.value, valueLength: after.length, cards: after.cards, caret: [after.selStart, after.selEnd], 插入点: at } })
  judge(hard, tag + ' **HEAD_MARK_7Q 还在**：用户已敲的字没被清掉', String(after.value).indexOf(HEAD_MARK) >= 0, { value: after.value })
  judge(hard, tag + ' 用户敲的那几行一字不差地留着', after.value === HEAD_TEXT, { 实际: after.value, 期望: HEAD_TEXT })
  const residue = residueOf(after.value)
  judge(hard, tag + ' 同时不含粘贴内容', residue.length === 0, { 命中: residue })
  judge(hard, tag + ' 附件卡片 +1', after.cards === before.cards + 1, { before: before.cards, after: after.cards })
  judge(hard, tag + ' 光标停在插入点 ' + at, after.selStart === at && after.selEnd === at, { 实测: [after.selStart, after.selEnd], 期望: at })
  const errs = errorsSince(mark)
  judge(hard, tag + ' 控制台 0 报错', errs.length === 0, errs)
  await shot('paste-' + (hard ? 'desktop' : 'mobile') + '-B-' + engine)
  return after
}

// ---------- 11. 幕 C：中间插入时光标必须回插入点（这条原本只是推演，这里要实测数） ----------
const runC = async (engine, caret) => {
  const tag = '[桌面 幕C 中间插入光标@' + caret + '/' + engine + ']'
  console.log(tag)
  const openedAct = await openFresh(DESKTOP, 'probe')
  judge(true, tag + ' 新文档守卫（__probeDoc 是新的）', openedAct.fresh, openedAct)
  await inPage(TYPE_TEXT, [MID_TEXT])
  await sleep(500)
  const before = await inPage(READ_STATE)
  judge(true, tag + ' 粘贴前是那两行占位文本', before.value === MID_TEXT, before)
  const mark = events.length
  await pasteIntoComposer(engine, CPP, caret, caret)
  const after = await pollPage(tag, READ_STATE, (value) => !!value && value.cards >= 1, 9000, 250)
  note({ tag, 粘贴后: { value: after.value, valueLength: after.length, cards: after.cards, 光标实测: [after.selStart, after.selEnd], 期望: caret } })
  judge(true, tag + ' 插入点前后的原文都留着', after.value === MID_TEXT, { 实际: after.value })
  judge(true, tag + ' 光标实测落回插入点 ' + caret + '（推演 → 实测）', after.selStart === caret && after.selEnd === caret, { 实测: [after.selStart, after.selEnd], 期望: caret })
  const errs = errorsSince(mark)
  judge(true, tag + ' 控制台 0 报错', errs.length === 0, errs)
  await shot('paste-desktop-C-' + caret)
  return after
}
// ---------- 12. 幕 D：短文本照旧进输入框、不许变附件（本质是「默认动作要真进框」→ 必须 trusted） ----------
const runD = async (engine) => {
  const weakened = engine !== 'trusted'
  const tag = '[桌面 幕D 短文本/' + engine + (weakened ? ' ⚠弱证据' : '') + ']'
  console.log(tag)
  const openedAct = await openFresh(DESKTOP, 'probe')
  judge(true, tag + ' 新文档守卫（__probeDoc 是新的）', openedAct.fresh, openedAct)
  const clean = await inPage(READ_STATE)
  const mark = events.length
  await inPage(CLEAR_PASTE_LOG)
  const dispatched = await pasteIntoComposer(engine, SHORT_TEXT, 0, 0)
  await sleep(800)
  const after = await inPage(READ_STATE)
  const logs = await inPage(READ_PASTE_LOG)
  const last = logs.length ? logs[logs.length - 1] : null
  const got = normText(after.value)
  const want = normText(SHORT_TEXT)
  result.weakened.D = weakened
  note({ tag, weakened, 派发: dispatched, 粘贴后: { value: after.value, valueLength: after.length, cards: after.cards, 事件: last } })
  judge(true, tag + ' 附件数不变（还是 ' + clean.cards + ' 张）', after.cards === clean.cards, { before: clean.cards, after: after.cards })
  judge(true, tag + ' 短文本没被拦（defaultPrevented = false，走浏览器默认）', !!last && last.prevented === false, last)
  if (weakened) {
    console.log('  注意（弱证据）trusted 不可用：「文本真的进框」只能靠 defaultPrevented=false + 卡片数不变间接推断，**不能当强证据**')
    judge(true, tag + ' 【弱证据】输入框里看得见这段短文本', got.indexOf(want) >= 0, { 实际: got })
  } else {
    const tail = got.slice(want.length)
    note({ tag, 真插入尾部: JSON.stringify(tail) })
    judge(true, tag + ' 短文本真的进了输入框（真 Ctrl+V，整段一致）', got === want || (got.slice(0, want.length) === want && /^v*$/.test(tail)), { 实际: got, 期望: want, 尾部多余: JSON.stringify(tail) })
    judge(true, tag + ' 事件可信（isTrusted=true，真按键进来的）', !!last && last.trusted === true, last)
  }
  const errs = errorsSince(mark)
  judge(true, tag + ' 控制台 0 报错', errs.length === 0, errs)
  await shot('paste-desktop-D')
  return after
}
// ---------- 13. 幕 E：卡片上的「粘贴原文至输入框」退路照旧好用 ----------
const runE = async (engine) => {
  const tag = '[桌面 幕E 退路按钮/' + engine + ']'
  console.log(tag)
  const openedAct = await openFresh(DESKTOP, 'probe')
  judge(true, tag + ' 新文档守卫（__probeDoc 是新的）', openedAct.fresh, openedAct)
  const mark = events.length
  await pasteIntoComposer(engine, CPP, 0, 0)
  const withCard = await pollPage(tag + ' 等卡片', READ_STATE, (value) => !!value && value.cards >= 1, 9000, 250)
  judge(true, tag + ' 先确认已经转成附件且框里是空的', withCard.cards === 1 && withCard.value === '', withCard)
  const clicked = await inPage(CLICK_RESTORE, [0])
  const back = await pollPage(tag + ' 等原文回框', READ_STATE, (value) => !!value && String(value.value).indexOf(SUBS[0].text) >= 0, 8000, 250)
  note({ tag, 点击: clicked, 放回后: { valueLength: back.length, cards: back.cards, 含首行: String(back.value).indexOf(SUBS[0].text) >= 0, 含末行: String(back.value).indexOf(SUBS[2].text) >= 0 } })
  judge(true, tag + ' 点完之后输入框重新含原文（首行 + 末行都在）', String(back.value).indexOf(SUBS[0].text) >= 0 && String(back.value).indexOf(SUBS[2].text) >= 0, back.value.slice(0, 80))
  judge(true, tag + ' 原文放回后那张卡片按旧口径移除', back.cards === 0, { cards: back.cards })
  const errs = errorsSince(mark)
  judge(true, tag + ' 控制台 0 报错', errs.length === 0, errs)
  await shot('paste-desktop-E')
  return back
}
// ---------- 14. 幕 F：闸门旧口径 —— 收不下的时候一个字都不许吞（必须有真插入证据） ----------
const runF = async (engine) => {
  const weakened = engine !== 'trusted'
  const tag = '[桌面 幕F 闸门（没配 Key）/' + engine + (weakened ? ' ⚠弱证据' : '') + ']'
  console.log(tag)
  const openedAct = await openFresh(DESKTOP, 'nokey')
  judge(true, tag + ' 新文档守卫（__probeDoc 是新的）', openedAct.fresh, openedAct)
  const clean = await inPage(READ_STATE)
  judge(true, tag + ' 起点干净且没有弹窗', clean.value === '' && clean.cards === 0 && !clean.dialog, clean)
  const mark = events.length
  await inPage(CLEAR_PASTE_LOG)
  const dispatched = await pasteIntoComposer(engine, CPP, 0, 0)
  await sleep(1200)
  const after = await inPage(READ_STATE)
  const logs = await inPage(READ_PASTE_LOG)
  const last = logs.length ? logs[logs.length - 1] : null
  const got = normText(after.value)
  const want = normText(CPP)
  result.weakened.F = weakened
  note({ tag, weakened, 派发: dispatched, 粘贴后: { valueLength: after.length, 期望长度: want.length, cards: after.cards, 弹窗: after.dialog, 焦点在输入框: after.focused, 命中段: residueOf(after.value), 事件: last } })
  judge(true, tag + ' 闸门未过时不该转附件', after.cards === 0, { cards: after.cards })
  judge(true, tag + ' 闸门未过时粘贴事件不该被拦（defaultPrevented = false）', !!last && last.prevented === false, last)
  if (weakened) {
    console.log('  注意（弱证据）trusted 不可用：「原文一个字节都不吞」只能靠 defaultPrevented=false + 卡片数不变间接推断，**不能当强证据**')
    judge(true, tag + ' 【弱证据】输入框里看得见原文首行', got.indexOf(SUBS[0].text) >= 0, { 实际前缀: got.slice(0, 60) })
  } else {
    judge(true, tag + ' 原文照旧整段进输入框：首行 / 中间行 / 末行 / #endif 四段全命中', residueOf(after.value).length === SUBS.length, { 命中: residueOf(after.value) })
    judge(true, tag + ' 一个字节都不吞（前缀与整段一致，长度 ' + want.length + '）', got.slice(0, want.length) === want, { 实际长度: got.length, 期望: want.length })
    judge(true, tag + ' 「没配 Key 就打开设置」这条旧行为还在', after.dialog === true, { dialog: after.dialog })
  }
  const errs = errorsSince(mark)
  judge(true, tag + ' 控制台 0 报错', errs.length === 0, errs)
  await shot('paste-desktop-F-gate')
  return after
}
// ---------- 15. 跑起来（哪一幕用哪条引擎按判据本质分，不按能不能跑分） ----------
await runA('synthetic', true)
await runB('synthetic', true)
if (ENGINES.trusted) {
  console.log('[桌面 追加] 幕A 在真粘贴（trusted）下把同一套判据再验一遍')
  await runA('trusted', true)
}
await runC('synthetic', 4)
await runC('synthetic', 10)
await runD(ENGINES.trusted ? 'trusted' : 'synthetic')
await runE('synthetic')
await runF(ENGINES.trusted ? 'trusted' : 'synthetic')
if (WANT_MOBILE) {
  console.log('[移动 390×844] 同一套只报告、不动判据（粘贴这段代码桌面 / 移动同源，会不会一起变看这里）')
  await runA('synthetic', false)
  await runB('synthetic', false)
}
result.failures = failures
result.ok = failures.length === 0
result.consoleErrorsTotal = errorsSince(0).length
result.pdfNoiseCount = result.pdfNoise.length
result.weakenedCount = Object.keys(result.weakened).filter((key) => result.weakened[key]).length
writeResult()
console.log('\n' + JSON.stringify({
  ok: result.ok,
  failed: failures.length,
  engines: result.enginesUsable,
  分工: result.main,
  weakened: result.weakened,
  mechanismAbort: result.mechanismAbort,
  artifact: result.artifact,
  clipboard: result.clipboard,
  pdfNoise: result.pdfNoiseCount,
  page: PAGE,
}, null, 1))
if (failures.length) {
  failures.forEach((row) => console.log(' - ' + row))
}
if (result.pdfNoise.length) {
  console.log('pdfPages 相关噪音：' + JSON.stringify(result.pdfNoise).slice(0, 900))
}
await finishWith(result.ok ? 0 : 1)