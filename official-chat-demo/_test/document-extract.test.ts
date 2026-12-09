/**
 * 本机文档抽取（src/services/extract）+ 文档路由判定 + 配置结构第六版的离线断言。
 *
 * 口径（项目状态存档 §28 第 2 条）：
 * > 文档解析…我们似乎也需要写一个自己提取信息的工具，在用户上传时自动调用，将分析好的内容给到模型。
 *
 * 这里断言四件事：
 * 1. **真文件抽得出来**：python-docx / python-pptx / openpyxl 生成的 OOXML、按 PDF 规范写的四种 PDF、
 *    两种 ZIP 存储方式（deflate 与 stored）、GBK / UTF-16 纯文本；边界（空文档、缺部件、假 zip、
 *    扫描件、CID 乱码）必须给出**干净的「没抽到」**，不抛栈、不返回乱码正文；
 * 2. **判定表**：本机抽到正文 → 当前服务商自己答（零官方调用、零费用）；抽不到 + 没开代读 → 发送前拦住；
 *    只有显式打开「让 DeepSeek 官方代读文档」才走官方 Files；**联网搜索那条路的行为一字不变**；
 * 3. **长度闸门是显式的**：头 + 尾保留、中段标记；整轮超预算的文档只留文件名，不静默丢附件；
 * 4. **配置结构 5 → 6**：新增 documentDelegate 显式 false，不覆盖用户值、幂等、只落盘一次、2→3→4→5→6 链路不断。
 *
 * 样例缺失 = 直接失败（「样例不在就跳过」会把断言变成假绿）。
 */
import { existsSync, readFileSync } from 'node:fs'
import {
  DOC_CHAR_LIMIT,
  DOC_ROUND_CHAR_LIMIT,
  DOC_STORE_CHAR_LIMIT,
  EXTRACT_WAIT_LIMIT_MS,
  TRUNCATION_MARK,
  composeDocumentText,
  limitDocumentText,
  limitStoredText,
  truncateMiddle,
} from '../src/services/extract/limits.js'
import {
  LEGACY_OFFICE_EXTS,
  TEXT_EXTS,
  detectKind,
  extOf,
  isExtractableKind,
  isLegacyOfficeKind,
} from '../src/services/extract/kinds.js'
import {
  extractCallCount,
  extractText,
  isUsableText,
  resetExtractCallCount,
} from '../src/services/extract/extractText.js'
import { extractMode, runExtract } from '../src/services/extract/extractRunner.js'
import {
  awaitExtracts,
  composeTextForAttachments,
  documentStateOf,
  documentTextOf,
  extractAttemptCount,
  extractRecordOf,
  queueExtract,
  resetExtractCacheForTests,
} from '../src/services/extract/attachmentExtract.js'
import { decodeTextBytes, looksLikeText } from '../src/services/extract/plainText.js'
import { readZip } from '../src/services/extract/zipReader.js'
import {
  canEnableDocumentDelegate,
  documentBlockMessage,
  documentDelegateProvider,
  documentsNeedOfficialFiles,
  isDocumentDelegateOn,
  planDocument,
  planDocuments,
} from '../src/services/chat/documentPolicy.js'
import { planReplyRoute } from '../src/services/chat/routing.js'
import {
  LONG_CONTEXT_PROVIDER_ID,
  OFFICIAL_PROVIDER_ID,
  PROVIDERS_SCHEMA_VERSION,
  createCustomProvider,
  createOfficialProvider,
  createSchoolProvider,
  migrateProviders,
  readProvidersSchemaVersion,
  upgradeDocumentDelegate,
  upgradeProviderConfigs,
  type Provider,
} from '../src/services/providers.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '）')
const has = (text: string, needle: string, message: string) =>
  assert(text.includes(needle), message + '（找不到 ' + JSON.stringify(needle) + '）')
const hasNot = (text: string, needle: string, message: string) =>
  assert(!text.includes(needle), message + '（不该出现 ' + JSON.stringify(needle) + '）')

/** 真实样例（由 _test/fixtures/make-fixtures.py 用 python-docx / pptx / openpyxl 生成，签进仓库） */
const pick = (relative: string): string => {
  const found = [relative, '../official-chat-demo/' + relative].find((candidate) => existsSync(candidate))
  if (!found) {
    throw new Error('FAIL: 找不到 ' + relative + '（样例请先跑 python _test/fixtures/make-fixtures.py）')
  }
  return found
}
const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(pick('_test/fixtures/' + name)))
const sourceFile = (relative: string): string => readFileSync(pick(relative), 'utf8')

