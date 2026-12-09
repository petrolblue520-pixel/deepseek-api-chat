import clsx from 'clsx'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../../i18n/index.js'
import { useDismiss } from '../../base/anchored.js'
import { IconCloseOutline16 } from '../../base/icons.js'
import { showToast } from '../../base/toastState.js'
import {
  MIN_CROP_SIZE,
  clampRect,
  fitDisplay,
  fullFrame,
  moveRect,
  normalizeSteps,
  resizeRect,
  rotatedSize,
  type Handle,
  type PhotoEditIntent,
  type Rect,
  type Size,
} from './geometry.js'
import { IconPhotoEditReset20, IconPhotoEditRotate20 } from './editorIcons.js'
import styles from './PhotoEditor.module.css'

/** 8 个把手（顺序只决定 DOM 顺序，命中看 data-handle） */
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** 一次拖拽的起点：记下起手时的框，位移按「总位移」算而不是逐帧累加，避免漂移 */
type Drag = { handle: Handle | 'move'; startX: number; startY: number; origin: Rect }

/**
 * 编辑层交给调用方的东西：原件 + 编辑意图。
 *
 * **这里不再画布编码**：点「确定」只交出意图就关面板，绘制与编码在缓冲区那条并发限 1 的
 * 队列里做（用户真机反馈「点确认后会卡顿好几秒」，卡的就是原来在这里 await canvas.toBlob）。
 * intent 为 null 表示"没得编辑"（比如原件就解不开），缓冲区那边只做过闸与尺寸处理。
 */
export type PhotoEditResult = { file: File; intent: PhotoEditIntent | null }

/**
 * 拍照入口的裁剪编辑器：矩形裁剪 + 每次逆时针 90° 的旋转。
 *
 * - 只在**拍照**这条路上出现（相册 / 文件 / 粘贴 / 拖拽走原来的 acceptImages，不弹这里）；
 * - 确认 = 交出编辑后的 File（名字与修改时间沿用原件，附件卡上看不出被裁过）；
 * - 取消（×）= 丢弃这张照片；解码或画布出错 = 把**原文件**交回去并提示，绝不吞照片；
 * - 界面里的「旋转」是**画面转、裁剪框在屏幕上不动**（只按新的显示盒子重新夹一次），
 *   连点 4 次回到原状态；要看「还原」把框退回整幅。
 */
