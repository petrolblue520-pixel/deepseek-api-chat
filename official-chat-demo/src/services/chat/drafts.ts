import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  isImage,
  normalizePickedFiles,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import {
  getActiveProvider,
  isProviderReady,
  resolveCapabilityProvider,
  useProviders,
  type Provider,
} from '../providers.js'
import { imageBlockMessage, imageHandlingProvider, planDraftImages } from './imagePolicy.js'
import { documentsNeedOfficialFiles } from './documentPolicy.js'
import {
  documentStateOf,
  documentTextOf,
  queueExtract,
} from '../extract/attachmentExtract.js'
import { detectKind, isExtractableKind } from '../extract/kinds.js'
import {
  enqueuePickedImage,
  imageLocalGateOf,
  preparePickedImage,
  type DraftImageState,
  type PickedImageResult,
} from './pickedImage.js'
import type { PhotoEditIntent } from '../../components/chatInput/photoEdit/geometry.js'
import { pdfEngineReady } from '../extract/pdfPages.js'
import { willBeImaged as willBeImagedInfo } from './pdfPagesPolicy.js'
import { planReplyRoute } from './routing.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
  /**
   * 这张**图片**在本机的处理态：'processing' = 还在验真 / 重编码，'invalid' = 本机解不开
   * （原件留着、卡片标红、发送闸拦住它）。处理完就摘掉这个键；非图片条目从来不带它。
   */
  imageState?: DraftImageState
  /**
   * 这张附件是「粘贴长文本」生成的：留着原文，卡片上才有「粘贴原文至输入框」可点。
   * 只有粘贴生成的附件带这个字段，选文件 / 拍照 / 相册那几条链路永远不会带。
   */
  pastedText?: string
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

/** 草稿只保存在本次页面的内存中，独立于会话详情缓存；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

/**
 * 这张附件由谁处理：
 * - 图片：走 imagePolicy 的判定 —— 自己看得懂就交自己，开了「代看一眼」才交补位服务商转写；
 *   **判定为拦住时返回 undefined，选图阶段就一个字节都不往官方传**（以前只要补位能看图就会偷偷上传）；
 * - 文档：只有 documentPolicy 判定「必须交给官方 Files 解析」时才返回处理方（本机抽得出正文的文档
 *   根本不需要官方，选文件阶段就**不上传**，省一次官方调用与流量）。
 */
const attachmentTarget = (
  provider: Provider,
  attachment: DraftAttachment,
  providers: Provider[] = useProviders.getState().providers
) => {
  if (attachment.isImage) {
    return imageHandlingProvider(provider, providers)
  }
  // 会被整页转图的 PDF：原件一个字节都不传给官方（本机出图，零官方调用、零解析费）
  if (willBeImaged(provider, attachment)) {
    return undefined
  }
  if (!documentsNeedOfficialFiles([{ state: documentStateOf(attachment.id) }], provider, providers)) {
    return undefined
  }
  return resolveCapabilityProvider(provider, 'document', providers)
}

/**
 * 草稿态的形状适配：从 DraftAttachment 里取名字与 MIME，判定本体在 pdfPagesPolicy.ts
 * （那里是纯函数，能在 Node 里直接断言「关掉开关恒为 false」）。
 */
const willBeImaged = (provider: Provider, attachment: DraftAttachment): boolean =>
  willBeImagedInfo(
    provider,
    { isImage: attachment.isImage, name: attachment.file.name, mimeType: resolveMimeType(attachment.file) },
    pdfEngineReady()
  )

/** 本机读不了这份附件吗（.doc/.xls/.ppt 这类老格式）：只有这种才需要考虑「必须有能解析的服务商」 */
const unreadableLocally = (name: string, mimeType: string): boolean => {
  const kind = detectKind({ name, mimeType })
  return !isExtractableKind(kind) && kind !== 'other'
}

/**
 * 选中即上传（仅官方协议有 Files API）。
 * - 图片：能看图的服务商如果是官方协议，就先把图片传上去，转写时直接用 file_id；
 * - 文档：补位服务商会处理，提前上传，输入框里能看到上传进度；
 * - OpenAI 兼容协议没有上传接口（图片在发送时内联），这里不建任务。
 */
