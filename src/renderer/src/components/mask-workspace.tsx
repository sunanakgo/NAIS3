import type { MessageId } from '@shared/i18n'
import {
  Check,
  Circle,
  Eraser,
  Maximize2,
  PaintBucket,
  Paintbrush,
  Palette,
  Redo2,
  Scan,
  Square,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { createBrushOutlineStamp, type BrushShape, type Point } from '../lib/mask-geometry'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { askConfirm, useDialogStore } from '../stores/dialog-store'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Slider } from './ui/slider'
import { Switch } from './ui/switch'
import { useImageViewport } from '../lib/image-viewport'
import { hasOpenModal } from '../lib/modal-guard'
import { ZoomControls } from './image-viewport'

type MaskTool = 'brush' | 'erase' | 'rectangle'
type MaskPattern = 'solid' | 'diagonal' | 'crosshatch' | 'dots' | 'grid' | 'checker'
type StrokeAction = {
  type: 'stroke'
  tool: 'brush' | 'erase'
  shape: BrushShape
  size: number
  points: Point[]
}
type MaskAction =
  | StrokeAction
  | { type: 'rectangle'; start: Point; end: Point }
  | { type: 'fill' }
  | { type: 'clear' }

const MASK_COLORS = [
  '#6862d5',
  '#f2b735',
  '#c746a8',
  '#41bcc1',
  '#e54c49',
  '#46bd5c',
  '#ad62d6',
  '#e58b32',
  '#438fd1',
  '#bfba35'
]
const MASK_PATTERNS: MaskPattern[] = ['solid', 'diagonal', 'crosshatch', 'dots', 'grid', 'checker']