/** 断言全部跑完的 Promise；入口 await 之后再打印「全部通过」 */
export const documentExtractChecks = (async () => {
  // ---------- 1. 类型判定 ----------
  console.log('\n[document-extract 1] 类型判定：图片优先、后缀优先于 MIME、老格式单独一档')
  {
    eq(detectKind({ name: 'a.png', isImage: true }), 'image', '选中时被认成图片的文件先按图片处理')
    eq(detectKind({ name: 'a.docx' }), 'docx', 'docx 后缀认得')
    eq(detectKind({ name: 'a.DOCX' }), 'docx', '大小写不影响后缀判定')
    eq(
      detectKind({
        name: 'document',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'docx',
      '没后缀时按 MIME 认得出 docx'
    )
    eq(detectKind({ name: 'document', mimeType: 'application/pdf' }), 'pdf', '没后缀时按 MIME 认得出 pdf')
    eq(detectKind({ name: 'a.doc' }), 'legacy-office', '.doc 认成老格式（本机不硬啃）')
    eq(LEGACY_OFFICE_EXTS.length, 7, '老格式后缀共 7 个（doc/dot/xls/xlt/ppt/pps/pot）')
    eq(isLegacyOfficeKind('legacy-office'), true, 'isLegacyOfficeKind 认得老格式')
    eq(detectKind({ name: 'a.md' }), 'text', 'md 走纯文本')
    eq(detectKind({ name: 'notes.csv' }), 'text', 'csv 走纯文本')
    eq(detectKind({ name: 'a.mp4' }), 'other', '视频不在抽取范围内')
    eq(detectKind({ name: '' }), 'other', '什么信息都没有 → other')
    eq(extOf('archive.tar.gz'), 'gz', 'extOf 取最后一段后缀')
    eq(isExtractableKind('docx'), true, 'docx 属于「本机抽得出」的一类')
    eq(isExtractableKind('image'), false, '图片不进文档抽取，那是 §30 那套管')
    eq(TEXT_EXTS.length > 40, true, '纯文本后缀表覆盖 40 种以上，实测 ' + TEXT_EXTS.length)
  }

  // ---------- 2. 真 docx / pptx / xlsx ----------
  console.log('\n[document-extract 2] 真 OOXML：python-docx / python-pptx / openpyxl 生成的文件')
  {
    const outcome = await extractText({ name: 'report.docx', bytes: fixture('report.docx') })
    eq(outcome.ok, true, '真 docx 抽取成功，kind=' + outcome.kind)
    if (outcome.ok) {
      eq(outcome.chars >= 200, true, '字数统计合理，实测 ' + outcome.chars)
      eq(outcome.chars, outcome.text.length, 'chars 就是正文字数（界面上「已读取 N 字」用它）')
      has(outcome.text, '图书借阅规则第七款-7QX4', '正文里的哨兵句原样抽出')
      hasNot(outcome.text, 'Content_Types', '没有把 zip 条目名漏进正文')
      hasNot(outcome.text, 'PNG', '插图不进正文，只留文字')
      has(outcome.text, '# 校园图书馆开放时间表', '一级标题变成 Markdown 井号')
      has(outcome.text, '## 流通服务', '二级标题两个井号')
      has(outcome.text, ' | ', '表格按竖线拼成一行')
      has(outcome.text, '自助借还', '表格单元格内容抽到')
      has(outcome.text, '馆内自助机', '项目符号列表的内容抽到了')
      has(outcome.text, 'a < b 且 c > d', 'XML 实体还原：尖括号原样回到正文')
      has(outcome.text, '(a & b)', 'XML 实体还原：& 原样回到正文')
      hasNot(outcome.text, '&lt;', 'XML 实体没有以转义形态漏进正文')
      hasNot(outcome.text, '<w:', '不泄漏 WordprocessingML 标签名')
    }
  }
  {
    const stored = await extractText({ name: 'grades-stored.xlsx', bytes: fixture('grades-stored.xlsx') })
    eq(stored.ok, true, 'ZIP_STORED（不压缩）的 xlsx 也读得出')
    if (stored.ok) {
      has(stored.text, '实验成绩登记表-XL5', 'stored 条目的共享字符串解出来了')
      has(stored.text, '成绩', '工作表名做小标题')
      has(stored.text, '张三', '中文共享字符串还原')
    }
    const deflate = await extractText({ name: 'grades.xlsx', bytes: fixture('grades.xlsx') })
    eq(deflate.ok, true, '同一份内容的 deflate 版本也读得出')
    if (deflate.ok && stored.ok) {
      eq(deflate.text, stored.text, '两种压缩方式抽出完全相同的正文，zip 读法与压缩方式解耦')
    }
    if (deflate.ok) {
      has(deflate.text, '92', '数值单元格按原值抽出')
    }
  }
  {
    const pptx = await extractText({ name: 'slides.pptx', bytes: fixture('slides.pptx') })
    eq(pptx.ok, true, '真 pptx 抽取成功')
    if (pptx.ok) {
      has(pptx.text, '社团纳新宣讲要点-PPT9', '文本框里的哨兵抽到了')
      has(pptx.text, '第 1 页', '按页给小标题')
      has(pptx.text, '第三页：名额表', '第三页标题抽到')
      has(pptx.text, '辩论队', 'pptx 表格里的文字抽到')
      assert(
        pptx.text.indexOf('社团纳新宣讲要点-PPT9') < pptx.text.indexOf('第三页：名额表'),
        '页顺序按 slideN.xml 的数字排，不是文件名字典序'
      )
    }
  }

  // ---------- 3. PDF ----------
  console.log('\n[document-extract 3] PDF：文字层 / GBK CMap / ToUnicode / CID 乱码 / 扫描件')
  {
    const latin = await extractText({ name: 'latin.pdf', bytes: fixture('latin.pdf') })
    eq(latin.ok, true, 'WinAnsi 英文 PDF 抽得出，detail=' + String(latin.detail))
    if (latin.ok) {
      has(latin.text, 'Campus Library Opening Hours', '第一行抽到')
      has(latin.text, 'QZX7-LIBRARY-RULES', '哨兵行抽到')
      hasNot(latin.text, 'BT ', '文本算例没漏进正文')
      hasNot(latin.text, 'Tj', '操作符没漏进正文')
    }
    const gbk = await extractText({ name: 'cjk-gbk.pdf', bytes: fixture('cjk-gbk.pdf') })
    eq(gbk.ok, true, 'GBK-EUC-H 中文 PDF 抽得出，detail=' + String(gbk.detail))
    if (gbk.ok) {
      has(gbk.text, '校园图书馆开放时间表', 'GBK 双字节整段解回汉字')
      has(gbk.text, '人工台八点半到二十一点', '第二行汉字也解出')
    }
    const unicode = await extractText({ name: 'cjk-tounicode.pdf', bytes: fixture('cjk-tounicode.pdf') })
    eq(unicode.ok, true, 'Identity-H + ToUnicode 的 PDF 抽得出')
    if (unicode.ok) {
      has(unicode.text, '图书借阅', 'bfchar 一对一映射生效')
      // bfrange 的目标是 U+4E00 起连映三个码位，直接按码位写断言（免得把汉字记错）
      has(unicode.text, String.fromCharCode(0x4e00, 0x4e01, 0x4e02), 'bfrange 区间映射生效')
    }
    const cid = await extractText({ name: 'cid-nounicode.pdf', bytes: fixture('cid-nounicode.pdf') })
    eq(cid.ok, false, 'Identity-H 且没有 ToUnicode → 判不可信，不返回乱码正文')
    eq(cid.reason, 'unreliable-text', '失败原因是不可靠文本，detail=' + String(cid.detail))
    const scanned = await extractText({ name: 'scanned.pdf', bytes: fixture('scanned.pdf') })
    eq(scanned.ok, false, '扫描件（整页只有图）判没抽到')
    eq(scanned.reason, 'empty', '失败原因是没有文字层，detail=' + String(scanned.detail))
    const notPdf = await extractText({
      name: 'x.pdf',
      bytes: new TextEncoder().encode('this is not a pdf at all, but it is long enough to pass the size gate. '.repeat(40)),
    })
    eq(notPdf.ok, false, '自称 .pdf 但不是 PDF 结构 → 失败')
    eq(notPdf.reason, 'unsupported-format', '原因是格式不符，detail=' + String(notPdf.detail))
  }

  // ---------- 4. 边界与坏文件 ----------
  console.log('\n[document-extract 4] 边界：空文档 / 缺部件 / 假 zip / 老格式 / 二进制')
  {
    const empty = await extractText({ name: 'empty.docx', bytes: fixture('empty.docx') })
    eq(empty.ok, false, '只含一个空段落的 docx 判没抽到，而不是返回空字符串')
    eq(empty.reason, 'empty', '原因是正文为空')
    const missing = await extractText({
      name: 'report-no-document.docx',
      bytes: fixture('report-no-document.docx'),
    })
    eq(missing.ok, false, 'zip 合法但没有 word/document.xml → 干净失败')
    eq(missing.reason, 'missing-part', '原因是缺部件，detail=' + String(missing.detail))
    has(String(missing.detail ?? ''), 'document.xml', 'detail 里点出了缺的是哪个部件')
    const fake = await extractText({ name: 'fake-zip.docx', bytes: fixture('fake-zip.docx') })
    eq(fake.ok, false, 'magic 对但结构坏的 zip → 失败')
    eq(fake.reason, 'broken-archive', '原因是包读坏了，detail=' + String(fake.detail))
    const legacy = await extractText({ name: 'legacy.doc', bytes: fixture('legacy.doc') })
    eq(legacy.ok, false, '老 .doc 不在本机硬啃')
    eq(legacy.reason, 'legacy-office', '原因点名老格式')
    const binary = await extractText({
      name: 'mystery.bin',
      bytes: new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253]),
    })
    eq(binary.ok, false, '认不出的二进制 → 失败')
    eq(binary.reason, 'unsupported-format', '原因是不支持的格式')
    const image = await extractText({ name: 'shot.png', bytes: fixture('latin.pdf'), isImage: true })
    eq(image.reason, 'unsupported-format', '图片交给 §30 那套管，文档抽取不碰')
    const zero = await extractText({ name: 'a.txt', bytes: new Uint8Array(0) })
    eq(zero.reason, 'empty', '零字节文件 → empty')
    const escaped = await extractText({ name: 'escaped.docx', bytes: fixture('escaped.docx') })
    eq(escaped.ok, true, '正文里带尖括号与 & 的 docx 解析正常')
    if (escaped.ok) {
      has(escaped.text, 'x < 10 && y > 3', '转义字符原样')
      has(escaped.text, '# 转义测试 <heading>', '标题里的尖括号也不破坏解析')
    }
    const broken = readZip(new TextEncoder().encode('PKgarbage'))
    eq(broken.ok, false, 'readZip 对坏包返回结构化失败而不是抛异常')
  }

  // ---------- 5. 纯文本编码 ----------
  console.log('\n[document-extract 5] 纯文本：GBK / UTF-16 BOM / 嗅探')
  {
    const gbkText = await extractText({ name: 'notes-gbk.txt', bytes: fixture('notes-gbk.txt') })
    eq(gbkText.ok, true, 'GBK 文本自动转码成功')
    if (gbkText.ok) {
      has(gbkText.text, '校园图书馆开放时间表', 'GBK 正文解出汉字')
      hasNot(gbkText.text, '�', '没有出现替换字符')
    }
    const utf16 = await extractText({ name: 'notes-utf16.txt', bytes: fixture('notes-utf16.txt') })
    eq(utf16.ok, true, 'UTF-16LE + BOM 文本读得出')
    if (utf16.ok) {
      has(utf16.text, '图书借阅规则第七款-7QX4', 'UTF-16 正文正确')
      hasNot(utf16.text, '﻿', 'BOM 被吃掉')
    }
    eq(looksLikeText(new Uint8Array([0x00, 0x01, 0x02, 0x03])), false, '全控制字节不像文本')
    // 没写 BOM 的 UTF-16（ASCII 部分「一实一虚」）也要读得出来，不能判成乱码
    const noBom = await extractText({ name: 'notes-utf16-nobom.txt', bytes: fixture('notes-utf16-nobom.txt') })
    eq(noBom.ok, true, '没写 BOM 的 UTF-16 纯 ASCII 文本也读得出')
    if (noBom.ok) {
      has(noBom.text, 'plain ascii only, no byte order mark', '没 BOM 的 UTF-16 正文正确')
      hasNot(noBom.text, '\uFFFD', '没 BOM 的 UTF-16 没有替换符')
    }
    // 名字叫 .txt 但里面是二进制：必须判「没抽到」，不能把乱码当正文交给模型
    const fakeText = await extractText({
      name: 'notes.txt',
      bytes: new Uint8Array([0x00, 0x00, 0x41, 0x00, 0x00, 0x7f, 0x00, 0x01, 0x02, 0x03, 0x00, 0x00]),
    })
    eq(fakeText.ok, false, '内容是二进制的 .txt 判没抽到')
    eq(fakeText.reason, 'unsupported-format', '原因点名不是文本，detail=' + String(fakeText.detail))
    eq(looksLikeText(new TextEncoder().encode('普通中文与 English')), true, '正常文字像文本')
    eq(decodeTextBytes(new TextEncoder().encode('abc')), 'abc', '纯 ASCII 走 utf-8')
    const blank = await extractText({ name: 'blank.txt', bytes: new TextEncoder().encode('   \n  ') })
    eq(isUsableText(blank), false, '只有空白不算可用文本')
    eq(isUsableText(undefined), false, '没抽过 = 不可用')
    const usable = await extractText({ name: 'notes-gbk.txt', bytes: fixture('notes-gbk.txt') })
    eq(isUsableText(usable), true, '有内容算可用文本')
  }

  // ---------- 6. 长度闸门 ----------
  console.log('\n[document-extract 6] 长度闸门：头尾保留、中段标记、整轮合计上限')
  {
    eq(DOC_CHAR_LIMIT, 12000, '单份文档进上下文上限 12000 字')
    eq(DOC_ROUND_CHAR_LIMIT, 20000, '整轮合计上限 20000 字')
    eq(DOC_STORE_CHAR_LIMIT, 200000, '落盘上限 20 万字')
    const short = truncateMiddle('  很短的一段  ', 100)
    eq(short.truncated, false, '没超限不截断')
    eq(short.text, '很短的一段', '截断函数会 trim')
    const long = truncateMiddle('头'.repeat(2000) + '中'.repeat(6000) + '尾'.repeat(2000), 1500)
    eq(long.truncated, true, '超限标记已截断')
    eq(long.to <= 1500, true, '截断后长度不超过上限，实测 ' + long.to)
    eq(long.from, 10000, 'from 记原始长度')
    has(long.text, TRUNCATION_MARK, '中段换成显式标记')
    eq(long.text.startsWith('头头头'), true, '头部保留')
    eq(long.text.endsWith('尾尾尾'), true, '尾部保留')
    eq(limitStoredText('x'.repeat(DOC_STORE_CHAR_LIMIT + 10)).truncated, true, '落盘也有闸')
    const composed = composeDocumentText([
      { name: 'a.docx', text: '甲'.repeat(DOC_ROUND_CHAR_LIMIT), truncated: false, chars: DOC_ROUND_CHAR_LIMIT },
      { name: 'b.docx', text: '乙'.repeat(500), truncated: false, chars: 500 },
    ])
    has(composed, '【文档《a.docx》】', '每份文档带文件名标题')
    has(composed, '本轮文档正文合计已达长度上限', '整轮超预算的第二份只留文件名加说明，不静默丢附件')
    has(composed, '《b.docx》', '超预算的附件仍然出现在正文里')
    const tail = composed.slice(composed.indexOf('《b.docx》'))
    hasNot(tail, '乙', '超预算那份一个字正文都不塞，只留文件名与说明')
    eq(
      composed.length <= DOC_ROUND_CHAR_LIMIT + 400,
      true,
      '整轮正文总长有硬上限，实测 ' + composed.length
    )
    const marked = composeDocumentText([{ name: 'c.docx', text: '正文', truncated: true, chars: 43210 }])
    has(marked, '已节选', '截断过的文档在标题上就写明已节选')
  }

  // ---------- 7. 截断真的作用在真文件上 ----------
  console.log('\n[document-extract 7] 真超长 docx：头尾保留、中段截断')
  {
    const big = await extractText({ name: 'big.docx', bytes: fixture('big.docx') })
    eq(big.ok, true, '超长 docx 抽取成功')
    if (big.ok) {
      eq(big.text.length > DOC_CHAR_LIMIT, true, '原文确实超过单份上限，实测 ' + big.text.length)
      has(big.text, '第 110 段', '原文里确实有中间那一段')
      const limited = limitDocumentText(big.text)
      eq(limited.truncated, true, '进上下文时被截断')
      eq(limited.text.length <= DOC_CHAR_LIMIT, true, '截断后不超过上限，实测 ' + limited.text.length)
      has(limited.text, '超长文档截断测试', '开头标题保留')
      has(limited.text, '结尾哨兵-TAIL9Z', '结尾哨兵保留')
      hasNot(limited.text, '第 110 段', '中段确实被剪掉')
      has(limited.text, TRUNCATION_MARK, '中段留了显式标记')
    }
  }

  // ---------- 8. 只抽一次：调用计数 ----------
  console.log('\n[document-extract 8] 零重复抽取：同一附件第二次排队不再抽')
  {
    resetExtractCacheForTests()
    resetExtractCallCount()
    eq(extractMode(), 'main-thread', 'Node 里没有 Worker → 退回主线程分片（浏览器里的读数由 E2E 单独报）')
    const bytes = fixture('report.docx')
    const first = await queueExtract({
      id: 'cache-1',
      name: 'report.docx',
      file: new File([bytes], 'report.docx'),
    })
    eq(extractCallCount(), 1, '第一次排队抽了一遍')
    eq(extractAttemptCount(), 1, '页面侧计数同样记一次（worker 模式下页面的 calls 恒为 0，能证明零重抽的是它）')
    eq(first.state, 'ok', '记录状态 ok')
    eq(documentStateOf('cache-1'), 'text', '门禁状态是 text')
    const again = await queueExtract({
      id: 'cache-1',
      name: 'report.docx',
      file: new File([bytes], 'report.docx'),
    })
    eq(extractCallCount(), 1, '第二次排队没有再抽，计数不涨')
    eq(extractAttemptCount(), 1, '第二次排队也不动页面侧计数')
    eq(again.text, first.text, '第二次直接吃缓存，正文一致')
    const composed = composeTextForAttachments([{ id: 'cache-1', name: 'report.docx' }])
    has(composed, '图书借阅规则第七款-7QX4', '拼接出来的正文带原文，这就是给模型的那段')
    has(composed, '【文档《report.docx》', '带文件名标题')
    eq(extractCallCount(), 1, '拼接正文不触发重抽')
    const body = documentTextOf('cache-1')
    assert(typeof body === 'string' && body.length > 0, 'documentTextOf 直接给正文')
    await awaitExtracts(['cache-1'])
    eq(extractCallCount(), 1, 'awaitExtracts 不触发重抽')
    const failedRecord = await queueExtract({
      id: 'cache-2',
      name: 'legacy.doc',
      file: new File([fixture('legacy.doc')], 'legacy.doc'),
    })
    eq(failedRecord.state, 'failed', '老格式立刻标失败')
    eq(extractCallCount(), 1, '老格式连字节都不读，计数不涨')
    eq(extractAttemptCount(), 1, '老格式也不占页面侧抽取次数')
    eq(documentStateOf('cache-2'), 'unresolved', '失败附件的门禁状态是 unresolved')
    eq(documentStateOf('unknown-id'), 'pending', '还没抽的附件按 pending 处理，乐观等待')
    eq(documentTextOf('cache-2'), undefined, '失败的附件没有正文可用')
    eq(extractRecordOf('cache-2')?.reason, 'legacy-office', '记录里留着失败原因')
    eq(composeTextForAttachments([{ id: 'cache-2', name: 'legacy.doc' }]), '', '失败的附件不进正文，不骗模型说读过了')
  }

  // ---------- 9. worker 通道的返回形状 ----------
  console.log('\n[document-extract 9] runExtract：主线程退回路径也返回同样的形状')
  {
    resetExtractCallCount()
    const outcome = await runExtract({ name: 'grades.xlsx', bytes: fixture('grades.xlsx') })
    eq(outcome.ok, true, 'runExtract 走主线程也能抽到')
    eq(extractCallCount(), 1, 'runExtract 也记一次调用，计数覆盖两条路')
    const broken = await runExtract({
      name: 'broken.docx',
      bytes: new TextEncoder().encode('PK nope nope nope nope nope nope'),
    })
    eq(broken.ok, false, '坏文件在 runExtract 里也只返回失败，不抛异常')
  }

  // ---------- 10. 判定真值表 ----------
  console.log('\n[document-extract 10] 判定表：本机正文优先，花钱那条路必须显式打开')
  {
    const cases: {
      label: string
      input: Parameters<typeof planDocument>[0]
      mode: string
      source?: string
      reason?: string
    }[] = [
      {
        label: '本轮没有文档',
        input: { hasDocuments: false, providerHasDocument: false, allTextsResolved: false, documentDelegate: false, delegateReady: false },
        mode: 'none',
      },
      {
        label: '抽到正文 + 学校 + 代读关',
        input: { hasDocuments: true, providerHasDocument: false, allTextsResolved: true, documentDelegate: false, delegateReady: false },
        mode: 'local',
      },
      {
        label: '抽到正文 + 学校 + 代读开（开关不参与）',
        input: { hasDocuments: true, providerHasDocument: false, allTextsResolved: true, documentDelegate: true, delegateReady: true },
        mode: 'local',
      },
      {
        label: '抽到正文 + 官方（本地优先）',
        input: { hasDocuments: true, providerHasDocument: true, allTextsResolved: true, documentDelegate: false, delegateReady: true },
        mode: 'local',
      },
      {
        label: '抽不到 + 官方自己会解析',
        input: { hasDocuments: true, providerHasDocument: true, allTextsResolved: false, documentDelegate: false, delegateReady: false },
        mode: 'officialFiles',
        source: 'native',
      },
      {
        label: '抽不到 + 学校 + 代读关（默认）',
        input: { hasDocuments: true, providerHasDocument: false, allTextsResolved: false, documentDelegate: false, delegateReady: true },
        mode: 'block',
        reason: 'providerDocumentOff',
      },
      {
        label: '抽不到 + 代读开 + 补位没配齐',
        input: { hasDocuments: true, providerHasDocument: false, allTextsResolved: false, documentDelegate: true, delegateReady: false },
        mode: 'block',
        reason: 'documentDelegateIncomplete',
      },
      {
        label: '抽不到 + 代读开 + 补位配齐',
        input: { hasDocuments: true, providerHasDocument: false, allTextsResolved: false, documentDelegate: true, delegateReady: true },
        mode: 'officialFiles',
        source: 'delegate',
      },
    ]
    for (const item of cases) {
      const plan = planDocument(item.input)
      eq(plan.mode, item.mode, '判定「' + item.label + '」→ ' + item.mode)
      if (plan.mode === 'officialFiles' && item.source) {
        eq(plan.source, item.source, '官方 Files 的来源是 ' + item.source)
      }
      if (plan.mode === 'block' && item.reason) {
        eq(plan.reason, item.reason, '拦住原因是 ' + item.reason)
      }
    }
    const school = createSchoolProvider()
    const official = createOfficialProvider('sk-test')
    const providers = [official, createCustomProvider(), school]
    const pending = planDocuments([{ state: 'pending' }], school, providers)
    eq(pending.pending, true, '还在抽 → pending 计数，发送前先等它')
    eq(pending.plan.mode, 'local', '乐观按抽得到处理，不当失败')
    const blocked = planDocuments([{ state: 'unresolved' }], school, providers)
    eq(blocked.plan.mode, 'block', '抽不到 + 学校 + 代读关 → 拦住')
    eq(
      documentsNeedOfficialFiles([{ state: 'unresolved' }], school, providers),
      false,
      '拦住的一轮不需要官方 Files，选文件阶段也不会上传'
    )
    eq(
      documentsNeedOfficialFiles([{ state: 'unresolved' }], official, providers),
      true,
      '官方协议自己会解析 → 允许走它自己的 Files'
    )
    eq(
      documentsNeedOfficialFiles([{ state: 'text' }], official, providers),
      false,
      '本地已抽到正文 → 官方那路也不激活'
    )
    const message = documentBlockMessage({ mode: 'block', reason: 'providerDocumentOff' }, school)
    eq(message.key, 'documentSendBlocked', '默认拦住给的是「本机没读出正文」那条可操作文案')
    eq(message.params?.provider, school.name, '文案点名了回答这一轮的服务商')
    eq(
      documentBlockMessage({ mode: 'block', reason: 'documentDelegateIncomplete' }, school).key,
      'documentSendBlockedDelegate',
      '代读开着但补位没配齐 → 另一条文案'
    )
    eq(isDocumentDelegateOn(school), false, '默认没开代读')
    eq(isDocumentDelegateOn({ ...school, documentDelegate: true }), true, '显式 true 才算开')
    eq(isDocumentDelegateOn({ ...school, documentDelegate: undefined }), false, '老配置没字段按关闭处理')
    eq(canEnableDocumentDelegate(school, providers), true, '补位（官方，有 Key）配齐 → 开关允许打开')
    eq(
      canEnableDocumentDelegate(school, [{ ...official, apiKey: '' }, school]),
      false,
      '官方没填 Key → 开关锁住，不给打开一条走不通的路'
    )
    eq(documentDelegateProvider(school, providers)?.id, OFFICIAL_PROVIDER_ID, '代读落在补位服务商（官方）身上')
    eq(documentDelegateProvider(official, providers), undefined, '官方自己不需要代读，补位不含自己')
    eq(canEnableDocumentDelegate(official, providers), false, '官方协议的代读开关不可打开，它自己就能读')
  }

  // ---------- 11. 路由：search 一条不许动 ----------
  console.log('\n[document-extract 11] 路由：本机正文不再整轮交给官方；search 分支行为一字不变')
  {
    const school = createSchoolProvider()
    const official = createOfficialProvider('sk-official')
    const providers = [official, createCustomProvider(), school]
    const local = planReplyRoute(school, {}, providers)
    eq(local.provider.id, school.id, '本机有正文 → needs.documents 为 false → 学校自己答')
    eq(local.reasons.includes('document'), false, 'reasons 里没有 document')
    const legacyHistory = planReplyRoute(school, { documents: true }, providers)
    eq(legacyHistory.provider.id, OFFICIAL_PROVIDER_ID, '没有本机正文的旧口径仍整轮交给官方，老会话不会被新逻辑拦住')
    eq(legacyHistory.reasons.includes('document'), true, '这条仍然记 document 原因')
    const searchOnly = planReplyRoute(school, { search: true }, providers)
    eq(searchOnly.provider.id, OFFICIAL_PROVIDER_ID, '联网搜索仍整轮补位给官方，一行没动')
    eq(searchOnly.reasons.join(','), 'search', 'search 原因仍单独出现')
    const both = planReplyRoute(school, { search: true, documents: true }, providers)
    eq(both.reasons.join(','), 'search,document', '联网 + 文档两个缺口仍一次补位给官方')
    eq(
      planReplyRoute(school, { search: true }, [{ ...official, apiKey: '' }, createCustomProvider(), school]).provider.id,
      school.id,
      '官方没填 Key 时联网搜索不改路由，原有保护没退化'
    )
    const source = sourceFile('src/services/chat/routing.ts')
    has(source, 'if (needs.search)', 'routing.ts 里 search 分支的原句还在')
    has(source, "required.push('search')", 'search 仍然只是往 required 里塞一个能力名')
    has(source, "!supportsCapability(primary, capability)", '补位判定表达式没被替换')
  }

  // ---------- 12. 配置结构 5 → 6 ----------
  console.log('\n[document-extract 12] 配置结构 5 → 6：新增 documentDelegate 显式 false')
  {
    eq(PROVIDERS_SCHEMA_VERSION, 6, '当前版本是 6')
    eq(createOfficialProvider().documentDelegate, false, '新建官方显式带「代读 = 关」')
    eq(createSchoolProvider().documentDelegate, false, '新建学校集群显式带「代读 = 关」')
    eq(createCustomProvider().documentDelegate, false, '新建自定义显式带「代读 = 关」')
    const official = createOfficialProvider('sk-user')
    const school = { ...createSchoolProvider(), vision: true }
    const v5: Provider[] = [
      { ...official, documentDelegate: undefined },
      { ...school, documentDelegate: undefined },
    ]
    const to6 = upgradeProviderConfigs(v5, 5)
    eq(to6[0].documentDelegate, false, '第五版配置升到 6：新增字段写成显式 false')
    eq(to6[1].documentDelegate, false, '学校也补上显式 false')
    eq(to6[0].apiKey, 'sk-user', 'Key 原样带走')
    eq(to6[1].vision, true, '升到 6 不会顺手改图片开关')
    eq(to6[0].visionDelegate, false, '第五版那个字段不动')
    eq(JSON.stringify(upgradeProviderConfigs(v5, 5)), JSON.stringify(to6), '同一输入升两次结果一致，纯函数幂等')
    eq(JSON.stringify(upgradeProviderConfigs(to6, 5)), JSON.stringify(to6), '已是第六版形态时再跑一遍什么都不改')
    eq(upgradeProviderConfigs(to6, PROVIDERS_SCHEMA_VERSION) === to6, true, '已是当前版本时原样返回，不再跑升级')
    eq(
      upgradeDocumentDelegate(to6).every((item, index) => item === to6[index]),
      true,
      '第六版升级自身幂等：已是布尔值时对象都不重建'
    )
    const userOn: Provider[] = [
      { ...official, documentDelegate: true },
      { ...school, documentDelegate: true },
    ]
    const userOnAfter = upgradeProviderConfigs(userOn, 3)
    eq(userOnAfter[0].documentDelegate, true, '用户打开过的代读开关不会被关掉')
    eq(userOnAfter[1].documentDelegate, true, '第二条同样保留')
    const edited: Provider[] = [
      {
        ...school,
        name: 'CSU 网关',
        baseUrl: 'https://gate.csu.edu.cn/api/v1',
        apiKey: 'sk-csu-user-filled',
        models: ['qwen2.5-vl-72b-instruct'],
        model: 'qwen2.5-vl-72b-instruct',
        vision: false,
        thinking: true,
        thinkingOffUnsupported: true,
        visionDelegate: true,
        params: { temperature: 0.3, topP: 0.9, maxTokens: 999 },
        documentDelegate: undefined,
      },
    ]
    const editedAfter = upgradeProviderConfigs(edited, 5)
    eq(editedAfter[0].name, 'CSU 网关', '名字没被覆盖')
    eq(editedAfter[0].baseUrl, 'https://gate.csu.edu.cn/api/v1', '地址没被覆盖')
    eq(editedAfter[0].apiKey, 'sk-csu-user-filled', 'Key 没被覆盖')
    eq(editedAfter[0].model, 'qwen2.5-vl-72b-instruct', '当前模型没被覆盖')
    eq(editedAfter[0].thinking, true, '深度思考没被覆盖')
    eq(editedAfter[0].thinkingOffUnsupported, true, '不认关闭思考标记没被覆盖')
    eq(editedAfter[0].visionDelegate, true, '第五版的代看开关没被这次升级动到')
    eq(editedAfter[0].params.maxTokens, 999, '参数没被覆盖')
    eq(editedAfter[0].delegateId, OFFICIAL_PROVIDER_ID, '补位服务商没被覆盖')
    eq(editedAfter[0].documentDelegate, false, '唯一新增：代读按新默认写成 false')
    const v2: Provider[] = [
      { ...official, documentDelegate: undefined },
      { ...school, vision: true, delegateId: undefined, documentDelegate: undefined },
    ]
    const from2 = upgradeProviderConfigs(v2, 2)
    eq(from2.length, 3, '第二版一路升到 6：补上内置长文本')
    eq(from2[1].id, LONG_CONTEXT_PROVIDER_ID, '长文本插在官方后面')
    eq(from2[2].vision, true, '链路里的第四版升级仍生效')
    eq(from2[2].visionDelegate, false, '链路里的第五版升级也生效')
    eq(from2[2].documentDelegate, false, '链路里的第六版升级也生效')
    const from0 = upgradeProviderConfigs([{ ...official }, { ...school, vision: true }], 0)
    eq(from0.length, 3, '没存过版本标记的老配置跑完整条链')
    eq(from0[2].documentDelegate, false, '没存过版本标记的老配置也拿到显式 false')
  }

  // ---------- 13. 存储层迁移只跑一次 ----------
  console.log('\n[document-extract 13] 存储层：5 → 6 只写一次盘，第二次一个字节都不写')
  {
    const official = createOfficialProvider('sk-store')
    const school = createSchoolProvider()
    const store = new Map<string, string>([
      [
        'chat-demo:providers',
        JSON.stringify([
          { ...official, documentDelegate: undefined },
          { ...school, documentDelegate: true },
        ]),
      ],
      ['chat-demo:providers-schema', '5'],
    ])
    const writes: string[] = []
    const fakeStorage = {
      getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
      setItem: (key: string, value: string) => {
        writes.push(key)
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
    }
    const globalScope = globalThis as { localStorage?: unknown }
    const hadLocalStorage = 'localStorage' in globalScope
    const originalLocalStorage = globalScope.localStorage
    globalScope.localStorage = fakeStorage
    try {
      eq(readProvidersSchemaVersion(), 5, '读到已存的版本 5')
      const stored: Provider[] = JSON.parse(store.get('chat-demo:providers') as string)
      const migrated = migrateProviders(stored, true)
      eq(migrated[1].documentDelegate, true, '用户已打开的代读开关原样保留，不覆盖用户值')
      eq(migrated[0].documentDelegate, false, '缺字段的服务商补成显式 false')
      eq(readProvidersSchemaVersion(), PROVIDERS_SCHEMA_VERSION, '迁移后版本号落盘为 6')
      eq(JSON.parse(store.get('chat-demo:providers') as string)[1].documentDelegate, true, '用户值已落盘')
      eq(JSON.parse(store.get('chat-demo:providers') as string)[0].apiKey, 'sk-store', '官方 Key 原样落盘')
      const persistedAfterFirst = store.get('chat-demo:providers') as string
      writes.length = 0
      const reread: Provider[] = JSON.parse(persistedAfterFirst)
      const again = migrateProviders(reread, true)
      eq(again === reread, true, '版本已到 6 时直接原样返回，不再跑升级')
      eq(writes.length, 0, '第二次进入一次存储写入都没有')
      eq(store.get('chat-demo:providers'), persistedAfterFirst, '第二次进入不重写配置')
      eq(store.get('chat-demo:providers-schema'), '6', '版本号停在 6')
    } finally {
      if (hadLocalStorage) {
        globalScope.localStorage = originalLocalStorage
      } else {
        delete globalScope.localStorage
      }
    }
  }
  // ---------- 9. 顺序铁律（源码级反回归锁）----------
  // 2026-11-29 真浏览器实测到的事故：抽取还在 pending 时**先算了路由**，
  // 「本机明明读得出正文」的文档被当成读不出 → 整轮派给官方代答（真花钱、还不上传原件），
  // 随后抽到的正文又以纯文本跟着进了那条官方请求。修法是「先等抽取、再算路由」。
  // 光靠行为断言挡不住后人把这两段挪回去，所以这里直接锁**源码顺序**：挪回去就变红。
  console.log('\n[document-extract 9] 发送路径的顺序：先等本机抽取，再决定这一轮交给谁')
  {
    const store = sourceFile('src/services/chat/store.ts')
    const waited = store.indexOf('await awaitExtracts(')
    const routed = store.indexOf('const route = planReplyRoute(')
    const gated = store.indexOf('const documentPlan = planDocuments(')
    assert(waited > 0 && routed > 0 && gated > 0, '发送路径里三个关键点都还在：等抽取、算路由、文档闸')
    assert(waited < routed, '本机抽取等完发生在算路由之前（顺序颠倒 = 既花钱又没把正文算进判定）')
    assert(waited < gated, '本机抽取等完发生在文档闸之前（闸读到的必须是最新事实）')
    has(
      store,
      'await awaitExtracts(roundDocuments.map((file) => file.id), EXTRACT_WAIT_LIMIT_MS)',
      '等待带上限常量，不会无限按着发送按钮',
    )
    has(
      store,
      "documentPlan.mode === 'officialFiles' &&",
      '「派给官方 Files 却一份原件都不传」这条不可能组合有兜底拦截',
    )
    eq(EXTRACT_WAIT_LIMIT_MS, 8000, '发送前等本机抽取的上限是 8000 毫秒（改数要在 limits.ts 写清理由）')
    assert(EXTRACT_WAIT_LIMIT_MS > 0 && EXTRACT_WAIT_LIMIT_MS < 30000, '等待上限是正数且不超过 30 秒（不给卡死的解析器陪葬）')
    // 等待函数本身两条路都要走得到：赶不上上限要老实返回 timeout（这是「不无限按着发送按钮」的前提），
    // 抽完了再等必须立刻过。这里一次排 20 份，保证 1 毫秒内绝对抽不完 → 断言不会时灵时不灵。
    resetExtractCacheForTests()
    const waitBytes = fixture('report.docx')
    const waitIds = Array.from({ length: 20 }, (_unused, index) => 'wait-limit-' + index)
    const waitTasks = waitIds.map((id) => queueExtract({ id, name: 'report.docx', file: new File([waitBytes], 'report.docx') }))
    eq(await awaitExtracts(waitIds, 1), 'timeout', '还没抽完就等到上限 → 返回 timeout，不陪着一个慢解析器死等')
    await Promise.all(waitTasks)
    eq(await awaitExtracts(waitIds, 1), 'done', '同一批抽完之后上限不再是障碍')
    eq(await awaitExtracts([], 1), 'done', '本轮没有待抽附件时立刻通过（不白等一个上限）')
    eq(await awaitExtracts(['从没排过队的-id'], 1), 'done', '没有排队任务时立刻通过')
  }
})()