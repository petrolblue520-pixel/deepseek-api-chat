import { detectKind } from './kinds.js'
import { failText, type ExtractDeps, type ExtractKind, type ExtractOutcome } from './types.js'
import { extractDocx } from './docx.js'
import { extractPptx } from './pptx.js'
import { extractXlsx } from './xlsx.js'
import { extractPdf } from './pdfText.js'
import { extractPlainText, looksLikeText } from './plainText.js'

/**
 * 文档抽取的唯一入口：**用户上传附件时自动调用**（用户不需要点任何东西），
 * 抽出的正文之后作为**普通文本内容**交给当前选中的服务商（学校也能答 → 零官方调用、零费用）。
 *
 * 这里只返回结果，不做任何「抽不到就偷偷交给官方」的事 —— 那是 services/chat/documentPolicy.ts 的判定，
 * 而且只有用户显式打开「让 DeepSeek 官方代读文档」才允许花钱（用户口径见项目状态存档 §28 第 2 条、§30 同一套哲学）。
 *
 * 各格式走到哪一步：
 * - docx / pptx / xlsx：**能抽**（自己解 ZIP + 自己扫 XML，标题、列表、表格逐行、多页都保留）；
 * - 纯文本 / 代码 / Markdown / CSV：**能抽**（UTF-8 / UTF-16 / GB18030 / Big5 自动挑）；
 * - PDF：**尽力而为**（FlateDecode 解流 + Tj / TJ 文本算子 + ToUnicode 映射；
 *   解不出可靠文字（扫描件、无 ToUnicode 的子集字体）就判「没抽到」，绝不把乱码当正文）；
 * - .doc / .xls / .ppt：**明确不支持**（OLE 二进制格式，不硬解，给清楚的说明）；
 * - 图片不参与文档抽取（走 §30 的图片策略）；压缩包 / 电子书等其它格式不抽。
 */

/**
 * 抽取调用计数：每次真正进入抽取（未命中缓存）加一。
 * 存在的意义是**可证明**：断言与真浏览器 E2E 都靠它钉住「同一个附件不会抽第二次」
 * （发送、重新生成、追问都只读缓存），不靠读日志猜。
 */
let extractCalls = 0

export const extractCallCount = (): number => extractCalls

/** 只给测试与 E2E 复位用（生产路径永不调用） */
export const resetExtractCallCount = (): void => {
  extractCalls = 0
}

export type ExtractInput = {
  name: string
  mimeType?: string
  bytes: Uint8Array
  /** 已知是图片（图片不参与文档抽取） */
  isImage?: boolean
}

const handlerFor = (kind: ExtractKind) => {
  if (kind === 'docx') {
    return extractDocx
  }
  if (kind === 'pptx') {
    return extractPptx
  }
  if (kind === 'xlsx') {
    return extractXlsx
  }
  if (kind === 'pdf') {
    return extractPdf
  }
  return extractPlainText
}

/**
 * 把附件字节抽成文本。**不抛异常**：任何意外都收敛成 read-failed，
 * 由上层给可操作说明（附件链路里抛栈会让整批附件消失，那是最糟的失败方式）。
 */
export const extractText = async (
  input: ExtractInput,
  deps: ExtractDeps = {}
): Promise<ExtractOutcome> => {
  extractCalls += 1
  const kind = detectKind({ name: input.name, mimeType: input.mimeType, isImage: input.isImage })
  if (kind === 'image') {
    return failText('image', 'unsupported-format', 'image-not-document')
  }
  if (kind === 'legacy-office') {
    // 老格式：不硬解。.doc/.xls/.ppt 需要 OLE 复合文档解析器，浏览器里没有
    return failText(kind, 'legacy-office')
  }
  if (input.bytes.length === 0) {
    return failText(kind, 'empty', 'zero-bytes')
  }
  if (kind === 'other') {
    // 后缀与 MIME 都不认识：像文本就当文本读（后缀白名单里有几百种代码后缀，逐个列举不如看内容）
    if (looksLikeText(input.bytes)) {
      return extractPlainText(input.bytes)
    }
    return failText(kind, 'unsupported-format')
  }
  try {
    return await handlerFor(kind)(input.bytes, deps)
  } catch (error) {
    return failText(kind, 'read-failed', error instanceof Error ? error.message : String(error))
  }
}

/** 抽出来的文本能不能用（空串与纯空白都算「没抽到」） */
export const isUsableText = (
  outcome: ExtractOutcome | undefined
): outcome is ExtractOutcome & { ok: true } =>
  outcome?.ok === true && outcome.text.trim().length > 0
