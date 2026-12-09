import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import {
  openBlobInShell,
  saveBlobInBrowser,
  saveBlobInShell,
} from '../../services/shellBridge.js'
import {
  nextViewerIndex,
  readViewerEnv,
  stepViewerScale,
  viewerActionsFor,
  viewerFallbackReasonKey,
  viewerMetaText,
  viewerModeFor,
  type ViewerEnv,
} from '../../services/viewer/viewerTargets.js'
import { showToast } from '../base/toastState.js'
import {
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconDownloadOutline16,
  IconRightUpOutline14,
} from '../base/icons.js'
import { FileIcon } from '../files/FileIcon.js'
import { closeViewer, stepViewer, useViewerStore, viewerBlobOf, type ViewerItem } from './viewerState.js'
import styles from './ViewerOverlay.module.css'

/** 文本预览的显示上限：再多就只给开头（完整原件仍可保存） */
const TEXT_PREVIEW_LIMIT = 200_000

const mimeForItem = (item: ViewerItem) =>
  item.mimeType || 'application/octet-stream'

/** 保存：APK 内走原生保存框，浏览器里用临时地址点下载 */
const saveItem = async (item: ViewerItem) => {
  const blob = await viewerBlobOf(item)
  if (!blob) {
    showToast({ type: 'error', key: 'viewerLoadFailed' })
    return
  }
  const shell = await saveBlobInShell(item.name, mimeForItem(item), blob)
  if (shell === null) {
    saveBlobInBrowser(item.name, blob)
    return
  }
  if (!shell.ok) {
    showToast({ type: 'error', key: shell.key, params: shell.params })
  }
}

/** 交给其他应用（只有 APK 壳里有这座桥） */
const openItemElsewhere = async (item: ViewerItem) => {
  const blob = await viewerBlobOf(item)
  if (!blob) {
    showToast({ type: 'error', key: 'viewerLoadFailed' })
    return
  }
  const result = await openBlobInShell(item.name, mimeForItem(item), blob)
  if ('hasShell' in result) {
    showToast({ key: 'viewerNoExternalApp' })
    return
  }
  if (!result.ok) {
    showToast({ type: 'error', key: result.key, params: result.params })
  }
}

/**
 * 图片查看层：整屏 contain 显示（长图整张可见、不裁切），
 * 支持按钮 / 滚轮 / 双指缩放、拖动看局部、双击快速缩放。
 * 缩放与位移都写回 \<img> 的 data-* 上，便于机器读数（不靠肉眼判断）。
 */
const ImageViewer = ({ item }: { item: ViewerItem }) => {
  const t = useTranslate()
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [panning, setPanning] = useState(false)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const scaleRef = useRef(1)
  scaleRef.current = scale
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ distance: number; scale: number } | null>(null)

  const reset = useCallback(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
    pinch.current = null
  }, [])

  // 换到下一张时回到「整张可见」
  useEffect(reset, [item.id, reset])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === '+' || event.key === '=') {
        setScale((value) => stepViewerScale(value, 1))
      } else if (event.key === '-' || event.key === '_') {
        setScale((value) => stepViewerScale(value, -1))
      } else if (event.key === '0') {
        reset()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [reset])

  const twoPointerDistance = () => {
    const [first, second] = [...pointers.current.values()]
    if (!first || !second) {
      return 0
    }
    return Math.hypot(second.x - first.x, second.y - first.y)
  }

  return (
    <div
      className={styles.pane}
      data-viewer="pane"
      data-viewer-mode="image"
      onPointerDown={(event) => {
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // 指针已经失效（或合成事件）时忽略：不影响拖动与缩放本身
        }
        if (pointers.current.size === 2) {
          pinch.current = { distance: twoPointerDistance(), scale: scaleRef.current }
        }
      }}
      onPointerMove={(event) => {
        const previous = pointers.current.get(event.pointerId)
        if (!previous) {
          return
        }
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (pointers.current.size >= 2 && pinch.current) {
          const distance = twoPointerDistance()
          if (distance > 0 && pinch.current.distance > 0) {
            setScale(
              Math.min(8, Math.max(1, (pinch.current.scale * distance) / pinch.current.distance))
            )
          }
          return
        }
        if (scaleRef.current > 1) {
          setPanning(true)
          setOffset((value) => ({
            x: value.x + event.clientX - previous.x,
            y: value.y + event.clientY - previous.y,
          }))
        }
      }}
      onPointerUp={(event) => {
        pointers.current.delete(event.pointerId)
        if (pointers.current.size < 2) {
          pinch.current = null
        }
        setPanning(false)
      }}
      onPointerCancel={(event) => {
        pointers.current.delete(event.pointerId)
        pinch.current = null
        setPanning(false)
      }}
      onWheel={(event) => {
        setScale((value) => stepViewerScale(value, event.deltaY < 0 ? 1 : -1))
      }}
      onClick={(event) => {
        // 点图片以外的空白 = 关闭
        if (event.target === event.currentTarget) {
          closeViewer()
        }
      }}
    >
      {item.url ? (
        <img
          className={clsx(styles.image, panning && styles.imagePanning)}
          src={item.url}
          alt={item.name}
          draggable={false}
          data-viewer="image"
          data-scale={scale.toFixed(3)}
          data-offset-x={Math.round(offset.x)}
          data-offset-y={Math.round(offset.y)}
          data-natural-width={natural?.width ?? 0}
          data-natural-height={natural?.height ?? 0}
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
          onDoubleClick={() => {
            if (scaleRef.current > 1) {
              reset()
            } else {
              setScale(2.5)
            }
          }}
        />
      ) : (
        <div className={styles.status}>
          <span className={styles.spinner} />
          <span>{item.missing ? t('viewerReasonMissing') : t('viewerLoading')}</span>
        </div>
      )}
      {item.url ? (
        <div className={styles.hint} data-viewer="hint">
          {scale > 1
            ? `${Math.round(scale * 100)}% · ${t('viewerPinchHint')}`
            : (natural ? `${natural.width}×${natural.height} · ` : '') + t('viewerPinchHint')}
        </div>
      ) : null}
    </div>
  )
}

