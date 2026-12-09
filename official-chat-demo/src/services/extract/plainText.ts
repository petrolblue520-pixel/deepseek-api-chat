import { failText, okText, type ExtractDeps, type ExtractOutcome } from './types.js'

/** 纯文本 / 代码 / Markdown / CSV：解码就是全部工作，但**编码要挑对** */

/** UTF-8 解出来一片 U+FFFD 时改试的编码：中文 Windows 的 txt / CSV 很多还是 GB18030 */
const FALLBACK_ENCODINGS = ['gb18030', 'big5']

const BOM = 0xef

const replacementRatio = (text: string): number => {
  if (text.length === 0) {
    return 0
  }
  let bad = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0xfffd) {
      bad += 1
    }
  }
  return bad / text.length
}

const decodeWith = (bytes: Uint8Array, encoding: string): string => {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(bytes)
  } catch {
    // 该环境的 ICU 不认这个标签（Node 精简 ICU / 老 WebView）：当作解不出来
    return ''
  }
}

/**
 * 没有 BOM 的 UTF-16 里 ASCII 部分的形态：一个字节是可见字符、相邻字节是 0，
 * 且这个「一实一虚」的规律在整段里成立。中文的 UTF-16 不满足这条（高位字节非 0），
 * 那种文件只能靠 BOM 认 —— 没 BOM 又认不出来就判「没抽到」，绝不把乱码当正文。
 */
const looksUtf16 = (bytes: Uint8Array, littleEndian: boolean): boolean => {
  const size = bytes.length - (bytes.length % 2)
  const window = Math.min(size, 4096)
  if (window < 8) {
    return false
  }
  let matched = 0
  let total = 0
  for (let index = 0; index + 1 < window; index += 2) {
    const low = littleEndian ? bytes[index] : bytes[index + 1]
    const high = littleEndian ? bytes[index + 1] : bytes[index]
    total += 1
    if (high === 0 && (low >= 0x20 || low === 0x0a || low === 0x0d || low === 0x09)) {
      matched += 1
    }
  }
  return total > 0 && matched / total > 0.9
}

/**
 * 解码文本字节：
 * 1. 带 BOM → 按 BOM 指定的编码；
 * 2. 没 BOM 但明显是没写 BOM 的 UTF-16（ASCII 一实一虚）→ 按 UTF-16 解；
 * 3. UTF-8 解出来 U+FFFD 超过 2% → 依次试 gb18030 / big5，取 U+FFFD 更少的结果；
 * 4. 都不行就返回 UTF-8 的结果（宁可带少量替换符，也不整份判失败）。
 */
export const decodeTextBytes = (bytes: Uint8Array): string => {
  if (bytes.length >= 3 && bytes[0] === BOM && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decodeWith(bytes.subarray(3), 'utf-8')
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeWith(bytes.subarray(2), 'utf-16le')
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeWith(bytes.subarray(2), 'utf-16be')
  }
  if (looksUtf16(bytes, true)) {
    return decodeWith(bytes, 'utf-16le')
  }
  if (looksUtf16(bytes, false)) {
    return decodeWith(bytes, 'utf-16be')
  }
  const utf8 = decodeWith(bytes, 'utf-8')
  if (replacementRatio(utf8) <= 0.02) {
    return utf8
  }
  let best = utf8
  let bestRatio = replacementRatio(utf8)
  for (const encoding of FALLBACK_ENCODINGS) {
    const candidate = decodeWith(bytes, encoding)
    if (!candidate) {
      continue
    }
    const ratio = replacementRatio(candidate)
    if (ratio < bestRatio) {
      best = candidate
      bestRatio = ratio
    }
    if (ratio === 0) {
      break
    }
  }
  return best
}

/** 带 BOM（UTF-8 / UTF-16LE / UTF-16BE）就已经说明它是文本，不必再看字节形态 */
export const hasTextBom = (bytes: Uint8Array): boolean =>
  (bytes.length >= 3 && bytes[0] === BOM && bytes[1] === 0xbb && bytes[2] === 0xbf) ||
  (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)))

/** 看起来像文本吗：前 8KB 里没有 NUL，且可打印 / 空白占比够高 */
export const looksLikeText = (bytes: Uint8Array): boolean => {
  const size = Math.min(bytes.length, 8192)
  if (size === 0) {
    return false
  }
  let printable = 0
  for (let index = 0; index < size; index += 1) {
    const byte = bytes[index]
    if (byte === 0) {
      return false
    }
    // 制表 / 换行 / 回车 / ESC 之外的控制符按「不像文本」计数
    const control = byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d
    if (!control) {
      printable += 1
    }
  }
  return printable / size > 0.85
}

/**
 * 抽正文：去掉行尾空白与连续空行（最多留一个），不改内容。
 * 不做 Markdown / HTML 标签剥离 —— 那是模型的母语，剥了反而丢信息。
 */
export const extractPlainText = (bytes: Uint8Array): ExtractOutcome => {
  // 名字写着 .txt 不代表里面是文本：没 BOM、又不像文本、也不像 UTF-16 的就是二进制，
  // 判「没抽到」，不能把 NUL 与乱码当正文交给模型（模型会当成内容去总结）。
  // 带 BOM 的不在此列：BOM 已经说明它是 UTF-8 / UTF-16 文本，中文 UTF-16 里全是 0 字节。
  if (
    !hasTextBom(bytes) &&
    !looksLikeText(bytes) &&
    !looksUtf16(bytes, true) &&
    !looksUtf16(bytes, false)
  ) {
    return failText('text', 'unsupported-format', 'not-text')
  }
  const decoded = decodeTextBytes(bytes)
  const text = decoded
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) {
    return failText('text', 'empty')
  }
  return okText('text', text)
}

/** 让出主线程的分片点：每处理这么多条目让一次 */
export const YIELD_EVERY = 24

/** 分片让出（worker 里 deps.yield 不传，什么都不做） */
export const maybeYield = async (deps: ExtractDeps, index: number): Promise<void> => {
  if (index > 0 && index % YIELD_EVERY === 0) {
    await deps.yield?.()
  }
}
