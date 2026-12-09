/**
 * 拍照裁剪编辑器（PhotoEditor / photoEdit/geometry.ts）浏览器探针 —— 运行时风险这一半全靠它
 *
 * 用法（项目根目录，指挥官跑；我照旧不开浏览器）：
 *   node node_modules/... 先出一份生产构建（我不许跑构建，产物得你出）：
 *     cd official-chat-demo; node node_modules/@rspack/cli/bin/rspack.js build
 *   生成素材（捆绑 Pillow，我已经跑过一遍，读回数在 _shots/photo-edit-fixtures-readback.json）：
 *     "<捆绑 python>" _shots/photo-edit-fixtures.py
 *   node _shots/photo-edit-e2e.mjs --check=1          # 只跑源码 + 素材自检，不起浏览器、不占端口
 *   node _shots/photo-edit-e2e.mjs                    # 全量跑（默认 --form=dist）
 *   node _shots/photo-edit-e2e.mjs --only=T2,T5       # 只跑指定用例（逗号分隔前缀）
 *   node _shots/photo-edit-e2e.mjs --dist=<目录>      # 换被测产物目录
 *   node _shots/photo-edit-e2e.mjs --keep-profile=1
 *   结果：_shots/photo-edit-e2e-result.json（含 fatal / skipped / 每一条判据的原始读数）
 *   截图：_shots/photo-edit-editor-desktop.png、-mobile.png、-attachment.png（每次覆盖，你直接看）
 *
 * 用例（每条都把原始读数写进 JSON；证不了的一律判红，跑不成标 skipped 且算不通过）：
 *   素材  orient6.jpg 存储 400x200 + EXIF Orientation=6（显示应 200x400）；plain.jpg 1200x800 无 EXIF；
 *        big.jpg 5000x3000；broken.jpg 扩展名 image/jpeg、内容不是图。四张都是 Pillow 现生成的，
 *        四角按**显示方向**铺红/绿/蓝/黄 + 中央 1px 十字线 + 左上黑块标记（破对称），
 *        所以方向与裁剪都是「采样像素 + 离哪个色最近」判出来的，不靠肉眼。
 *   T1  触发范围：CDP DOM.setFileInputFiles 把 orient6.jpg 塞进拍照 input（capture=environment）→
 *        编辑器出现且 data-ready=1；同一张再塞进相册 input（multiple）→ 编辑器**必须不出现**、
 *        直接进附件。这条是用户限定的口径，红就是产品错。
 *   T2  EXIF 方向（最大风险）：data-natural 必须是**显示方向** 200x400（不是存储的 400x200）；
 *        不裁不转直接确认后，把附件预览画进 canvas 采四角 —— 红必须在**左上**。
 *        老内核若不做 orientation-aware drawImage，会「看着对、存下来转 90°」，这条就是抓它的。
 *   T3  拖拽是真手势：Input.dispatchMouseEvent（按下 + N 次移动 + 抬起）拖框体 / 拖 se 把手 / 拖 nw 把手；
 *        从 data-crop 读数判「只动该动的那两条边」，并始终在 data-display 界内。绝不写 data 属性。
 *   T4  旋转：真点 [data-editor-action=rotate] —— 点 1 次 data-steps 与 data-display 宽高互换；
 *        点 4 次后 data-display 回初值、data-crop 与初值**逐位相同**。
 *        注意 data-steps 是实现里的**累计次数**（4 次后是 4 不是 0），本条判 data-steps % 4 == 0
 *        并把原始值原样写进 JSON —— 要不要让它显示归零是实现的口径问题，交指挥官判，探针不迁就。
 *   T5  裁剪出图：把 nw 把手真拖到显示盒中心 → 取右下角那块；期望的源区由页内 data-crop /
 *        data-display / data-natural **现算**（探针自己按规范重推一遍），再按同一套归一化把
 *        输出的采样点映回素材模型，逐点要求「最近的色 == 模型说的色」。
 *   T5c 旋转映射方向：转 1 次（整幅）确认 → 输出宽高互换，且四象限必须是 左上绿/右上黄/左下红/右下蓝
 *        （逆时针的证据；顺时针会是另一套，直接红）。
 *   T6  转 4 次 == 不转（真浏览器侧）：plain.jpg 两遍（不转 / 转 4 次）确认，两份附件预览按同一张
 *        网格逐点比色（容差 0），并把两边 blob 的字节数与 FNV 哈希一并写进 JSON。
 *   T7  坏图退回原图：broken.jpg 走拍照入口 → 编辑器要么不开要么确认失败，但附件里**仍有这张**
 *        + 出现 photoEditFailed 那句 toast（期望文案从 src/i18n/zh.ts 现读，不抄字符串）。
 *   T8  取消丢弃：点 × 与按 Esc 两条路，编辑器关闭且附件数为 0。
 *   T9  长边上限：big.jpg（5000x3000）不裁不转直接确认 → 预览自然尺寸必须是 2560x1536，
 *        上限常量从 src/.../geometry.ts 现读并断言仍是 2560（改了要看得见，不许探针跟着改口）。
 *   T10 移动端：375x667 触屏重跑 T1 / T3 / T4 / T5 四条，并把 surface 的 computed touch-action、
 *        8 个把手的实际尺寸、舞台是否被底栏/视口遮挡写进 JSON。
 *
 * 防假绿：
 *   (a) 起浏览器之前先跑源码 + 素材自检：SEED 能编译 / 页面侧函数只能经 inPage、pollPage 进页面 /
 *       SEED 里不出现真实网关域名 / 源码里不出现剪贴板 API / 源码里不出现 setAttribute('data-...')
 *       与 dataset 赋值（改 data 属性等于把被测对象自己画出来）/ 不出现 requestAnimationFrame 轮询
 *       且 pollPage 步长下限 120ms（每帧 querySelectorAll 会污染被测对象，这坑踩过）/
 *       四张素材自己解析自己：SOF 尺寸 + EXIF Orientation 标签由本探针独立读一遍（不信生成脚本）/
 *       产品常量（MAX_OUTPUT_SIDE / JPEG_QUALITY / photoEditFailed 文案）从源码现读并钉住口径
 *   (b) 被测产物先过「含不含拍照编辑器」闸：在 dist 的 js 里找得到 data-photo-editor 才开跑；
 *       找不到就把所有用例记 skipped（原因是「产物里没有这个功能，先构建」）并非 0 退出 ——
 *       拿旧产物跑出全绿是最坏的结果
 *   (c) about:blank 换一份新文档 + window.__probeDoc 随机号确认新文档；服务商 baseUrl 必须以本地
 *       mock 开头（协议用 openai + vision：图片发送时内联、这条路上根本没有上传接口）
 *   (d) 每条用例独立：attempt() 包住，上一条判红或抛异常都不带走下一条；跑不了记 skipped 并写原因。
 *       主流程外面再套一层 try：任何异常都先把已跑用例 + 栈 + 原始读数写进 JSON 再非 0 退出
 *   (e) 像素判据一律「离哪个色最近」+ 距离上限：JPEG 本来就有 ±3 噪声，等值比较是自欺；
 *       但 T6 的「两次导出互比」按容差 0 判，那是同一份位图过同一个编码器的两次输出
 *   (f) 判据的期望值全部从页面 data-* 现算（裁剪源区、输出尺寸、把手点位），素材色块布局是探针自己
 *       生成的，模型写在 PAGE_MODEL 里并与生成脚本同一套参数，没有一处魔数像素
 */
import { spawn } from 'node:child_process'
import fs, { existsSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { silenceDownloads } from './cdp-download-sink.mjs'

const BS = String.fromCharCode(92)
const ROOT = ['E:', 'work111', '_________computer', 'code', 'deepseek手机版api版'].join(BS)
const EDGE = ['C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'].join(BS)
const OUT = path.join(ROOT, '_shots')
const FIXTURES = path.join(OUT, 'fixtures')
const EOL = String.fromCharCode(10)
const argOf = (name, dflt) => {
  const hit = process.argv.find((item) => item.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}
const CDP_PORT = Number(argOf('cdp', 9761))
const MOCK_PORT = Number(argOf('mock', 9762))
const STATIC_PORT = Number(argOf('static', 9763))
const FORM = argOf('form', 'dist')
const CHECK_ONLY = argOf('check', '') === '1'
const KEEP_PROFILE = argOf('keep-profile', '') === '1'
const ONLY = String(argOf('only', ''))
/** --measure=1：只量「本机图片流水线」的耗时与卡顿，不跑那 84 条判据（判据行为一行都不改） */
const MEASURE = String(argOf('measure', '0')) === '1'
/** 节流倍率：--rates=4,6 可覆盖 */
const PERF_RATES = String(argOf('rates', '4,6')).split(',').map((item) => Number(item)).filter((item) => item >= 1)
const DEMO = path.join(ROOT, 'official-chat-demo')
const DIST_DIR = path.resolve(DEMO, String(argOf('dist', 'dist')))
/**
 * 测量结果的落盘路径**带上被测产物的目录名**：前后对比两次 --measure=1 不会互相盖掉。
 * 这条坑真咬过人：固定文件名 + --dist 传错 = 两份「前后」其实是同一份而看不出来。
 * 写成函数（不是常量）：DIST_DIR / DEMO 在这些常量声明完之前还处于 TDZ。
 */
const perfResultPath = () => path.join(OUT, 'image-pipeline-perf-result-' + path.basename(DIST_DIR).replace(/[^A-Za-z0-9._-]/g, '_') + '.json')
const PAGE = argOf(
  'page',
  FORM === 'dist'
    ? 'http://127.0.0.1:' + STATIC_PORT + '/index.html'
    : pathToFileURL(path.join(ROOT, 'DeepSeek-API-网页版.html')).href
)
const STEP_MS = Math.max(120, Number(argOf('stepMs', '140')))
const DESKTOP = { width: 1280, height: 800, mobile: false, touch: false, dsf: 1, tag: '桌面' }
const MOBILE = { width: 375, height: 667, mobile: true, touch: true, dsf: 3, tag: '移动端' }
const stamp = Date.now()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 素材（路径给 DOM.setFileInputFiles 用，必须绝对路径）
const FIX = {
  orient6: path.join(FIXTURES, 'orient6.jpg'),
  plain: path.join(FIXTURES, 'plain.jpg'),
  big: path.join(FIXTURES, 'big.jpg'),
  broken: path.join(FIXTURES, 'broken.jpg'),
}
// 素材的**规格**（生成脚本同一套参数；期望值全部由此派生，没有写死的像素判据）
const MODEL = {
  orient6: { stored: { width: 400, height: 200 }, orientation: 6, shown: { width: 200, height: 400 } },
  plain: { stored: { width: 1200, height: 800 }, orientation: null, shown: { width: 1200, height: 800 } },
  big: { stored: { width: 5000, height: 3000 }, orientation: null, shown: { width: 5000, height: 3000 } },
}
const PALETTE = {
  red: [230, 40, 40],
  green: [40, 190, 60],
  blue: [50, 80, 225],
  yellow: [240, 220, 50],
  black: [18, 18, 18],
}
/** 素材的色块模型（归一化显示坐标）：四象限 + 中央 1px 十字 + 左上黑块；与生成脚本逐字对应 */
const PAGE_MODEL = (u, v, w, h) => {
  if (u >= 0.06 && u <= 0.14 && v >= 0.06 && v <= 0.14) {
    return 'black'
  }
  const midX = Math.floor(w / 2)
  const midY = Math.floor(h / 2)
  if (w > 0 && Math.abs(Math.round(u * (w - 1)) - midX) <= 0) {
    return 'black'
  }
  if (h > 0 && Math.abs(Math.round(v * (h - 1)) - midY) <= 0) {
    return 'black'
  }
  if (u < 0.5) {
    return v < 0.5 ? 'red' : 'blue'
  }
  return v < 0.5 ? 'green' : 'yellow'
}

// ---------- 0. 源码级自检（起浏览器之前） ----------
const SELF_SOURCE = fs.readFileSync(new URL(import.meta.url), 'utf8')
const PAGE_FNS = ['APP_READY', 'READ_DOC', 'FILE_INPUTS', 'EDITOR_STATE', 'ATTACHMENTS', 'SAMPLE_PREVIEW', 'PREVIEW_BYTES', 'TOAST_TEXTS', 'FOCUS_PROBE', 'LONGTASK_RESET', 'LONGTASK_READ']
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
/** 地址闸：SEED 里只允许本地 mock，绝不允许真实网关域名 */
const BANNED_HOSTS = ['api.deepseek.com', 'dashscope', 'anthropic.com', 'api.openai.com']
/** 词拆开写：写成整词会让这道自检永远命中自己那一行 */
const CLIP_WORDS = ['navigator.' + 'clipboard', 'document.' + 'execCommand', 'write' + 'Text(', 'read' + 'Text(']
const DOM_WRITE_WORDS = ['set' + 'Attribute(' + "'" + 'data-', '.data' + 'set.', 'remove' + 'Attribute(' + "'" + 'data-']
const FRAME_WORDS = ['request' + 'AnimationFrame', 'set' + 'Interval(']
const scanSource = (words) => {
  const lines = SELF_SOURCE.split(EOL)
  const hits = []
  for (let index = 0; index < lines.length; index += 1) {
    // 只看真代码：注释行里写到的词不会执行（头部说明整段都是注释）
    if (/^\s*(\/\/|\*|\/\*)/.test(lines[index]) || /CLIP_WORDS|DOM_WRITE_WORDS|FRAME_WORDS/.test(lines[index])) {
      continue
    }
    for (const word of words) {
      if (lines[index].indexOf(word) >= 0) {
        hits.push({ line: index + 1, text: lines[index].trim().slice(0, 72) })
      }
    }
  }
  return hits
}
const seedCompile = () => {
  try {
    new Function(SEED)
    return { ok: true, chars: SEED.length }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  }
}
/** 页面侧函数逐个试编译：语法错在浏览器里只会表现为「读数怪怪的」，先在 Node 里撞出来 */
const pageFnCompile = () => {
  const bad = []
  for (const name of PAGE_FNS) {
    try {
      const fn = eval(name)
      new Function('(' + String(fn) + ')')
    } catch (error) {
      bad.push(name + '：' + String(error && error.message ? error.message : error))
    }
  }
  return bad
}

// ---------- 0.1 自己解析 JPEG：SOF 尺寸 + EXIF Orientation（不信生成脚本的口头保证） ----------
const readExifOrientation = (buf, tiff) => {
  if (tiff + 8 > buf.length) {
    return null
  }
  const little = buf.slice(tiff, tiff + 2).toString('latin1') === 'II'
  const u16 = (off) => (off + 2 <= buf.length ? (little ? buf.readUInt16LE(off) : buf.readUInt16BE(off)) : 0)
  const u32 = (off) => (off + 4 <= buf.length ? (little ? buf.readUInt32LE(off) : buf.readUInt32BE(off)) : 0)
  if (u16(tiff + 2) !== 42) {
    return null
  }
  const walk = (ifd) => {
    const count = u16(ifd)
    let sub = null
    for (let entry = 0; entry < count; entry += 1) {
      const at = ifd + 2 + entry * 12
      if (at + 12 > buf.length) {
        return { tag: null, sub: sub }
      }
      const tag = u16(at)
      if (tag === 274) {
        return { tag: u16(at + 8), sub: sub }
      }
      if (tag === 0x8769) {
        sub = u32(at + 8)
      }
    }
    return { tag: null, sub: sub }
  }
  let ifd = tiff + u32(tiff + 4)
  for (let pass = 0; pass < 2 && ifd > 0 && ifd + 2 <= buf.length; pass += 1) {
    const found = walk(ifd)
    if (found.tag !== null) {
      return found.tag
    }
    if (found.sub === null) {
      return null
    }
    ifd = tiff + found.sub
  }
  return null
}
const readJpegInfo = (file) => {
  const out = { file: path.basename(file), bytes: 0, width: null, height: null, orientation: null, sof: null, markers: [] }
  if (!existsSync(file)) {
    out.error = '文件不存在'
    return out
  }
  const buf = fs.readFileSync(file)
  out.bytes = buf.length
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    out.error = '没有 SOI，根本不是 JPEG'
    return out
  }
  let at = 2
  while (at + 4 <= buf.length) {
    if (buf[at] !== 0xff) {
      at += 1
      continue
    }
    const marker = buf[at + 1]
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2
      continue
    }
    if (marker === 0xd9) {
      break
    }
    const size = buf.readUInt16BE(at + 2)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      out.height = buf.readUInt16BE(at + 5)
      out.width = buf.readUInt16BE(at + 7)
      out.sof = '0x' + marker.toString(16)
      break
    }
    if (marker === 0xe1 && buf.slice(at + 4, at + 10).toString('latin1').indexOf('Exif') === 0) {
      out.markers.push('APP1/Exif')
      out.orientation = readExifOrientation(buf, at + 10)
    } else {
      out.markers.push('0x' + marker.toString(16))
    }
    at += 2 + size
  }
  if (out.width === null) {
    out.error = '读不到 SOF 尺寸（内容不是可解码的 JPEG）'
  }
  return out
}
// ---------- 0.2 产品口径从源码现读（改了要看得见，探针不跟着改口） ----------
const readConst = (file, name) => {
  if (!existsSync(file)) {
    return null
  }
  const src = fs.readFileSync(file, 'utf8')
  const hit = new RegExp(name + '\\s*=\\s*([0-9.]+)').exec(src)
  return hit ? Number(hit[1]) : null
}
const readI18nText = (file, key) => {
  if (!existsSync(file)) {
    return null
  }
  const src = fs.readFileSync(file, 'utf8')
  const at = src.indexOf(key + ':')
  if (at < 0) {
    return null
  }
  const rest = src.slice(at, at + 900)
  const quote = String.fromCharCode(39)
  const first = rest.indexOf(quote)
  const last = rest.indexOf(quote, first + 1)
  return first < 0 || last < 0 ? null : rest.slice(first + 1, last)
}
const CSS_FILE = path.join(DEMO, 'src', 'components', 'chatInput', 'photoEdit', 'PhotoEditor.module.css')
/** 取一条 CSS 规则的花括号内容（压暗层级修法钉在这里，别被人随手删掉） */
const readCssRule = (selector) => {
  if (!existsSync(CSS_FILE)) {
    return null
  }
  const css = fs.readFileSync(CSS_FILE, 'utf8')
  const hit = new RegExp(selector.replace('.', '\\.') + '\\s*\\{([^}]*)\\}').exec(css)
  return hit ? hit[1] : null
}
const cssNumber = (rule, prop) => {
  if (!rule) {
    return null
  }
  const hit = new RegExp(prop + '\\s*:\\s*(-?[0-9]+)').exec(rule)
  return hit ? Number(hit[1]) : null
}