export function MaskWorkspace({
  imageBase64,
  width,
  height,
  initialMaskBase64,
  onConfirm,
  onCancel,
  escapeHandlerRef,
  className
}: {
  imageBase64: string
  width: number
  height: number
  initialMaskBase64?: string
  onConfirm: (maskBase64: string) => void
  onCancel: () => void
  /** Radix 대화상자 안에 둘 때: 대화상자가 Esc를 먼저 소비하므로 호스트가 이 핸들러로 넘겨준다 */
  escapeHandlerRef?: { current: (() => void) | null }
  className?: string
}): React.JSX.Element {
  const t = useT()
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
  } = useImageViewport(width, height, 24, { onPinchStart: cancelDrawing })
  const touchedKeys = useRef(new Set<string>())
  const maxBrush = Math.max(2, Math.min(512, Math.max(width, height)))
  const dataCanvas = useRef<HTMLCanvasElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement>(null)
  const cursorCanvasRef = useRef<HTMLCanvasElement>(null)
  const displayImageDataRef = useRef<{ width: number; height: number; image: ImageData } | null>(
    null
  )
  const brushStampRef = useRef<{
    size: number
    shape: BrushShape
    origin: number
    canvas: HTMLCanvasElement
  } | null>(null)
  const cursorRafRef = useRef<number | null>(null)
  const pendingCursorRef = useRef<Point | null>(null)
  const initialMask = useRef<ImageData | null>(null)
  const actions = useRef<MaskAction[]>([])
  const historyIndex = useRef(0)
  const activeStroke = useRef<StrokeAction | null>(null)
  const activeRectangle = useRef<{ start: Point; end: Point } | null>(null)
  const drawingPointer = useRef<number | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [tool, setTool] = useState<MaskTool>('brush')
  const [brushSize, setBrushSize] = useState(28)
  const [brushShape, setBrushShape] = useState<BrushShape>('round')
  const [maskColor, setMaskColor] = useState(MASK_COLORS[0])
  const [maskOpacity, setMaskOpacity] = useState(50)
  const [maskBorder, setMaskBorder] = useState(true)
  const [maskPattern, setMaskPattern] = useState<MaskPattern>('solid')

  const renderDisplay = useCallback((): void => {
    const source = dataCanvas.current
    const visible = maskCanvasRef.current
    if (!source || !visible) return
    const sourceData = source
      .getContext('2d', { willReadFrequently: true })!
      .getImageData(0, 0, width, height)
    const ctx = visible.getContext('2d')!
    let cached = displayImageDataRef.current
    if (!cached || cached.width !== width || cached.height !== height) {
      cached = { width, height, image: ctx.createImageData(width, height) }
      displayImageDataRef.current = cached
    } else {
      cached.image.data.fill(0)
    }
    const output = cached.image
    const [red, green, blue] = hexToRgb(maskColor)
    const src = sourceData.data
    const dst = output.data

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (src[i + 3] <= 20) continue
        const edge = maskBorder && isMaskEdge(src, width, height, x, y)
        const patterned = patternAt(maskPattern, x, y)
        dst[i] = edge ? 255 : red
        dst[i + 1] = edge ? 255 : green
        dst[i + 2] = edge ? 220 : blue
        dst[i + 3] = edge ? 255 : patterned ? 255 : 62
      }
    }
    ctx.putImageData(output, 0, 0)
  }, [height, maskBorder, maskColor, maskPattern, width])

  // 데이터 캔버스를 초기 마스크 + 확정 기록 + 진행 중인 획 순서로 다시 그린다.
  // 평소엔 새 동작만 덧그리므로, 획 도중에 기록이 바뀌거나 초기 마스크가 늦게 도착하면
  // 여기서 다시 맞춰야 캔버스와 기록이 어긋나지 않는다 (진행 중인 획은 기록상 맨 뒤에 붙는다)
  const replayHistory = useCallback((): void => {
    const canvas = dataCanvas.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.clearRect(0, 0, width, height)
    if (initialMask.current) ctx.putImageData(initialMask.current, 0, 0)
    for (let i = 0; i < historyIndex.current; i++)
      applyAction(ctx, actions.current[i], width, height)
    if (activeStroke.current) applyAction(ctx, activeStroke.current, width, height)
    setHistoryVersion((version) => version + 1)
  }, [height, width])

  useEffect(() => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    dataCanvas.current = canvas
    actions.current = []
    historyIndex.current = 0
    initialMask.current = null
    // Sync the React history controls after resetting the external canvas and history refs.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHistoryVersion((version) => version + 1)

    if (!initialMaskBase64) return
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (cancelled) return
      const offscreen = document.createElement('canvas')
      offscreen.width = width
      offscreen.height = height
      const offscreenContext = offscreen.getContext('2d', { willReadFrequently: true })!
      offscreenContext.drawImage(image, 0, 0, width, height)
      const source = offscreenContext.getImageData(0, 0, width, height)
      const restored = offscreenContext.createImageData(width, height)
      for (let i = 0; i < source.data.length; i += 4) {
        if (source.data[i] <= 127) continue
        restored.data[i] = 255
        restored.data[i + 1] = 255
        restored.data[i + 2] = 255
        restored.data[i + 3] = 255
      }
      initialMask.current = restored
      // 디코딩 전에 그린 획이 지워지지 않게 초기 마스크 위에 기록을 다시 쌓는다
      replayHistory()
    }
    image.src = `data:image/png;base64,${initialMaskBase64}`
    return () => {
      cancelled = true
    }
  }, [height, imageBase64, initialMaskBase64, replayHistory, width])

  useEffect(() => renderDisplay(), [historyVersion, renderDisplay])

  useEffect(
    () => () => {
      if (cursorRafRef.current !== null) cancelAnimationFrame(cursorRafRef.current)
    },
    []
  )

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.nais.invoke('settings:get', { key: 'inpaint_brush' }),
      window.nais.invoke('settings:get', { key: 'inpaint_brush_shape' }),
      window.nais.invoke('settings:get', { key: 'inpaint_mask_color' }),
      window.nais.invoke('settings:get', { key: 'inpaint_mask_opacity' }),
      window.nais.invoke('settings:get', { key: 'inpaint_mask_pattern' }),
      window.nais.invoke('settings:get', { key: 'inpaint_mask_border' })
    ])
      .then(([size, shape, color, opacity, pattern, border]) => {
        if (!alive) return
        const touched = touchedKeys.current
        const parsedSize = size.value ? Number(size.value) : Number.NaN
        if (!touched.has('inpaint_brush') && Number.isFinite(parsedSize)) {
          setBrushSize(clamp(parsedSize, 2, maxBrush))
        }
        if (
          !touched.has('inpaint_brush_shape') &&
          (shape.value === 'round' || shape.value === 'square')
        )
          setBrushShape(shape.value)
        if (!touched.has('inpaint_mask_color') && color.value && MASK_COLORS.includes(color.value))
          setMaskColor(color.value)
        const parsedOpacity = opacity.value ? Number(opacity.value) : Number.NaN
        if (!touched.has('inpaint_mask_opacity') && Number.isFinite(parsedOpacity)) {
          setMaskOpacity(clamp(parsedOpacity, 10, 100))
        }
        if (
          !touched.has('inpaint_mask_pattern') &&
          pattern.value &&
          MASK_PATTERNS.includes(pattern.value as MaskPattern)
        )
          setMaskPattern(pattern.value as MaskPattern)
        if (!touched.has('inpaint_mask_border') && border.value)
          setMaskBorder(border.value === 'true')
      })
      .catch(() => {
        /* 저장된 설정 조회 실패 시 기본값 유지 */
      })
    return () => {
      alive = false
    }
  }, [maxBrush])

  const requestCancel = (): void => {
    if (historyIndex.current === 0) {
      onCancel()
      return
    }
    void askConfirm(t('ui.discardUnsavedChanges'), { danger: true }).then((ok) => {
      if (ok) onCancel()
    })
  }

  // 그리던 사각형이 있으면 그것만 취소하고, 없으면 미저장 확인 후 닫기
  const handleEscape = (): void => {
    if (activeRectangle.current) {
      activeRectangle.current = null
      drawingPointer.current = null
      cancelPendingCursor()
      cursorCanvasRef.current?.getContext('2d')?.clearRect(0, 0, width, height)
      return
    }
    requestCancel()
  }

  const onKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    if (escapeHandlerRef) escapeHandlerRef.current = handleEscape
    onKeyDownRef.current = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const dlg = useDialogStore.getState()
      if (dlg.confirm || dlg.textPrompt) return
      // 대화상자 밖(디렉터 화면 안)에 놓인 작업대는 앱 모달이 위에 떠 있으면 단축키를 넘긴다.
      // 대화상자 안의 작업대(escapeHandlerRef를 받은 쪽)는 자기 대화상자가 곧 모달이라 검사하지 않는다
      if (!escapeHandlerRef && hasOpenModal()) return
      const target = event.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      )
        return
      const hasMod = event.metaKey || event.ctrlKey
      if (hasMod && event.code === 'KeyZ') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (hasMod && !event.shiftKey && event.code === 'KeyY') {
        event.preventDefault()
        redo()
      } else if (!hasMod && !event.altKey && event.code === 'KeyB') setTool('brush')
      else if (!hasMod && !event.altKey && event.code === 'KeyE') setTool('erase')
      else if (!hasMod && !event.altKey && event.code === 'KeyR') setTool('rectangle')
      else if (!hasMod && !event.altKey && event.key === '[') {
        const step = brushSize >= 64 ? 8 : brushSize >= 24 ? 4 : 2
        setAndPersistBrush(Math.max(2, brushSize - step))
      } else if (!hasMod && !event.altKey && event.key === ']') {
        const step = brushSize >= 64 ? 8 : brushSize >= 24 ? 4 : 2
        setAndPersistBrush(Math.min(maxBrush, brushSize + step))
      } else if (event.key === 'Escape') {
        event.preventDefault()
        handleEscape()
      }
    }
  })

  useEffect(() => {
    if (!escapeHandlerRef) return
    return () => {
      escapeHandlerRef.current = null
    }
  }, [escapeHandlerRef])

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onKeyDownRef.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  function persist(key: string, value: string | number | boolean): void {
    touchedKeys.current.add(key)
    void window.nais.invoke('settings:set', { key, value: String(value) })
  }
  function setAndPersistBrush(value: number): void {
    setBrushSize(value)
    persist('inpaint_brush', value)
  }
  function pushAction(action: MaskAction): void {
    actions.current = actions.current.slice(0, historyIndex.current)
    actions.current.push(action)
    historyIndex.current = actions.current.length
    // 획 도중이면 그 획이 기록상 이 동작 뒤에 오므로 순서대로 다시 그린다
    if (activeStroke.current) {
      replayHistory()
      return
    }
    const canvas = dataCanvas.current
    if (canvas) {
      applyAction(canvas.getContext('2d', { willReadFrequently: true })!, action, width, height)
      setHistoryVersion((version) => version + 1)
    }
  }
  function undo(): void {
    if (historyIndex.current <= 0) return
    historyIndex.current--
    replayHistory()
  }
  function redo(): void {
    if (historyIndex.current >= actions.current.length) return
    historyIndex.current++
    replayHistory()
  }
  function sourcePoint(event: ReactPointerEvent): Point {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: clamp(Math.floor(((event.clientX - rect.left) / rect.width) * width), 0, width - 1),
      y: clamp(Math.floor(((event.clientY - rect.top) / rect.height) * height), 0, height - 1)
    }
  }
  function cancelPendingCursor(): void {
    if (cursorRafRef.current !== null) {
      cancelAnimationFrame(cursorRafRef.current)
      cursorRafRef.current = null
    }
    pendingCursorRef.current = null
  }
  function drawCursorNow(point: Point): void {
    const canvas = cursorCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    if (tool === 'rectangle') {
      const rectangle = activeRectangle.current
      if (!rectangle) return
      const x = Math.min(rectangle.start.x, rectangle.end.x)
      const y = Math.min(rectangle.start.y, rectangle.end.y)
      const rw = Math.abs(rectangle.end.x - rectangle.start.x)
      const rh = Math.abs(rectangle.end.y - rectangle.start.y)
      ctx.lineWidth = 1
      ctx.setLineDash([])
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)'
      ctx.strokeRect(x + 0.5, y + 0.5, rw, rh)
      ctx.strokeStyle = '#ffffff'
      ctx.setLineDash([3, 2])
      ctx.strokeRect(x + 0.5, y + 0.5, rw, rh)
      ctx.setLineDash([])
      return
    }
    let stamp = brushStampRef.current
    if (!stamp || stamp.size !== brushSize || stamp.shape !== brushShape) {
      const created = createBrushOutlineStamp(brushSize, brushShape)
      const stampCanvas = document.createElement('canvas')
      stampCanvas.width = created.raster.width
      stampCanvas.height = created.raster.height
      const stampCtx = stampCanvas.getContext('2d')!
      const imageData = stampCtx.createImageData(created.raster.width, created.raster.height)
      imageData.data.set(created.raster.data)
      stampCtx.putImageData(imageData, 0, 0)
      stamp = { size: brushSize, shape: brushShape, origin: created.origin, canvas: stampCanvas }
      brushStampRef.current = stamp
    }
    ctx.drawImage(stamp.canvas, point.x - stamp.origin, point.y - stamp.origin)
  }
  const drawCursorRef = useRef<(point: Point) => void>(() => {})
  useEffect(() => {
    drawCursorRef.current = drawCursorNow
  })
  function scheduleCursor(point: Point): void {
    pendingCursorRef.current = point
    if (cursorRafRef.current !== null) return
    cursorRafRef.current = requestAnimationFrame(() => {
      cursorRafRef.current = null
      const next = pendingCursorRef.current
      pendingCursorRef.current = null
      if (next) drawCursorRef.current(next)
    })
  }
  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (beginPan(event) || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drawingPointer.current = event.pointerId
    const point = sourcePoint(event)
    if (tool === 'rectangle') {
      activeRectangle.current = { start: point, end: point }
      cancelPendingCursor()
      drawCursorNow(point)
      return
    }
    const action: StrokeAction = {
      type: 'stroke',
      tool,
      shape: brushShape,
      size: brushSize,
      points: [point]
    }
    activeStroke.current = action
    const ctx = dataCanvas.current?.getContext('2d', { willReadFrequently: true })
    if (ctx) applyStrokeSegment(ctx, action, point, point)
    const display = maskCanvasRef.current?.getContext('2d')
    if (display) applyStrokeSegment(display, action, point, point, maskColor)
    cancelPendingCursor()
    drawCursorNow(point)
  }
  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (movePan(event)) return
    const point = sourcePoint(event)
    if (drawingPointer.current === event.pointerId) {
      if (activeRectangle.current) activeRectangle.current.end = point
      else if (activeStroke.current) {
        const action = activeStroke.current
        const previous = action.points[action.points.length - 1]
        action.points.push(point)
        const ctx = dataCanvas.current?.getContext('2d', { willReadFrequently: true })
        if (ctx) applyStrokeSegment(ctx, action, previous, point)
        const display = maskCanvasRef.current?.getContext('2d')
        if (display) applyStrokeSegment(display, action, previous, point, maskColor)
      }
    }
    scheduleCursor(point)
  }
  // 두 번째 손가락이 닿으면 핀치 확대로 넘어간다: 첫 손가락으로 그리던 획·사각형은 버린다
  function cancelDrawing(): void {
    if (drawingPointer.current === null) return
    drawingPointer.current = null
    activeRectangle.current = null
    if (activeStroke.current) {
      activeStroke.current = null
      replayHistory()
    }
    cancelPendingCursor()
    cursorCanvasRef.current?.getContext('2d')?.clearRect(0, 0, width, height)
  }
  function onPointerEnd(event: ReactPointerEvent<HTMLCanvasElement>): void {
    endPan(event)
    if (drawingPointer.current !== event.pointerId) return
    drawingPointer.current = null
    if (activeRectangle.current) {
      const rectangle = activeRectangle.current
      activeRectangle.current = null
      cancelPendingCursor()
      cursorCanvasRef.current?.getContext('2d')?.clearRect(0, 0, width, height)
      pushAction({ type: 'rectangle', start: rectangle.start, end: rectangle.end })
    } else if (activeStroke.current) {
      const action = activeStroke.current
      activeStroke.current = null
      actions.current = actions.current.slice(0, historyIndex.current)
      actions.current.push(action)
      historyIndex.current = actions.current.length
      setHistoryVersion((version) => version + 1)
    }
  }
  function exportMask(): string {
    const data = dataCanvas
      .current!.getContext('2d', { willReadFrequently: true })!
      .getImageData(0, 0, width, height).data
    const output = document.createElement('canvas')
    output.width = width
    output.height = height
    const context = output.getContext('2d')!
    const image = context.createImageData(width, height)
    for (let i = 0; i < data.length; i += 4) {
      const value = data[i + 3] > 20 ? 255 : 0
      image.data[i] = value
      image.data[i + 1] = value
      image.data[i + 2] = value
      image.data[i + 3] = 255
    }
    context.putImageData(image, 0, 0)
    return output.toDataURL('image/png').split(',')[1]
  }

  const canUndo = historyVersion >= 0 && historyIndex.current > 0
  const canRedo = historyVersion >= 0 && historyIndex.current < actions.current.length
  return (
    <div className={cn('relative min-h-0 overflow-hidden bg-paper', className)}>
      <div
        ref={viewportRef}
        className={cn('absolute inset-0 touch-none overflow-hidden', panning && 'cursor-grabbing')}
      >
        <div className="absolute will-change-transform" style={frameStyle}>
          <img
            src={`data:image/png;base64,${imageBase64}`}
            className="pointer-events-none absolute inset-0 h-full w-full select-none"
            draggable={false}
            alt=""
          />
          <canvas
            ref={maskCanvasRef}
            width={width}
            height={height}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ opacity: maskOpacity / 100, imageRendering: 'pixelated' }}
          />
          <canvas
            ref={cursorCanvasRef}
            width={width}
            height={height}
            className={cn(
              'absolute inset-0 h-full w-full touch-none',
              panning
                ? 'cursor-grabbing'
                : spaceHeld
                  ? 'cursor-grab'
                  : tool === 'rectangle'
                    ? 'cursor-crosshair'
                    : 'cursor-none'
            )}
            style={{ imageRendering: 'pixelated' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onLostPointerCapture={onPointerEnd}
            onPointerLeave={(event) => {
              if (drawingPointer.current !== event.pointerId) {
                cancelPendingCursor()
                cursorCanvasRef.current?.getContext('2d')?.clearRect(0, 0, width, height)
              }
            }}
          />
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
      </div>

      <div className="absolute bottom-4 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-xl border border-line bg-surface/95 p-1.5 shadow-xl backdrop-blur no-scrollbar">
        <ToolButton
          active={tool === 'brush'}
          title={t('ui.maskBrushShortcut')}
          onClick={() => setTool('brush')}
        >
          <Paintbrush size={17} />
        </ToolButton>
        <ToolButton
          active={tool === 'erase'}
          title={t('ui.maskEraseShortcut')}
          onClick={() => setTool('erase')}
        >
          <Eraser size={17} />
        </ToolButton>
        <ToolButton
          active={false}
          title={t('ui.fillMask')}
          onClick={() => pushAction({ type: 'fill' })}
        >
          <PaintBucket size={17} />
        </ToolButton>
        <ToolButton
          active={tool === 'rectangle'}
          title={t('ui.rectangleMaskShortcut')}
          onClick={() => setTool('rectangle')}
        >
          <Scan size={17} />
        </ToolButton>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <ToolButton
          active={brushShape === 'round'}
          title={t('ui.roundBrush')}
          onClick={() => {
            setBrushShape('round')
            persist('inpaint_brush_shape', 'round')
          }}
        >
          <Circle size={15} />
        </ToolButton>
        <ToolButton
          active={brushShape === 'square'}
          title={t('ui.squareBrush')}
          onClick={() => {
            setBrushShape('square')
            persist('inpaint_brush_shape', 'square')
          }}
        >
          <Square size={15} />
        </ToolButton>
        <span className="ml-1 min-w-[3.25rem] shrink-0 text-right font-mono text-[11px] tabular-nums text-muted">
          {brushSize}px
        </span>
        <Slider
          className="w-28 shrink-0"
          aria-label={t('ui.maskBrushShortcut')}
          min={2}
          max={maxBrush}
          step={2}
          value={[Math.min(brushSize, maxBrush)]}
          onValueChange={([value]) => setAndPersistBrush(value)}
        />
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <MaskDisplayPopover
          color={maskColor}
          opacity={maskOpacity}
          border={maskBorder}
          pattern={maskPattern}
          onColor={(value) => {
            setMaskColor(value)
            persist('inpaint_mask_color', value)
          }}
          onOpacity={(value) => {
            setMaskOpacity(value)
            persist('inpaint_mask_opacity', value)
          }}
          onBorder={(value) => {
            setMaskBorder(value)
            persist('inpaint_mask_border', value)
          }}
          onPattern={(value) => {
            setMaskPattern(value)
            persist('inpaint_mask_pattern', value)
          }}
        />
        <ToolButton
          active={false}
          title={t('ui.clearMask')}
          onClick={() => pushAction({ type: 'clear' })}
        >
          <Trash2 size={17} />
        </ToolButton>
        <ToolButton active={false} title={t('ui.inpaintFitToView')} onClick={resetView}>
          <Maximize2 size={16} />
        </ToolButton>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <ToolButton
          active={false}
          title={t('ui.maskUndoShortcut')}
          disabled={!canUndo}
          onClick={undo}
        >
          <Undo2 size={17} />
        </ToolButton>
        <ToolButton
          active={false}
          title={t('ui.maskRedoShortcut')}
          disabled={!canRedo}
          onClick={redo}
        >
          <Redo2 size={17} />
        </ToolButton>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <Button size="sm" variant="ghost" className="shrink-0 gap-1" onClick={requestCancel}>
          <X size={14} /> {t('ui.cancel')}
        </Button>
        <Button
          size="sm"
          variant="accent"
          className="shrink-0 gap-1"
          onClick={() => onConfirm(exportMask())}
        >
          <Check size={14} /> {t('ui.directorApply')}
        </Button>
      </div>
    </div>
  )
}

