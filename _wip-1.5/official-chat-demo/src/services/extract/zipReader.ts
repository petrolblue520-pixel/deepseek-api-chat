/**
 * 自己写的 ZIP 读取器（Office 新格式 docx / pptx / xlsx 本质就是 ZIP + XML）。
 *
 * 为什么自己写：`jszip` / `fflate` 这类包**不在**本项目的 node_modules 里
 * （`fflate` 只是别人的传递依赖，随时会消失，不能 import），而且这台机器不能联网装包。
 * 浏览器侧只借两样原生能力：`DataView` 读小端字段 + `DecompressionStream('deflate-raw')` 解压缩
 * （Chromium 与 Android WebView 都有；Node 18+ 也有，所以断言跑的是同一条真路径）。
 *
 * 必须同时支持 **method 0（stored，不压缩）** 与 **method 8（deflate-raw）**：
 * 前者出现在手写 / 手工打包的 docx 里，后者是 Office 与 python-docx 的默认。
 */

const LOCAL_FILE_SIGNATURE = 0x04034b50
const CENTRAL_FILE_SIGNATURE = 0x02014b50
const END_OF_CENTRAL_SIGNATURE = 0x06054b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50
/** 中央目录里表示「用 ZIP64 扩展字段」的哨兵值 */
const ZIP64_SENTINEL_32 = 0xffffffff

export type ZipEntry = {
  name: string
  /** 0 = stored，8 = deflate-raw；其余（bzip2 / lzma / aes）不支持 */
  method: number
  dataOffset: number
  compressedSize: number
  uncompressedSize: number
}

export type ZipArchive = {
  entries: ZipEntry[]
  byName: Map<string, ZipEntry>
}

export type ZipReadFailure = { ok: false; detail: string }
export type ZipReadSuccess = { ok: true; zip: ZipArchive }

const nameOf = (bytes: Uint8Array, start: number, length: number): string =>
  new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, start + length))

/** 从文件末尾往前找中央目录结束记录（EOCD）：ZIP 允许末尾有最长 65535 字节的注释 */
const findEndOfCentral = (bytes: Uint8Array, view: DataView): number | undefined => {
  const lowest = Math.max(0, bytes.length - (22 + 0xffff))
  for (let i = bytes.length - 22; i >= lowest; i -= 1) {
    if (view.getUint32(i, true) === END_OF_CENTRAL_SIGNATURE) {
      return i
    }
  }
  return undefined
}

/**
 * 读中央目录（正路）。
 * 读不出来一律返回 `{ ok: false, detail }`，由调用方归成「没抽到」，**不抛栈**：
 * 假 zip、截断 zip、缺 EOCD 的 zip 都必须走到「明确告诉用户抽不出文本」那条路上。
 */
export const readZip = (bytes: Uint8Array): ZipReadSuccess | ZipReadFailure => {
  if (bytes.length < 22) {
    return { ok: false, detail: 'too-small' }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = findEndOfCentral(bytes, view)
  if (end === undefined) {
    return { ok: false, detail: 'no-central-directory' }
  }
  let count = view.getUint16(end + 10, true)
  let centralOffset = view.getUint32(end + 16, true)
  // ZIP64：真正的目录信息在前面的 ZIP64 EOCD 里（大文件 / 多条目），这里补齐
  if ((count === 0xffff || centralOffset === ZIP64_SENTINEL_32) && end >= 20) {
    if (view.getUint32(end - 20, true) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
      const zip64Offset = Number(view.getBigUint64(end - 12, true))
      if (
        zip64Offset + 56 <= bytes.length &&
        view.getUint32(zip64Offset, true) === ZIP64_EOCD_SIGNATURE
      ) {
        count = Number(view.getBigUint64(zip64Offset + 10, true))
        centralOffset = Number(view.getBigUint64(zip64Offset + 48, true))
      }
    }
  }
  const entries: ZipEntry[] = []
  const byName = new Map<string, ZipEntry>()
  let cursor = centralOffset
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CENTRAL_FILE_SIGNATURE) {
      // 中央目录里出现不认识的记录：已经读到的条目仍然可用，剩下的放弃
      break
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = nameOf(bytes, cursor + 46, nameLength)
    cursor += 46 + nameLength + extraLength + commentLength
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localOffset === ZIP64_SENTINEL_32
    ) {
      // 条目级 ZIP64 扩展字段不在支持范围内（正常 Office 文件不会走到这里）
      continue
    }
    // 数据起点在**本地文件头**后面：本地头的名字长度与中央目录可能不同（实测见过带 Unix 扩展的包），必须回读
    if (
      localOffset + 30 > bytes.length ||
      view.getUint32(localOffset, true) !== LOCAL_FILE_SIGNATURE
    ) {
      continue
    }
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    if (dataOffset + compressedSize > bytes.length) {
      continue
    }
    // 目录条目（以 / 结尾）与分片加密（bit 6 / AES）不进表
    if (name.endsWith('/') || (flags & 0x40) !== 0 || method === 99) {
      continue
    }
    const entry: ZipEntry = { name, method, dataOffset, compressedSize, uncompressedSize }
    entries.push(entry)
    // 同名条目：ZIP 允许重复，取第一个（Office 不会重名）
    if (!byName.has(name)) {
      byName.set(name, entry)
    }
  }
  if (entries.length === 0) {
    return { ok: false, detail: count === 0 ? 'empty-archive' : 'no-usable-entry' }
  }
  return { ok: true, zip: { entries, byName } }
}