const GEOMETRY = path.join(DEMO, 'src', 'components', 'chatInput', 'photoEdit', 'geometry.ts')
const ZH = path.join(DEMO, 'src', 'i18n', 'zh.ts')
const PRODUCT = {
  maxOutputSide: readConst(GEOMETRY, 'MAX_OUTPUT_SIDE'),
  jpegQuality: readConst(GEOMETRY, 'JPEG_QUALITY'),
  minCropSize: readConst(GEOMETRY, 'MIN_CROP_SIZE'),
  failedToast: readI18nText(ZH, 'photoEditFailed'),
}
/** 被测产物里到底有没有这个功能：拿旧产物跑出全绿是最坏的结果 */
const artifactGuard = () => {
  const info = { page: PAGE, form: FORM, dir: DIST_DIR, jsFiles: 0, hit: null, cssHit: null }
  if (FORM !== 'dist') {
    info.note = '非 dist 形态（单文件网页版）：直接在页面文件里找功能标记'
    const file = PAGE.indexOf('file:') === 0 ? fileURLToPath(PAGE) : ''
    if (file && existsSync(file) && fs.readFileSync(file, 'utf8').indexOf('data-photo-editor') >= 0) {
      info.hit = path.basename(file)
    }
    info.jsFiles = file && existsSync(file) ? 1 : 0
    return info
  }
  const walk = (dir) => {
    if (!existsSync(dir)) {
      return
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (entry.name.endsWith('.js')) {
        info.jsFiles += 1
        if (!info.hit && fs.readFileSync(full, 'utf8').indexOf('data-photo-editor') >= 0) {
          info.hit = path.relative(DIST_DIR, full)
        }
      } else if (entry.name.endsWith('.css') && !info.cssHit) {
        // CSS Modules 的 localIdentName 是 [local]-[hash:6]，找 .surface- 就是找编辑器的样式有没有进产物
        if (fs.readFileSync(full, 'utf8').indexOf('.surface-') >= 0) {
          info.cssHit = path.relative(DIST_DIR, full)
        }
      }
    }
  }
  walk(DIST_DIR)
  return info
}

// ---------- 1. 本地 mock 服务商（只 openai 兼容、只指本地；openai 协议没有上传接口，图片发送时内联） ----------
const MOCK = 'http://127.0.0.1:' + MOCK_PORT
const mockLog = []
const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Accept')
  res.setHeader('Access-Control-Max-Age', '600')
}
const handleMock = (req, res) => {
  const buffers = []
  req.on('data', (piece) => buffers.push(piece))
  req.on('end', () => {
    const raw = Buffer.concat(buffers)
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    mockLog.push({ url: req.url, method: req.method, bytes: raw.length, at: Date.now() })
    const url = String(req.url)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (url.indexOf('/models') >= 0) {
      res.end(JSON.stringify({ data: [{ id: PROVIDER_MODEL }] }))
      return
    }
    if (url.indexOf('/files') >= 0) {
      // openai 兼容协议本来就不会走到这里；留着是为了「万一哪天走到，也只打在本地」
      res.end(JSON.stringify({ id: 'file-mock-1', object: 'file', bytes: raw.length, status: 'processed' }))
      return
    }
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '探针期间不应有真实对话' } }] }))
  })
}

// ---------- 2. 服务商假配置（只有本地 mock 地址，绝无真实 Key）+ 新文档 SEED ----------
const PROVIDER_MODEL = 'deepseek-probe-vision'
const PROVIDER = {
  id: 'crop-probe-local',
  name: '探针本地集群',
  protocol: 'openai',
  baseUrl: MOCK + '/crop/v1',
  apiKey: 'sk-mock-only',
  models: [PROVIDER_MODEL],
  model: PROVIDER_MODEL,
  search: false,
  document: false,
  // 开「图片输入」：图片走内联、不弹能力不足提示，也不产生任何上传任务
  vision: true,
  thinking: false,
  visionDelegate: false,
  documentDelegate: false,
  pdfPages: false,
  params: {},
  delegateId: 'crop-probe-local',
  builtin: true,
}
const providersLiteral = JSON.stringify(JSON.stringify([PROVIDER]))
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

