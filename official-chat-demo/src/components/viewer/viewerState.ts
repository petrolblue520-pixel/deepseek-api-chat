import { create } from 'zustand'
import { loadFile } from '../../services/chat/db.js'
import type { DraftAttachment } from '../../services/chat/drafts.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { viewerKindOf, viewerNameFromUrl, type ViewerKind } from '../../services/viewer/viewerTargets.js'

/**
 * 内置查看器的目标与开合状态。
 *
 * 三条来路都汇到同一份 `ViewerItem`：
 * 1. 消息 / 导入历史里的附件 —— 原件在 IndexedDB，带 `fileId`，打开后异步读出来（先出壳再出图）；
 * 2. 输入框草稿附件 —— `File` 就在手里，同步造地址；
 * 3. 只有地址的东西（Markdown 里的图片链接、壳侧回抛的 blob:/data:）—— 直接吃地址。
 *
 * 关键约束：`blob:` / `data:` 地址**交给系统必然打不开**，所以一律由这里持有、由查看器渲染；
 * 自己造的 object URL 在关闭时统一 revoke。
 */
export type ViewerItem = {
  /** 同一批里的稳定标识（附件 id / 草稿 id / 地址哈希） */
  id: string
  name: string
  /** 可直接渲染的地址；空串 = 原件还在读 */
  url: string
  mimeType: string
  size: number
  kind: ViewerKind
  /** 原件所在的 IndexedDB 主键 */
  fileId?: string
  /** 地址是查看器造的，关闭时由查看器 revoke */
  owned: boolean
  /** 本机没有这份原件（导入的历史对话只保留了文件信息） */
  missing: boolean
  /** 打开时手里就有原件（草稿附件的 File）：保存 / 交给其他应用时直接用它，不必再取地址 */
  blob?: Blob
}

type ViewerStore = { items: ViewerItem[]; index: number }

export const useViewerStore = create<ViewerStore>(() => ({ items: [], index: 0 }))

/** 一次打开的世代号：异步读原件期间用户又开了别的东西，旧结果直接丢弃 */
let generation = 0

const revokeAll = (items: ViewerItem[]) => {
  for (const item of items) {
    if (item.owned && item.url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(item.url)
      } catch {
        // 地址已经失效，忽略
      }
    }
  }
}

/** 关闭查看器：把本次造出来的地址全部收回 */
export const closeViewer = () => {
  generation += 1
  revokeAll(useViewerStore.getState().items)
  useViewerStore.setState({ items: [], index: 0 })
}

/** 换到上一条 / 下一条（首尾环绕） */
export const stepViewer = (delta: number) => {
  const { items, index } = useViewerStore.getState()
  if (items.length <= 1) {
    return
  }
  const next = ((index + delta) % items.length + items.length) % items.length
  useViewerStore.setState({ index: next })
}

/** 跳到这批里的第几个 */
export const selectViewerIndex = (index: number) => {
  const { items } = useViewerStore.getState()
  if (index >= 0 && index < items.length) {
    useViewerStore.setState({ index })
  }
}

export const isViewerOpen = () => useViewerStore.getState().items.length > 0

const patchItem = (id: string, patch: Partial<ViewerItem>) => {
  const { items } = useViewerStore.getState()
  const at = items.findIndex((item) => item.id === id)
  if (at < 0) {
    return
  }
  const next = items.slice()
  next[at] = { ...next[at], ...patch }
  useViewerStore.setState({ items: next })
}

/**
 * APK 壳的回抛入口：壳侧（MainActivity）遇到 blob: / data: / content: 这类只在页面内有效的地址时，
 * 不再交给系统 Intent，而是把地址送回这里 → 内置查看器。
 * 老产物没有这个钩子时壳侧只会给一句说明性提示，不会出现「打不开」那种死胡同。
 */
if (typeof window !== 'undefined') {
  window.__dsOpenFromShell = (url: string, name?: string, mime?: string) => {
    openUrlViewer(url, name || undefined, mime || undefined)
  }
}

/** 带 fileId 的条目：异步把原件读成可渲染地址（失败标成 missing，绝不弹死胡同提示） */
const hydrateAsync = (items: ViewerItem[]) => {
  const mine = ++generation
  for (const item of items) {
    if (!item.fileId || item.url) {
      continue
    }
    const id = item.fileId
    void loadFile(id)
      .then((blob) => {
        if (mine !== generation || !isViewerOpen()) {
          return
        }
        if (!blob) {
          patchItem(item.id, { missing: true })
          return
        }
        const url = URL.createObjectURL(blob)
        if (mine !== generation || !isViewerOpen()) {
          URL.revokeObjectURL(url)
          return
        }
        patchItem(item.id, {
          url,
          owned: true,
          missing: false,
          mimeType: item.mimeType || blob.type,
          size: item.size || blob.size,
        })
      })
      .catch(() => {
        if (mine === generation) {
          patchItem(item.id, { missing: true })
        }
      })
  }
}

/** 打开一批目标（会先关掉上一批） */
export const openViewer = (items: ViewerItem[], index = 0) => {
  if (items.length === 0) {
    return
  }
  revokeAll(useViewerStore.getState().items)
  const clamped = Math.max(0, Math.min(items.length - 1, index))
  useViewerStore.setState({ items, index: clamped })
  hydrateAsync(items)
}

/** 消息 / 导入历史里的附件：整批一起开，图片可以左右切换 */
export const openAttachmentViewer = (files: FileAttachment[], index: number) => {
  openViewer(
    files.map((file) => ({
      id: file.id,
      name: file.name,
      url: '',
      mimeType: file.mimeType,
      size: file.size,
      kind: viewerKindOf({ name: file.name, mimeType: file.mimeType, isImage: file.isImage }),
      fileId: file.id,
      owned: false,
      missing: false,
    })),
    index
  )
}

/** 输入框草稿附件：原件就是手里的 File，地址当场就有 */
export const openDraftViewer = (items: DraftAttachment[], index: number) => {
  openViewer(
    items.map((item) => {
      const mime = item.file.type || ''
      return {
        blob: item.file,
        id: item.id,
        name: item.file.name,
        url: item.previewUrl ?? URL.createObjectURL(item.file),
        mimeType: mime,
        size: item.file.size,
        kind: viewerKindOf({
          name: item.file.name,
          mimeType: mime,
          isImage: item.isImage || mime.startsWith('image/'),
        }),
        owned: !item.previewUrl,
        missing: false,
      }
    }),
    index
  )
}

/** 只有一个地址的场合（Markdown 图片链接、壳侧回抛的 blob:/data:/content:） */
export const openUrlViewer = (url: string, name?: string, mimeType?: string) => {
  if (!url) {
    return
  }
  const shown = name || viewerNameFromUrl(url)
  openViewer([
    {
      id: url,
      name: shown,
      url,
      mimeType: mimeType ?? '',
      size: 0,
      kind: viewerKindOf({ name: shown, mimeType: mimeType ?? '', url }),
      owned: false,
      missing: false,
    },
  ])
}

/**
 * 取原件字节（保存 / 交给其他应用时用）。
 * 优先走 IndexedDB 原件，其次用已生成的地址取 —— 拿不到就返回 undefined，界面显示读不到原件。
 */
export const viewerBlobOf = async (item: ViewerItem): Promise<Blob | undefined> => {
  if (item.blob) {
    return item.blob
  }
  if (item.fileId) {
    const stored = await loadFile(item.fileId)
    if (stored) {
      return stored
    }
  }
  if (!item.url) {
    return undefined
  }
  try {
    return await (await fetch(item.url)).blob()
  } catch {
    return undefined
  }
}