/** 文本类：读成文本显示；原件读不到就走降级面板，绝不弹死胡同提示 */
const TextViewer = ({ item, onFailed }: { item: ViewerItem; onFailed: () => void }) => {
  const t = useTranslate()
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'ready'; text: string; truncated: boolean } | { kind: 'error' }
  >({ kind: 'loading' })

  useEffect(() => {
    let cancelled = false
    setState({ kind: 'loading' })
    void (async () => {
      const blob = await viewerBlobOf(item)
      if (cancelled) {
        return
      }
      if (!blob) {
        setState({ kind: 'error' })
        onFailed()
        return
      }
      try {
        const all = await blob.text()
        const truncated = all.length > TEXT_PREVIEW_LIMIT
        setState({
          kind: 'ready',
          text: truncated ? all.slice(0, TEXT_PREVIEW_LIMIT) : all,
          truncated,
        })
      } catch {
        setState({ kind: 'error' })
        onFailed()
      }
    })()
    return () => {
      cancelled = true
    }
  }, [item, onFailed])

  if (state.kind === 'loading') {
    return (
      <div className={clsx(styles.pane, styles.status)} data-viewer="pane" data-viewer-mode="text">
        <span className={styles.spinner} />
        <span>{t('viewerLoading')}</span>
      </div>
    )
  }
  if (state.kind === 'error') {
    return null
  }
  return (
    <pre className={styles.text} data-viewer="text" tabIndex={0}>
      {state.truncated ? (
        <span className={styles.textNote}>
          {t('viewerTextTruncated', { size: formatSize(TEXT_PREVIEW_LIMIT) })}
        </span>
      ) : null}
      {state.text}
    </pre>
  )
}

/** 降级面板：明确写出「为什么这里看不了」，并给出用其他应用打开 / 保存到本机两条活路 */
const FallbackViewer = ({ item, env }: { item: ViewerItem; env: ViewerEnv }) => {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const actions = viewerActionsFor(env)
  const reason = item.missing
    ? t('viewerReasonMissing')
    : !item.url
      ? t('viewerLoading')
      : t(viewerFallbackReasonKey(item.kind, env))
  const ext = getExtension(item.name)

  return (
    <div
      className={styles.fallback}
      data-viewer="fallback"
      data-viewer-kind={item.kind}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          closeViewer()
        }
      }}
    >
      <div className={styles.fallbackIcon}>
        <FileIcon ext={ext} />
      </div>
      <div className={styles.fallbackName}>{item.name}</div>
      <div className={styles.fallbackMeta} data-viewer="meta">
        {viewerMetaText({
          ext,
          sizeText: item.size > 0 ? formatSize(item.size) : '',
        }) || item.mimeType}
      </div>
      <p className={styles.fallbackReason} data-viewer="reason">
        {reason}
      </p>
      <div className={styles.fallbackActions}>
        {actions.includes('openWith') ? (
          <button
            type="button"
            className={clsx(styles.fallbackButton, styles.fallbackPrimary)}
            data-viewer="open-with"
            disabled={busy || !item.url}
            onClick={() => {
              setBusy(true)
              void openItemElsewhere(item).finally(() => setBusy(false))
            }}
          >
            <IconRightUpOutline14 />
            {t('viewerOpenWith')}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.fallbackButton}
          data-viewer="save"
          disabled={busy || item.missing}
          onClick={() => {
            setBusy(true)
            void saveItem(item).finally(() => setBusy(false))
          }}
        >
          <IconDownloadOutline16 />
          {t('viewerSave')}
        </button>
      </div>
      {!item.missing ? <div className={styles.fallbackNote}>{t('viewerFallbackNote')}</div> : null}
    </div>
  )
}