function MaskDisplayPopover({
  color,
  opacity,
  border,
  pattern,
  onColor,
  onOpacity,
  onBorder,
  onPattern
}: {
  color: string
  opacity: number
  border: boolean
  pattern: MaskPattern
  onColor: (value: string) => void
  onOpacity: (value: number) => void
  onBorder: (value: boolean) => void
  onPattern: (value: MaskPattern) => void
}): React.JSX.Element {
  const t = useT()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="relative shrink-0"
          title={t('ui.maskDisplaySettings')}
        >
          <Palette size={17} />
          <span
            className="absolute bottom-1 right-1 size-2 rounded-full border border-paper"
            style={{ backgroundColor: color }}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-[330px] space-y-4 p-4">
        <div>
          <p className="mb-2 text-[12px] font-medium text-muted">{t('ui.maskColor')}</p>
          <div className="flex flex-wrap gap-2">
            {MASK_COLORS.map((item) => (
              <button
                key={item}
                className={cn(
                  'size-7 rounded-full border-2 transition-transform hover:scale-110',
                  item === color ? 'border-ink' : 'border-transparent'
                )}
                style={{ backgroundColor: item }}
                onClick={() => onColor(item)}
                aria-label={item}
              />
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between text-[12px]">
            <span className="font-medium text-muted">{t('ui.maskOpacity')}</span>
            <span className="font-mono text-ink">{opacity}%</span>
          </div>
          <Slider
            min={10}
            max={100}
            step={5}
            value={[opacity]}
            onValueChange={([value]) => onOpacity(value)}
          />
        </div>
        <label className="flex items-center gap-2 text-[12px] font-medium text-muted">
          <Switch checked={border} onCheckedChange={onBorder} />
          {t('ui.maskBorder')}
        </label>
        <div>
          <p className="mb-2 text-[12px] font-medium text-muted">{t('ui.maskPattern')}</p>
          <div className="flex gap-1.5">
            {MASK_PATTERNS.map((item) => (
              <button
                key={item}
                className={cn(
                  'grid size-9 place-items-center rounded-md border bg-paper',
                  item === pattern ? 'border-accent ring-1 ring-accent' : 'border-line'
                )}
                title={t(patternLabel(item))}
                onClick={() => onPattern(item)}
              >
                <span className="size-5 border border-muted" style={patternSwatch(item)} />
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ToolButton({
  active,
  title,
  disabled,
  onClick,
  children
}: {
  active: boolean
  title: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Button
      size="icon"
      variant={active ? 'default' : 'ghost'}
      aria-label={title}
      aria-pressed={active}
      className={cn('shrink-0', active && 'border-accent/40 bg-accent-soft text-accent-ink')}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

function applyAction(
  context: CanvasRenderingContext2D,
  action: MaskAction,
  width: number,
  height: number
): void {
  if (action.type === 'clear') context.clearRect(0, 0, width, height)
  else if (action.type === 'fill') {
    context.save()
    context.globalCompositeOperation = 'source-over'
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.restore()
  } else if (action.type === 'rectangle') {
    const x = Math.min(action.start.x, action.end.x)
    const y = Math.min(action.start.y, action.end.y)
    context.save()
    context.globalCompositeOperation = 'source-over'
    context.fillStyle = '#fff'
    context.fillRect(
      x,
      y,
      Math.max(1, Math.abs(action.end.x - action.start.x)),
      Math.max(1, Math.abs(action.end.y - action.start.y))
    )
    context.restore()
  } else
    for (let i = 0; i < action.points.length; i++)
      applyStrokeSegment(context, action, action.points[Math.max(0, i - 1)], action.points[i])
}
function applyStrokeSegment(
  context: CanvasRenderingContext2D,
  action: StrokeAction,
  start: Point,
  end: Point,
  fillStyle = '#fff'
): void {
  const distance = Math.hypot(end.x - start.x, end.y - start.y)
  const count = Math.max(1, Math.ceil(distance / Math.max(1, action.size / 5)))
  context.save()
  context.globalCompositeOperation = action.tool === 'erase' ? 'destination-out' : 'source-over'
  context.fillStyle = fillStyle
  for (let i = 0; i <= count; i++) {
    const ratio = i / count
    stamp(
      context,
      start.x + (end.x - start.x) * ratio,
      start.y + (end.y - start.y) * ratio,
      action.size,
      action.shape
    )
  }
  context.restore()
}
function stamp(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  shape: BrushShape
): void {
  const radius = Math.max(1, size / 2)
  if (shape === 'square')
    context.fillRect(
      Math.floor(x - radius),
      Math.floor(y - radius),
      Math.ceil(size),
      Math.ceil(size)
    )
  else {
    context.beginPath()
    context.arc(x, y, radius, 0, Math.PI * 2)
    context.fill()
  }
}
function isMaskEdge(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number
): boolean {
  if (x === 0 || y === 0 || x === width - 1 || y === height - 1) return true
  const i = (y * width + x) * 4
  return (
    data[i - 1] <= 20 ||
    data[i + 7] <= 20 ||
    data[i - width * 4 + 3] <= 20 ||
    data[i + width * 4 + 3] <= 20
  )
}
function patternAt(pattern: MaskPattern, x: number, y: number): boolean {
  if (pattern === 'solid') return true
  if (pattern === 'diagonal') return (x + y) % 10 < 4
  if (pattern === 'crosshatch') return (x + y) % 12 < 3 || Math.abs(x - y) % 12 < 3
  if (pattern === 'dots') return x % 10 < 3 && y % 10 < 3
  if (pattern === 'grid') return x % 10 < 2 || y % 10 < 2
  return (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0
}
function patternLabel(pattern: MaskPattern): MessageId {
  return (
    {
      solid: 'ui.maskPatternSolid',
      diagonal: 'ui.maskPatternDiagonal',
      crosshatch: 'ui.maskPatternCrosshatch',
      dots: 'ui.maskPatternDots',
      grid: 'ui.maskPatternGrid',
      checker: 'ui.maskPatternChecker'
    } as const
  )[pattern]
}
function patternSwatch(pattern: MaskPattern): React.CSSProperties {
  const color = 'currentColor'
  if (pattern === 'solid') return { background: color }
  if (pattern === 'diagonal')
    return { background: `repeating-linear-gradient(45deg, ${color} 0 2px, transparent 2px 5px)` }
  if (pattern === 'crosshatch')
    return {
      background: `repeating-linear-gradient(45deg, ${color} 0 1px, transparent 1px 4px), repeating-linear-gradient(-45deg, ${color} 0 1px, transparent 1px 4px)`
    }
  if (pattern === 'dots')
    return { background: `radial-gradient(circle, ${color} 1px, transparent 1.5px) 0 0 / 5px 5px` }
  if (pattern === 'grid')
    return {
      background: `linear-gradient(${color} 1px, transparent 1px), linear-gradient(90deg, ${color} 1px, transparent 1px)`,
      backgroundSize: '5px 5px'
    }
  return {
    background: `conic-gradient(${color} 25%, transparent 0 50%, ${color} 0 75%, transparent 0) 0 0 / 8px 8px`
  }
}
function hexToRgb(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
