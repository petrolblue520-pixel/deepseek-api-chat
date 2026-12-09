/**
 * 文档本地抽取的共享类型（纯类型 + 常量，无浏览器依赖）。
 *
 * 设计口径（用户原话见项目状态存档 §28 第 2 条）：
 * > 这个 api 是用于 agent 的，似乎不支持读取复杂文件格式……所以我们自己写一个提取信息的工具，
 * > 在用户上传时自动调用，将分析好的内容给到模型。
 *
 * 所以「抽得出文本」与「抽不出文本」是两种**明确**的结果，绝不静默：
 * 抽得出 → 当普通文本交给当前选中的服务商（学校也能答，零官方调用）；
 * 抽不出 → 报原因 + 发送前拦住，只有用户显式打开「让 DeepSeek 官方代读文档」才走官方 Files 老路（要计费）。
 */

/** 附件的本地抽取类别 */
export type ExtractKind =
  /** Office 新格式（ZIP + XML）：自己解 ZIP、自己读 XML，能稳定抽到文本 */
  | 'docx'
  | 'pptx'
  | 'xlsx'
  /** PDF：没有 pdf.js，只做「尽力而为」的一档；不可靠时判为没抽到 */
  | 'pdf'
  /** 纯文本 / 代码 / Markdown / CSV：直接解码 */
  | 'text'
  /** Office 老二进制格式（OLE 复合文档）：明确不支持，不硬解 */
  | 'legacy-office'
  | 'image'
  /** 其余（压缩包、电子书、未知二进制）：不抽 */
  | 'other'

/** 抽不出文本的原因；界面文案与路由判定都按它分派 */
export type ExtractFailure =
  /** 老格式 .doc/.xls/.ppt：需要 Office 那种二进制解析，明确不硬解 */
  | 'legacy-office'
  /** 根本不是我们认识的文档格式（压缩包 / 电子书 / 未知二进制） */
  | 'unsupported-format'
  /** ZIP 魔数不对、中央目录读不出、条目损坏 */
  | 'broken-archive'
  /** 是真 zip 但缺少该格式必需的部件（如 docx 里没有 word/document.xml） */
  | 'missing-part'
  /** 抽到的文本不可信（PDF 子集字体没有 ToUnicode、CJK 多字节编码解不出）：宁可说「没抽到」也不交乱码 */
  | 'unreliable-text'
  /** 结构正常但确实没有文字（扫描件 = 零文本层；空文档；只有一个空段落） */
  | 'empty'
  /** 原件字节读不出来（IndexedDB 里没有、worker 里解码异常） */
  | 'read-failed'

/** 抽到了文本 */
export type ExtractSuccess = {
  ok: true
  kind: ExtractKind
  /** 抽取后的正文（未做长度截断，截断由 limits.ts 在进上下文前统一处理） */
  text: string
  /** 正文字符数（与 text.length 一致，存一份省得各处再算） */
  chars: number
  /** 一句话补充（如 PDF「尽力抽取：只认到的字体已解码，可能有少量丢字」），界面可展示 */
  note?: string
}

/** 没抽到文本 */
export type ExtractError = {
  ok: false
  kind: ExtractKind
  reason: ExtractFailure
  /** 调试用的一行细节（进控制台，不进模型上下文） */
  detail?: string
}

export type ExtractOutcome = ExtractSuccess | ExtractError

/** 抽取时注入的能力：Node 断言与浏览器共用同一条代码路径，避免「断言里是桩、线上是另一套」的假绿 */
export type ExtractDeps = {
  /** 解 deflate-raw；默认用浏览器 / Node 都有的 DecompressionStream */
  inflateRaw?: (bytes: Uint8Array) => Promise<Uint8Array>
  /** 让出主线程：分片抽取时用（worker 里可以不传） */
  yield?: () => Promise<void>
}

/** 成功 / 失败的低噪声构造器，保证各格式返回形态一致 */
export const okText = (
  kind: ExtractKind,
  text: string,
  note?: string
): ExtractSuccess => ({
  ok: true,
  kind,
  text,
  chars: text.length,
  ...(note === undefined ? {} : { note }),
})

export const failText = (
  kind: ExtractKind,
  reason: ExtractFailure,
  detail?: string
): ExtractError => ({
  ok: false,
  kind,
  reason,
  ...(detail === undefined ? {} : { detail }),
})