/** 一个目标的完整外壳：顶部信息栏 + 按内容类型选出来的内容区 */
const ViewerFrame = ({ item, index, total }: { item: ViewerItem; index: number; total: number }) => {
  const t = useTranslate()
  const envRef = useRef<ViewerEnv | null>(null)
  if (envRef.current === null) {
    envRef.current = readViewerEnv()
  }
  const env = envRef.current
  const [textFailed, setTextFailed] = useState(false)
  useEffect(() => setTextFailed(false), [item.id])
  const mode = textFailed ? 'fallback' : viewerModeFor(item.kind, env)
  // Esc 关闭、左右切换（桌面键盘；触屏用顶栏与遮罩）
  const onKeyDown = (event: { key: string }) => {
    if (event.key === 'Escape') {
      closeViewer()
    } else if (event.key === 'ArrowLeft') {
      stepViewer(-1)
    } else if (event.key === 'ArrowRight') {
      stepViewer(1)
    }
  }

  // 焦点常常还在触发打开的按钮上，所以键盘挂在 window 上（Esc / ← →）
  useEffect(() => {
    const onWindowKey = (event: KeyboardEvent) => {
      onKeyDown(event)
    }
    window.addEventListener('keydown', onWindowKey)
    return () => window.removeEventListener('keydown', onWindowKey)
  }, [])

  return (
    <div
      className={styles.root}
      data-viewer="root"
      role="dialog"
      aria-modal="true"
      aria-label={t('viewerTitle')}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => event.target === event.currentTarget && closeViewer()}
    >
      <div className={styles.bar} data-viewer="bar">
        <div className={styles.barMain}>
          <div className={styles.name} data-viewer="name">
            {item.name}
          </div>
          <div className={styles.meta}>
            {viewerMetaText({
              ext: getExtension(item.name),
              sizeText: item.size > 0 ? formatSize(item.size) : '',
              index,
              total,
            }) || item.kind}
          </div>
        </div>
        {total > 1 ? (
          <>
            <button
              type="button"
              className={styles.tool}
              data-viewer="prev"
              aria-label={t('viewerPrev')}
              onClick={() => stepViewer(-1)}
            >
              <IconChevronRightOutline14 />
            </button>
            <button
              type="button"
              className={styles.tool}
              data-viewer="next"
              aria-label={t('viewerNext')}
              onClick={() => stepViewer(1)}
            >
              <IconChevronRightOutline14 />
            </button>
          </>
        ) : null}
        <button
          type="button"
          className={styles.tool}
          data-viewer="save-top"
          aria-label={t('viewerSave')}
          onClick={() => void saveItem(item)}
        >
          <IconDownloadOutline16 />
        </button>
        <button
          type="button"
          className={styles.tool}
          data-viewer="close"
          aria-label={t('close')}
          onClick={closeViewer}
        >
          <IconCloseOutline16 />
        </button>
      </div>

      {mode === 'image' ? <ImageViewer item={item} /> : null}
      {mode === 'pdfInline' ? (
        <div className={styles.pane} data-viewer="pane" data-viewer-mode="pdfInline">
          {item.url ? (
            <iframe
              className={styles.frame}
              src={item.url}
              title={item.name}
              data-viewer="pdf"
            />
          ) : (
            <div className={styles.status}>
              <span className={styles.spinner} />
              <span>{item.missing ? t('viewerReasonMissing') : t('viewerLoading')}</span>
            </div>
          )}
        </div>
      ) : null}
      {mode === 'text' ? <TextViewer item={item} onFailed={() => setTextFailed(true)} /> : null}
      {mode === 'fallback' ? <FallbackViewer item={item} env={env} /> : null}
    </div>
  )
}

/**
 * 内置查看器的挂载点：整个应用只挂一处，任何入口（消息附件、草稿卡、Markdown 图片链接、
 * 壳侧回抛的地址）都只需要把目标交给 viewerState。
 */
export const ViewerOverlay = () => {
  const items = useViewerStore((state) => state.items)
  const index = useViewerStore((state) => state.index)
  if (items.length === 0) {
    return null
  }
  const at = nextViewerIndex(index, 0, items.length)
  return <ViewerFrame key={items[at].id} item={items[at]} index={at} total={items.length} />
}
