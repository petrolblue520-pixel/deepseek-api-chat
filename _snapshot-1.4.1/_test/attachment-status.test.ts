/**
 * 草稿附件卡片「四态」的离线断言（用户报的 bug：上传图像一直转圈，不显示上传成功）。
 *
 * 根因是一条缺省值：卡片以前读 `tasks[id] ?? { status: 'uploading' }`，于是**根本没有上传任务**
 * 的附件被画成「正在上传」—— 图片在能看图的服务商下是发送时内联 data: 直发的、本机抽出正文的
 * 文档选文件时也不上传，两者永远等不到任务，缩略图上那层转圈蒙层就再也没摘下来过
 * （电脑版 / 手机版 / 已发布 1.4 APK 是同一份代码，与平台无关）。
 * 判定收在 attachmentCardStatus 这一条纯函数里，这里把四态钉死：
 *
 *   无任务 → done（绝不是上传中）｜上传中 → uploading｜成功 → done｜失败 → error
 *
 * 三条边界一起钉，防「为了让转圈消失就假装成功」：
 * 1. 学校集群 + 图片输入开着 = 一个上传请求都不发，卡片也不许多转圈；
 * 2. 官方协议下图片真有一条任务：上传中必须仍显示上传中，请求成功之后才许变 done；
 * 3. 上传失败必须仍是 error，并且带着状态码（§20.4 那条「查看错误详情」不许被弄坏）。
 */
import {
  attachmentCardStatus,
  cancelUpload,
  uploadAttachment,
  useUploads,
  type UploadTask,
} from '../src/services/attachments.js'
import {
  addDraftFiles,
  clearDraft,
  getDraft,
  prepareDraftMessage,
} from '../src/services/chat/drafts.js'
import {
  createOfficialProvider,
  createSchoolProvider,
  useProviders,
  type Provider,
} from '../src/services/providers.js'
import { readFileSync } from 'node:fs'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(Object.is(actual, expected), message + '（实测 ' + JSON.stringify(actual) + '）')

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 本套件的假地址前缀（端口 9 = discard，真请求发不出去） */
const MY_BASE = 'http://127.0.0.1:9'

/** 本套件专用的草稿键：drafts 全库共用，别的套件同时也在写 null 那个键 */
const DRAFT_KEY = '#attachment-status-suite'

/** 真 PNG 字节：让 isImage / 预览那条判定走真路径 */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05,
  0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
])
const pngFile = (name = '照片.png') => new File([PNG_BYTES], name, { type: 'image/png' })

/** 四态要各测各的：先清任务表，免得上一段的真任务串味 */
const resetTasks = () => useUploads.setState({ tasks: {} })
const taskOf = (id: string): UploadTask | undefined => useUploads.getState().tasks[id]

/** 卡片实际读到的那一态（与 DraftAttachments 里同一行代码，写歪这里就红） */
const cardStatusOf = (id: string) => attachmentCardStatus(taskOf(id))

/** 换服务商配置跑一段（addDraftFiles 内部要按服务商列表找补位方） */
const withProviders = async (
  providers: Provider[],
  activeId: string,
  run: () => Promise<void>
): Promise<void> => {
  const previous = useProviders.getState()
  useProviders.setState({ providers, activeId })
  try {
    await run()
  } finally {
    useProviders.setState({ providers: previous.providers, activeId: previous.activeId })
  }
}

/** 逐条记录上传请求：只看这一批打到的 URL（历史任意命中就算过 = 假绿源） */
const withUploadStub = async (
  handler: () => Response | Promise<Response>,
  run: (hits: string[]) => Promise<void>
): Promise<void> => {
  const hits: string[] = []
  const realFetch = globalThis.fetch
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    // 只接管本套件的地址（127.0.0.1:9 是故意留的不可达端口，真请求一个都不许发出去）；
    // 其余原样交回上一层的桩 —— 直接吞掉别人的请求就是把现有基线弄红
    if (!url.startsWith(MY_BASE)) {
      return realFetch(input as RequestInfo, init)
    }
    hits.push(url)
    return handler()
  }) as unknown as typeof fetch
  globalThis.fetch = stub
  try {
    await run(hits)
  } finally {
    await wait(60)
    // 只有当前的桩还是我这个时才还原：万一别的套件在我之后换了桩，别把它踩掉
    if (globalThis.fetch === stub) {
      globalThis.fetch = realFetch
    }
  }
}