const upload = (attachment: DraftAttachment, provider: Provider) => {
  const target = attachmentTarget(provider, attachment)
  // 能力服务商还没配好时先不建任务，发送前补齐 Key 后由会话补传
  if (!target || target.protocol === 'openai' || !isProviderReady(target)) {
    return
  }
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    target.apiKey,
    target.baseUrl,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/**
 * 整批校验通过后才创建预览和开始上传。
 * - 文档要有能解析的服务商（通常是补位服务商），不满足时在添加时就明确拒绝（这条没变）；
 * - **图片不满足时不再拒绝整批，而是照样收下 + 返回一句可操作提示**：
 *   附件是用户手里的原件，拒收等于把照片弄丢；正确出口是让他去设置里打开「图片输入」
 *   或「让 DeepSeek 官方代看一眼」再直接发。发送时第一道闸（store.sendMessage）会用
 *   同一条判定拦住，保证「不支持就报错停止、一条请求都不发」。
 *
 * 异步只因为「补名」要读文件头：Android 文档 provider 的 content:// 常常既没有后缀、
 * WebView 也猜不出 MIME（File.type 是从文件名推的），不补名会在扩展名白名单处被整批拒绝。
 */
export const addDraftFiles = async (
  sessionId: string | null,
  files: File[],
  provider: Provider = getActiveProvider(),
  /**
   * 这批附件来自「粘贴长文本」时传原文：挂在条目上，卡片上才有「粘贴原文至输入框」。
   * 不传就是普通附件（选文件 / 拍照 / 相册那几条链路都不传，签名保持向后兼容）。
   */
  pastedText?: string,
  /**
   * 拍照编辑层交来的编辑意图（只有拍照这条路会传）：null / 不传 = 没编辑，
   * 只过「解不解得开 + 长边超限重编码」这道处理。
   */
  edit?: PhotoEditIntent | null
): Promise<TranslationMessage | null> => {
  if (files.length === 0) {
    return null
  }
  const normalized = await normalizePickedFiles(files)
  const images = normalized.filter((file) => isImage(resolveMimeType(file)))
  const documents = normalized.filter((file) => !isImage(resolveMimeType(file)))
  const providers = useProviders.getState().providers
  // 选图时就按发送前那条判定先给一句提示（不拒收、不上传）
  const imageNotice =
    images.length > 0
      ? (() => {
          const { serving, plan } = planDraftImages(
            normalized.map((file) => ({ isImage: isImage(resolveMimeType(file)) })),
            provider,
            providers
          )
          return plan.mode === 'block' ? imageBlockMessage(plan, serving) : null
        })()
      : null
  // 文档不再是「必须有能解析文档的服务商才能添加」：本机抽得出正文的文档由当前服务商直接读文本。
  // 只有本机明确读不了的格式（.doc/.xls/.ppt 这类 OLE 老格式）且没有可用解析方时才拒绝，
  // 因为这种文件收下也发不出去，只会让用户在发送时才发现。
  const unreadable = documents.find((file) => unreadableLocally(file.name, resolveMimeType(file)))
  if (unreadable && !resolveCapabilityProvider(provider, 'document', providers)) {
    return { key: 'attachmentNeedsOfficialApi', params: { name: unreadable.name } }
  }
  const error = validateFiles(normalized, getDraft(sessionId).attachments.length)
  if (error) {
    return error
  }
  const added = normalized.map((file): DraftAttachment => {
    const image = isImage(resolveMimeType(file))
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl: image ? URL.createObjectURL(file) : null,
      // 图片一律先进「处理中」：卡片立刻出现、预览先用原件，本机验真 / 重编码完成后才摘掉
      ...(image ? { imageState: 'processing' as const } : {}),
      // 粘贴生成的那张带上原文；其余调用点不传，字段干脆不存在（不是 undefined）
      ...(pastedText === undefined ? {} : { pastedText }),
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  // **选文件时自动抽取正文**（用户不需要点任何东西）：先排队抽取，再决定要不要上传官方 ——
  // 顺序很重要：本机读不了的格式会在 queueExtract 里同步标成 failed，
  // 随后的 upload() 才据此判定「这批要走官方 Files」并提前上传。
  added
    .filter((attachment) => !attachment.isImage)
    .forEach((attachment) => {
      void queueExtract({
        id: attachment.id,
        name: attachment.file.name,
        mimeType: resolveMimeType(attachment.file),
        file: attachment.file,
      })
    })
  // 文档照旧：选文件这一刻就决定要不要提前传官方。
  added
    .filter((attachment) => !attachment.isImage)
    .forEach((attachment) => upload(attachment, provider))
  // 图片**不在这里**上传：先本机验真 / 必要时重编码（§36 那条铁律：先本机处理 → 再算路由 → 再过闸），
  // 完成后拿「真正要发出去的那份字节」再建上传任务，传上去的与预览的才是同一张图。
  let intentLeft = edit ?? null
  for (const attachment of added) {
    if (!attachment.isImage) {
      continue
    }
    // 编辑意图只属于拍照那一张（拍照一次只回来一张）；同批里后面的图片按「没编辑」处理
    const intent = intentLeft
    intentLeft = null
    void enqueuePickedImage(async () => {
      const prepared = await preparePickedImage(attachment.file, intent)
      applyPreparedImage(sessionId, attachment.id, prepared, provider)
    }).catch(() => {
      // 理论到不了这里：解码与编码的失败都在 preparePickedImage 里退回原件了。
      // 真出意外（比如生成预览地址时内核不给了）也绝不让卡片永远转圈：
      // 标成「本机处理不了」，发送闸拦住并让用户删掉它 —— 比一个转个不停的圈有用得多
      updateDraft(sessionId, (draft) => ({
        ...draft,
        attachments: draft.attachments.map((item) =>
          item.id === attachment.id ? { ...item, imageState: 'invalid' as const } : item
        ),
      }))
    })
  }
  if (imageNotice) {
    return imageNotice
  }
  // 本机读不了的格式：当场给一句可操作说明（另存为什么格式、或去哪儿开代读），不等到发送才发现
  const legacy = documents.find((file) => unreadableLocally(file.name, resolveMimeType(file)))
  if (legacy) {
    return { key: 'documentLegacyOffice', params: { name: legacy.name } }
  }
  return null
}

/**
 * 把本机处理结果写回草稿：换 file、必要时换预览、摘掉「处理中」。
 * 排队期间用户可能已经把这张删掉、或整个草稿被清了 —— 找不到条目就把刚生成的临时地址
 * 直接回收，绝不给一个已经不存在的条目挂东西。
 */
const applyPreparedImage = (
  sessionId: string | null,
  attachmentId: string,
  prepared: PickedImageResult,
  provider: Provider
) => {
  // 重编码的那张要新的预览地址；旧地址等**换成功**之后再回收，中间不留空白帧
  const nextPreview = prepared.action === 'reencode' ? URL.createObjectURL(prepared.file) : null
  const hits: { next: DraftAttachment; previousPreview: string | null }[] = []
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.map((item) => {
      if (item.id !== attachmentId) {
        return item
      }
      const rest = { ...item }
      delete rest.imageState
      const next: DraftAttachment = {
        ...rest,
        file: prepared.file,
        // 解不开 = 卡片标红 + 发送闸拦住；其余情况摘掉处理中（不留值为 undefined 的野字段）
        ...(prepared.action === 'invalid' ? { imageState: 'invalid' as const } : {}),
        ...(nextPreview === null ? {} : { previewUrl: nextPreview }),
      }
      hits.push({ next, previousPreview: item.previewUrl })
      return next
    }),
  }))
  const done = hits[0]
  if (!done) {
    if (nextPreview) {
      URL.revokeObjectURL(nextPreview)
    }
    return
  }
  if (nextPreview && done.previousPreview && done.previousPreview !== nextPreview) {
    URL.revokeObjectURL(done.previousPreview)
  }
  // 处理完才谈上传；本机都解不开的那张传上去也没用，不建任务
  if (prepared.action !== 'invalid') {
    upload(done.next, provider)
  }
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  provider: Provider = getActiveProvider()
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, provider)
  }
}

