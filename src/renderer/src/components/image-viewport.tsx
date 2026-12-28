import { Maximize2, Minus, Plus } from 'lucide-react'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { useImageViewport } from '../lib/image-viewport'
import { Button } from './ui/button'

export function ZoomControls({
  label,
  canZoomOut = true,
  canZoomIn = true,
  onZoomOut,
  onReset,
  onZoomIn,
  className
}: {
  label: string
  canZoomOut?: boolean
  canZoomIn?: boolean
  onZoomOut: () => void
  onReset: () => void
  onZoomIn: () => void
  className?: string
}): React.JSX.Element {
  const t = useT()
  return (
    <div
      className={cn(
        'flex items-center gap-0.5 rounded-full border border-line bg-paper/85 p-1 shadow-sm backdrop-blur',
        className
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Button
        size="icon"
        variant="ghost"
        className="size-7 rounded-full"
        disabled={!canZoomOut}
        aria-label={t('ui.zoomOut')}
        title={t('ui.zoomOut')}
        onClick={onZoomOut}
      >
        <Minus size={14} />
      </Button>
      <button
        type="button"
        aria-label={`${t('ui.inpaintFitToView')} (${label})`}
        className="min-w-12 rounded px-1 font-mono text-[11px] tabular-nums text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
        title={t('ui.inpaintFitToView')}
        onClick={onReset}
      >
        {label}
      </button>
      <Button
        size="icon"
        variant="ghost"
        className="size-7 rounded-full"
        disabled={!canZoomIn}
        aria-label={t('ui.zoomIn')}
        title={t('ui.zoomIn')}
        onClick={onZoomIn}
      >
        <Plus size={14} />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="size-7 rounded-full"
        aria-label={t('ui.inpaintFitToView')}
        title={t('ui.inpaintFitToView')}
        onClick={onReset}
      >
        <Maximize2 size={13} />
      </Button>
    </div>
  )
}

export function ZoomableImageStage({
  src,
  width,
  height,
  children,
  className
}: {
  src: string
  width: number
  height: number
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const {
    viewportRef,
    frameStyle,
    zoomLabel,
    canZoomIn,
    canZoomOut,
    zoomIn,
    zoomOut,
    resetView,
    beginPan,
    movePan,
    endPan,
    panning,
    spaceHeld
  } = useImageViewport(width, height, 16, { oneFingerPan: true })
  return (
    <div
      ref={viewportRef}
      className={cn(
        'absolute inset-0 touch-none overflow-hidden',
        panning ? 'cursor-grabbing' : spaceHeld ? 'cursor-grab' : 'cursor-default',
        className
      )}
      onPointerDown={beginPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onLostPointerCapture={endPan}
      onDoubleClick={resetView}
    >
      <div className="pointer-events-none absolute will-change-transform" style={frameStyle}>
        <img src={src} className="h-full w-full select-none object-fill" draggable={false} alt="" />
      </div>
      <ZoomControls
        className="absolute right-3 top-3 z-20"
        label={zoomLabel}
        canZoomOut={canZoomOut}
        canZoomIn={canZoomIn}
        onZoomOut={zoomOut}
        onReset={resetView}
        onZoomIn={zoomIn}
      />
      {children}
    </div>
  )
}
