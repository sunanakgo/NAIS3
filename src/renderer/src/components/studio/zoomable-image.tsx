import { Minus, Plus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../lib/i18n'
import { useElementResize, type ElementSize } from '../../lib/use-element-size'
import type { ImageZoom, ZoomPane } from '../../lib/use-image-zoom'
import { cn } from '../../lib/utils'
import {
  clampView,
  containSize,
  detailZoom,
  FIT_VIEW,
  MIN_ZOOM,
  panBy,
  viewTransform,
  zoomAt,
  type ZoomView
} from '../../lib/zoom-view'
import { ImageContextMenu } from '../image-context-menu'

const LINE_HEIGHT = 16

/**
 * 휠로 확대하고 끌어서 옮기는 이미지. 더블클릭하면 맞춤과 실제 크기를 오간다.
 * 확대 상태는 바깥에서 받으므로 비교할 때 두 그림이 같은 곳을 함께 비춘다.
 */
export function ZoomableImage({
  src,
  alt,
  zoom,
  primary = true,
  menuPath,
  className,
  onLoad,
  onError
}: {
  src: string
  alt: string
  zoom: ImageZoom
  /** 배율 표시와 버튼의 기준이 되는 칸 */
  primary?: boolean
  /** 우클릭 메뉴를 붙일 파일 */
  menuPath?: string
  className?: string
  onLoad?: (size: ElementSize) => void
  onError?: () => void
}): React.JSX.Element {
  const { view, animate, update, setPane } = zoom
  const paneRef = useRef<HTMLDivElement>(null)
  const [pane, setLocalPane] = useState<ZoomPane | null>(null)
  const [natural, setNatural] = useState<ElementSize | null>(null)
  const drag = useRef<{ id: number; x: number; y: number; view: ZoomView } | null>(null)
  const [dragging, setDragging] = useState(false)

  // 칸과 배율을 같은 리사이즈 알림에서 갱신해, 렌더 뒤 부모를 한 번 더 그리지 않는다.
  const measure = useCallback(
    (box: ElementSize) => {
      if (!natural) return
      const fitted = containSize(box, natural)
      const next =
        fitted.width > 0
          ? { box, fitted, pixelZoom: natural.width / (fitted.width * window.devicePixelRatio) }
          : null
      setLocalPane(next)
      if (primary) setPane(next)
    },
    [natural, primary, setPane]
  )
  useElementResize(paneRef, measure)

  useEffect(() => {
    if (!primary) return
    return () => setPane(null)
  }, [primary, setPane])

  // React의 onWheel은 passive라 페이지 확대를 막지 못한다
  useEffect(() => {
    const element = paneRef.current
    if (!element || !pane) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const point = pointFromCenter(element, e)
      const unit = e.deltaMode === 1 ? LINE_HEIGHT : e.deltaMode === 2 ? pane.box.height : 1
      // 터치패드 벌리기는 Ctrl이 붙은 잔걸음으로 온다
      const factor = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015))
      update((from) => zoomAt(from, from.zoom * factor, pane.box, pane.fitted, point))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [pane, update])

  const shown = pane ? clampView(view, pane.box, pane.fitted) : FIT_VIEW
  const zoomed = shown.zoom > MIN_ZOOM
  const endDrag = (e: React.PointerEvent): void => {
    if (drag.current?.id !== e.pointerId) return
    drag.current = null
    setDragging(false)
  }

  // 맞춤 상태에서는 칸의 크기가 바뀌어도 원본과 우클릭 메뉴를 다시 만들 필요가 없다.
  const transform = pane ? viewTransform(shown, pane.fitted) : undefined
  const content = useMemo(() => {
    const image = (
      <img
        src={src}
        alt={alt}
        draggable={false}
        className={cn(
          'h-full w-full select-none rounded-md object-contain',
          animate && 'transition-transform duration-150 ease-out motion-reduce:transition-none'
        )}
        style={{ transform }}
        onLoad={(e) => {
          const { naturalWidth: width, naturalHeight: height } = e.currentTarget
          if (width <= 0 || height <= 0) return
          setNatural({ width, height })
          onLoad?.({ width, height })
        }}
        onError={onError}
      />
    )
    return menuPath ? <ImageContextMenu filePath={menuPath}>{image}</ImageContextMenu> : image
  }, [src, alt, animate, transform, onLoad, onError, menuPath])
  return (
    <div
      ref={paneRef}
      className={cn(
        'min-h-0 min-w-0',
        zoomed && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        zoomed && 'touch-none',
        className
      )}
      onPointerDown={(e) => {
        if (!zoomed || drag.current || (e.button !== 0 && e.button !== 1)) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, view: shown }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        const start = drag.current
        if (!pane || start?.id !== e.pointerId) return
        update(() =>
          panBy(start.view, e.clientX - start.x, e.clientY - start.y, pane.box, pane.fitted)
        )
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={(e) => {
        if (!pane) return
        const point = pointFromCenter(e.currentTarget, e)
        const target = zoomed ? MIN_ZOOM : detailZoom(pane.pixelZoom)
        update((from) => zoomAt(from, target, pane.box, pane.fitted, point), true)
      }}
    >
      {content}
    </div>
  )
}

function pointFromCenter(
  element: Element,
  e: { clientX: number; clientY: number }
): { x: number; y: number } {
  const rect = element.getBoundingClientRect()
  return {
    x: e.clientX - rect.left - rect.width / 2,
    y: e.clientY - rect.top - rect.height / 2
  }
}

/** 지금 배율과 확대·축소 버튼. 숫자를 누르면 맞춤과 실제 크기를 오간다 */
export function ZoomControls({
  zoom,
  compact,
  className
}: {
  zoom: ImageZoom
  /** 자리가 좁으면 숫자 버튼만 — 휠과 단축키로 같은 일을 할 수 있다 */
  compact: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useT()
  if (zoom.percent === null) return null
  const target = t(
    zoom.zoomed ? 'ui.inpaintFitToView' : zoom.detailIsDouble ? 'ui.zoomIn' : 'ui.studioActualSize'
  )
  const buttonClass =
    'grid h-[28px] place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/50 aria-disabled:cursor-default aria-disabled:opacity-45'
  return (
    <div
      role="group"
      aria-label={t('ui.studioZoom')}
      className={cn('flex items-center', className)}
    >
      {!compact && (
        <button
          type="button"
          aria-label={t('ui.zoomOut')}
          aria-keyshortcuts="-"
          aria-disabled={zoom.zoomed ? undefined : true}
          title={`${t('ui.zoomOut')} (−)`}
          onClick={zoom.zoomOut}
          className={cn(buttonClass, 'w-[28px]')}
        >
          <Minus size={13} aria-hidden />
        </button>
      )}
      <button
        type="button"
        aria-label={`${zoom.percent}% — ${target}`}
        aria-keyshortcuts={zoom.zoomed ? '0' : '1'}
        title={`${target} (${zoom.zoomed ? 0 : 1})`}
        onClick={zoom.zoomed ? zoom.reset : zoom.showDetail}
        className={cn(
          buttonClass,
          'min-w-[44px] font-mono text-[11.5px] tabular-nums',
          compact && 'min-w-[32px] text-[11px]',
          zoom.zoomed && 'text-accent-ink'
        )}
      >
        {zoom.percent}%
      </button>
      {!compact && (
        <button
          type="button"
          aria-label={t('ui.zoomIn')}
          aria-keyshortcuts="+"
          aria-disabled={zoom.canZoomIn ? undefined : true}
          title={`${t('ui.zoomIn')} (+)`}
          onClick={zoom.zoomIn}
          className={cn(buttonClass, 'w-[28px]')}
        >
          <Plus size={13} aria-hidden />
        </button>
      )}
    </div>
  )
}