// ---------- 3. 页面侧函数（全大写，只能经 inPage / pollPage 进页面；一律只读，不写任何属性） ----------
const APP_READY = () => {
  return {
    ta: !!document.querySelector('textarea'),
    camera: document.querySelectorAll('input[capture="environment"]').length,
    send: document.querySelectorAll('button').length,
  }
}
const READ_DOC = () => {
  const list = []
  try {
    const raw = JSON.parse(localStorage.getItem('chat-demo:providers') || '[]')
    for (let index = 0; index < raw.length; index += 1) {
      list.push((raw[index].protocol || '?') + '@' + (raw[index].baseUrl || '') + '/vision=' + String(raw[index].vision))
    }
  } catch (error) {}
  return {
    doc: String(window.__probeDoc || 'none'),
    seeded: !!window.__probe,
    providers: list,
    locale: localStorage.getItem('chat-demo:locale') || 'none',
  }
}
/** 只把 file input 的属性读出来：拍照（capture）与相册（multiple）必须是两个不同的元素 */
const FILE_INPUTS = () => {
  const nodes = document.querySelectorAll('input[type="file"]')
  const list = []
  for (let index = 0; index < nodes.length; index += 1) {
    const el = nodes[index]
    const style = window.getComputedStyle(el)
    list.push({
      multiple: el.multiple === true,
      capture: el.getAttribute('capture'),
      accept: el.getAttribute('accept'),
      display: style.display,
    })
  }
  return { count: list.length, inputs: list }
}
/** 编辑器一次量全：属性读数 + 各盒子 rect + computed 口径 + 把手实际尺寸 + 按钮可用态 */
const EDITOR_STATE = () => {
  const root = document.querySelector('[data-photo-editor="root"]')
  if (!root) {
    return { none: 'no-editor' }
  }
  const round = (value) => Math.round(value * 10) / 10
  const rectOf = (el) => {
    if (!el) {
      return null
    }
    const rect = el.getBoundingClientRect()
    return {
      x: round(rect.x),
      y: round(rect.y),
      w: round(rect.width),
      h: round(rect.height),
      left: round(rect.left),
      top: round(rect.top),
      right: round(rect.right),
      bottom: round(rect.bottom),
    }
  }
  const attr = (name) => root.getAttribute(name)
  const parseCrop = (text) => {
    const parts = String(text === null ? '' : text).split(',').map(Number)
    return parts.length === 4 && parts.every((item) => Number.isFinite(item))
      ? { x: parts[0], y: parts[1], w: parts[2], h: parts[3] }
      : null
  }
  const parseSize = (text) => {
    const hit = /^([0-9.]+)x([0-9.]+)$/.exec(String(text === null ? '' : text))
    return hit ? { w: Number(hit[1]), h: Number(hit[2]) } : null
  }
  const surface = root.querySelector('[data-photo-editor="surface"]')
  const frame = root.querySelector('[data-photo-editor="crop"]')
  const box = root.querySelector('[data-photo-editor="box"]')
  const img = root.querySelector('[data-photo-editor="image"]')
  const loading = root.querySelector('[class*="loading"]')
  const style = window.getComputedStyle(root)
  const surfaceStyle = surface ? window.getComputedStyle(surface) : null
  const handles = []
  const handleNodes = root.querySelectorAll('[data-handle]')
  for (let index = 0; index < handleNodes.length; index += 1) {
    handles.push({ name: String(handleNodes[index].getAttribute('data-handle')), rect: rectOf(handleNodes[index]) })
  }
  const buttons = {}
  const actionNodes = root.querySelectorAll('[data-editor-action]')
  for (let index = 0; index < actionNodes.length; index += 1) {
    const node = actionNodes[index]
    buttons[String(node.getAttribute('data-editor-action'))] = {
      rect: rectOf(node),
      disabled: node.disabled === true,
      label: String(node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 24),
    }
  }
  const cropRaw = frame ? frame.getAttribute('data-crop') : null
  const displayRaw = box ? box.getAttribute('data-display') : null
  return {
    stepsAttr: attr('data-steps'),
    readyAttr: attr('data-ready'),
    naturalAttr: img ? img.getAttribute('data-natural') : null,
    imgNatural: img ? [img.naturalWidth, img.naturalHeight] : null,
    imgComplete: img ? img.complete === true : null,
    displayRaw: displayRaw,
    display: parseSize(displayRaw),
    cropRaw: cropRaw,
    crop: parseCrop(cropRaw),
    rootRect: rectOf(root),
    stageRect: rectOf(root.querySelector('[class*="stage"]')),
    topRect: rectOf(root.querySelector('[class*="topBar"]')),
    bottomRect: rectOf(root.querySelector('[class*="bottomBar"]')),
    surfaceRect: rectOf(surface),
    boxRect: rectOf(box),
    frameRect: rectOf(frame),
    imgRect: rectOf(img),
    loadingText: loading ? String(loading.textContent || '').trim().slice(0, 40) : null,
    touchAction: surfaceStyle ? surfaceStyle.touchAction : null,
    userSelect: surfaceStyle ? surfaceStyle.userSelect : null,
    rootPosition: style.position,
    rootZIndex: style.zIndex,
    handles: handles,
    buttons: buttons,
    viewport: { w: window.innerWidth, h: window.innerHeight },
  }
}
/** 附件区：按 alt（= 文件名）数附件；预览是本地 blob，与上传成功与否无关 */
const ATTACHMENTS = (names) => {
  const out = { byName: {}, jpgCount: 0, all: [] }
  const nodes = document.querySelectorAll('img[alt]')
  for (let index = 0; index < nodes.length; index += 1) {
    const el = nodes[index]
    const alt = String(el.getAttribute('alt') || '')
    if (/[.](jpg|jpeg|png)$/i.test(alt)) {
      out.jpgCount += 1
    }
    if (out.all.length < 10) {
      out.all.push({ alt: alt.slice(0, 40), natural: [el.naturalWidth, el.naturalHeight], complete: el.complete === true })
    }
    if (names.indexOf(alt) >= 0) {
      const entry = out.byName[alt] || { count: 0, natural: [0, 0], complete: false, rect: null, blobSrc: false }
      const rect = el.getBoundingClientRect()
      entry.count += 1
      entry.natural = [el.naturalWidth, el.naturalHeight]
      entry.complete = el.complete === true
      entry.blobSrc = String(el.getAttribute('src') || '').indexOf('blob:') === 0
      // 卡片上的本机处理态：processing = 还在验真 / 重编码，invalid = 本机解不开，ready = 可以发了
      const card = el.closest ? el.closest('[data-image-state]') : null
      entry.state = card ? String(card.getAttribute('data-image-state') || '') : null
      entry.rect = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }
      out.byName[alt] = entry
    }
  }
  return out
}
/** 把附件预览按原始尺寸画进 canvas，按归一化点位取色（一次读全图，只把采样点带回 Node） */
const SAMPLE_PREVIEW = async (name, points) => {
  const nodes = document.querySelectorAll('img[alt]')
  let img = null
  for (let index = 0; index < nodes.length; index += 1) {
    if (String(nodes[index].getAttribute('alt') || '') === name) {
      img = nodes[index]
    }
  }
  if (!img) {
    return { none: 'no-preview-img' }
  }
  const width = img.naturalWidth
  const height = img.naturalHeight
  if (!width || !height) {
    return { none: 'not-decoded', complete: img.complete === true, natural: [width, height] }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return { none: 'no-2d-context' }
  }
  ctx.drawImage(img, 0, 0)
  const data = ctx.getImageData(0, 0, width, height).data
  const samples = points.map((point) => {
    const x = Math.min(width - 1, Math.max(0, Math.floor(point.x * width)))
    const y = Math.min(height - 1, Math.max(0, Math.floor(point.y * height)))
    const at = (y * width + x) * 4
    return { u: point.x, v: point.y, px: x, py: y, rgb: [data[at], data[at + 1], data[at + 2], data[at + 3]] }
  })
  return { natural: [width, height], canvas: [canvas.width, canvas.height], samples: samples }
}
/** 预览 blob 的字节数与 FNV-1a：两次导出是否逐字节相同，这里能给出最硬的答案 */
const PREVIEW_BYTES = async (name) => {
  const nodes = document.querySelectorAll('img[alt]')
  let img = null
  for (let index = 0; index < nodes.length; index += 1) {
    if (String(nodes[index].getAttribute('alt') || '') === name) {
      img = nodes[index]
    }
  }
  if (!img) {
    return { none: 'no-preview-img' }
  }
  const src = String(img.getAttribute('src') || '')
  if (src.indexOf('blob:') !== 0) {
    return { none: 'src-not-blob', head: src.slice(0, 24) }
  }
  try {
    const response = await fetch(src)
    const bytes = new Uint8Array(await response.arrayBuffer())
    let hash = 2166136261
    for (let index = 0; index < bytes.length; index += 1) {
      hash ^= bytes[index]
      hash = Math.imul(hash, 16777619)
    }
    return { bytes: bytes.length, hash: (hash >>> 0).toString(16), head: [bytes[0], bytes[1], bytes[2], bytes[3]].join(',') }
  } catch (error) {
    return { none: 'fetch-failed', error: String((error && error.message) || error) }
  }
}
/** toast 文案（role=status）：T7 要在这几行里找到那句「没能编辑，已按原图添加」 */
const TOAST_TEXTS = () => {
  const nodes = document.querySelectorAll('[role="status"]')
  const texts = []
  for (let index = 0; index < nodes.length; index += 1) {
    const text = String(nodes[index].textContent || '').trim()
    if (text.length > 0) {
      texts.push(text.slice(0, 120))
    }
  }
  return texts
}

// ---------- 3.x --measure=1 用的页面侧读数（必须在自检之前定义：自检按标识符逐个试编译） ----------
/** 点一下输入框，看它能不能拿到焦点：这才是用户说的「卡不卡」的体感口径 */
const FOCUS_PROBE = () => {
  const ta = document.querySelector('textarea')
  if (!ta) {
    return { none: 'no-textarea' }
  }
  const rect = ta.getBoundingClientRect()
  return {
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    focused: document.activeElement === ta,
    activeTag: document.activeElement ? String(document.activeElement.tagName) : null,
  }
}
/** longtask 观察器：装一次，之后只读累计值（不在这里做逐帧轮询） */
const LONGTASK_RESET = () => {
  if (!window.__perf) {
    window.__perf = { tasks: [], observer: null, error: null }
    try {
      window.__perf.observer = new PerformanceObserver((list) => {
        const items = list.getEntries()
        for (let index = 0; index < items.length; index += 1) {
          window.__perf.tasks.push(Math.round(items[index].duration * 10) / 10)
        }
      })
      window.__perf.observer.observe({ entryTypes: ['longtask'] })
    } catch (error) {
      window.__perf.error = String(error)
    }
  }
  window.__perf.tasks = []
  return { installed: !!window.__perf.observer, error: window.__perf.error }
}
const LONGTASK_READ = () => {
  if (!window.__perf) {
    return { none: 'no-observer' }
  }
  const tasks = window.__perf.tasks
  let max = 0
  let total = 0
  for (let index = 0; index < tasks.length; index += 1) {
    if (tasks[index] > max) {
      max = tasks[index]
    }
    total += tasks[index]
  }
  return { count: tasks.length, maxMs: max, totalMs: Math.round(total * 10) / 10, longestFirst: tasks.slice().sort((a, b) => b - a).slice(0, 6) }
}
// ---------- 4. 自检（源码 + 素材 + 产品口径）：--check=1 只跑这一段，不起浏览器、不占端口 ----------
const premiseChecks = () => {
  check('SEED 注入脚本能编译（语法错在浏览器里只会表现为什么都没发生）', seedCompile().ok, seedCompile())
  const routing = routingCheck()
  check('页面侧函数全部只经 inPage / pollPage 进页面（Node 侧不许摸 DOM）', routing.length === 0, routing)
  const compiled = pageFnCompile()
  check('页面侧函数逐个试编译（编译不过 = 在页面里只会给出怪读数）', compiled.length === 0, compiled)
  const hosts = BANNED_HOSTS.filter((host) => SEED.indexOf(host) >= 0)
  check('SEED 里没有真实网关域名，服务商只指本地 mock', hosts.length === 0, hosts)
  const clip = scanSource(CLIP_WORDS)
  check('源码里不出现剪贴板 API（本探针根本不打字）', clip.length === 0, clip)
  const writes = scanSource(DOM_WRITE_WORDS)
  check('源码里不改被测对象的 data 属性（setAttribute/removeAttribute/dataset 一律禁止）', writes.length === 0, writes)
  const frames = scanSource(FRAME_WORDS)
  // 标签里的词由常量拼出来：写死整词会让这条自检永远命中自己那一行
  const frameNote = FRAME_WORDS.join(' 与 ')
  check('不出现每帧轮询（' + frameNote + ' 都不许有），轮询步长下限 ' + STEP_MS + 'ms', frames.length === 0, frames)
  // 素材：自己解析自己，不信生成脚本
  const orient = readJpegInfo(FIX.orient6)
  check('素材 orient6.jpg 存储尺寸是 ' + MODEL.orient6.stored.width + 'x' + MODEL.orient6.stored.height,
    orient.width === MODEL.orient6.stored.width && orient.height === MODEL.orient6.stored.height, orient)
  check('素材 orient6.jpg 的 EXIF Orientation 标签真的是 6（不是靠肉眼）', orient.orientation === MODEL.orient6.orientation,
    { orientation: orient.orientation, markers: orient.markers, 显示方向应是: MODEL.orient6.shown })
  const plain = readJpegInfo(FIX.plain)
  check('素材 plain.jpg 是 ' + MODEL.plain.stored.width + 'x' + MODEL.plain.stored.height + ' 且没有 Orientation 标签',
    plain.width === MODEL.plain.stored.width && plain.height === MODEL.plain.stored.height && plain.orientation === null, plain)
  const big = readJpegInfo(FIX.big)
  check('素材 big.jpg 长边 ' + MODEL.big.stored.width + '（超过上限，用来验缩放）',
    big.width === MODEL.big.stored.width && big.height === MODEL.big.stored.height, { width: big.width, height: big.height, bytes: big.bytes })
  const broken = readJpegInfo(FIX.broken)
  check('素材 broken.jpg 读不到 SOF（内容确实不是可解码的 JPEG）', broken.width === null, broken)
  // 产品口径：从源码现读并钉住，改了实现要在这里看见，不许探针跟着改口
  check('实现里的长边上限仍是 2560（T9 的期望值由它现算）', PRODUCT.maxOutputSide === 2560, PRODUCT)
  check('实现里的 JPEG 质量仍是 0.92（只作记录，像素判据不依赖它）', PRODUCT.jpegQuality === 0.92, { jpegQuality: PRODUCT.jpegQuality })
  check('T7 要的 toast 文案从 zh 语言包现读到（不抄字符串）', typeof PRODUCT.failedToast === 'string' && PRODUCT.failedToast.length > 6, { photoEditFailed: PRODUCT.failedToast })
  // 压暗层级守卫：裁剪框外那层压暗只许盖照片，不许糊工具栏（被糊住时实测按钮底是 (37,59,112)）
  const stageRule = readCssRule('.stage')
  const topRule = readCssRule('.topBar')
  const bottomRule = readCssRule('.bottomBar')
  const frameRule = readCssRule('.frame')
  check('压暗不许糊工具栏：.stage 自成层叠上下文（isolation: isolate）',
    !!stageRule && /isolation\s*:\s*isolate/.test(stageRule), { stage规则: stageRule })
  check('压暗不许糊工具栏：顶栏与底栏都显式压在压暗之上（position: relative 且 z-index >= 1）',
    !!topRule && /position\s*:\s*relative/.test(topRule) && (cssNumber(topRule, 'z-index') || 0) >= 1 &&
    !!bottomRule && /position\s*:\s*relative/.test(bottomRule) && (cssNumber(bottomRule, 'z-index') || 0) >= 1,
    { 顶栏: topRule, 底栏: bottomRule, 顶栏z: cssNumber(topRule, 'z-index'), 底栏z: cssNumber(bottomRule, 'z-index') })
  check('反向断言：裁剪框压暗仍是 100vmax 满铺 + rgba(0, 0, 0, 0.56)（拿「缩小半径 / 调淡阴影」当修法是禁止的）',
    !!frameRule && /100vmax/.test(frameRule) && /rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\.56\s*\)/.test(frameRule), { frame规则: frameRule })
}
if (CHECK_ONLY) {
  premiseChecks()
  const failed = checks.filter((item) => !item.ok)
  console.log('--check=1 ' + (failed.length === 0 ? '通过：源码 + 素材 + 产品口径都过了，没起浏览器、没占端口' : '失败 ' + failed.length + ' 条'))
  for (const item of failed) {
    console.log('  未通过：' + item.name)
  }
  process.exit(failed.length === 0 ? 0 : 1)
}
premiseChecks()
const seedState = seedCompile()
if (!seedState.ok) {
  console.log('SEED 编译不过，探针直接退出：' + seedState.error)
  process.exit(1)
}
const artifact = artifactGuard()
const RESULT_PATH = path.join(OUT, 'photo-edit-e2e-result.json')
const phases = {}
const record = (tag, value) => {
  if (!phases.readings) {
    phases.readings = []
  }
  phases.readings.push({ tag: tag, at: Date.now(), value: value })
  return value
}
const writeResult = (extra) => {
  try {
    fs.writeFileSync(
      RESULT_PATH,
      JSON.stringify(
        Object.assign(
          {
            ok: checks.every((item) => item.ok),
            page: PAGE,
            form: FORM,
            artifact: artifact,
            cdp: CDP_PORT,
            mock: MOCK_PORT,
            stamp: stamp,
            product: PRODUCT,
            model: MODEL,
            fixtures: FIX,
            checks: checks,
            phases: phases,
            mockLog: mockLog,
          },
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
if (artifact.hit === null) {
  // 产物里没有这个功能：整组用例记 skipped 并立刻非 0 退出 —— 拿旧产物跑出全绿是最坏的结果
  const where = FORM === 'dist' ? '在 ' + path.relative(ROOT, DIST_DIR) + ' 的 js 里' : '在页面文件里'
  const reason = '被测产物里没有拍照编辑器（' + where + '找不到 data-photo-editor）：先在 official-chat-demo 跑一次生产构建（node node_modules/@rspack/cli/bin/rspack.js build）再跑本探针'
  markSkippedAll(reason)
  writeResult({ blocked: reason, artifact: artifact })
  console.log(EOL + reason)
  console.log('结果：' + RESULT_PATH)
  process.exit(1)
}

// ---------- 5. 端口、浏览器与 CDP ----------
const mock = http.createServer(handleMock)
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))
let staticServer = null
if (FORM === 'dist') {
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.log('找不到 ' + path.join(DIST_DIR, 'index.html') + '：--form=dist 要先有一份生产构建')
    writeResult({ crashed: 'no dist/index.html' })
    mock.close()
    process.exit(1)
  }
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
    '.webmanifest': 'application/manifest+json',
  }
  staticServer = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0])
    const relative = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '')
    const file = path.join(DIST_DIR, relative)
    if (!file.startsWith(DIST_DIR) || !existsSync(file)) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(fs.readFileSync(file))
  })
  await new Promise((resolve) => staticServer.listen(STATIC_PORT, '127.0.0.1', resolve))
}
const profileDir = path.join(OUT, 'photo-edit-profile-' + stamp)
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
await send('DOM.enable')
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED })
phases.seed = seedState
phases.fence = fence

