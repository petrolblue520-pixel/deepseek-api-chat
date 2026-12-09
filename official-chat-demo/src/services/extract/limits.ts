/**
 * 抽取文本进上下文前的长度闸门：**必须显式截断，不许静默丢内容**。
 *
 * 为什么是这两个数（写死在注释里，别凭感觉改）：
 * 1. `providers.ts` 里记着一条实测事实：官方 anthropic 路由单轮输入实测上限 **32768 tokens**，
    超出直接被服务端拒（「max 32768 tokens」）。中文约 1 字 ≈ 1 token，英文约 4 字符 ≈ 1 token，
    所以一份文档给到 12000 字（≈ 1.2 万 token）已经占掉上限的三分之一多，再大就挤掉会话历史和用户追问；
 * 2. §25 刚把消息列表做成「只渲染末尾一屏」，为的是主线程不再 O(整条会话)；
    一轮里塞几份整本书会把窗口化的收益吃回去（请求体和历史消息都要带着它跑）；
 * 3. 一轮里可能同时挂 5 份文档，所以除单份上限外还要一条**整轮合计**上限：20000 字（≈ 2 万 token），
    剩下的预算留给历史、系统提示与输出。
 *
 * 截断策略：**头 + 尾保留、中段注明截断**，并在界面上告诉用户「已截断」。
 */

/** 单份文档进上下文的最大字符数 */
export const DOC_CHAR_LIMIT = 12000

/** 一轮请求里所有文档正文合计的最大字符数 */
export const DOC_ROUND_CHAR_LIMIT = 20000

/**
 * 落盘（IndexedDB 抽取缓存）上限：比进上下文的上限大 16 倍。
 * 抽出来的原文留着是为了「重生成 / 追问复用、零重复抽取」，不是为了让整本书进上下文；
 * 没有这道闸，一份 400 页的书会把 IndexedDB 塞满，还会让每次读取缓存变成大对象拷贝。
 */
export const DOC_STORE_CHAR_LIMIT = 200000

/**
 * 发送前最多等本机抽取等多久（毫秒）。**为什么是 8000**：
 * 1. 真机实测（2026-11-29，Edge + file:// + blob worker）一份 516,977 字的 docx 抽完是「秒」级，
 *    常见几十页的文档在一秒内；8 秒已经盖住最慢的常见文档与低端手机；
 * 2. 再往上就是拿用户的发送按钮去替一个可能已经卡死的解析器按着不放（浏览器标签页会显得「死了」）；
 * 3. **超上限绝不改道去花官方的钱**：仍 pending 就与「本机读不出」同一处理 —— 走原来的闸拦住，
 *    要不要交给官方代读，只有用户自己打开那个开关才算数（§28 / §30 口径）。
 */
export const EXTRACT_WAIT_LIMIT_MS = 8000

/** 中段截断时保留头部的比例（头部通常有标题、摘要、目录，尾部常有结论） */
const HEAD_RATIO = 0.7

/** 中段截断标记：单独成行，用户与模型都看得出来这里被剪过 */
export const TRUNCATION_MARK = '【……此处内容过长，中间部分已省略……】'

export type Truncation = {
  text: string
  /** 原始长度 */
  from: number
  /** 截断后长度 */
  to: number
  truncated: boolean
}

/** 头 + 尾保留、中段换成一行标记 */
export const truncateMiddle = (text: string, limit: number): Truncation => {
  const normalized = text.trim()
  if (normalized.length <= limit) {
    return { text: normalized, from: normalized.length, to: normalized.length, truncated: false }
  }
  // 标记本身占长度：先扣掉，保证结果长度真的不超过 limit
  const keep = Math.max(0, limit - TRUNCATION_MARK.length - 2)
  const head = Math.floor(keep * HEAD_RATIO)
  const tail = keep - head
  const cutHead = normalized.slice(0, head)
  const cutTail = tail > 0 ? normalized.slice(normalized.length - tail) : ''
  const joined = [cutHead, cutTail].filter(Boolean).join(`\n${TRUNCATION_MARK}\n`)
  return {
    text: joined,
    from: normalized.length,
    to: joined.length,
    truncated: true,
  }
}

/** 进上下文用的正文：单份文档的截断（界面展示的「已截断」也以这条为准） */
export const limitDocumentText = (text: string): Truncation =>
  truncateMiddle(text, DOC_CHAR_LIMIT)

/** 落盘用的正文：只做体积保护，不做「只给模型看的那一刀」 */
export const limitStoredText = (text: string): Truncation =>
  truncateMiddle(text, DOC_STORE_CHAR_LIMIT)

export type DocumentTextPart = {
  name: string
  /** 已经过 `limitDocumentText` 的正文 */
  text: string
  truncated: boolean
  /** 原始字数（用于「已截断：原文 3.4 万字」这类提示） */
  chars: number
}

