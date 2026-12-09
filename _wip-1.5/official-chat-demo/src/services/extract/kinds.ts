import type { ExtractKind } from './types.js'

/**
 * 「这份附件能不能本地抽出文本」的类别判定。
 *
 * 只看文件名后缀 + MIME，**不读内容**：读内容的嗅探在 attachments.ts 的补名环节已经做过，
 * 这里要保持纯函数、可在 Node 里直接断言。
 */

/** Office 新格式：ZIP + XML，我们自己解 */
const OFFICE_NEW: Record<string, ExtractKind> = {
  docx: 'docx',
  dotx: 'docx',
  docm: 'docx',
  pptx: 'pptx',
  ppsx: 'pptx',
  potx: 'pptx',
  xlsx: 'xlsx',
  xlsm: 'xlsx',
  xlsb: 'xlsx',
}

/** Office 老二进制格式（OLE 复合文档）：明确不支持 */
export const LEGACY_OFFICE_EXTS = ['doc', 'dot', 'xls', 'xlt', 'ppt', 'pps', 'pot'] as const

/** 明确按纯文本处理的常见后缀（其余未知后缀走内容嗅探，见 extractText.ts） */
export const TEXT_EXTS = [
  'txt',
  'md',
  'markdown',
  'mdk',
  'csv',
  'tsv',
  'json',
  'json5',
  'jsonl',
  'ndjson',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'log',
  'xml',
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'java',
  'c',
  'h',
  'cpp',
  'go',
  'rs',
  'rb',
  'php',
  'sh',
  'sql',
  'r',
  'kt',
  'swift',
  'vue',
  'properties',
  'srt',
  'vtt',
  'bib',
  'tex',
  'rst',
  'org',
] as const

const TEXT_MIME_PREFIXES = ['text/']
const TEXT_MIMES = new Set([
  'application/json',
  'application/json5',
  'application/xml',
  'application/x-yaml',
  'application/javascript',
  'application/typescript',
  'application/sql',
  'application/csv',
])

/** 文件后缀（小写、不含点） */
export const extOf = (name: string): string => {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  const bare = slash >= 0 ? name.slice(slash + 1) : name
  const dot = bare.lastIndexOf('.')
  return dot > 0 ? bare.slice(dot + 1).toLowerCase() : ''
}

/** 后缀 → 明确认识的类别；认不出返回 null（交给 MIME 或内容嗅探） */
const kindByExt = (ext: string): ExtractKind | null => {
  if (ext === 'pdf') {
    return 'pdf'
  }
  const office = OFFICE_NEW[ext]
  if (office) {
    return office
  }
  if ((LEGACY_OFFICE_EXTS as readonly string[]).includes(ext)) {
    return 'legacy-office'
  }
  if ((TEXT_EXTS as readonly string[]).includes(ext)) {
    return 'text'
  }
  return null
}

const kindByMime = (mime: string): ExtractKind | null => {
  const value = mime.toLowerCase().split(';')[0].trim()
  if (!value) {
    return null
  }
  if (value === 'application/pdf') {
    return 'pdf'
  }
  if (value.includes('wordprocessingml') || value === 'application/msword') {
    return value.includes('wordprocessingml') ? 'docx' : 'legacy-office'
  }
  if (value.includes('presentationml')) {
    return 'pptx'
  }
  if (value.includes('spreadsheetml')) {
    return 'xlsx'
  }
  if (value === 'application/vnd.ms-excel' || value === 'application/vnd.ms-powerpoint') {
    return 'legacy-office'
  }
  if (value.startsWith('image/')) {
    return 'image'
  }
  if (TEXT_MIME_PREFIXES.some((prefix) => value.startsWith(prefix))) {
    return 'text'
  }
  return TEXT_MIMES.has(value) ? 'text' : null
}

/**
 * 判定附件属于哪一类。
 * 图片优先（图片走 §30 那条图片策略，不参与文档抽取）；其次后缀，其次 MIME；
 * 都不认识返回 'other'（extractText.ts 会再试一次「像不像文本」的嗅探）。
 */
export const detectKind = (input: { name?: string; mimeType?: string; isImage?: boolean }): ExtractKind => {
  if (input.isImage === true) {
    return 'image'
  }
  const byMime = kindByMime(input.mimeType ?? '')
  if (byMime === 'image') {
    return 'image'
  }
  const byExt = kindByExt(extOf(input.name ?? ''))
  // 后缀比 MIME 可靠：Windows 常给不出 type，而 Android 文档 provider 给的 type 可能与名字不一致
  return byExt ?? byMime ?? 'other'
}

/** 这一类能不能本地抽出文本（'other' 走内容嗅探，所以不在此列） */
export const isExtractableKind = (kind: ExtractKind): boolean =>
  kind === 'docx' || kind === 'pptx' || kind === 'xlsx' || kind === 'pdf' || kind === 'text'

/** 界面上「这份文档我们读得了吗」的一句话依据 */
export const isLegacyOfficeKind = (kind: ExtractKind): boolean => kind === 'legacy-office'