export const PhotoEditor = memo(function PhotoEditor({
  file,
  onDone,
  onCancel,
}: {
  file: File
  /** 编辑完成（或失败退回原图）：交出原件 + 编辑意图，调用方负责排进本机图片流水线 */
  onDone: (result: PhotoEditResult) => void
  /** 取消：这张照片直接丢弃 */
  onCancel: () => void
}) {
  const t = useTranslate()
  const panelRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const [url] = useState(() => URL.createObjectURL(file))
  const [decoded, setDecoded] = useState<Size | null>(null)
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 })
  const [steps, setSteps] = useState(0)
  /** null = 用户还没动过框（整幅）；之后是**显示坐标**里的裁剪框 */
  const [crop, setCrop] = useState<Rect | null>(null)
  const [busy, setBusy] = useState(false)

  // 遮罩一挂上就把焦点收进面板：Tab 与 Esc 都留在编辑层，不跑回底下的应用
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])
  // 临时地址随组件卸载回收（确认、取消、失败退回都会走到这一步）
  useEffect(() => {
    return () => URL.revokeObjectURL(url)
  }, [url])
  // Esc 取消；面板铺满视口，所以「点外面」这条分支实际不会命中（不误丢照片）
  useDismiss(true, [panelRef], onCancel, { captureEscape: true })

  // 舞台尺寸：旋转、转屏、软键盘收起都靠它重算；量不到（0）就不出裁剪框，免得画出一个 0 尺寸的框
  useLayoutEffect(() => {
    const node = stageRef.current
    if (!node) {
      return
    }
    // clientWidth 含 padding，要减掉才是照片真能占的空间（内边距是给「压暗区」留的呼吸位）
    const update = () => {
      const style = window.getComputedStyle(node)
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      setStage({
        width: Math.max(0, node.clientWidth - padX),
        height: Math.max(0, node.clientHeight - padY),
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  /**
   * 保险：极少数内核时机下 onLoad 不会来（图片在监听挂上前就解码完了），挂载后的下一帧补读一次。
   * 真需要时间解码的大图仍走 onLoad；这条只是兜住「永久卡在没读出来」那种等于丢照片的情况。
   */
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const image = imageRef.current
      if (image !== null && image.complete && image.naturalWidth > 0) {
        setDecoded({ width: image.naturalWidth, height: image.naturalHeight })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [])

  const measured = stage.width > 0 && stage.height > 0
  const ready = decoded !== null && measured
  /** 显示盒子：旋转后的图像像素等比塞进舞台；裁剪坐标系就是它 */
  const box: Size = ready
    ? fitDisplay(rotatedSize(decoded.width, decoded.height, steps), stage)
    : { width: 0, height: 0 }
  const bounds = fullFrame(box)
  /**
   * 裁剪框每次渲染现夹一次（不写回 state）：旋转与舞台变化后自动回到界内，也不引发第二次渲染。
   * 下限给 1 而不是 MIN_CROP_SIZE：这里只许把框**往里收**，绝不因为重夹而把用户框好的范围放大
   * （最小边长只在 resizeRect 那条路上说话，旋转与平移都不该改尺寸）。
   */
  const cropRect = ready ? (crop ? clampRect(crop, bounds, 1) : bounds) : null
  const step = normalizeSteps(steps)
  const odd = step % 2 === 1
  /** 图片自己的 CSS 尺寸：转 90° 后它的外框正好盖住显示盒子，所以奇数步把盒子宽高对调 */
  const imageSize: Size = odd
    ? { width: box.height, height: box.width }
    : { width: box.width, height: box.height }
  const dirty = steps !== 0 || crop !== null

  /** 失败退回：编辑坏掉也不能让照片消失，原件照旧走原流程 */
  const fallbackToOriginal = useCallback(() => {
    showToast({ type: 'error', key: 'photoEditFailed' })
    // 编不动也不能让照片消失：原件交回去，intent=null 让缓冲区只过闸、不再动它
    onDone({ file, intent: null })
  }, [file, onDone])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (cropRect === null || busy) {
      return
    }
    const raw = (event.target as HTMLElement).dataset.handle
    const handle = HANDLES.includes(raw as Handle) ? (raw as Handle) : null
    // .surface 铺满显示盒子且与 box 同尺寸，所以 clientX/Y 减掉左上角就是显示坐标
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    // 8 个像素的容差：框边线上的手指也算「在框里」
    const insideFrame =
      handle !== null ||
      (px >= cropRect.x - 8 &&
        px <= cropRect.x + cropRect.w + 8 &&
        py >= cropRect.y - 8 &&
        py <= cropRect.y + cropRect.h + 8)
    // 框外的空白处按下不动：免得随手一划就把框甩到边上
    if (!insideFrame) {
      return
    }
    dragRef.current = {
      handle: handle ?? 'move',
      startX: event.clientX,
      startY: event.clientY,
      origin: cropRect,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件或指针已失效：不影响拖动本身
    }
    event.preventDefault()
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === null) {
      return
    }
    const delta = { x: event.clientX - drag.startX, y: event.clientY - drag.startY }
    setCrop(
      drag.handle === 'move'
        ? moveRect(drag.origin, delta, bounds)
        : resizeRect(drag.origin, drag.handle, delta, bounds, MIN_CROP_SIZE)
    )
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current === null) {
      return
    }
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // 指针已经自己释放了，忽略
    }
  }

  const confirm = () => {
    if (cropRect === null || busy || decoded === null) {
      return
    }
    // 点击回调里只做一件事：交出编辑意图，面板当场关掉。
    // 绘制与 JPEG 编码挪到 services/chat/pickedImage.ts 那条串行队列里 —— 用户口径的
    // 「点了确定卡好几秒」就是原来在这里等 canvas.toBlob。
    setBusy(true)
    onDone({ file, intent: { crop: cropRect, display: box, steps } })
  }

  return createPortal(
    <div
      ref={panelRef}
      tabIndex={-1}
      className={clsx(styles.root, busy && styles.busy)}
      role="dialog"
      aria-modal="true"
      aria-label={t('photoEditTitle')}
      data-photo-editor="root"
      data-steps={steps}
      data-ready={decoded ? '1' : '0'}
    >
      <div className={styles.topBar}>
        {/* 左上角 ×：丢弃这张照片（不裁也不删，就是不要了） */}
        <button
          type="button"
          className={styles.close}
          aria-label={t('cancel')}
          data-editor-action="cancel"
          disabled={busy}
          onClick={onCancel}
        >
          <IconCloseOutline16 />
        </button>
        <button
          type="button"
          className={styles.tool}
          aria-label={t('photoEditReset')}
          data-editor-action="reset"
          disabled={busy || !dirty}
          onClick={() => {
            setSteps(0)
            setCrop(null)
          }}
        >
          <IconPhotoEditReset20 />
          <span>{t('photoEditReset')}</span>
        </button>
        <div className={styles.spacer} />
        {/* 每点一次**逆时针** 90°，可以无限点；裁剪框在屏幕上不动，只重新夹进新盒子 */}
        <button
          type="button"
          className={styles.tool}
          aria-label={t('photoEditRotate')}
          data-editor-action="rotate"
          disabled={busy}
          onClick={() => setSteps((value) => value + 1)}
        >
          <IconPhotoEditRotate20 />
          <span>{t('photoEditRotate')}</span>
        </button>
      </div>
      <div ref={stageRef} className={styles.stage}>
        {/* 显示与导出用的是同一个 img：EXIF 方向由内核的 image-orientation 就地转正，
            drawImage 看到的和屏幕上看到的是同一份位图，所以所见即所得 */}
        <img
          ref={imageRef}
          className={styles.image}
          src={url}
          alt=""
          draggable={false}
          data-photo-editor="image"
          data-natural={decoded ? decoded.width + 'x' + decoded.height : ''}
          style={{
            // 解码前不给尺寸：给 0×0 会让某些内核干脆不解码，auto 最稳
            width: decoded ? imageSize.width : undefined,
            height: decoded ? imageSize.height : undefined,
            // CSS 正角是顺时针，所以「逆时针 steps 个 90°」写成负角度
            transform: 'translate(-50%, -50%) rotate(' + -90 * step + 'deg)',
            visibility: decoded ? 'visible' : 'hidden',
          }}
          onLoad={(event) =>
            setDecoded({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          onError={fallbackToOriginal}
        />
        {cropRect ? (
          <div
            className={styles.photo}
            style={{ width: box.width, height: box.height }}
            data-photo-editor="box"
            data-display={box.width + 'x' + box.height}
          >
            <div
              className={styles.surface}
              data-photo-editor="surface"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={endDrag}
              onContextMenu={(event) => event.preventDefault()}
            >
              <div
                className={styles.frame}
                style={{ left: cropRect.x, top: cropRect.y, width: cropRect.w, height: cropRect.h }}
                data-photo-editor="crop"
                data-crop={
                  Math.round(cropRect.x) +
                  ',' +
                  Math.round(cropRect.y) +
                  ',' +
                  Math.round(cropRect.w) +
                  ',' +
                  Math.round(cropRect.h)
                }
              >
                <div
                  className={clsx(styles.gridLine, styles.gridV)}
                  style={{ left: '33.333%' }}
                  aria-hidden
                />
                <div
                  className={clsx(styles.gridLine, styles.gridV)}
                  style={{ left: '66.666%' }}
                  aria-hidden
                />
                <div
                  className={clsx(styles.gridLine, styles.gridH)}
                  style={{ top: '33.333%' }}
                  aria-hidden
                />
                <div
                  className={clsx(styles.gridLine, styles.gridH)}
                  style={{ top: '66.666%' }}
                  aria-hidden
                />
                {HANDLES.map((handle) => (
                  <div key={handle} className={styles.handle} data-handle={handle} aria-hidden />
                ))}
              </div>
            </div>
          </div>
        ) : (
          // 解码或测量还没到位：只给一句「在准备了」，不显示操作提示，免得让人以为已经能拖
          <div className={styles.loading}>{t('photoEditLoading')}</div>
        )}
      </div>
      <div className={styles.bottomBar}>
        <button
          type="button"
          className={styles.confirm}
          data-editor-action="confirm"
          disabled={busy || cropRect === null}
          aria-busy={busy}
          onClick={confirm}
        >
          {t('confirm')}
        </button>
      </div>
    </div>,
    document.body
  )
})