/**
 * 发送按钮和实际提交共用规则：有内容，且附件都能投递。
 * - 官方协议且没有补位：附件必须有上传成功得到的 serverId；
 * - 文档补位到官方：允许先发送，发送前会等同一个上传任务或补传，失败可在回复里重试；
 * - 图片：自己看得懂就发送时内联；自己看不懂就先由补位服务商转写，不要求 serverId；
 * - OpenAI 兼容协议：本机抽不出正文的文档无法投递（返回 null，发送按钮禁用），
 *   本机抽出过正文的文档直接当文本发送，可以发。
 */
export const prepareDraftMessage = (
  draft: Draft,
  tasks: Record<string, UploadTask>,
  provider: Provider = getActiveProvider()
) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  // **最靠前的闸**（§36 的顺序：本机处理 → 再算路由 → 再过闸）：图片还在本机验真 / 重编码，
  // 或本机根本打不开，就还不出发货单。这里只让发送按钮变灰；「为什么点不动」由 store.ts 的
  // draftImageLocalBlock 用**同一条判定**（imageLocalGateOf）说清，两边不可能不一致。
  if (imageLocalGateOf(draft.attachments) !== 'ready') {
    return null
  }
  const target = planReplyRoute(provider, {
    // 会被整页转图的 PDF 不需要「文档能力」：别把这一轮整轮派去官方 Files（那是按次花钱的）
    documents: draft.attachments.some(
      (attachment) => !attachment.isImage && !willBeImaged(provider, attachment)
    ),
  }).provider
  // 补位过去的附件由 prepareFiles / 图片转写上传，这里不卡住发送按钮
  const needsServerId = target.protocol === 'anthropic' && target.id === provider.id
  const files: (FileAttachment & { serverId: string | null; blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    // OpenAI 兼容协议投不了官方文档；但本机已经抽出正文的文档不需要官方 ——
    // 这时候要放行（用户口径：抽出的内容当普通文本给当前服务商，学校也能答）。
    if (
      target.protocol === 'openai' &&
      !attachment.isImage &&
      // 会被整页转图的 PDF 本来就没有文字层，不能按「OpenAI 投不了文档」卡住发送
      !willBeImaged(provider, attachment) &&
      !documentTextOf(attachment.id)
    ) {
      return null
    }
    const task = tasks[attachment.id]
    const uploaded = task?.status === 'done' && !!task.serverId
    // 只有「本机还在抽、结果没出来」才值得卡住发送：这一刻还不知道这份要不要给官方。
    // - 图片不要 serverId：自己看得懂就发送时内联（上面那条注释本来就是这么写的，旧代码却把图片
    //   也算进「必须有 serverId」，于是「官方协议 + 图片」这类配置直接点不动发送按钮）；
    // - text：正文已经在本机抽到了，直接当文本交给当前服务商，本来就不需要 serverId（§33 的核心）；
    // - unresolved：这份确实要官方 Files 解析，但选文件那一刻还没抽完、当时不该上传，于是没排上传任务 ——
    //   serverId 留空交给发送路径的 ensureServerId 读本地原件补传（与上面「补位到官方」那条同一个口径）。
    //   旧写法在这两种情况下都直接 return null，结果是发送按钮永久禁用、点下去毫无反应（真浏览器实测过）。
    if (
      needsServerId &&
      !uploaded &&
      !attachment.isImage &&
      !willBeImaged(provider, attachment) &&
      documentStateOf(attachment.id) === 'pending'
    ) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: task?.status === 'done' ? task.serverId : null,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

const releaseAttachment = (attachment: DraftAttachment, cancel: boolean) => {
  if (cancel) {
    cancelUpload(attachment.id)
  }
  if (attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  releaseAttachment(attachment, true)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，释放预览但保留上传完成态。 */
export const clearSentDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, false))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
  }
  useDrafts.setState({ drafts: new Map() })
}