const okJson = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

export const attachmentStatusChecks = async (): Promise<void> => {
  console.log('\n[attachment-status 1] 判定函数四态：无任务 / 上传中 / 成功 / 失败一条都不许串味')
  {
    eq(
      attachmentCardStatus(undefined),
      'done',
      '无任务 → done（**绝不是上传中**：用户报的转圈根因就这一条）'
    )
    eq(attachmentCardStatus({ status: 'uploading' }), 'uploading', '真在传 → uploading（不许提前显示成功）')
    eq(attachmentCardStatus({ status: 'done', serverId: 'file-1' }), 'done', '上传成功 → done')
    eq(
      attachmentCardStatus({
        status: 'error',
        error: { key: 'uploadFileStatusFailed' },
        retryable: true,
      }),
      'error',
      '上传失败 → error（失败必须看得见）'
    )
  }

  console.log('\n[attachment-status 2] 无任务态真链路：学校集群 + 图片输入开着 = 一张都不传，卡片也不许多转圈')
  {
    const school = { ...createSchoolProvider(), apiKey: 'sk-school', baseUrl: MY_BASE + '/v1' }
    await withProviders([school], school.id, async () => {
      resetTasks()
      clearDraft(DRAFT_KEY)
      await withUploadStub(() => okJson({ id: 'file-x' }), async (hits) => {
        eq(await addDraftFiles(DRAFT_KEY, [pngFile()], school), null, '图片被收下')
        const [attachment] = getDraft(DRAFT_KEY).attachments
        assert(!!attachment && attachment.isImage, '附件登记为图片')
        assert(
          typeof attachment.previewUrl === 'string',
          '图片有预览地址（说明走的是缩略图 + 转圈蒙层那条渲染分支）'
        )
        await wait(120)
        eq(taskOf(attachment.id), undefined, '草稿 store 里这个附件**没有上传任务**（图片内联直发）')
        eq(cardStatusOf(attachment.id), 'done', '卡片读到 done：蒙层不出现，也不会永远等下去')
        eq(hits.length, 0, '这批一次 files/upload 都没发（内联直发 = 零官方调用）')
        assert(
          prepareDraftMessage(getDraft(DRAFT_KEY), useUploads.getState().tasks, school) !== null,
          '无任务的图片仍可发送：发送按钮不因没有任务而禁用'
        )
      })
      clearDraft(DRAFT_KEY)
    })
  }

  console.log('\n[attachment-status 3] 上传中 / 成功真链路：官方协议下图片真有一条任务，状态跟着真相反')
  {
    const official = { ...createOfficialProvider('sk-offline'), baseUrl: MY_BASE + '/off' }
    await withProviders([official], official.id, async () => {
      resetTasks()
      clearDraft(DRAFT_KEY)
      let settle: ((value: Response) => void) | null = null
      const realFetch = globalThis.fetch
      globalThis.fetch = (async () =>
        new Promise<Response>((resolve) => {
          settle = resolve
        })) as unknown as typeof fetch
      try {
        await addDraftFiles(DRAFT_KEY, [pngFile()], official)
        const [attachment] = getDraft(DRAFT_KEY).attachments
        await wait(60)
        eq(taskOf(attachment.id)?.status, 'uploading', 'store 里确实有一条 uploading 任务')
        eq(cardStatusOf(attachment.id), 'uploading', '卡片读到 uploading：真在传就照实转圈')
        settle?.(okJson({ id: 'file-9', type: 'file', bytes: PNG_BYTES.length }))
        for (let i = 0; i < 80 && taskOf(attachment.id)?.status !== 'done'; i++) {
          await wait(20)
        }
        eq(cardStatusOf(attachment.id), 'done', '请求成功之后卡片才转 done（没有提前成功）')
        const task = taskOf(attachment.id)
        eq(
          task && task.status === 'done' ? task.serverId : null,
          'file-9',
          '成功态带着服务端 file_id（发送时复用，不再重传）'
        )
      } finally {
        await wait(60)
        globalThis.fetch = realFetch
        clearDraft(DRAFT_KEY)
      }
    })
  }

  console.log('\n[attachment-status 4] 失败态真链路：401 之后是失败，不是转圈、也不是成功')
  {
    const official = { ...createOfficialProvider('sk-offline'), baseUrl: MY_BASE + '/off' }
    await withProviders([official], official.id, async () => {
      resetTasks()
      clearDraft(DRAFT_KEY)
      const realWarn = console.warn
      console.warn = () => undefined
      try {
        await withUploadStub(
          () =>
            new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            }),
          async () => {
            await addDraftFiles(DRAFT_KEY, [pngFile()], official)
            const [attachment] = getDraft(DRAFT_KEY).attachments
            for (let i = 0; i < 100 && taskOf(attachment.id)?.status !== 'error'; i++) {
              await wait(20)
            }
            const task = taskOf(attachment.id)
            eq(cardStatusOf(attachment.id), 'error', '失败卡片读到 error（蒙层换成失败样式）')
            eq(task && task.status === 'error' ? task.error.key : null, 'uploadFileStatusFailed', '卡片文案是「上传失败」')
            eq(
              task && task.status === 'error' ? task.detail?.status : null,
              401,
              '失败带着 401 状态码（§20.4「查看错误详情」有料可看）'
            )
          }
        )
      } finally {
        console.warn = realWarn
        clearDraft(DRAFT_KEY)
      }
    })
  }

  console.log('\n[attachment-status 5] 缺省值不许回潮：查不到任务的 id 一律不是 uploading')
  {
    resetTasks()
    eq(
      ['从没上传过', 'photo-2', 'doc-3'].every((id) => cardStatusOf(id) === 'done'),
      true,
      '任意无任务 id 都是 done（导入的历史附件 / 补传前 / 被取消的上传同一条口径）'
    )
    const file = pngFile('取消.png')
    await withUploadStub(() => okJson({ id: 'file-c' }), async () => {
      await uploadAttachment('sk-x', MY_BASE + '/off', 'cancelled-1', file, file.name, true)
      eq(cardStatusOf('cancelled-1'), 'done', '传完是 done')
      cancelUpload('cancelled-1')
      eq(taskOf('cancelled-1'), undefined, 'cancelUpload 把任务删掉')
      eq(cardStatusOf('cancelled-1'), 'done', '取消之后回到 done，绝不退回转圈')
    })
  }

  console.log('\n[attachment-status 6] 源文件红线：卡片不许再给「查不到任务」编一个 uploading 缺省值')
  {
    const source = readSource('src/components/chatInput/DraftAttachments.tsx')
    assert(
      source.includes('attachmentCardStatus(task)'),
      '卡片的状态出自 attachmentCardStatus（四态判定全库只有这一处）'
    )
    assert(
      !/tasks\[[^\]]*\]\s*\?\?/.test(source),
      '卡片里没有 tasks[id] ?? 之类的缺省任务（正是这条把无任务画成上传中）'
    )
    assert(
      !source.includes("status: 'uploading'"),
      '卡片里没有第二处 uploading 占位任务常量'
    )
    assert(
      source.includes('state.tasks[item.id])'),
      '卡片订阅的是原样的任务（没有任务就是 undefined）'
    )
    // 转圈蒙层只能由状态驱动：哪天改成无条件渲染，这条立刻红
    assert(
      source.includes("status === 'uploading' ? <div className={styles.uploading} /> : null"),
      '转圈蒙层仍只在 status 为 uploading 时渲染（有任务且真在传才转）'
    )
  }
}

/** 从离线断言的运行目录（official-chat-demo）读源文件；读不到直接红——静默跳过等于没守卫 */
const readSource = (relative: string): string => {
  for (const candidate of [relative, '../' + relative, 'official-chat-demo/' + relative]) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}