// ---------- 6. 判据与用例的骨架（每条独立，崩了也留读数） ----------
function allCaseGroups() {
  return ['T1 触发范围', 'T2 EXIF 方向', 'T3 真手势拖拽', 'T4 旋转', 'T5 裁剪像素', 'T5c 旋转映射方向', 'T6 转 4 次 == 不转', 'T7 坏图退回原图', 'T8 取消丢弃', 'T9 长边上限', 'T10 移动端']
}
function markSkipped(label, reason) {
  checks.push({ name: label, ok: false, skipped: true, detail: { reason: String(reason).slice(0, 400) } })
  console.log('  SKIP ' + label + ' —— ' + String(reason).slice(0, 220))
  return false
}
/** 产物里没有这个功能：整组用例记 skipped（判红可以，看不见红不行） */
function markSkippedAll(reason) {
  for (const label of allCaseGroups()) {
    markSkipped(label, reason)
  }
}
const attempt = async (label, fn) => {
  if (MEASURE) {
    return null
  }
  if (!onlyWanted(label)) {
    console.log('【' + label + '】（--only 过滤掉，不跑）')
    return null
  }
  console.log('【' + label + '】')
  try {
    return await fn()
  } catch (error) {
    const text = String((error && error.stack) || (error && error.message) || error)
    phases['异常_' + label] = text.split(EOL).slice(0, 8).join(EOL)
    markSkipped(label, '探针在这一步抛异常（栈顶已记进 JSON）：' + text.split(EOL).slice(0, 3).join(' / '))
    return null
  }
}
function onlyWanted(label) {
  if (ONLY.length === 0) {
    return true
  }
  const upper = String(label).toUpperCase()
  return ONLY.some((prefix) => upper.indexOf(prefix) === 0)
}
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
/** 页面内轮询：取值和判定都在页面里，Node 侧只等（步长有下限，绝不每帧查） */
const pollPage = async (label, fn, predicateSource, maxMs, stepMs, args) => {
  const gap = Math.max(STEP_MS, stepMs || STEP_MS)
  const deadline = Date.now() + maxMs
  let last = null
  while (Date.now() < deadline) {
    last = await inPage(fn, args)
    if (new Function('value', 'return (' + predicateSource + ')')(last)) {
      return { value: last, waited: true, label: label }
    }
    await sleep(gap)
  }
  return { value: last, waited: false, label: label }
}
/** 一次读数能不能用：不能用的绝不参与判据，也绝不抛异常带走后面的用例 */
const usable = (value) => !!value && !value.none && !value.__error && !!value.crop && !!value.display

// ---------- 7. 动作（全是真事件，没有一处直接改状态） ----------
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
  await sleep(80)
}
/** 真拖拽：按下 + N 次移动 + 抬起（Chromium 会同步派生 pointer 事件，被测的正是 Pointer Events 那条路） */
const dragPath = async (from, to, steps) => {
  const walked = []
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1, buttons: 1 })
  await sleep(40)
  for (let index = 1; index <= steps; index += 1) {
    const x = Math.round(from.x + ((to.x - from.x) * index) / steps)
    const y = Math.round(from.y + ((to.y - from.y) * index) / steps)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
    walked.push({ x, y })
    await sleep(35)
  }
  await sleep(40)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: walked[walked.length - 1].x, y: walked[walked.length - 1].y, button: 'left', clickCount: 1 })
  await sleep(120)
  return { from: from, to: to, steps: steps, walked: walked }
}
const pressEscape = async () => {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  await sleep(160)
}
/** 用 CDP 的 DOM.setFileInputFiles 塞文件：这是内核给文件框的唯一「像用户一样」的入口 */
const setFileInput = async (selector, file) => {
  const doc = await send('DOM.getDocument', { depth: -1, pierce: false })
  const rootId = doc.result && doc.result.root ? doc.result.root.nodeId : null
  if (rootId === null) {
    return { ok: false, reason: '拿不到文档根节点' }
  }
  const all = await send('DOM.querySelectorAll', { nodeId: rootId, selector })
  const ids = (all.result && all.result.nodeIds) || []
  if (ids.length !== 1) {
    return { ok: false, reason: '选择器命中 ' + ids.length + ' 个（应当正好 1 个）：' + selector, selector: selector }
  }
  const set = await send('DOM.setFileInputFiles', { files: [file], nodeId: ids[0] })
  return {
    ok: !set.error,
    selector: selector,
    file: path.basename(file),
    exists: existsSync(file),
    reason: set.error ? JSON.stringify(set.error).slice(0, 160) : 'setFileInputFiles 已派发',
  }
}
const CAMERA_SELECTOR = 'input[capture="environment"]'
const ALBUM_SELECTOR = 'input[type="file"][multiple][accept="image/*"]'
const clickEditorAction = async (name) => {
  const before = await inPage(EDITOR_STATE)
  const button = before && before.buttons ? before.buttons[name] : null
  if (!button || !button.rect) {
    return { ok: false, reason: '找不到按钮 ' + name, state: before }
  }
  const center = { x: Math.round(button.rect.x + button.rect.w / 2), y: Math.round(button.rect.y + button.rect.h / 2) }
  await clickAt(center)
  return { ok: true, center: center, disabledBefore: button.disabled, label: button.label }
}
/** toast 只活 3 秒：从头开始按固定步长收（不每帧查），把见过的文案都留下 */
const collectToasts = async (ms) => {
  const seen = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const texts = await inPage(TOAST_TEXTS)
    for (const text of Array.isArray(texts) ? texts : []) {
      if (seen.indexOf(text) < 0) {
        seen.push(text)
      }
    }
    await sleep(120)
  }
  return seen
}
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
const openFresh = async (view) => {
  await send('Page.navigate', { url: 'about:blank' })
  await sleep(300)
  await setView(view)
  await send('Page.navigate', { url: PAGE })
  await sleep(1200)
  const ready = await pollPage('应用起来', APP_READY, 'value && value.ta === true && value.camera >= 1', 40000, 300)
  const doc = await inPage(READ_DOC)
  const inputs = await inPage(FILE_INPUTS)
  const list = (inputs && inputs.inputs) || []
  const camera = list.filter((item) => item.capture === 'environment')
  const album = list.filter((item) => item.multiple === true && item.accept === 'image/*')
  const onlyMock =
    Array.isArray(doc && doc.providers) &&
    doc.providers.length > 0 &&
    doc.providers.every((item) => String(item).slice(String(item).indexOf('@') + 1).indexOf(MOCK + '/') === 0)
  const info = { ready: ready.waited, doc: doc, inputs: inputs, cameraCount: camera.length, albumCount: album.length, onlyMock: onlyMock }
  record(view.tag + ' 新文档与输入框', info)
  if (!ready.waited) {
    throw new Error(view.tag + ' 应用没起来（没有输入框或没有拍照 input）：' + JSON.stringify(ready.value).slice(0, 200))
  }
  if (!onlyMock) {
    throw new Error(view.tag + ' 服务商地址不是本地 mock，绝不继续：' + JSON.stringify(doc).slice(0, 240))
  }
  if (camera.length !== 1 || album.length !== 1) {
    throw new Error(view.tag + ' 拍照 / 相册输入框数量不对：' + JSON.stringify(inputs).slice(0, 300))
  }
  return info
}
// ---------- 8. 读数 → 判据的换算（期望值全部由页面 data-* 现算，没有一处魔数像素） ----------
const nearestColor = (rgb) => {
  let name = 'unknown'
  let gap = null
  for (const key of Object.keys(PALETTE)) {
    const want = PALETTE[key]
    const distance = Math.max(Math.abs(rgb[0] - want[0]), Math.abs(rgb[1] - want[1]), Math.abs(rgb[2] - want[2]))
    if (gap === null || distance < gap) {
      name = key
      gap = distance
    }
  }
  return { name: name, gap: gap }
}
const gridPoints = (n) => {
  const points = []
  for (let iy = 0; iy < n; iy += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      points.push({ x: (ix + 0.5) / n, y: (iy + 0.5) / n })
    }
  }
  return points
}
const clamp01 = (value) => Math.min(1, Math.max(0, value))
const parseNatural = (text) => {
  const hit = /^([0-9]+)x([0-9]+)$/.exec(String(text === null ? '' : text))
  return hit ? { w: Number(hit[1]), h: Number(hit[2]) } : null
}
const closeTo = (actual, expect, tolerance) => typeof actual === 'number' && Math.abs(actual - expect) <= tolerance
const handleOf = (state, name) => {
  const list = (state && state.handles) || []
  for (const item of list) {
    if (item.name === name) {
      return item
    }
  }
  return null
}
const centerOf = (rect) => (rect ? { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) } : null)
/** 裁剪框是否始终落在显示盒内（tolerance 只留给亚像素） */
const boundsCheck = (state, tolerance) => {
  const crop = state.crop
  const box = state.display
  if (!crop || !box) {
    return { inside: false, reason: '没有读数' }
  }
  const tol = tolerance === undefined ? 1 : tolerance
  const off = {
    left: Math.round(crop.x * 10) / 10,
    top: Math.round(crop.y * 10) / 10,
    overRight: Math.round((crop.x + crop.w - box.w) * 10) / 10,
    overBottom: Math.round((crop.y + crop.h - box.h) * 10) / 10,
  }
  return {
    inside: off.left >= -tol && off.top >= -tol && off.overRight <= tol && off.overBottom <= tol,
    超出量: off,
    crop: crop,
    display: box,
  }
}
/** 由 data-crop / data-display / data-natural 现算「这次裁剪对应源图哪一块」 */
const sourceRectFromReadings = (state, natural) => {
  const crop = state.crop
  const box = state.display
  const u0 = clamp01(crop.x / box.w)
  const u1 = clamp01((crop.x + crop.w) / box.w)
  const v0 = clamp01(crop.y / box.h)
  const v1 = clamp01((crop.y + crop.h) / box.h)
  const left = Math.round(Math.min(u0, u1) * natural.w)
  const right = Math.round(Math.max(u0, u1) * natural.w)
  const top = Math.round(Math.min(v0, v1) * natural.h)
  const bottom = Math.round(Math.max(v0, v1) * natural.h)
  return {
    u0: u0,
    u1: u1,
    v0: v0,
    v1: v1,
    sx: left,
    sy: top,
    sw: Math.max(1, right - left),
    sh: Math.max(1, bottom - top),
  }
}
/** 逐点判色：期望来自素材模型 + 页面读数，判定用「离哪个色最近 + 距离上限」（JPEG 有噪声，等值比较是自欺） */
const classify = (sampled, expectedOf, options) => {
  const opts = options || {}
  const maxGap = opts.maxGap === undefined ? 26 : opts.maxGap
  const classes = {}
  const rows = []
  const mismatches = []
  let skippedLine = 0
  for (const sample of (sampled && sampled.samples) || []) {
    const expected = expectedOf(sample)
    if (expected === 'black' && !opts.keepBlack) {
      skippedLine += 1
      continue
    }
    const got = nearestColor(sample.rgb)
    const row = { u: sample.u, v: sample.v, px: sample.px, py: sample.py, rgb: sample.rgb, 期望: expected, 实测: got.name, gap: got.gap }
    rows.push(row)
    classes[expected] = (classes[expected] || 0) + 1
    if (got.name !== expected || got.gap > maxGap) {
      mismatches.push(row)
    }
  }
  return { points: rows.length, classes: classes, mismatchCount: mismatches.length, mismatches: mismatches.slice(0, 10), skippedAtLine: skippedLine, rows: rows.slice(0, 10) }
}
/** 该判几个点由素材模型自己说（十字线与标记块本就不该参与判色），不写死数字 */
const judgedCount = (samples, expectedOf) => {
  let count = 0
  for (const sample of samples || []) {
    if (expectedOf(sample) !== 'black') {
      count += 1
    }
  }
  return count
}
/** 两份导出互比：同一份位图过同一个编码器两次，容差 0 才叫「逐像素相同」 */
const compareSamples = (left, right) => {
  const a = (left && left.samples) || []
  const b = (right && right.samples) || []
  const count = Math.min(a.length, b.length)
  let diffCount = 0
  let maxDelta = 0
  const first = []
  for (let index = 0; index < count; index += 1) {
    let delta = 0
    for (let channel = 0; channel < 3; channel += 1) {
      delta = Math.max(delta, Math.abs(a[index].rgb[channel] - b[index].rgb[channel]))
    }
    maxDelta = Math.max(maxDelta, delta)
    if (delta > 0) {
      diffCount += 1
      if (first.length < 8) {
        first.push({ u: a[index].u, v: a[index].v, A: a[index].rgb, B: b[index].rgb })
      }
    }
  }
  return { points: count, diffCount: diffCount, maxDelta: maxDelta, firstDiffs: first, A_natural: left && left.natural, B_natural: right && right.natural }
}
/**
 * 等这张图片在本机处理完（验真 + 必要时重编码）。
 * 老版本确认完就能立刻采样；现在确认只是把活排进队列，卡片先带原件出现，
 * 所以采样前必须等到 data-image-state 不再是 processing —— 否则采的是还没重编码的原件，会假红。
 * 没有这个属性的产物（改动前的 dist）当"没有处理这回事"直接放行，前后都能跑。
 */