/** 把 Uint8Array 切成一个自有 ArrayBuffer，喂给 Blob（类型与内存都干净） */
const ownBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

const streamDecompress = async (bytes: Uint8Array, format: string): Promise<Uint8Array> => {
  // 只借这一个浏览器原生能力：DecompressionStream（Chromium / WebView / Node 18+ 都有）
  const factory = (globalThis as Record<string, unknown>).DecompressionStream as
    | (new (format: string) => unknown)
    | undefined
  if (!factory) {
    throw new Error('DecompressionStream 不可用（该环境无法解 deflate 压缩的文档）')
  }
  const source = new Blob([ownBuffer(bytes)]).stream()
  const transform = new factory(format) as unknown as CompressionStream
  const buffer = await new Response(source.pipeThrough(transform)).arrayBuffer()
  return new Uint8Array(buffer)
}

/** 默认解压器：deflate-raw（ZIP method 8） */
export const defaultInflateRaw = (bytes: Uint8Array): Promise<Uint8Array> =>
  streamDecompress(bytes, 'deflate-raw')

/**
 * PDF 的 FlateDecode 与 ZIP 不是一回事：PDF 规范里是 **zlib 包装的 deflate（RFC1950）**，
 * 头两字节是 CMF/FLG（多数导出器写 78 9C / 78 01），尾部还有 adler32 校验。
 * 用 deflate-raw 去解它会直接抛错 —— 这就是「PDF 一律判没抽到」的一个真实原因。
 */
export const defaultInflateZlib = (bytes: Uint8Array): Promise<Uint8Array> =>
  streamDecompress(bytes, 'deflate')

/** method 0 直接切片，method 8 走 deflate-raw；其余方法判为不支持 */
export const readEntryBytes = async (
  bytes: Uint8Array,
  entry: ZipEntry,
  inflateRaw: (bytes: Uint8Array) => Promise<Uint8Array>
): Promise<Uint8Array> => {
  const raw = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
  if (entry.method === 0) {
    return raw
  }
  if (entry.method === 8) {
    return await inflateRaw(raw)
  }
  throw new Error(`不支持的 ZIP 压缩方法 ${entry.method}（${entry.name}）`)
}

/** 按名字取一个条目的文本内容；不存在返回 undefined，解压失败抛出由调用方收敛 */
export const readEntryText = async (
  bytes: Uint8Array,
  zip: ZipArchive,
  name: string,
  inflateRaw: (bytes: Uint8Array) => Promise<Uint8Array>
): Promise<string | undefined> => {
  const entry = zip.byName.get(name)
  if (!entry) {
    return undefined
  }
  const content = await readEntryBytes(bytes, entry, inflateRaw)
  return new TextDecoder('utf-8', { fatal: false }).decode(content)
}

/** 列出前缀匹配的名字（如 ppt/slides/slide1.xml）；调用方自己排序 */
export const listEntries = (zip: ZipArchive, prefix: string, suffix = '.xml'): string[] =>
  zip.entries.filter((entry) => entry.name.startsWith(prefix) && entry.name.endsWith(suffix)).map((entry) => entry.name)
