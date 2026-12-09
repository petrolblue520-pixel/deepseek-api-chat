/**
 * PDF 上传路径的离线复现（Node 里用构造的 File/Blob 模拟 Android content:// 回来的文档）。
 *
 * 复现的事实链：
 * 1. Android 壳只给**图片**补扩展名（MainActivity.enrichAll），文档原样交回；
 * 2. WebView（Chromium AwWebContentsDelegate）把 content:// 的 display_name 当 File.name，
 *    而 Blink 的 File.type 是**从文件名后缀猜的**（file.cc GetContentTypeFromFileName），
 *    所以名字没后缀时 file.type 也是空字符串；
 * 3. 本仓库的前端准入只看 file.name 的后缀（isAcceptedExt），MIME 兜底表只覆盖图片，
 *    于是「没有后缀的 PDF」在进输入框之前就被整批拒绝，请求根本不会发出。
 *
 * 这里断言的是**应该有的行为**：构造出来的无后缀 PDF / OOXML 必须按文件头补上后缀、
 * 以 purpose=rich_layout_recognition 发到 /anthropic/v1/files。修复前本文件会失败。
 */
import {
  MAX_COUNT,
  MAX_SIZE_MB,
  MAX_USER_DATA_SIZE_MB,
  describeUploadError,
  formatUploadErrorDetail,
  getFileExt,
  getUploadPurpose,
  isAcceptedExt,
  isImage,
  resolveMimeType,
  normalizePickedFiles,
  uploadAttachment,
  useUploads,
  validateFiles,
} from '../src/services/attachments.js'
import { addDraftFiles, clearDraft } from '../src/services/chat/drafts.js'
import { ApiError } from '../src/services/api/client.js'
import { MAX_DETAIL_CHARS, getUploadErrorDetail, getUploadErrorInfo } from '../src/services/api/errors.js'
import { planReplyRoute } from '../src/services/chat/routing.js'
import { createOfficialProvider, createSchoolProvider } from '../src/services/providers.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '）')

