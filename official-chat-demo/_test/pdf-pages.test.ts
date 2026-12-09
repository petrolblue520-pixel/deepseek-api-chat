/**
 * PDF 整页转图（2026-11-29 用户拍板的扫描件主路）的离线断言。
 *
 * 覆盖三件事，全是**纯函数**，Node 里直接跑，不需要浏览器也不需要真 PDF：
 * 1. 上限常量与「哪一刀先落下」的判定（limits.ts）；
 * 2. 走图片还是走文字层的真值表（pdfPagesPolicy.ts）—— 包括**关掉开关必须等于 1.4.1**；
 * 3. 缓存键形态、能力探测口径、以及提示文案（含指挥官给的那句原话）。
 *
 * 渲染本身（pdf.js 栅格化、IndexedDB 落盘、进度、真请求体字节数）不在这里，
 * 那是真浏览器探针 _shots/pdf-pages-e2e.mjs 的活。
 */
import { createCustomProvider, createOfficialProvider, createSchoolProvider } from '../src/services/providers.js'
import {
  PDF_PAGE_JPEG_QUALITY,
  PDF_PAGE_LIMIT,
  PDF_PAGE_MAX_EDGE,
  PDF_PAGE_ROUND_BYTES_LIMIT,
  PDF_RENDER_TIME_LIMIT_MS,
  pdfPagesCutNow,
  pdfPagesSkipped,
} from '../src/services/extract/limits.js'
import { pdfContentKey, pdfEngineReady, pdfPageFileId } from '../src/services/extract/pdfPages.js'
import {
  documentFilesOf,
  documentGateStates,
  imagedSourceIdsOf,
  isPdfAttachment,
  isPdfPagesOn,
  pdfAttachmentsOf,
  pdfPagesCovers,
  pdfPagesFallbackMessage,
  planPdfPages,
  willBeImaged,
} from '../src/services/chat/pdfPagesPolicy.js'
import { zh } from '../src/i18n/zh.js'

const eq = (got: unknown, want: unknown, message: string): void => {
  const same = JSON.stringify(got) === JSON.stringify(want)
  if (!same) {
    throw new Error(`FAIL: ${message}（得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}）`)
  }
  console.log(`  ok  ${message}`)
}

const PDF = { name: '物理期中试卷.pdf', mimeType: 'application/pdf', isImage: false }
const IMAGE = { name: '照片.jpg', mimeType: 'image/jpeg', isImage: true }
const DOCX = { name: '讲稿.docx', mimeType: '', isImage: false }