const waitImageIdle = async (name, maxMs) => {
  const predicate =
    'value && !!value.byName[' + JSON.stringify(name) + '] && value.byName[' + JSON.stringify(name) + '].natural[0] > 0 && value.byName[' + JSON.stringify(name) + '].state !== "processing"'
  const idle = await pollPage('本机处理完成', ATTACHMENTS, predicate, maxMs || 60000, STEP_MS, [name])
  return record('处理态 ' + name, { waited: idle.waited, state: idle.value && idle.value.byName && idle.value.byName[name] ? idle.value.byName[name].state : null })
}

// ---------- 8.1 用例动作：塞文件 → 等编辑器 → （手势）→ 确认 → 等附件 ----------
const openEditor = async (view, file, tag) => {
  const set = record(tag + ' setFileInput', await setFileInput(CAMERA_SELECTOR, file))
  if (!set.ok) {
    throw new Error(tag + ' 塞不进拍照 input：' + JSON.stringify(set).slice(0, 220))
  }
  const appeared = await pollPage(
    '编辑器就绪',
    EDITOR_STATE,
    'value && value.none === undefined && value.readyAttr === "1" && value.crop && value.display && value.buttons && value.buttons.confirm',
    25000,
    STEP_MS
  )
  const state = record(tag + ' 编辑器读数', appeared.value)
  return { set: set, waited: appeared.waited, state: state }
}
const confirmAndExpectAttachment = async (view, name, tag) => {
  const clicked = record(tag + ' 点确认', await clickEditorAction('confirm'))
  const probe = 'value && value.byName[' + JSON.stringify(name) + '] && value.byName[' + JSON.stringify(name) + '].natural[0] > 0'
  const appeared = await pollPage('附件出现', ATTACHMENTS, probe, 30000, STEP_MS, [name])
  const idle = await waitImageIdle(name)
  return { clicked: clicked, waited: appeared.waited, idle: idle, value: record(tag + ' 附件读数', idle.value || appeared.value) }
}
// ---------- 8.2 --measure=1：本机图片流水线的耗时与卡顿（只出原始读数，不做判定） ----------
/** Performance.getMetrics 的 TaskDuration（秒）：进窗口读一次、出窗口读一次，取增量 */
const taskDurationMs = async () => {
  const reply = await send('Performance.getMetrics')
  const list = (reply && reply.metrics) || []
  for (const item of list) {
    if (item.name === 'TaskDuration') {
      return Number(item.value)
    }
  }
  return null
}
const perfRowOf = (value, name) => (value && value.byName && value.byName[name]) || {}
const stateOf = (row) => (row.state === null || row.state === undefined ? 'no-attribute' : row.state)
const writePerf = (rows, phase) => {
  try {
    fs.writeFileSync(
      perfResultPath(),
      JSON.stringify(
        {
          ok: rows.length > 0 && rows.every((row) => !row.error),
          phase: phase,
          note: 'album 入口没有面板，msPanelClosed 为 null。旧产物（无 data-image-state）里 state* 记为 no-attribute，msAllProcessed 退化成「卡片出现即完成」——前后对比请主要看 msPanelClosed 与 longTasks。',
          big: FIX.big,
          rates: PERF_RATES,
          page: PAGE,
          form: FORM,
          dist: DIST_DIR,
          artifact: artifact,
          stepMs: STEP_MS,
          stamp: new Date().toISOString(),
          rows: rows,
        },
        null,
        2
      )
    )
  } catch (error) {
    console.log('测量结果写盘失败：' + error)
  }
}
/** 一组测量：某个节流倍率下走某条入口，全程只记录墙钟与页面侧计数 */
const measureOne = async (rate, entry, tag) => {
  await send('Emulation.setCPUThrottlingRate', { rate: rate })
  await openFresh(DESKTOP)
  const observer = await inPage(LONGTASK_RESET)
  const taskBefore = await taskDurationMs()
  const row = {
    case: tag,
    rate: rate,
    entry: entry,
    longTaskInstalled: !!(observer && observer.installed === true),
    longTaskInstallError: (observer && observer.error) || null,
    msPanelClosed: null,
  }
  if (entry === 'album') {
    const set = record(tag + ' 塞相册 input', await setFileInput(ALBUM_SELECTOR, FIX.big))
    row.setInputOk = !!set.ok
  } else {
    const opened = await openEditor(DESKTOP, FIX.big, tag + ' 编辑器')
    row.editorWaited = opened.waited
    row.editorNatural = opened.state && opened.state.naturalAttr
  }
  // 起点：相册 = 塞文件那一刻；编辑层 = 点「确定」那一刻（打开编辑器的时间不计）
  const start = Date.now()
  if (entry === 'editor') {
    await clickEditorAction('confirm')
    const gone = await pollPage('面板关闭', EDITOR_STATE, 'value && value.none === "no-editor"', 30000, STEP_MS)
    row.msPanelClosed = Date.now() - start
    row.panelClosedWaited = gone.waited
  }
  const card = await pollPage('卡片出现', ATTACHMENTS, 'value && !!value.byName["big.jpg"] && value.byName["big.jpg"].natural[0] > 0', 30000, STEP_MS, ['big.jpg'])
  row.msCardWithPreview = Date.now() - start
  row.cardWaited = card.waited
  const atCard = perfRowOf(card.value, 'big.jpg')
  row.stateAtCard = stateOf(atCard)
  row.naturalAtCard = atCard.natural || null
  // 处理期间还能不能交互：点输入框 + 验聚焦（编辑层没关面板的旧产物这里就该是 false）
  const ta = await inPage(FOCUS_PROBE)
  if (ta && ta.rect) {
    await clickAt(centerOf(ta.rect))
  }
  const focused = await inPage(FOCUS_PROBE)
  row.clickTextareaFocused = !!(focused && focused.focused === true)
  row.activeTagWhileProcessing = (focused && focused.activeTag) || null
  const done = await pollPage('本机处理完成', ATTACHMENTS, 'value && !!value.byName["big.jpg"] && value.byName["big.jpg"].state !== "processing" && value.byName["big.jpg"].natural[0] > 0', 90000, STEP_MS, ['big.jpg'])
  row.msAllProcessed = Date.now() - start
  row.allProcessedWaited = done.waited
  await sleep(STEP_MS * 2)
  const after = await inPage(ATTACHMENTS, ['big.jpg'])
  const atDone = perfRowOf(after, 'big.jpg')
  row.stateAtDone = stateOf(atDone)
  row.naturalAtDone = atDone.natural || null
  row.previewNaturalChangedFromCardToDone = JSON.stringify(atDone.natural || null) !== JSON.stringify(atCard.natural || null)
  row.longTasks = await inPage(LONGTASK_READ)
  const taskAfter = await taskDurationMs()
  row.taskDurationDeltaMs = typeof taskBefore === 'number' && typeof taskAfter === 'number' ? Math.round((taskAfter - taskBefore) * 1000) / 1000 : null
  await send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await sleep(400)
  return row
}
const runMeasurements = async () => {
  const rows = []
  console.log('【--measure=1】素材 ' + FIX.big + '，节流倍率 ' + PERF_RATES.join('/') + '，入口 album + editor')
  try {
    await send('Performance.enable')
  } catch (error) {
    console.log('Performance.enable 失败（TaskDuration 会记 null）：' + error)
  }
  writePerf(rows, '刚起跑')
  for (const rate of PERF_RATES) {
    for (const entry of ['album', 'editor']) {
      const tag = rate + 'x_' + entry
      console.log('  测 ' + tag + ' …')
      try {
        rows.push(await measureOne(rate, entry, tag))
      } catch (error) {
        rows.push({
          case: tag,
          rate: rate,
          entry: entry,
          error: String((error && error.message) || error),
          stack: String((error && error.stack) || '').split(EOL).slice(0, 6).join(EOL),
        })
      }
      // 每跑完一组就落一次盘：中途崩了也不丢已经量到的数
      writePerf(rows, '跑完 ' + tag)
    }
  }
  try {
    await send('Emulation.setCPUThrottlingRate', { rate: 1 })
  } catch (error) {
    console.log('解除节流失败：' + error)
  }
  writePerf(rows, '跑完')
  const broken = rows.filter((row) => row.error)
  console.log('测量结果：' + perfResultPath() + '（' + rows.length + ' 组，异常 ' + broken.length + ' 组）')
  return broken.length === 0
    ? { ok: true }
    : { ok: false, reason: '有 ' + broken.length + ' 组测量抛异常：' + broken.map((row) => row.case).join(' / '), stack: String(broken[0].stack || '') }
}