/**
 * 把本轮多份文档的正文拼成一段普通文本（这就是「把分析好的内容给到模型」的落点）。
 * 每份都带文件名与「是否节选」的标注，模型才知道自己在读什么；整轮合计超预算的文档
 * 只留文件名 + 一句「因长度限制未附上正文」，不静默丢掉整个附件。
 */
export const composeDocumentText = (parts: DocumentTextPart[]): string => {
  let budget = DOC_ROUND_CHAR_LIMIT
  const blocks: string[] = []
  for (const part of parts) {
    const header = `【文档《${part.name}》${part.truncated ? ' · 已节选' : ''}】`
    if (budget <= 0) {
      blocks.push(`${header}\n（本轮文档正文合计已达长度上限，这份的正文未附上，只保留文件名。）`)
      continue
    }
    const body = part.text.length > budget ? truncateMiddle(part.text, budget).text : part.text
    budget -= body.length
    blocks.push(`${header}\n${body}`)
  }
  return blocks.join('\n\n')
}

/**
 * ---------- PDF 整页转成图片（2026-11-29 用户拍板的「切割」路） ----------
 *
 * 用户口径（原话）：
 * > 你不去抽 PDF 的字，也不去抠 PDF 的图片，而是按 PDF 一面有多大就把它裁成一面的图片，然后上传出去。
 *
 * 所以这一路的产物是**整页位图**，交给会看图的多模态模型自己读（模型自己会 OCR，我们不掺一手）。
 * 下面的数都是**实测之后**定的，改之前先看注释里的依据：
 *
 * 1. **最长边 1200**：真样本（5 页 A4 物理卷，内嵌公式图）实测 ——
 *    1200/q80 平均 82 KB/页、最大 94 KB；1600/q80 平均 126 KB、最大 143 KB；2000/q80 最大已经到 203 KB。
 *    1200 是「公式下标与中文小字仍读得清」与「请求体别撞反代缺省」之间实测出来的折中。
 * 2. **q80**：q70 只比 q80 小 15%，但公式笔画明显发糊；q88 起体积涨 30% 以上，不值。
 * 3. **单轮总字节 2 MB（原始，不含 base64）**：base64 会让请求体再涨三分之一（2 MB → 2.7 MB）。
 *    学校网关能吃多大请求体**我们至今没实测**（很多反代 `client_max_body_size` 缺省 1 MB），
 *    所以这条上限配合探针里的「实际请求体字节数」读数一起看，撞 413/400 就把它调小。
 * 4. **页数上限 12**：12 页 × 1200/q80 ≈ 1 MB 原始、1.4 MB base64，落在 3 里留了一半余量。
 * 5. **单份渲染总耗时 20 秒**：桌面实测 85–312 ms/页，手机按 3–8 倍算 12 页约 3–30 秒；
 *    到点就按页序截断（与 4 同一套「明确告诉用户少了哪几页」），**不许把页面钉死**。
 */

/** 单份 PDF 最多切几页（超了按页序截断） */
export const PDF_PAGE_LIMIT = 12

/** 单页最长边像素：超过就等比缩小（A4 竖版 1200 时约 848×1200） */
export const PDF_PAGE_MAX_EDGE = 1200

/** JPEG 质量（0–100，传给 canvas.toBlob 时换算成 0–1） */
export const PDF_PAGE_JPEG_QUALITY = 80

/** 一轮请求里所有 PDF 页图的原始字节合计上限（不含 base64 的三分之一膨胀） */
export const PDF_PAGE_ROUND_BYTES_LIMIT = 2 * 1024 * 1024

/** 单份 PDF 的渲染总耗时上限（毫秒），到点按页序截断 */
export const PDF_RENDER_TIME_LIMIT_MS = 20000

/** 按页序截断的原因：界面要说清是哪一刀切下去的 */
export type PdfPagesCut = 'pages' | 'bytes' | 'time'

/**
 * 渲染途中「这一刀该不该落下」的纯判定（pdfPages.ts 每页开始前调一次，离线断言直接打它）。
 * 顺序就是优先级：**耗时上限优先于字节上限** —— 卡住用户比多发一页严重得多。
 * 返回 null = 继续渲下一页。
 */
export const pdfPagesCutNow = (bytesSoFar: number, elapsedMs: number): PdfPagesCut | null => {
  if (elapsedMs > PDF_RENDER_TIME_LIMIT_MS) {
    return 'time'
  }
  if (bytesSoFar >= PDF_PAGE_ROUND_BYTES_LIMIT) {
    return 'bytes'
  }
  return null
}

/** 被截断时没发出去的页码（1 起，闭区间） */
export const pdfPagesSkipped = (sent: number, total: number): number[] => {
  const pages: number[] = []
  for (let page = sent + 1; page <= total; page += 1) {
    pages.push(page)
  }
  return pages
}

