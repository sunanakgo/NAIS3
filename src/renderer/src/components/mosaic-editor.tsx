import { Brush, Eraser, Grid3x3, Loader2, Redo2, RotateCcw, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '../lib/i18n'
import { useImageData } from '../lib/image-data'
import { hasOpenModal } from '../lib/modal-guard'
import { intSetting, useStoredSetting } from '../lib/stored-setting'
import { cn } from '../lib/utils'
import { askConfirm } from '../stores/dialog-store'
import { useSidePageStore } from '../stores/side-page-store'
import { toast } from '../stores/toast-store'
import {
  ToolPage,
  ToolPageActions,
  ToolPageSection,
  ToolPageSliderRow,
  ToolPageStage,
  type LocalEditorProps
} from './tool-page'
import { Button } from './ui/button'
import { Slider } from './ui/slider'

/** 최소 붓 크기 — 얼굴/눈처럼 좁은 영역을 정밀하게 가릴 수 있게 (표시 픽셀 기준) */
const BRUSH_MIN = 3
const BRUSH_MAX = 150
const CELL_MIN = 5
const CELL_MAX = 30
const MAX_HISTORY = 50
/** 되돌리기·다시 실행 기록 전체 상한 — 큰 원본에서도 메모리가 수백 MB로 불어나지 않게 */
const MAX_HISTORY_BYTES = 96 * 1024 * 1024
const CELL_SETTING = intSetting(CELL_MIN, CELL_MAX)
const BRUSH_SETTING = intSetting(BRUSH_MIN, BRUSH_MAX)

type MosaicTool = 'mosaic' | 'erase'

/** 획 하나가 바꾼 영역만 전·후로 보관하는 기록 조각 */
interface HistoryPatch {
  x: number
  y: number
  before: ImageData
  after: ImageData
}

interface DirtyRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

function patchBytes(patch: HistoryPatch): number {
  return patch.before.data.byteLength + patch.after.data.byteLength
}

/**
 * 모자이크 편집 페이지 (디렉터 로컬 툴):
 * 원본 해독 후 라이브 캔버스에 원본을 직접 올리고, 셀을 지운 뒤 알파 가중 평균색으로 대체해
 * 반투명 이미지(배경 제거 결과 등)에서도 어두운 프린지나 원본 비침 없이 편집·내보내기한다.
 */
export function MosaicEditorPage({
  ready,
  imageBase64,
  width,
  height,
  onConfirm,
  onCancel
}: LocalEditorProps): React.JSX.Element {
  const t = useT()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const origCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const hoverBoxRef = useRef<HTMLDivElement>(null)
  const [decodeFailed, setDecodeFailed] = useState(false)
  const handleDecodeError = useCallback(() => {
    setDecodeFailed(true)
    toast(t('ui.fileReadFailed'), 'error')
  }, [t])
  const original = useImageData(imageBase64, width, height, ready, handleDecodeError)
  const doneCells = useRef(new Set<string>())
  const undoStack = useRef<HistoryPatch[]>([])
  const redoStack = useRef<HistoryPatch[]>([])
  const historyBytes = useRef(0)
  // 상한 때문에 오래된 기록을 버렸다면 전부 되돌려도 원본과 다르므로 편집 있음으로 본다
  const historyTrimmed = useRef(false)
  // 라이브 캔버스의 마지막 확정 상태 사본 — 획이 끝나면 바뀐 영역의 '이전' 픽셀을 여기서 읽는다
  const committedCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [hasEdits, setHasEdits] = useState(false)
  const [tool, setTool] = useState<MosaicTool>('mosaic')
  const [cell, setCell] = useStoredSetting('mosaic_pixel', 10, CELL_SETTING)
  // 화면에 보이는 크기(표시 픽셀) 기준 반경
  const [brush, setBrush] = useStoredSetting('mosaic_brush', 28, BRUSH_SETTING)
  const activePointerId = useRef<number | null>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const strokeDirty = useRef<DirtyRect | null>(null)

  const syncHistoryCounts = useCallback((): void => {
    setUndoCount(undoStack.current.length)
    setRedoCount(redoStack.current.length)
    setHasEdits(undoStack.current.length > 0 || historyTrimmed.current)
  }, [])

  // 원본 해독이 끝나면 라이브·복원용 캔버스를 초기화한다
  useEffect(() => {
    if (!original || !canvasRef.current) return
    const ctx = canvasRef.current.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    ctx.putImageData(original, 0, 0)
    const orig = document.createElement('canvas')
    orig.width = width
    orig.height = height
    orig.getContext('2d')?.putImageData(original, 0, 0)
    origCanvasRef.current = orig
    const committed = document.createElement('canvas')
    committed.width = width
    committed.height = height
    committed.getContext('2d', { willReadFrequently: true })?.putImageData(original, 0, 0)
    committedCanvasRef.current = committed
    doneCells.current.clear()
    undoStack.current = []
    redoStack.current = []
    historyBytes.current = 0
    historyTrimmed.current = false
    syncHistoryCounts()
  }, [original, width, height, syncHistoryCounts])

  const requestCancel = useCallback((): void => {
    if (undoStack.current.length === 0 && !historyTrimmed.current) {
      onCancel()
      return
    }
    void askConfirm(t('ui.discardUnsavedChanges'), { danger: true }).then((ok) => {
      if (ok) onCancel()
    })
  }, [onCancel, t])

  // 마우스 뒤로가기(4번 버튼)도 미저장 확인을 거치도록 SidePage에 등록
  // 페이지 전환 애니메이션 때문에 옛 페이지가 새 페이지보다 늦게 내려갈 수 있다 —
  // 그사이 새 페이지가 등록한 핸들러는 지우지 않고, 아직 내 것일 때만 비운다
  useEffect(() => {
    useSidePageStore.getState().setCloseHandler(requestCancel)
    return () => {
      const current = useSidePageStore.getState()
      if (current.closeHandler === requestCancel) current.setCloseHandler(null)
    }
  }, [requestCancel])

  /** 라이브 캔버스의 해당 영역을 확정본으로 복사하고 전·후 조각을 기록에 쌓는다 */
  const commitRegion = useCallback(
    (rect: DirtyRect): void => {
      const live = canvasRef.current?.getContext('2d', { willReadFrequently: true })
      const committed = committedCanvasRef.current?.getContext('2d', { willReadFrequently: true })
      const w = rect.x1 - rect.x0
      const h = rect.y1 - rect.y0
      if (!live || !committed || w <= 0 || h <= 0) return
      const before = committed.getImageData(rect.x0, rect.y0, w, h)
      const after = live.getImageData(rect.x0, rect.y0, w, h)
      committed.putImageData(after, rect.x0, rect.y0)
      undoStack.current.push({ x: rect.x0, y: rect.y0, before, after })
      redoStack.current = []
      // 새 편집 후 다시 실행 기록은 버려지므로 실행 취소 쪽 합계만 세면 전체 상한이 지켜진다
      historyBytes.current = undoStack.current.reduce((sum, p) => sum + patchBytes(p), 0)
      while (
        undoStack.current.length > 1 &&
        (undoStack.current.length > MAX_HISTORY || historyBytes.current > MAX_HISTORY_BYTES)
      ) {
        const dropped = undoStack.current.shift()
        if (dropped) historyBytes.current -= patchBytes(dropped)
        historyTrimmed.current = true
      }
      syncHistoryCounts()
    },
    [syncHistoryCounts]
  )

  const applyPatch = useCallback(
    (patch: HistoryPatch, image: ImageData): void => {
      canvasRef.current
        ?.getContext('2d', { willReadFrequently: true })
        ?.putImageData(image, patch.x, patch.y)
      committedCanvasRef.current
        ?.getContext('2d', { willReadFrequently: true })
        ?.putImageData(image, patch.x, patch.y)
      doneCells.current.clear()
      syncHistoryCounts()
    },
    [syncHistoryCounts]
  )

  const undo = useCallback((): void => {
    if (activePointerId.current !== null) return
    const patch = undoStack.current.pop()
    if (!patch) return
    redoStack.current.push(patch)
    applyPatch(patch, patch.before)
  }, [applyPatch])

  const redo = useCallback((): void => {
    if (activePointerId.current !== null) return
    const patch = redoStack.current.pop()
    if (!patch) return
    undoStack.current.push(patch)
    applyPatch(patch, patch.after)
  }, [applyPatch])

  function markDirty(x0: number, y0: number, x1: number, y1: number): void {
    const d = strokeDirty.current
    strokeDirty.current = d
      ? {
          x0: Math.min(d.x0, x0),
          y0: Math.min(d.y0, y0),
          x1: Math.max(d.x1, x1),
          y1: Math.max(d.y1, y1)
        }
      : { x0, y0, x1, y1 }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (hasOpenModal()) return
      const target = e.target as HTMLElement | null
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable
      )
        return
      const hasMod = e.metaKey || e.ctrlKey
      if (hasMod && e.code === 'KeyZ') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if (hasMod && !e.shiftKey && e.code === 'KeyY') {
        e.preventDefault()
        redo()
      } else if (!hasMod && !e.altKey && e.code === 'KeyB') {
        setTool('mosaic')
      } else if (!hasMod && !e.altKey && e.code === 'KeyE') {
        setTool('erase')
      } else if (!hasMod && !e.altKey && e.key === '[') {
        setBrush(Math.max(BRUSH_MIN, brush - 4))
      } else if (!hasMod && !e.altKey && e.key === ']') {
        setBrush(Math.min(BRUSH_MAX, brush + 4))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, brush, setBrush])

  /** 붓 중심 사각 영역을 그리드에 스냅해 알파 가중 원본 평균색 또는 원본 복원으로 덮어씀 */
  function applyAt(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    if (!original) return
    const { data } = original
    const x0 = Math.max(0, Math.floor((cx - r) / cell) * cell)
    const y0 = Math.max(0, Math.floor((cy - r) / cell) * cell)
    const origCanvas = origCanvasRef.current
    for (let py = y0; py < Math.min(cy + r, height); py += cell) {
      for (let px = x0; px < Math.min(cx + r, width); px += cell) {
        const key = `${px},${py}`
        const yEnd = Math.min(py + cell, height)
        const xEnd = Math.min(px + cell, width)
        const cw = xEnd - px
        const ch = yEnd - py
        if (tool === 'erase') {
          if (!origCanvas) continue
          doneCells.current.delete(key)
          ctx.clearRect(px, py, cw, ch)
          ctx.drawImage(origCanvas, px, py, cw, ch, px, py, cw, ch)
          markDirty(px, py, xEnd, yEnd)
          continue
        }
        if (doneCells.current.has(key)) continue
        doneCells.current.add(key)
        markDirty(px, py, xEnd, yEnd)
        // 알파 가중 평균색 — 투명 경계의 어두운 프린지를 방지한다
        let rs = 0
        let gs = 0
        let bs = 0
        let as = 0
        let n = 0
        for (let y = py; y < yEnd; y++) {
          for (let x = px; x < xEnd; x++) {
            const i = (y * width + x) * 4
            const a = data[i + 3]
            rs += data[i] * a
            gs += data[i + 1] * a
            bs += data[i + 2] * a
            as += a
            n++
          }
        }
        ctx.clearRect(px, py, cw, ch)
        if (as > 0) {
          ctx.fillStyle = `rgba(${Math.round(rs / as)}, ${Math.round(gs / as)}, ${Math.round(bs / as)}, ${as / (n * 255)})`
          ctx.fillRect(px, py, cw, ch)
        }
      }
    }
  }

  function updateHoverBox(x: number | null, y: number | null): void {
    const box = hoverBoxRef.current
    if (!box) return
    if (x === null || y === null) {
      box.style.display = 'none'
      return
    }
    box.style.display = 'block'
    box.style.width = `${brush * 2}px`
    box.style.height = `${brush * 2}px`
    box.style.transform = `translate3d(${x - brush}px, ${y - brush}px, 0)`
  }

  function paint(e: React.PointerEvent<HTMLCanvasElement>): void {
    const rect = e.currentTarget.getBoundingClientRect()
    updateHoverBox(e.clientX - rect.left, e.clientY - rect.top)
    const canvas = canvasRef.current
    if (!canvas || activePointerId.current !== e.pointerId || rect.width === 0) return
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    const scale = width / rect.width
    const x = (e.clientX - rect.left) * scale
    const y = (e.clientY - rect.top) * scale
    const r = brush * scale
    if (last.current) {
      const dx = x - last.current.x
      const dy = y - last.current.y
      const dist = Math.hypot(dx, dy)
      const step = Math.max(cell, r / 2)
      for (let d = step; d < dist; d += step) {
        applyAt(ctx, last.current.x + (dx * d) / dist, last.current.y + (dy * d) / dist, r)
      }
    }
    applyAt(ctx, x, y, r)
    last.current = { x, y }
  }

  function endStroke(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (activePointerId.current !== e.pointerId) return
    activePointerId.current = null
    last.current = null
    const dirty = strokeDirty.current
    strokeDirty.current = null
    if (dirty) commitRegion(dirty)
  }

  function reset(): void {
    const canvas = canvasRef.current
    if (!canvas || !original || !hasEdits || activePointerId.current !== null) return
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    ctx.putImageData(original, 0, 0)
    doneCells.current.clear()
    commitRegion({ x0: 0, y0: 0, x1: width, y1: height })
  }

  function exportResult(): string | null {
    if (!original || !canvasRef.current) return null
    return canvasRef.current.toDataURL('image/png').split(',')[1]
  }

  return (
    <ToolPage
      icon={Grid3x3}
      title={t('ui.mosaic')}
      description={t('ui.mosaicInstructions')}
      onBack={requestCancel}
      stage={
        <ToolPageStage width={width} height={height}>
          {/* 해독 전에는 원본 <img>와 로딩 표시를 보여 깜빡임과 무반응 구간을 없앤다 */}
          {ready && !original && (
            <>
              <img
                src={`data:image/png;base64,${imageBase64}`}
                className="pointer-events-none absolute inset-0 h-full w-full select-none"
                decoding="async"
                draggable={false}
                alt=""
              />
              <div className="absolute inset-0 flex items-center justify-center bg-black/25 text-white backdrop-blur-[1px]">
                {decodeFailed ? (
                  <span className="rounded-md bg-paper/90 px-3 py-1.5 text-[12px] text-danger-ink">
                    {t('ui.fileReadFailed')}
                  </span>
                ) : (
                  <Loader2 size={24} className="animate-spin motion-reduce:animate-none" />
                )}
              </div>
            </>
          )}
          <canvas
            ref={canvasRef}
            aria-label={t('ui.mosaic')}
            width={ready ? width : 0}
            height={ready ? height : 0}
            className="absolute inset-0 h-full w-full cursor-crosshair"
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => {
              // 그리는 중에 들어온 두 번째 포인터(다른 손가락·펜)는 획을 가로채지 않게 무시한다
              if (activePointerId.current !== null) return
              if (e.button !== 0 || !original || !canvasRef.current) return
              const ctx = canvasRef.current.getContext('2d', { willReadFrequently: true })
              if (!ctx) return
              e.currentTarget.setPointerCapture(e.pointerId)
              activePointerId.current = e.pointerId
              last.current = null
              strokeDirty.current = null
              paint(e)
            }}
            onPointerMove={paint}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onLostPointerCapture={endStroke}
            onPointerLeave={(e) => {
              if (activePointerId.current !== e.pointerId) updateHoverBox(null, null)
            }}
          />
          <div
            ref={hoverBoxRef}
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 hidden rounded-sm border border-white/80 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
          />
        </ToolPageStage>
      }
      footer={
        <ToolPageActions
          disabled={!original || !hasEdits}
          exportResult={exportResult}
          fileName={`mosaic_${width}x${height}.png`}
          downloadTitle={t('ui.mosaicSaveToFile')}
          onApply={onConfirm}
          onCancel={requestCancel}
        />
      }
    >
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="sm"
          variant={tool === 'mosaic' ? 'default' : 'ghost'}
          aria-pressed={tool === 'mosaic'}
          className={cn(
            'gap-1.5',
            tool === 'mosaic' && 'border-accent/40 bg-accent-soft text-accent-ink'
          )}
          onClick={() => setTool('mosaic')}
        >
          <Brush size={13} /> {t('ui.mosaic')}
        </Button>
        <Button
          size="sm"
          variant={tool === 'erase' ? 'default' : 'ghost'}
          aria-pressed={tool === 'erase'}
          className={cn(
            'gap-1.5',
            tool === 'erase' && 'border-accent/40 bg-accent-soft text-accent-ink'
          )}
          onClick={() => setTool('erase')}
        >
          <Eraser size={13} /> {t('ui.erase')}
        </Button>
      </div>

      <ToolPageSection icon={Grid3x3} label={t('ui.mosaicCellSize')} value={`${cell}px`}>
        <ToolPageSliderRow>
          <Slider
            aria-label={t('ui.mosaicCellSize')}
            min={CELL_MIN}
            max={CELL_MAX}
            step={1}
            value={[cell]}
            onValueChange={([v]) => {
              setCell(v)
              doneCells.current.clear() // 그리드가 바뀌면 셀 추적 초기화
            }}
          />
        </ToolPageSliderRow>
      </ToolPageSection>

      <ToolPageSection icon={Brush} label={t('ui.mosaicBrushSize')} value={`${brush}px`}>
        <ToolPageSliderRow>
          <Slider
            aria-label={t('ui.mosaicBrushSize')}
            min={BRUSH_MIN}
            max={BRUSH_MAX}
            step={1}
            value={[brush]}
            onValueChange={([v]) => setBrush(v)}
          />
        </ToolPageSliderRow>
      </ToolPageSection>

      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          className="flex-1 gap-1.5"
          disabled={undoCount === 0}
          aria-label={t('ui.maskUndoShortcut')}
          title={t('ui.maskUndoShortcut')}
          onClick={undo}
        >
          <Undo2 size={13} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="flex-1 gap-1.5"
          disabled={redoCount === 0}
          aria-label={t('ui.maskRedoShortcut')}
          title={t('ui.maskRedoShortcut')}
          onClick={redo}
        >
          <Redo2 size={13} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="flex-1 gap-1.5"
          disabled={!hasEdits}
          onClick={reset}
        >
          <RotateCcw size={13} /> {t('ui.reset')}
        </Button>
      </div>
    </ToolPage>
  )
}