export const pdfPagesChecks = async (): Promise<void> => {
  // ---------- 1. 上限常量与优先级 ----------
  console.log('\n[pdf-pages 1] limits.ts：上限取值与「哪一刀先落下」')
  eq(PDF_PAGE_LIMIT, 12, '页数上限 12 页')
  eq(PDF_PAGE_MAX_EDGE, 1200, '单页最长边 1200 像素')
  eq(PDF_PAGE_JPEG_QUALITY, 80, 'JPEG 质量 80')
  eq(PDF_PAGE_ROUND_BYTES_LIMIT, 2 * 1024 * 1024, '单轮页图原始字节上限 2 MB')
  eq(PDF_RENDER_TIME_LIMIT_MS, 20000, '单份渲染总耗时上限 20 秒')
  eq(PDF_PAGE_ROUND_BYTES_LIMIT > PDF_PAGE_LIMIT * 60 * 1024, true, '12 页按实测均张(~82KB)算落在字节上限之内')
  eq(pdfPagesCutNow(0, 0), null, '刚起步：继续渲')
  eq(pdfPagesCutNow(PDF_PAGE_ROUND_BYTES_LIMIT - 1, 1000), null, '差一字节到上限：还继续（边界是「达到才算超」）')
  eq(pdfPagesCutNow(PDF_PAGE_ROUND_BYTES_LIMIT, 1000), 'bytes', '字节到顶：按字节截断')
  eq(pdfPagesCutNow(0, PDF_RENDER_TIME_LIMIT_MS), null, '耗时正好等于上限：还没超（> 才算超）')
  eq(pdfPagesCutNow(0, PDF_RENDER_TIME_LIMIT_MS + 1), 'time', '耗时超上限：按耗时截断')
  eq(
    pdfPagesCutNow(PDF_PAGE_ROUND_BYTES_LIMIT + 1, PDF_RENDER_TIME_LIMIT_MS + 1),
    'time',
    '两条同时超：耗时优先 —— 卡住用户比多发一页严重'
  )
  eq(pdfPagesSkipped(3, 5), [4, 5], '切了 3 页、共 5 页：没发出去的是第 4、5 页')
  eq(pdfPagesSkipped(5, 5), [], '一页没少：空数组')
  eq(pdfPagesSkipped(12, 30).length, 18, '30 页只发 12 页：少了 18 页')

  // ---------- 2. 是不是 PDF ----------
  console.log('\n[pdf-pages 2] 只认 PDF，图片与别的文档一律不参与')
  eq(isPdfAttachment(PDF), true, '后缀 .pdf 认')
  eq(isPdfAttachment({ name: 'a.PDF', mimeType: '' }), true, '后缀大小写不敏感')
  eq(isPdfAttachment({ name: '没后缀', mimeType: 'application/pdf' }), true, '只有 MIME 也认')
  eq(isPdfAttachment(IMAGE), false, '图片不是 PDF')
  eq(isPdfAttachment(DOCX), false, 'docx 不是 PDF')
  eq(isPdfAttachment({ name: '伪装.pdf', mimeType: 'image/png', isImage: true }), false, '被当成图片选择的附件不参与（图片走图片策略）')

  // ---------- 3. 开关默认值 ----------
  console.log('\n[pdf-pages 3] 开关默认打开，与 vision 同一套缺省写法')
  eq(isPdfPagesOn(createSchoolProvider()), true, '内置学校集群默认打开')
  eq(isPdfPagesOn(createOfficialProvider()), true, '内置官方默认打开')
  eq(isPdfPagesOn(createCustomProvider()), true, '新建服务商默认打开')
  eq(isPdfPagesOn({ ...createSchoolProvider(), pdfPages: undefined }), true, '老配置没这个字段 = 打开')
  eq(isPdfPagesOn({ ...createSchoolProvider(), pdfPages: false }), false, '设置里关掉才是关')

  // ---------- 4. 真值表：走图片还是走文字层 ----------
  console.log('\n[pdf-pages 4] planPdfPages 真值表')
  const visionOn = { ...createSchoolProvider(), vision: true }
  const visionOff = { ...createSchoolProvider(), vision: false }
  const switchOff = { ...visionOn, pdfPages: false }
  eq(planPdfPages(visionOn, [PDF], true), { mode: 'images' }, '开关开 + 能看图 + 内核能跑 + 有 PDF → 整页图片')
  eq(planPdfPages(visionOn, [PDF, DOCX], true), { mode: 'images' }, '混着别的文档不影响（各走各的）')
  eq(planPdfPages(switchOff, [PDF], true), { mode: 'text', reason: 'switch-off' }, '关掉开关 → 文字层（= 1.4.1）')
  eq(planPdfPages(visionOff, [PDF], true), { mode: 'text', reason: 'no-vision' }, '看不了图 → 绝不发图，退回文字层')
  eq(planPdfPages(visionOn, [PDF], false), { mode: 'text', reason: 'no-engine' }, '内核跑不了 pdf.js → 退回文字层')
  eq(planPdfPages(visionOff, [PDF], false), { mode: 'text', reason: 'no-vision' }, '两条都不满足时先说能力（内核不是用户能改的）')
  eq(planPdfPages(visionOn, [IMAGE, DOCX], true), { mode: 'text', reason: 'no-pdf' }, '这一轮没有 PDF → 与本功能无关')
  eq(planPdfPages(switchOff, [IMAGE], true), { mode: 'text', reason: 'switch-off' }, '开关判定排在最前')
  eq(planPdfPages(visionOn, [], true), { mode: 'text', reason: 'no-pdf' }, '空附件列表不报错')

  // ---------- 5. 降级提示：只有「本来该发图却发不了」才打扰用户 ----------
  console.log('\n[pdf-pages 5] 降级提示的可见性')
  eq(
    pdfPagesFallbackMessage(planPdfPages(visionOff, [PDF], true))?.key,
    'pdfPagesFallbackVision',
    '看不了图 → 明说「已改用文字层解析，公式与图像内容可能丢失」'
  )
  eq(
    pdfPagesFallbackMessage(planPdfPages(visionOn, [PDF], false))?.key,
    'pdfPagesFallbackEngine',
    '内核不支持 → 明说是网页内核的问题'
  )
  eq(pdfPagesFallbackMessage(planPdfPages(switchOff, [PDF], true)), null, '用户自己关的 → 不提示（他就是要老行为）')
  eq(pdfPagesFallbackMessage(planPdfPages(visionOn, [DOCX], true)), null, '没有 PDF → 不提示')
  eq(pdfPagesFallbackMessage(planPdfPages(visionOn, [PDF], true)), null, '走图片成功 → 不需要降级提示')
  eq(
    zh.pdfPagesFallbackVision,
    '当前服务商不能识别图片，已改用文字层解析，公式与图像内容可能丢失',
    '指挥官给的那句原话一字不改地落在文案里'
  )
  eq(
    /\{current\}/.test(zh.pdfPagesRendering) && /\{total\}/.test(zh.pdfPagesRendering),
    true,
    '进度文案带「第几页 / 共几页」两个占位符'
  )
  eq(
    /\{total\}/.test(zh.pdfPagesTruncated) &&
      /\{sent\}/.test(zh.pdfPagesTruncated) &&
      /\{skipped\}/.test(zh.pdfPagesTruncated),
    true,
    '截断文案必须同时说清总页数、发了几页、少了哪几页'
  )

  // ---------- 6. 发送前的预判与「谁该被转」 ----------
  console.log('\n[pdf-pages 6] pdfAttachmentsOf / pdfPagesCovers')
  eq(pdfAttachmentsOf([PDF, IMAGE, DOCX], visionOn).length, 1, '只挑出那份 PDF')
  eq(pdfAttachmentsOf([PDF], visionOn)[0].name, '物理期中试卷.pdf', '挑出来的就是原件本身')
  eq(pdfAttachmentsOf([PDF], switchOff).length, 0, '关掉开关时一份都不挑 → 后面的路径与 1.4.1 逐字节一致')
  eq(pdfAttachmentsOf([PDF], visionOff).length, 1, '挑不挑与能不能看图无关（能不能走由 planPdfPages 判）')
  eq(pdfPagesCovers(visionOn, PDF, true), true, '预判：这份 PDF 会被整页转图')
  eq(pdfPagesCovers(visionOn, PDF, false), false, '内核不行 → 预判为不覆盖（该走文字层）')
  eq(pdfPagesCovers(visionOff, PDF, true), false, '看不了图 → 预判为不覆盖')
  eq(pdfPagesCovers(switchOff, PDF, true), false, '开关关掉 → 预判为不覆盖')
  eq(pdfPagesCovers(visionOn, IMAGE, true), false, '图片不参与')
  eq(pdfPagesCovers(visionOn, DOCX, true), false, 'docx 不参与')

  // ---------- 7. 能力探测与缓存键 ----------
  console.log('\n[pdf-pages 7] 内核探测与 IndexedDB 键形态')
  eq(typeof pdfEngineReady(), 'boolean', '探测函数返回布尔值')
  const withResolvers = Promise.withResolvers
  // 运行时摘掉 Promise.withResolvers：pdf.js 6.x 用到它，legacy build 也不 polyfill
  // @ts-expect-error 只为了模拟老内核
  delete Promise.withResolvers
  eq(pdfEngineReady(), false, '老内核（没有 Promise.withResolvers）判定为不可用 —— 只有切图这件事不可用')
  Promise.withResolvers = withResolvers
  eq(pdfEngineReady(), true, '装回去立刻恢复可用（探测不缓存错误结果）')
  eq(pdfPageFileId('att-1', 1), 'pdfpage:att-1:1', '页图键带固定前缀，页码从 1 起（页序 = 数组序）')
  eq(pdfPageFileId('att-1', 2) !== pdfPageFileId('att-2', 1), true, '不同原件、不同页互不覆盖')
  eq(pdfPageFileId('att-1', 1).startsWith('pdfpage:'), true, '页图键前缀固定')
  eq(pdfPageFileId('att-1', 1).startsWith('pdfpages:'), false, '页图键不会撞上 extracts 表里的清单键（pdfpages:）')

  // ---------- 8. 缓存认字节不认附件 id ----------
  console.log('\n[pdf-pages 8] 内容键：同一份 PDF 换个附件 id 也要命中缓存')

  // ---------- 9. 判定输入的等价性：关掉开关必须与 1.4.1 逐项相同 ----------
  console.log('\n[pdf-pages 9] 三处判定输入在开关关闭时与 1.4.1 逐项相同（断言钉住，不靠注释）')
  // 1.4.1 的原表达式，逐字抄自 _snapshot-1.4.1/src/services/chat/store.ts：
  //   requestNeeds.documents：message.files.some((file) => !file.isImage)
  //   草稿闸与发送闸：files.filter(f => !f.isImage).map(f => ({ state: documentStateOf(f.id) }))
  const legacyNeedsDocuments = (files: { isImage: boolean }[]): boolean =>
    files.some((file) => !file.isImage)
  const legacyDocumentIds = (files: { id: string; isImage: boolean }[]): string[] =>
    files.filter((file) => !file.isImage).map((file) => file.id)
  const legacyGateStates = <S>(files: { id: string; isImage: boolean }[], stateOf: (id: string) => S) =>
    files.filter((file) => !file.isImage).map((file) => ({ state: stateOf(file.id) }))
  const MIXES = [
    { title: '只有一份 PDF', files: [{ id: 'p1', name: 'a.pdf', isImage: false }] },
    { title: 'PDF + 图片', files: [{ id: 'p1', name: 'a.pdf', isImage: false }, { id: 'i1', name: 'x.png', isImage: true }] },
    { title: 'docx + 图片 + 第二份 PDF', files: [{ id: 'd1', name: 'a.docx', isImage: false }, { id: 'i1', name: 'x.png', isImage: true }, { id: 'p2', name: 'b.pdf', isImage: false }] },
    { title: '全是图片', files: [{ id: 'i1', name: 'x.png', isImage: true }, { id: 'i2', name: 'y.jpg', isImage: true }] },
    { title: '空附件', files: [] as { id: string; name: string; isImage: boolean }[] },
  ]
  MIXES.forEach((mix) => {
    eq(
      documentFilesOf({ files: mix.files }).map((file) => file.id),
      legacyDocumentIds(mix.files),
      '开关关掉（无页图记录）·' + mix.title + '：要靠服务商读原件的清单与 1.4.1 逐项相同'
    )
    eq(
      legacyNeedsDocuments(mix.files),
      documentFilesOf({ files: mix.files }).length > 0,
      '开关关掉 ·' + mix.title + '：requestNeeds.documents 这个布尔值与 1.4.1 一致'
    )
  })
  eq(
    documentFilesOf({
      files: [{ id: 'p1', name: 'a.pdf', isImage: false }, { id: 'd1', name: 'a.docx', isImage: false }],
      pdfPages: [{ sourceId: 'p1', pageIds: ['x'], total: 1, cut: null, skipped: [] }],
    }).map((file) => file.id),
    ['d1'],
    '对照：真的切成图了，那份原件才从清单里摘掉（这才是要动这条判定的唯一理由）'
  )
  eq(imagedSourceIdsOf(undefined).size, 0, '没有页图记录 → 空集合（关掉开关就一直是这个形态）')
  eq(imagedSourceIdsOf([{ sourceId: 'p1', pageIds: [], total: 1, cut: null, skipped: [] }]).has('p1'), true, '有页图记录 → 原件 id 进集合')
  const stateOf = (id: string): 'ok' | 'pending' => (id === 'slow' ? 'pending' : 'ok')
  const PDF_FILE = { id: 'p1', name: '物理期中试卷.pdf', mimeType: 'application/pdf', isImage: false }
  const DOC_FILE = { id: 'slow', name: '讲稿.docx', mimeType: '', isImage: false }
  eq(
    documentGateStates([PDF_FILE, DOC_FILE], (file) => willBeImaged(switchOff, file, true), stateOf),
    legacyGateStates([PDF_FILE, DOC_FILE], stateOf),
    '开关关掉：草稿门禁读数与 1.4.1 的 map 表达式完全同形'
  )
  eq(
    documentGateStates([PDF_FILE, DOC_FILE], (file) => imagedSourceIdsOf(undefined).has(file.id), stateOf),
    legacyGateStates([PDF_FILE, DOC_FILE], stateOf),
    '开关关掉：发送时门禁读数同样与 1.4.1 同形'
  )
  eq(
    documentGateStates([PDF_FILE, DOC_FILE], () => false, stateOf),
    [{ state: 'ok' }, { state: 'pending' }],
    '恒不转图时逐项就等于 documentStateOf 的原读数（门禁判定表本身没动过）'
  )
  eq(
    documentGateStates([PDF_FILE, DOC_FILE], (file) => willBeImaged(visionOn, file, true), stateOf),
    [{ state: 'text' }, { state: 'pending' }],
    '开关打开：能整页转图的那份记 text，另一份照原读数走'
  )
  eq(
    documentGateStates(
      [PDF_FILE, DOC_FILE],
      (file) => imagedSourceIdsOf([{ sourceId: 'slow', pageIds: [], total: 1, cut: null, skipped: [] }]).has(file.id),
      stateOf
    ),
    [{ state: 'ok' }, { state: 'text' }],
    '已切成图的原件记 text，其余不受牵连'
  )
  eq(willBeImaged(switchOff, PDF_FILE, true), false, '开关关掉：willBeImaged 恒为 false（上传判定与三道闸全部退回老路）')
  eq(willBeImaged({ ...switchOff, vision: false }, PDF_FILE, true), false, '开关关掉 + 看不了图：仍然 false')
  eq(willBeImaged({ ...switchOff, vision: false }, PDF_FILE, false), false, '开关关掉 + 内核跑不了：仍然 false')
  eq(willBeImaged({ ...visionOn, pdfPages: undefined }, PDF_FILE, false), false, '开关缺省是打开，但内核跑不了 → 仍然 false')
  eq(willBeImaged(visionOn, PDF_FILE, true), true, '对照：开关开 + 能看图 + 内核能跑才为 true')
  eq(willBeImaged(visionOn, { ...PDF_FILE, isImage: true }, true), false, '被当成图片选的附件不参与（仍归图片策略管）')
  await eqKey()
}

/** pdfContentKey 是异步的，单独包一层才能塞进这条同步链里 */
const eqKey = async (): Promise<void> => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
  const again = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
  const other = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
  const first = await pdfContentKey(bytes)
  eq(first, await pdfContentKey(again), '同样的字节两次算出同一个键（缓存认得出重复的同一份文件）')
  eq(first === (await pdfContentKey(other)), false, '差一个字节就是不同的键（不会把两份文件当成一份）')
  eq(/^(sha256|fnv1a):/.test(first), true, '键带算法前缀，兜底哈希与 SHA-256 不会混在一起')
  eq(pdfPageFileId(first, 3), 'pdfpage:' + first + ':3', '页图键 = 前缀 + 内容键 + 页码')
}