let fatalError = null
try {
  if (MEASURE) {
    const perf = await runMeasurements()
    if (!perf.ok) {
      fatalError = { message: perf.reason, stack: perf.stack || '' }
    }
  }

  // ---------- T1 触发范围：只有拍照这条路弹编辑器 ----------
  await attempt('T1 触发范围（桌面）', async () => {
    const info = await openFresh(DESKTOP)
    check('T1 前提：拍照（capture=environment）与相册（multiple + accept=image/*）各正好一个，且服务商只指本地 mock',
      info.cameraCount === 1 && info.albumCount === 1 && info.onlyMock === true,
      { cameraCount: info.cameraCount, albumCount: info.albumCount, onlyMock: info.onlyMock, inputs: info.inputs, doc: info.doc })
    const opened = await openEditor(DESKTOP, FIX.orient6, 'T1 拍照')
    const state = opened.state
    check('T1 把 orient6.jpg 塞进拍照 input 后编辑器出现且 data-ready=1（裁剪框与显示盒都量到了）',
      opened.waited && !!state && state.none === undefined && state.readyAttr === '1' && !!state.crop && !!state.display,
      { waited: opened.waited, ready: state && state.readyAttr, none: state && state.none, loading: state && state.loadingText, display: state && state.displayRaw })
    await shoot('photo-edit-editor-desktop.png', '桌面 1280x800 编辑器打开态：顶栏（×/还原/旋转）、九宫格、框外压暗、底部确认')
    const closed = await clickEditorAction('cancel')
    const gone = await pollPage('编辑器关闭', EDITOR_STATE, 'value && value.none === "no-editor"', 8000, STEP_MS)
    check('T1 拍照那张点 × 能关掉编辑器（后面的相册用例要干净状态）', gone.waited, { clicked: closed, last: gone.value })
    const album = record('T1 相册 setFileInput', await setFileInput(ALBUM_SELECTOR, FIX.orient6))
    const toasts = await collectToasts(1800)
    const editorNow = await inPage(EDITOR_STATE)
    const attach = record('T1 相册之后的附件', await inPage(ATTACHMENTS, ['orient6.jpg']))
    check('T1 同一张走相册（multiple）：编辑器必须不出现 —— 用户限定的口径，红就是产品错',
      !editorNow || editorNow.none === 'no-editor', { set: album, editor: editorNow })
    check('T1 相册那条路直接把图收进附件（正好一张、预览是本地 blob）',
      (attach.byName['orient6.jpg'] || { count: 0 }).count === 1 && attach.byName['orient6.jpg'].blobSrc === true,
      { byName: attach.byName, jpgCount: attach.jpgCount, toasts: toasts })
  })

  // ---------- T2 EXIF 方向：最大风险 ----------
  await attempt('T2 EXIF 方向（桌面）', async () => {
    await openFresh(DESKTOP)
    const opened = await openEditor(DESKTOP, FIX.orient6, 'T2')
    const state = opened.state
    const shownText = MODEL.orient6.shown.width + 'x' + MODEL.orient6.shown.height
    check('T2 data-natural 必须是**显示方向** ' + shownText + '（不是存储的 ' + MODEL.orient6.stored.width + 'x' + MODEL.orient6.stored.height + '）',
      !!state && state.naturalAttr === shownText,
      { naturalAttr: state && state.naturalAttr, imgNatural: state && state.imgNatural, 存储尺寸: MODEL.orient6.stored, orientation: MODEL.orient6.orientation })
    check('T2 img 元素自己的 naturalWidth/Height 与 data-natural 一致（读数不是探针算出来的）',
      !!state && Array.isArray(state.imgNatural) && state.imgNatural[0] === MODEL.orient6.shown.width && state.imgNatural[1] === MODEL.orient6.shown.height,
      { imgNatural: state && state.imgNatural, naturalAttr: state && state.naturalAttr })
    const done = await confirmAndExpectAttachment(DESKTOP, 'orient6.jpg', 'T2')
    check('T2 不裁不转直接确认后，附件里出现这张且预览解码成功', done.waited, { clicked: done.clicked, byName: done.value.byName })
    const corners = record('T2 预览四角采样', await inPage(SAMPLE_PREVIEW, ['orient6.jpg', [
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.25 },
      { x: 0.25, y: 0.75 },
      { x: 0.75, y: 0.75 },
    ]]))
    const cornerNames = ['左上', '右上', '左下', '右下']
    const cornerExpect = ['red', 'green', 'blue', 'yellow']
    const cornerRows = ((corners && corners.samples) || []).map((sample, index) => {
      const got = nearestColor(sample.rgb)
      return { 位置: cornerNames[index], rgb: sample.rgb, 实测: got.name, gap: got.gap, 期望: cornerExpect[index], ok: got.name === cornerExpect[index] }
    })
    record('T2 四角判定', cornerRows)
    check('T2 导出图的**左上**必须是显示方向的红色块（内核不做 orientation-aware drawImage 就红在这）',
      cornerRows.length === 4 && cornerRows[0].ok === true && cornerRows[0].gap <= 26, cornerRows)
    check('T2 四个角全对（左上红 / 右上绿 / 左下蓝 / 右下黄），不是只碰对一个',
      cornerRows.length === 4 && cornerRows.every((row) => row.ok), cornerRows)
    const grid = record('T2 预览 5x5 采样', await inPage(SAMPLE_PREVIEW, ['orient6.jpg', gridPoints(5)]))
    check('T2 导出图的自然尺寸也是 ' + shownText,
      !!grid.natural && grid.natural[0] === MODEL.orient6.shown.width && grid.natural[1] === MODEL.orient6.shown.height,
      { natural: grid.natural, 源: MODEL.orient6 })
    const expectAt = (sample) => PAGE_MODEL(sample.u, sample.v, MODEL.orient6.shown.width, MODEL.orient6.shown.height)
    const verdict = classify(grid, expectAt, {})
    const shouldJudge = judgedCount(grid.samples, expectAt)
    check('T2 整张 5x5 网格逐点符合显示方向的素材模型（该判的点一个不少、判色零错）',
      verdict.points === shouldJudge && shouldJudge >= 12 && verdict.mismatchCount === 0, { 该判: shouldJudge, verdict })
    await shoot('photo-edit-attachment.png', '确认后附件卡（orient6.jpg 预览）：方向对不对，你直接看这张')
  })

  // ---------- T3 拖拽是真手势 ----------
  await attempt('T3 真手势拖拽（桌面）', async () => {
    await openFresh(DESKTOP)
    const opened = await openEditor(DESKTOP, FIX.plain, 'T3')
    const first = opened.state
    check('T3 前提：初值裁剪框 = 整幅显示盒（还没拖过），8 个把手都量得到',
      usable(first) && first.handles.length === 8 && closeTo(first.crop.x, 0, 1) && closeTo(first.crop.w, first.display.w, 1),
      { crop: first && first.cropRaw, display: first && first.displayRaw, handles: (first.handles || []).map((item) => item.name) })
    const surface = first.surfaceRect
    // 1) 拖 se 把手往回收：只有右、下两条边动
    const se = handleOf(first, 'se')
    const seFrom = centerOf(se.rect)
    const seTo = { x: seFrom.x - 120, y: seFrom.y - 90 }
    const seGesture = record('T3 拖 se 把手手势', await dragPath(seFrom, seTo, 10))
    const afterSe = record('T3 拖 se 之后', await inPage(EDITOR_STATE))
    const seEdges = {
      左: [first.crop.x, afterSe.crop.x],
      上: [first.crop.y, afterSe.crop.y],
      右: [first.crop.x + first.crop.w, afterSe.crop.x + afterSe.crop.w],
      下: [first.crop.y + first.crop.h, afterSe.crop.y + afterSe.crop.h],
    }
    check('T3 拖 se 把手：右边缘跟手 -120、下边缘跟手 -90（读数在 4px 容差内）',
      closeTo(seEdges.右[1] - seEdges.右[0], -120, 4) && closeTo(seEdges.下[1] - seEdges.下[0], -90, 4),
      { gesture: { from: seGesture.from, to: seGesture.to, steps: seGesture.steps }, edges: seEdges, crop: afterSe.cropRaw, display: afterSe.displayRaw })
    check('T3 拖 se 把手：左、上两条边一位都不动',
      closeTo(seEdges.左[1] - seEdges.左[0], 0, 0.6) && closeTo(seEdges.上[1] - seEdges.上[0], 0, 0.6),
      { edges: seEdges, crop: afterSe.cropRaw })
    // 2) 拖 nw 把手：只有左、上两条边动
    const nwFrom = centerOf(handleOf(afterSe, 'nw').rect)
    const nwTo = { x: nwFrom.x + 30, y: nwFrom.y + 20 }
    record('T3 拖 nw 把手手势', await dragPath(nwFrom, nwTo, 8))
    const afterNw = record('T3 拖 nw 之后', await inPage(EDITOR_STATE))
    const nwEdges = {
      左: [afterSe.crop.x, afterNw.crop.x],
      上: [afterSe.crop.y, afterNw.crop.y],
      右: [afterSe.crop.x + afterSe.crop.w, afterNw.crop.x + afterNw.crop.w],
      下: [afterSe.crop.y + afterSe.crop.h, afterNw.crop.y + afterNw.crop.h],
    }
    check('T3 拖 nw 把手：左边缘跟手 +30、上边缘跟手 +20',
      closeTo(nwEdges.左[1] - nwEdges.左[0], 30, 4) && closeTo(nwEdges.上[1] - nwEdges.上[0], 20, 4),
      { gesture: { from: nwFrom, to: nwTo }, edges: nwEdges, crop: afterNw.cropRaw })
    check('T3 拖 nw 把手：右、下两条边一位都不动',
      closeTo(nwEdges.右[1] - nwEdges.右[0], 0, 0.6) && closeTo(nwEdges.下[1] - nwEdges.下[0], 0, 0.6),
      { edges: nwEdges, crop: afterNw.cropRaw })
    // 3) 拖框体：只平移，尺寸一位不改
    const bodyFrom = { x: Math.round(surface.x + afterNw.crop.x + afterNw.crop.w / 2), y: Math.round(surface.y + afterNw.crop.y + afterNw.crop.h / 2) }
    const bodyTo = { x: bodyFrom.x - 25, y: bodyFrom.y - 15 }
    record('T3 拖框体手势', await dragPath(bodyFrom, bodyTo, 12))
    const afterBody = record('T3 拖框体之后', await inPage(EDITOR_STATE))
    check('T3 拖框体：整框平移 -25,-15（跟手，误差 2px 内）',
      closeTo(afterBody.crop.x - afterNw.crop.x, -25, 2) && closeTo(afterBody.crop.y - afterNw.crop.y, -15, 2),
      { before: afterNw.cropRaw, after: afterBody.cropRaw, 手: { from: bodyFrom, to: bodyTo } })
    check('T3 拖框体：尺寸一位都不改（平移不许改尺寸）',
      closeTo(afterBody.crop.w, afterNw.crop.w, 0.6) && closeTo(afterBody.crop.h, afterNw.crop.h, 0.6),
      { before: afterNw.cropRaw, after: afterBody.cropRaw })
    const bounds = [first, afterSe, afterNw, afterBody].map((state) => boundsCheck(state, 1))
    check('T3 全过程（含每一步之后）裁剪框始终在 data-display 界内', bounds.every((item) => item.inside), bounds)
  })

  // ---------- T4 旋转 ----------
  await attempt('T4 旋转（桌面）', async () => {
    await openFresh(DESKTOP)
    const opened = await openEditor(DESKTOP, FIX.plain, 'T4')
    const before = opened.state
    check('T4 前提：编辑器就绪、data-steps 起点是 0', usable(before) && Number(before.stepsAttr) === 0, { steps: before && before.stepsAttr, display: before && before.displayRaw })
    await clickEditorAction('rotate')
    const one = record('T4 点 1 次之后', await inPage(EDITOR_STATE))
    check('T4 点一次旋转：data-steps 变成 1', Number(one.stepsAttr) === 1, { steps: one.stepsAttr })
    // 显示盒是等比缩放后的结果，「宽高互换」的正确说法是宽高比取倒数（等比缩放后不是字面对调）
    const beforeRatio = before.display.w / before.display.h
    const afterRatio = one.display.w / one.display.h
    check('T4 点一次旋转：显示盒宽高比按旋转取倒数（等比缩放后不是字面对调，两个原始值都进 JSON）',
      Math.abs(afterRatio - 1 / beforeRatio) < beforeRatio * 0.02,
      { before: before.displayRaw, after: one.displayRaw, beforeRatio: Math.round(beforeRatio * 1000) / 1000, afterRatio: Math.round(afterRatio * 1000) / 1000 })
    check('T4 点一次旋转：裁剪框仍在新的显示盒界内（只重新夹，不改语义）', boundsCheck(one, 1).inside, { crop: one.cropRaw, display: one.displayRaw, 越界: boundsCheck(one, 1) })
    for (let index = 0; index < 3; index += 1) {
      await clickEditorAction('rotate')
      await sleep(120)
    }
    const four = record('T4 连点 4 次之后', await inPage(EDITOR_STATE))
    check('T4 连点 4 次：data-display 回到初值', four.displayRaw === before.displayRaw, { before: before.displayRaw, after: four.displayRaw })
    check('T4 连点 4 次：data-crop 与初值逐位相同', four.cropRaw === before.cropRaw, { before: before.cropRaw, after: four.cropRaw })
    check('T4 连点 4 次：旋转计数是 4 的整数倍（data-steps 是实现里的**累计次数**，原始值一并进 JSON）',
      Number(four.stepsAttr) % 4 === 0 && Number(four.stepsAttr) === 4,
      { stepsAttr: four.stepsAttr, 说明: '要 data-steps 显示归零后的值属于实现口径，探针不迁就，交指挥官判' })
  })

  // ---------- T5 裁剪出图：真手势拖出已知框 + 期望由读数现算 ----------
  await attempt('T5 裁剪像素（桌面）', async () => {
    await openFresh(DESKTOP)
    const opened = await openEditor(DESKTOP, FIX.plain, 'T5')
    const state = opened.state
    const natural = parseNatural(state.naturalAttr)
    check('T5 前提：data-natural 与素材规格一致（' + MODEL.plain.shown.width + 'x' + MODEL.plain.shown.height + '，无 EXIF）',
      !!natural && natural.w === MODEL.plain.shown.width && natural.h === MODEL.plain.shown.height,
      { naturalAttr: state.naturalAttr, 素材: MODEL.plain.shown })
    const surface = state.surfaceRect
    const nwFrom = centerOf(handleOf(state, 'nw').rect)
    const nwTo = { x: Math.round(surface.x + state.display.w / 2), y: Math.round(surface.y + state.display.h / 2) }
    record('T5 拖 nw 把手到显示盒中心', { from: nwFrom, to: nwTo })
    await dragPath(nwFrom, nwTo, 12)
    const cropped = record('T5 拖完之后', await inPage(EDITOR_STATE))
    check('T5 拖完 nw：裁剪框就是显示盒的右下四分之一（读数级）',
      closeTo(cropped.crop.x, cropped.display.w / 2, 3) && closeTo(cropped.crop.y, cropped.display.h / 2, 3) &&
      closeTo(cropped.crop.w, cropped.display.w / 2, 3) && closeTo(cropped.crop.h, cropped.display.h / 2, 3),
      { crop: cropped.cropRaw, display: cropped.displayRaw })
    check('T5 拖完 nw：裁剪框仍在界内', boundsCheck(cropped, 1).inside, boundsCheck(cropped, 1))
    const rect = record('T5 由 data-crop / data-display / data-natural 现算的源区', sourceRectFromReadings(cropped, natural))
    const done = await confirmAndExpectAttachment(DESKTOP, 'plain.jpg', 'T5')
    check('T5 确认后附件里出现这张（预览解码成功）', done.waited, { clicked: done.clicked, byName: done.value.byName })
    const sampled = record('T5 预览 7x7 采样', await inPage(SAMPLE_PREVIEW, ['plain.jpg', gridPoints(7)]))
    const dims = { width: MODEL.plain.shown.width, height: MODEL.plain.shown.height }
    const expectAt = (sample) => PAGE_MODEL(rect.u0 + sample.u * (rect.u1 - rect.u0), rect.v0 + sample.v * (rect.v1 - rect.v0), dims.width, dims.height)
    const verdict = classify(sampled, expectAt, {})
    const shouldJudge = judgedCount(sampled.samples, expectAt)
    check('T5 输出尺寸 = 由读数现算的源区尺寸（未超上限，不该缩放）',
      !!sampled.natural && Math.abs(sampled.natural[0] - rect.sw) <= 1 && Math.abs(sampled.natural[1] - rect.sh) <= 1,
      { natural: sampled.natural, 期望: [rect.sw, rect.sh], 源区: rect })
    check('T5 输出每个采样点都符合素材模型说的色（映射真的取了对应那块）',
      verdict.points === shouldJudge && shouldJudge >= 20 && verdict.mismatchCount === 0, { 该判: shouldJudge, verdict })
    check('T5 取的确实是**右下**那块：黄色为主，不许出现红 / 绿（整图或取错块都会红）',
      (verdict.classes.yellow || 0) >= verdict.points * 0.6 && !verdict.classes.red && !verdict.classes.green,
      { classes: verdict.classes, points: verdict.points })
  })

  // ---------- T5c 旋转映射方向在真浏览器里对得上（顺时针实现会直接红） ----------
  await attempt('T5c 旋转映射方向（桌面）', async () => {
    await openFresh(DESKTOP)
    await openEditor(DESKTOP, FIX.plain, 'T5c')
    await clickEditorAction('rotate')
    const rotated = record('T5c 转 1 次后的读数', await inPage(EDITOR_STATE))
    check('T5c 前提：转了 1 次且裁剪框仍是整幅', Number(rotated.stepsAttr) === 1 && closeTo(rotated.crop.x, 0, 1) && closeTo(rotated.crop.w, rotated.display.w, 1), { steps: rotated.stepsAttr, crop: rotated.cropRaw, display: rotated.displayRaw })
    const done = await confirmAndExpectAttachment(DESKTOP, 'plain.jpg', 'T5c')
    const sampled = record('T5c 预览 5x5 采样', await inPage(SAMPLE_PREVIEW, ['plain.jpg', gridPoints(5)]))
    check('T5c 转 1 次（整幅）后输出尺寸换向：' + MODEL.plain.shown.height + 'x' + MODEL.plain.shown.width,
      !!sampled.natural && sampled.natural[0] === MODEL.plain.shown.height && sampled.natural[1] === MODEL.plain.shown.width,
      { natural: sampled.natural })
    // 逆时针 90°：输出 (ux,uy) 来自源图 (1-uy, ux)。顺时针实现会得到另一套四象限，直接红
    const expectAt = (sample) => PAGE_MODEL(1 - sample.v, sample.u, MODEL.plain.shown.width, MODEL.plain.shown.height)
    const verdict = classify(sampled, expectAt, {})
    const shouldJudge = judgedCount(sampled.samples, expectAt)
    const corners = [
      { 位置: '左上', u: 0.25, v: 0.25, 期望: 'green' },
      { 位置: '右上', u: 0.75, v: 0.25, 期望: 'yellow' },
      { 位置: '左下', u: 0.25, v: 0.75, 期望: 'red' },
      { 位置: '右下', u: 0.75, v: 0.75, 期望: 'blue' },
    ].map((corner) => {
      const row = ((sampled && sampled.samples) || []).find((sample) => Math.abs(sample.u - corner.u) < 0.12 && Math.abs(sample.v - corner.v) < 0.12)
      if (!row) {
        return { 位置: corner.位置, ok: false, reason: '没采到' }
      }
      const got = nearestColor(row.rgb)
      return { 位置: corner.位置, rgb: row.rgb, 实测: got.name, gap: got.gap, 期望: corner.期望, ok: got.name === corner.期望 }
    })
    record('T5c 四象限判定', corners)
    check('T5c 转 1 次后四象限必须是 左上绿 / 右上黄 / 左下红 / 右下蓝（逆时针的证据；顺时针会是另一套）',
      corners.every((row) => row.ok === true), corners)
    check('T5c 5x5 网格逐点符合逆时针映射（十字线上的点由模型自己排除）',
      verdict.points === shouldJudge && shouldJudge >= 12 && verdict.mismatchCount === 0, { 该判: shouldJudge, verdict })
  })

  // ---------- T6 转 4 次 == 不转（真浏览器侧，逐像素互比） ----------
  await attempt('T6 转 4 次 == 不转（桌面）', async () => {
    await openFresh(DESKTOP)
    await openEditor(DESKTOP, FIX.plain, 'T6 不转')
    const doneA = await confirmAndExpectAttachment(DESKTOP, 'plain.jpg', 'T6 不转')
    const bytesA = record('T6 A 遍导出字节', await inPage(PREVIEW_BYTES, ['plain.jpg']))
    const grid = gridPoints(20)
    const sampledA = record('T6 A 遍（不转）400 点采样', await inPage(SAMPLE_PREVIEW, ['plain.jpg', grid]))
    await openFresh(DESKTOP)
    await openEditor(DESKTOP, FIX.plain, 'T6 转 4 次')
    for (let index = 0; index < 4; index += 1) {
      await clickEditorAction('rotate')
      await sleep(120)
    }
    const rotated = record('T6 B 遍转完 4 次的读数', await inPage(EDITOR_STATE))
    const doneB = await confirmAndExpectAttachment(DESKTOP, 'plain.jpg', 'T6 转 4 次')
    const bytesB = record('T6 B 遍导出字节', await inPage(PREVIEW_BYTES, ['plain.jpg']))
    const sampledB = record('T6 B 遍（转 4 次）400 点采样', await inPage(SAMPLE_PREVIEW, ['plain.jpg', grid]))
    const diff = compareSamples(sampledA, sampledB)
    check('T6 前提：两遍都真的出了附件、B 遍转了 4 次且裁剪框与 A 遍一样是整幅',
      doneA.waited && doneB.waited && Number(rotated.stepsAttr) === 4 && closeTo(rotated.crop.x, 0, 1),
      { A: doneA.waited, B: doneB.waited, steps: rotated.stepsAttr, crop: rotated.cropRaw, display: rotated.displayRaw })
    check('T6 两遍输出尺寸一致', JSON.stringify(sampledA.natural) === JSON.stringify(sampledB.natural), { A: sampledA.natural, B: sampledB.natural })
    check('T6 同一张网格 ' + diff.points + ' 个点逐点同色（容差 0，转 4 次必须等于没转）',
      diff.points >= 300 && diff.diffCount === 0, diff)
    check('T6 两份导出逐字节相同（blob 字节数 + FNV-1a 哈希）',
      !!bytesA.hash && bytesA.hash === bytesB.hash && bytesA.bytes === bytesB.bytes, { A: bytesA, B: bytesB })
  })

  // ---------- T7 坏图：不许吞照片 ----------
  await attempt('T7 坏图退回原图（桌面）', async () => {
    await openFresh(DESKTOP)
    const set = record('T7 塞坏图', await setFileInput(CAMERA_SELECTOR, FIX.broken))
    const deadline = Date.now() + 15000
    const toasts = []
    const editorSeen = []
    let attach = null
    while (Date.now() < deadline) {
      const texts = await inPage(TOAST_TEXTS)
      for (const text of Array.isArray(texts) ? texts : []) {
        if (toasts.indexOf(text) < 0) {
          toasts.push(text)
        }
      }
      const state = await inPage(EDITOR_STATE)
      if (state && state.none === undefined) {
        editorSeen.push({ ready: state.readyAttr, loading: state.loadingText, natural: state.naturalAttr, display: state.displayRaw })
      }
      attach = await inPage(ATTACHMENTS, ['broken.jpg'])
      if (toasts.length > 0 && (attach.byName['broken.jpg'] || { count: 0 }).count >= 1) {
        break
      }
      await sleep(150)
    }
    record('T7 编辑器出现过的样子', { 次数: editorSeen.length, 样本: editorSeen.slice(0, 6) })
    record('T7 期间看到的 toast', toasts)
    record('T7 最终附件', attach)
    const settled = record('T7 最终编辑器', await inPage(EDITOR_STATE))
    const entry = attach.byName['broken.jpg'] || { count: 0 }
    check('T7 坏图走拍照入口后**附件里仍有这张**（编辑失败不许把照片弄丢）', entry.count >= 1 && attach.jpgCount >= 1, { byName: attach.byName, jpgCount: attach.jpgCount, set: set })
    const hit = PRODUCT.failedToast ? toasts.filter((text) => text.indexOf(PRODUCT.failedToast) >= 0) : []
    check('T7 必须弹出「没能编辑、已按原图添加」那句 toast（文案从 zh 语言包现读，不抄字符串）',
      hit.length >= 1, { 期望含: PRODUCT.failedToast, 实际看到的: toasts })
    check('T7 失败退回之后编辑器自己收掉（不许留一层遮罩回不去）', settled && settled.none === 'no-editor', settled)
  })

  // ---------- T8 取消丢弃 ----------
  await attempt('T8 取消丢弃（桌面）', async () => {
    await openFresh(DESKTOP)
    await openEditor(DESKTOP, FIX.plain, 'T8 点 ×')
    const clicked = await clickEditorAction('cancel')
    const gone = await pollPage('× 之后关闭', EDITOR_STATE, 'value && value.none === "no-editor"', 8000, STEP_MS)
    const attach1 = record('T8 × 之后的附件', await inPage(ATTACHMENTS, ['plain.jpg']))
    check('T8 点 × 丢弃这张：编辑器关闭且附件数为 0',
      gone.waited && (attach1.byName['plain.jpg'] || { count: 0 }).count === 0 && attach1.jpgCount === 0,
      { clicked: clicked, byName: attach1.byName, jpgCount: attach1.jpgCount })
    await openEditor(DESKTOP, FIX.plain, 'T8 按 Esc')
    await pressEscape()
    const gone2 = await pollPage('Esc 之后关闭', EDITOR_STATE, 'value && value.none === "no-editor"', 8000, STEP_MS)
    const attach2 = record('T8 Esc 之后的附件', await inPage(ATTACHMENTS, ['plain.jpg']))
    check('T8 按 Esc 同样丢弃：编辑器关闭且附件数仍为 0',
      gone2.waited && attach2.jpgCount === 0, { last: gone2.value, byName: attach2.byName, jpgCount: attach2.jpgCount })
  })

  // ---------- T9 长边上限（低端 WebView 不被撑爆的那道闸） ----------
  await attempt('T9 长边上限（桌面）', async () => {
    await openFresh(DESKTOP)
    const opened = await openEditor(DESKTOP, FIX.big, 'T9')
    const natural = parseNatural(opened.state.naturalAttr)
    const cap = PRODUCT.maxOutputSide
    const scale = Math.min(1, cap / Math.max(natural.w, natural.h))
    const expect = { width: Math.ceil(natural.w * scale), height: Math.ceil(natural.h * scale) }
    record('T9 期望由 data-natural 与源码常量现算', { natural: natural, cap: cap, scale: scale, expect: expect })
    const done = await confirmAndExpectAttachment(DESKTOP, 'big.jpg', 'T9')
    const atIdle = (done.value && done.value.byName['big.jpg']) || { natural: [0, 0] }
    // 状态 ready 只代表「预览地址已换」，<img> 换 src 之后新图还要解码；
    // 直接读 naturalWidth 会读到**上一张**（原件 5000×3000）—— 那是探针抢跑，不是产品没削。
    // 所以等到 natural 真变成期望尺寸为止；到点还没变就照实判红（不掩盖"永远没换图"这种真 bug）。
    const swapped = await pollPage(
      'T9 预览解码成重编码结果',
      ATTACHMENTS,
      'value && !!value.byName["big.jpg"] && value.byName["big.jpg"].natural[0] === ' + expect.width + ' && value.byName["big.jpg"].natural[1] === ' + expect.height,
      12000,
      STEP_MS,
      ['big.jpg']
    )
    const entry = (swapped.value && swapped.value.byName['big.jpg']) || atIdle
    check('T9 长边 5000 的原件确认后预览自然尺寸 = ' + expect.width + 'x' + expect.height + '（等比削到上限）',
      swapped.waited && entry.natural[0] === expect.width && entry.natural[1] === expect.height,
      { 实际: entry.natural, 期望: expect, cap: cap, 源: natural, 卡片: entry.rect,
        处理完那一刻读到: atIdle.natural, 等到换图: swapped.waited })
  })

  // ---------- T10 移动端 375x667：触屏是主战场 ----------
  await attempt('T10 移动端（375x667）', async () => {
    const info = await openFresh(MOBILE)
    check('T10 前提：移动端断点下拍照与相册输入框各一个、只指本地 mock', info.cameraCount === 1 && info.albumCount === 1 && info.onlyMock === true,
      { cameraCount: info.cameraCount, albumCount: info.albumCount, inputs: info.inputs })
    const opened = await openEditor(MOBILE, FIX.plain, 'T10 拍照')
    const state = opened.state
    check('T10 移动端拍照同样弹编辑器且就绪（视口 ' + (state && state.viewport ? state.viewport.w + 'x' + state.viewport.h : '?') + '）',
      opened.waited && !!state && state.none === undefined && state.readyAttr === '1',
      { waited: opened.waited, viewport: state && state.viewport, ready: state && state.readyAttr, display: state && state.displayRaw })
    const handles = ((state && state.handles) || []).map((item) => ({ name: item.name, w: item.rect ? item.rect.w : null, h: item.rect ? item.rect.h : null }))
    const smallest = handles.reduce((min, item) => (min === null || Math.min(item.w, item.h) < Math.min(min.w, min.h) ? item : min), null)
    check('T10 裁剪面 computed touch-action 是 none（手指拖不带动页面滚）', state.touchAction === 'none', { touchAction: state.touchAction, userSelect: state.userSelect })
    check('T10 8 个把手的触控区都不小于 20x20 CSS 像素（手指点得着）',
      handles.length === 8 && handles.every((item) => item.w >= 20 && item.h >= 20), { 把手: handles, 最小: smallest })
    const gap = (from, to) => (typeof from === 'number' && typeof to === 'number' && Number.isFinite(from) && Number.isFinite(to)
      ? Math.round((from - to) * 10) / 10
      : null)
    const occlusion = {
      viewport: state.viewport,
      topBar: state.topRect,
      stage: state.stageRect,
      bottomBar: state.bottomRect,
      舞台顶减顶栏底: gap(state.stageRect && state.stageRect.top, state.topRect && state.topRect.bottom),
      底栏顶减舞台底: gap(state.bottomRect && state.bottomRect.top, state.stageRect && state.stageRect.bottom),
      视口底减底栏底: gap(state.viewport && state.viewport.h, state.bottomRect && state.bottomRect.bottom),
    }
    const missing = ['舞台顶减顶栏底', '底栏顶减舞台底', '视口底减底栏底'].filter((key) => occlusion[key] === null)
    record('T10 顶栏 / 舞台 / 底栏 与视口的关系', occlusion)
    check('T10 遮挡判据读数齐备（缺哪个字段单独判红并写明：这是探针没量到，不是产品遮挡）',
      missing.length === 0,
      { 缺字段: missing, topBar: state.topRect, stage: state.stageRect, bottomBar: state.bottomRect, viewport: state.viewport })
    check('T10 舞台没被顶栏或底栏遮挡，底栏整条在视口内（确认按钮露得出来）',
      missing.length === 0 && occlusion.舞台顶减顶栏底 >= -1 && occlusion.底栏顶减舞台底 >= -1 && occlusion.视口底减底栏底 >= -1,
      occlusion)
    await shoot('photo-edit-editor-mobile.png', '移动端 375x667 编辑器打开态：顶栏 / 九宫格 / 底栏确认与安全区')
    // 拖拽（与桌面同一套真手势，同一条判据）
    const se = handleOf(state, 'se')
    const seFrom = centerOf(se.rect)
    record('T10 拖 se 把手手势', await dragPath(seFrom, { x: seFrom.x - 60, y: seFrom.y - 50 }, 8))
    const afterSe = record('T10 拖 se 之后', await inPage(EDITOR_STATE))
    check('T10 移动端拖把手同样只动右与下（左 / 上不动）',
      closeTo(afterSe.crop.x, state.crop.x, 0.6) && closeTo(afterSe.crop.y, state.crop.y, 0.6) &&
      closeTo(afterSe.crop.x + afterSe.crop.w - (state.crop.x + state.crop.w), -60, 4) &&
      closeTo(afterSe.crop.y + afterSe.crop.h - (state.crop.y + state.crop.h), -50, 4),
      { before: state.cropRaw, after: afterSe.cropRaw, display: afterSe.displayRaw })
    const bodyFrom = { x: Math.round(afterSe.surfaceRect.x + afterSe.crop.x + afterSe.crop.w / 2), y: Math.round(afterSe.surfaceRect.y + afterSe.crop.y + afterSe.crop.h / 2) }
    record('T10 拖框体手势', await dragPath(bodyFrom, { x: bodyFrom.x + 20, y: bodyFrom.y + 25 }, 10))
    const afterBody = record('T10 拖框体之后', await inPage(EDITOR_STATE))
    check('T10 移动端拖框体只平移（+20,+25）且尺寸不改',
      closeTo(afterBody.crop.x - afterSe.crop.x, 20, 2) && closeTo(afterBody.crop.y - afterSe.crop.y, 25, 2) &&
      closeTo(afterBody.crop.w, afterSe.crop.w, 0.6) && closeTo(afterBody.crop.h, afterSe.crop.h, 0.6),
      { before: afterSe.cropRaw, after: afterBody.cropRaw })
    // 旋转
    const beforeRotate = record('T10 旋转前', await inPage(EDITOR_STATE))
    await clickEditorAction('rotate')
    const one = record('T10 转 1 次之后', await inPage(EDITOR_STATE))
    const beforeRatio = beforeRotate.display.w / beforeRotate.display.h
    const afterRatio = one.display.w / one.display.h
    check('T10 移动端转 1 次：显示盒宽高比取倒数、裁剪框仍在新盒子界内',
      Math.abs(afterRatio - 1 / beforeRatio) < beforeRatio * 0.02 && boundsCheck(one, 1).inside,
      { before: beforeRotate.displayRaw, after: one.displayRaw, crop: one.cropRaw, 越界: boundsCheck(one, 1) })
    for (let index = 0; index < 3; index += 1) {
      await clickEditorAction('rotate')
      await sleep(120)
    }
    const four = record('T10 连点 4 次之后', await inPage(EDITOR_STATE))
    check('T10 移动端连点 4 次：data-display 与 data-crop 逐位回到转之前',
      four.displayRaw === beforeRotate.displayRaw && four.cropRaw === beforeRotate.cropRaw,
      { before: [beforeRotate.displayRaw, beforeRotate.cropRaw], after: [four.displayRaw, four.cropRaw], steps: four.stepsAttr })
    // 裁剪出图：拖之前**重新读一份现值**。上面又连点了 3 次旋转，几何已回到转之前，
    // 复用旋转中途那份读数会把把手坐标算到竖屏的盒子上，结果拖了个空（上一版就是这么假绿的）
    const base = record('T10 拖 nw 前重读的现值', await inPage(EDITOR_STATE))
    const natural = parseNatural(base.naturalAttr)
    const surface = base.surfaceRect
    const nwFrom = centerOf(handleOf(base, 'nw').rect)
    const nwTo = { x: Math.round(surface.x + base.display.w / 2), y: Math.round(surface.y + base.display.h / 2) }
    record('T10 拖 nw 到显示盒中心', { from: nwFrom, to: nwTo, display: base.displayRaw })
    await dragPath(nwFrom, nwTo, 12)
    const cropped = record('T10 拖 nw 之后', await inPage(EDITOR_STATE))
    const rect = record('T10 现算的源区', sourceRectFromReadings(cropped, natural))
    const areaRatio = (cropped.crop.w * cropped.crop.h) / (base.crop.w * base.crop.h)
    check('T10 拖把手前起点就是连点 4 次之后的那份几何（证明拖的是当前画面，不是旋转中途的旧几何）',
      base.cropRaw === four.cropRaw && base.displayRaw === four.displayRaw,
      { 重读: [base.displayRaw, base.cropRaw], 四次之后: [four.displayRaw, four.cropRaw] })
    check('T10 裁剪框确实只剩右下四分之一（面积比约 0.25、u0 与 v0 都 >= 0.45）—— 凡「从读数反算期望」的判据都得配一条「读数本身确实动了」，否则自洽但空洞',
      Math.abs(areaRatio - 0.25) <= 0.1 && rect.u0 >= 0.45 && rect.v0 >= 0.45,
      { 面积比: Math.round(areaRatio * 1000) / 1000, 拖之前: base.cropRaw, 拖之后: cropped.cropRaw, 显示盒: cropped.displayRaw, u0: Math.round(rect.u0 * 1000) / 1000, v0: Math.round(rect.v0 * 1000) / 1000 })
    const done = await confirmAndExpectAttachment(MOBILE, 'plain.jpg', 'T10 裁剪')
    const sampled = record('T10 预览 7x7 采样', await inPage(SAMPLE_PREVIEW, ['plain.jpg', gridPoints(7)]))
    const expectAt = (sample) => PAGE_MODEL(rect.u0 + sample.u * (rect.u1 - rect.u0), rect.v0 + sample.v * (rect.v1 - rect.v0), MODEL.plain.shown.width, MODEL.plain.shown.height)
    const verdict = classify(sampled, expectAt, {})
    const shouldJudge = judgedCount(sampled.samples, expectAt)
    check('T10 移动端输出尺寸 = 读数现算的源区尺寸',
      !!sampled.natural && Math.abs(sampled.natural[0] - rect.sw) <= 1 && Math.abs(sampled.natural[1] - rect.sh) <= 1,
      { natural: sampled.natural, 期望: [rect.sw, rect.sh], 源区: rect })
    check('T10 移动端输出逐点符合素材模型（取的确实是右下那块，黄色为主）',
      verdict.points === shouldJudge && shouldJudge >= 20 && verdict.mismatchCount === 0 && !verdict.classes.red && !verdict.classes.green, { 该判: shouldJudge, verdict })
    // 相册口径在移动端同样成立
    const album = record('T10 相册 setFileInput', await setFileInput(ALBUM_SELECTOR, FIX.orient6))
    await collectToasts(1200)
    const editorNow = await inPage(EDITOR_STATE)
    const attach = record('T10 相册之后的附件', await inPage(ATTACHMENTS, ['orient6.jpg']))
    check('T10 移动端走相册同样不弹编辑器、直接进附件',
      (!editorNow || editorNow.none === 'no-editor') && (attach.byName['orient6.jpg'] || { count: 0 }).count === 1,
      { set: album, editor: editorNow, byName: attach.byName })
  })
} catch (error) {
  fatalError = {
    message: String((error && error.message) || error),
    stack: String((error && error.stack) || '').split(EOL).slice(0, 10).join(EOL),
  }
  console.log('主流程异常（已落 JSON 后以非 0 退出）：' + fatalError.message)
  console.log(fatalError.stack)
}