/** 断言全部跑完的 Promise；入口 await 之后再打印「全部通过」 */
export const pdfUploadChecks = (async () => {
  const PDF_BYTES = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, // %PDF-1.7
    0x31, 0x20, 0x30, 0x20, 0x6f, 0x62, 0x6a, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46, 0x0a,
  ])
  const JUNK_BYTES = new TextEncoder().encode('this is not a pdf')

  /** Android「文档」provider 常见的两种交回形态：display_name 没有后缀，且 Blink 猜不出 MIME */
  const namelessPdf = () => new File([PDF_BYTES], 'document', { type: '' })
  const numberingPdf = () => new File([PDF_BYTES], '1699999999999', { type: 'application/octet-stream' })
  const junkFile = () => new File([JUNK_BYTES], 'document', { type: '' })

  console.log('\n[pdf-upload 1] 前端准入：有后缀的 PDF 一切正常（现状基线）')
  {
    const named = new File([PDF_BYTES], '报告.pdf', { type: 'application/pdf' })
    eq(getFileExt(named.name), 'pdf', 'getFileExt 取出 pdf')
    eq(isAcceptedExt(named.name), true, '有 .pdf 后缀的文件在白名单里')
    eq(isImage(resolveMimeType(named)), false, 'PDF 不算图片')
    eq(getUploadPurpose(named.name, false), 'rich_layout_recognition', 'PDF 的 purpose 是版面解析')
    eq(getUploadPurpose('notes.txt', false), 'user_data', '纯文本按 user_data 上传')
    eq(getUploadPurpose('shot.png', true), null, '图片不传 purpose')
    assert(validateFiles([named], 0) === null, '有后缀的 PDF 通过准入校验')
  }

  console.log('\n[pdf-upload 2] 前端准入：无后缀的文档被整批拒绝（这就是失败点）')
  {
    const file = namelessPdf()
    eq(getFileExt(file.name), '', 'content:// 回来的名字没有后缀')
    eq(resolveMimeType(file), '', 'MIME 兜底表只覆盖图片，取不到类型')
    eq(isImage(resolveMimeType(file)), false, '被当成文档')
    eq(isAcceptedExt(file.name), false, '没有后缀 → 不在白名单')
    const error = validateFiles([file], 0)
    eq(error?.key, 'uploadUnsupportedFormat', 'validateFiles 直接给「格式不支持」（整批不添加）')
  }

  console.log('\n[pdf-upload 3] 大小 / 条数口径（按 purpose 分流）')
  {
    const fake = (name: string, size: number, type = '') => ({ name, size, type }) as unknown as File
    eq(validateFiles([fake('a.pdf', 65 * 1024 * 1024)], 0)?.key, 'uploadMaxMBSize', 'PDF 超过 64MB 被拒')
    eq(validateFiles([fake('a.pdf', 63 * 1024 * 1024)], 0), null, 'PDF 63MB 通过（上限 ' + MAX_SIZE_MB + 'MB）')
    eq(
      validateFiles([fake('a.txt', 33 * 1024 * 1024)], 0)?.key,
      'uploadMaxMBSize',
      'user_data 超过 32MB 被拒（上限 ' + MAX_USER_DATA_SIZE_MB + 'MB）'
    )
    eq(validateFiles(Array.from({ length: 2 }, () => fake('a.pdf', 1024)), MAX_COUNT - 1)?.key, 'uploadMaxFiles', '超过 ' + MAX_COUNT + ' 个上限被拒')
  }

  console.log('\n[pdf-upload 4] 服务商路由：文档必须有官方协议（缺 Key 时用户看到的文案）')
  {
    const school = createSchoolProvider()
    assert(school.apiKey === '', '学校集群默认没填 Key')
    eq(planReplyRoute(school, { documents: true }).provider.id, 'school', '补位服务商不可用时保持主服务商')
    // 口径变了（2026-11-28，项目状态存档 §28 第 2 条）：本机抽得出正文的文档不再要求「必须有能解析文档的服务商」。
    // 旧断言「学校集群 + 无 Key 的官方 → 添加时就被拒」由下面两条老路径断言接管：
    // 本机明确读不了的 .doc 老格式，在没有解析方时仍然按原样拒绝。
    const error = await addDraftFiles(null, [namelessPdf()], school)
    eq(error, null, '本机读得懂的文档（PDF）照收：抽正文由当前服务商自己答，不再添加时拒绝')
    const legacy = new File([JUNK_BYTES], '旧文件.doc', { type: '' })
    eq(
      (await addDraftFiles(null, [legacy], school))?.key,
      'attachmentNeedsOfficialApi',
      '本机读不了的 .doc + 没有可用解析方 → 仍然添加时就拒绝（旧路径由这条守着）'
    )
    // .doc + 配好的官方 = 判定认为要走官方 Files，会当场开始上传：这里用桩吃掉那次请求，
    // 否则它会漂到后面章节的「请求数 = 1」断言里去（这条断言只关心当场给的那句可操作说明）。
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response('{"id":"file-stub"}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    try {
      eq(
        (await addDraftFiles(null, [legacy], createOfficialProvider('sk-test')))?.key,
        'documentLegacyOffice',
        '有官方解析方时收下 .doc，但当场给一句「另存为 docx」的可操作说明'
      )
    } finally {
      // 上传是串行的队列任务：等它跑完再还原 fetch，否则这条请求会漂到桩之外真的打到官方
      await new Promise((resolve) => setTimeout(resolve, 80))
      globalThis.fetch = realFetch
    }
    clearDraft(null)
  }

  console.log('\n[pdf-upload 5] 交给官方 Files 时的上传请求形状（端点 / 表单顺序 / 补名后上传）')
  {
    const captured: { url: string; init: RequestInit; form: FormData; raw: string }[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const form = init?.body as FormData
      captured.push({
        url: String(input),
        init: init ?? {},
        form,
        raw: await new Response(form as unknown as BodyInit).text(),
      })
      return new Response(JSON.stringify({ id: 'file-api-offline-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const official = createOfficialProvider('sk-offline')
      // 口径变更（§28 第 2 条）：**本机读得懂的文档在选文件时不再上传官方**。
      // 旧断言「选中即上传 → 1 次上传请求」拆成两条：
      // ① 这条钉住新行为（本机抽得出正文 → 零官方调用，选文件阶段一个字节都不传）；
      const error = await addDraftFiles(null, [namelessPdf()], official)
      assert(error === null, '无后缀的 PDF 被接受（不再报「格式不支持」）')
      await new Promise((resolve) => setTimeout(resolve, 30))
      eq(captured.length, 0, '本机读得懂的 PDF 选文件时不上传官方（零官方调用）')
      // ② 这条把「判定要走官方 Files 时的那次上传」直接驱动起来（判定与补传在发送前，
      //    legacy .doc 也会走它），请求形状断言一字不改地保留。
      const [normalized] = await normalizePickedFiles([namelessPdf()])
      // uploadAttachment 的返回 Promise 失败时会 reject（草稿里是 .catch 掉的），这里同理
      await uploadAttachment(official.apiKey, official.baseUrl, 'shape-check-1', normalized, normalized.name, false).catch(() => {})
      for (let i = 0; i < 20 && captured.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      eq(captured.length, 1, '发出了一次上传请求')
      const first = captured[0]
      eq(first.url, 'https://api.deepseek.com/anthropic/v1/files', '端点 = anthropic 兼容 Files API')
      eq(first.init.method, 'POST', '方法 POST')
      const headers = first.init.headers as Record<string, string>
      eq(headers['anthropic-beta'], 'files-api-2025-04-14', '带 anthropic-beta（官方文档要求）')
      assert(!!headers['x-api-key'] && !!headers.Authorization, '带 x-api-key 与 Authorization')
      eq(
        Array.from(first.form.keys()).join(','),
        'purpose,file',
        '表单顺序 purpose 在 file 之前（官方文档要求）'
      )
      eq(first.form.get('purpose'), 'rich_layout_recognition', 'PDF 的 purpose 是 rich_layout_recognition')
      const part = first.form.get('file') as File
      eq(part.name, 'document.pdf', '补上后缀后再传（多部分表单里的 filename）')
      eq(part.type, 'application/pdf', '补上 MIME')
      eq(part.size, PDF_BYTES.length, '字节数不变（只换 File 包装，不复制内容）')
      assert(
        first.raw.indexOf('name="purpose"') < first.raw.indexOf('name="file"') &&
          first.raw.includes('filename="document.pdf"'),
        'multipart 原文里 purpose 段在 file 段之前，filename="document.pdf"'
      )
      // 同上一条：队列里的上传跑完再还原 fetch，别让这条请求漂到后面章节的「0 请求」断言里
      await new Promise((resolve) => setTimeout(resolve, 80))
    } finally {
      globalThis.fetch = realFetch
    }
  }

  console.log('\n[pdf-upload 6] 不放松准入：认不出来的无后缀文件仍然被拒（不发请求）')
  {
    const captured: unknown[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      captured.push(String(input))
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    try {
      const error = await addDraftFiles(null, [junkFile()], createOfficialProvider('sk-offline'))
      eq(error?.key, 'uploadUnsupportedFormat', '不是 PDF 的无名文件照样「格式不支持」')
      await new Promise((resolve) => setTimeout(resolve, 20))
      eq(captured.length, 0, '没有发出任何上传请求')
    } finally {
      globalThis.fetch = realFetch
    }
  }

  console.log('\n[pdf-upload 7] 上传失败的文案归类：服务端原文不上屏')
  {
    eq(describeUploadError(new ApiError('http', 'Unauthorized', 401)).key, 'uploadFileStatusFailed', '401 → 「上传失败」')
    eq(describeUploadError(new ApiError('http', 'fail', 402)).key, 'uploadFileStatusFailed', '402 余额不足 → 「上传失败」')
    eq(describeUploadError(new ApiError('http', 'boom', 500)).key, 'uploadServerBusy', '5xx → 「服务器繁忙」')
    eq(
      describeUploadError(new ApiError('http', 'You have uploaded an unsupported file', 400)).key,
      'uploadParseFailed',
      '400 明确解析失败 → 「解析失败」'
    )
    eq(describeUploadError(new ApiError('network', 'Failed to fetch')).key, 'uploadFileStatusFailed', '网络中断 → 「上传失败」')
    eq(
      describeUploadError(new ApiError('http', 'purpose is not allowed for this file type', 400)).key,
      'uploadFileStatusFailed',
      '其它 400（含 purpose 不合规）→ 只剩「上传失败」，原文被吞掉'
    )
    eq(
      getUploadErrorInfo(new ApiError('http', 'purpose is not allowed for this file type', 400)),
      null,
      '未识别的 400 不带任何细节，UI 与日志里都拿不到服务端原话'
    )
    eq(
      getUploadErrorInfo(new ApiError('http', 'This file is password-protected', 400))?.code,
      'parseFailed',
      '加密 PDF 能被识别成「解析失败」'
    )
  }

  console.log('\n[pdf-upload 8] 无后缀的 OOXML（docx / xlsx）也按包内目录补名')
  {
    /** 手搓的最小 zip 头：嗅探只读第一条目名与包内出现过的目录前缀，不需要真压缩 */
    const fakeZip = (firstEntry: string, markers: string[]) => {
      const name = new TextEncoder().encode(firstEntry)
      const head = new Uint8Array(30 + name.length)
      head.set([0x50, 0x4b, 0x03, 0x04], 0)
      head[26] = name.length & 0xff
      head[27] = (name.length >> 8) & 0xff
      head.set(name, 30)
      const tail = markers.flatMap((marker) => [...new TextEncoder().encode(marker)])
      const out = new Uint8Array(head.length + tail.length)
      out.set(head, 0)
      out.set(tail, head.length)
      return out
    }
    const docx = new File([fakeZip('[Content_Types].xml', ['word/document.xml'])], 'document', { type: '' })
    const xlsx = new File([fakeZip('[Content_Types].xml', ['xl/workbook.xml'])], '1699999999999', { type: '' })
    const bareZip = new File([fakeZip('a.txt', ['hello'])], 'archive', { type: '' })
    const parts: { filename: string; purpose: unknown }[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const form = init?.body as FormData
      const file = form.get('file') as File
      parts.push({ filename: file.name, purpose: form.get('purpose') })
      return new Response(JSON.stringify({ id: 'file-api-offline-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const official = createOfficialProvider('sk-offline')
      // 口径变更（§28 第 2 条）：本机读得懂的 docx / xlsx **选文件时不再上传官方**，
      // 所以这一段拆成两条：补名按 normalizePickedFiles 直接断言（补名就发生在那一步），
      // 「补名后按版面解析上传」的形状仍按原样校验一次（由判定要走官方 Files 的那条路触发）。
      const [normalizedDocx] = await normalizePickedFiles([docx])
      const [normalizedXlsx] = await normalizePickedFiles([xlsx])
      eq(normalizedDocx.name, 'document.docx', 'docx 按包内 word/ 目录补名')
      eq(normalizedXlsx.name, '1699999999999.xlsx', 'xlsx 按包内 xl/ 目录补名')
      eq(await addDraftFiles(null, [docx], official), null, '无后缀的 docx 被接受')
      eq(await addDraftFiles(null, [xlsx], official), null, '无后缀的 xlsx 被接受')
      eq(
        (await addDraftFiles(null, [bareZip], official))?.key,
        'uploadUnsupportedFormat',
        '认不出内容类型的 zip 仍被拒（不放松准入）'
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
      eq(parts.length, 0, '本机读得懂的 docx / xlsx 选文件时一次都不传官方')
      await uploadAttachment(
        official.apiKey,
        official.baseUrl,
        'shape-docx-1',
        normalizedDocx,
        normalizedDocx.name,
        false
      ).catch(() => {})
      for (let i = 0; i < 20 && parts.length < 1; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      eq(parts[0]?.filename, 'document.docx', '补名后再上传（多部分表单里的 filename）')
      eq(parts[0]?.purpose, 'rich_layout_recognition', '补名后按版面解析上传')
      // 队列跑完再还原 fetch（见 pdf-upload 4 的注释）
      await new Promise((resolve) => setTimeout(resolve, 80))
    } finally {
      globalThis.fetch = realFetch
    }
    clearDraft(null)
  }

  console.log('\n[pdf-upload 9] 服务端 400：卡片「上传失败」+ 控制台留下原文（新增诊断）')
  {
    const warns: string[] = []
    const realWarn = console.warn
    const realFetch = globalThis.fetch
    console.warn = (...args: unknown[]) => {
      warns.push(args.map((arg) => String(arg)).join(' '))
    }
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { message: 'purpose is not allowed for this file type' } }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch
    try {
      const official = createOfficialProvider('sk-offline')
      const [normalized] = await normalizePickedFiles([namelessPdf()])
      // 口径变更：本机读得懂的 PDF 选文件时不上传官方了，所以这里直接驱动「判定要走官方 Files
      // 之后的那次上传」（同 pdf-upload 5）—— 服务端 400 的诊断链路断言一字不改。
      await uploadAttachment(official.apiKey, official.baseUrl, 'fail-400-1', normalized, normalized.name, false).catch(() => {})
      for (let i = 0; i < 30 && warns.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      eq(warns.length, 1, '失败时写了一条控制台日志（APK 里进 logcat -s DeepSeekWeb）')
      assert(
        warns[0]?.includes('document.pdf') === true &&
          warns[0]?.includes('purpose is not allowed for this file type') === true,
        '日志带文件名 + HTTP 状态 + 服务端原文：' + warns[0]
      )
      const failed = Object.values(useUploads.getState().tasks).filter((task) => task.status === 'error')
      const last = failed[failed.length - 1]
      assert(!!last, '上传任务被标记成失败')
      if (last && last.status === 'error') {
        eq(last.error.key, 'uploadFileStatusFailed', '卡片上显示的就是「上传失败」')
        eq(last.retryable, false, '400 类错误不给重试入口（只能删掉重选）')
        eq(last.detail?.status, 400, '失败任务上另存了 HTTP 状态码（友好文案之外）')
        assert(
          last.detail?.message.includes('purpose is not allowed for this file type') === true,
          '失败任务上另存的服务端原文与响应体一致'
        )
      }
    } finally {
      console.warn = realWarn
      globalThis.fetch = realFetch
    }
  }

  console.log('\n[pdf-upload 10] 失败详情：状态码 + 服务端原文（手机上展开行看到的那一行）')
  {
    /** 翻译桩：只关心新增的「网络错误」一条，其余原样返回 key */
    const fakeT = (key: string) => (key === 'uploadErrorNetwork' ? '网络错误' : key)

    const http400 = getUploadErrorDetail(
      new ApiError('http', 'purpose is not allowed for this file type', 400)
    )
    eq(http400?.status, 400, '详情里带 HTTP 状态码')
    eq(http400?.message, 'purpose is not allowed for this file type', '详情里带服务端原文')
    eq(
      formatUploadErrorDetail(http400!, fakeT),
      'HTTP 400 · purpose is not allowed for this file type',
      '展开行 = 「HTTP 状态码 · 服务端原文」'
    )

    const emptyBody = getUploadErrorDetail(new ApiError('http', '', 500))
    eq(emptyBody?.message, '', '空响应体 → 原文是空串（不编造内容）')
    eq(formatUploadErrorDetail(emptyBody!, fakeT), 'HTTP 500', '空响应体退化成只有状态码（没有多余分隔符）')

    const offline = getUploadErrorDetail(new ApiError('network', 'Failed to fetch'))
    eq(offline?.status, undefined, '请求没到服务端时没有状态码')
    eq(formatUploadErrorDetail(offline!, fakeT), '网络错误 · Failed to fetch', '断网用「网络错误」代替状态码')

    eq(getUploadErrorDetail(new Error('boom'))?.message, 'boom', '非 ApiError 的异常也带原文')
    eq(getUploadErrorDetail(new Error('')), undefined, '空 message 的异常没有详情可给')
    eq(getUploadErrorDetail('boom'), undefined, '认不出的错误不编造详情')

    const long = getUploadErrorDetail(new ApiError('http', 'x'.repeat(MAX_DETAIL_CHARS + 80), 400))
    eq(long?.message.length, MAX_DETAIL_CHARS + 1, '超长原文截断到 ' + MAX_DETAIL_CHARS + ' 字 + 省略号')
    assert(long?.message.endsWith('…') === true, '截断末尾是省略号（看得出被截过）')

    eq(
      getUploadErrorDetail(new ApiError('http', 'line1\r\nline2\t\u0000\u0007', 400))?.message,
      'line1 line2',
      '换行 / 制表 / 控制字符折成空格（多行原文压成一行，不撑爆卡片）'
    )
    const markup = '<img src=x onerror=alert(1)>'
    eq(
      getUploadErrorDetail(new ApiError('http', markup, 400))?.message,
      markup,
      '尖括号原样保留：只做纯文本化，由渲染方按文本节点展示（绝不拼 HTML）'
    )
  }
})()