// ---------- 9. 收尾：跑到哪一步、有没有炸都先落盘 ----------
const failed = checks.filter((item) => !item.ok)
const skipped = checks.filter((item) => item.skipped)
writeResult({
  fatal: fatalError,
  config: { desktop: DESKTOP, mobile: MOBILE, only: ONLY, stepMs: STEP_MS, form: FORM, dist: DIST_DIR },
  requestsToMock: mockLog.length,
})
console.log(EOL + '判据：共 ' + checks.length + ' 条，通过 ' + (checks.length - failed.length) + ' 条，未通过 ' + failed.length + ' 条（其中标 skipped ' + skipped.length + ' 条）')
for (const item of failed) {
  console.log('  未通过' + (item.skipped ? '（skipped）' : '') + '：' + item.name)
}
if (fatalError) {
  console.log('  异常：' + fatalError.message)
}
console.log('结果：' + RESULT_PATH)
console.log('对 mock 的请求数：' + mockLog.length + '（本探针不发消息，openai 协议没有上传接口，正常应为 0）')
closeAll()
const cleanup = await removeProfile()
console.log('user-data-dir：' + (cleanup.kept ? '按要求保留 ' : cleanup.removed ? '已删除 ' : '删除失败，手动删 ') + cleanup.dir)
process.exit(failed.length === 0 && !fatalError ? 0 : 1)
