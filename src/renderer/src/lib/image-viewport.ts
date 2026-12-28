import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { zoomAroundPoint, type Point } from './mask-geometry'

const MIN_ZOOM = 1
const MAX_ZOOM = 16

interface ViewTransform {
  key: string
  zoom: number
  pan: Point
}

interface TouchGesture {
  pinch: { distance: number; mid: Point; zoom: number; pan: Point } | null
  drag: { pointerId: number; pointer: Point; pan: Point } | null
}

/**
 * 이미지 확대·이동. 마우스는 휠·가운데 버튼·스페이스+끌기, 터치는 두 손가락 핀치·끌기다.
 * `oneFingerPan`이면 한 손가락 끌기로도 옮긴다 (그리기 도구가 없는 화면용).
 * `onPinchStart`는 두 번째 손가락이 닿을 때 불린다: 첫 손가락으로 하던 일을 거두는 자리다
 */
export function useImageViewport(
  width: number,
  height: number,
  padding = 16,
  { oneFingerPan = false, onPinchStart }: { oneFingerPan?: boolean; onPinchStart?: () => void } = {}
): {
  viewportRef: React.RefObject<HTMLDivElement | null>
  frameStyle: CSSProperties
  zoomLabel: string
  canZoomIn: boolean
  canZoomOut: boolean
  zoomIn: () => void
  zoomOut: () => void
  resetView: () => void
  beginPan: (event: ReactPointerEvent) => boolean
  movePan: (event: ReactPointerEvent) => boolean
  endPan: (event: ReactPointerEvent) => void
  panning: boolean
  spaceHeld: boolean
} {
  const imageKey = `${width}x${height}`
  const viewportRef = useRef<HTMLDivElement>(null)
  const [viewportSize, setViewportSize] = useState({ width: 1, height: 1 })
  const [storedTransform, setStoredTransform] = useState<ViewTransform>({
    key: imageKey,
    zoom: 1,
    pan: { x: 0, y: 0 }
  })
  const transform =
    storedTransform.key === imageKey
      ? storedTransform
      : { key: imageKey, zoom: 1, pan: { x: 0, y: 0 } }
  const [panning, setPanning] = useState(false)
  const [spaceHeldState, setSpaceHeldState] = useState(false)
  const panStart = useRef<{ pointer: Point; pan: Point; pointerId: number } | null>(null)
  const spaceHeld = useRef(false)
  // 터치 제스처는 네이티브 리스너가 다루므로, 렌더 사이의 최신 값을 ref로 넘겨 준다
  const transformRef = useRef(transform)
  const onPinchStartRef = useRef(onPinchStart)
  useLayoutEffect(() => {
    transformRef.current = transform
    onPinchStartRef.current = onPinchStart
  })

  useLayoutEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const update = (): void =>
      setViewportSize({ width: element.clientWidth || 1, height: element.clientHeight || 1 })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const releaseSpace = (): void => {
      if (!spaceHeld.current) return
      spaceHeld.current = false
      setSpaceHeldState(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (event.code !== 'Space' || target?.closest('input, textarea, [contenteditable="true"]'))
        return
      if (!spaceHeld.current) {
        spaceHeld.current = true
        setSpaceHeldState(true)
      }
      // Keep native keyboard activation while tracking Space for the next drag.
      if (!target?.closest('button, [role="slider"]')) event.preventDefault()
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space') releaseSpace()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', releaseSpace)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', releaseSpace)
    }
  }, [])

  const fitScale = Math.min(
    1,
    Math.max(0.01, (viewportSize.width - padding * 2) / Math.max(1, width)),
    Math.max(0.01, (viewportSize.height - padding * 2) / Math.max(1, height))
  )
  const frameWidth = Math.max(1, Math.round(width * fitScale))
  const frameHeight = Math.max(1, Math.round(height * fitScale))

  const clampPan = useCallback(
    (pan: Point, zoom: number): Point => {
      if (zoom <= MIN_ZOOM) return { x: 0, y: 0 }
      const maxX = Math.max(0, (frameWidth * zoom - viewportSize.width) / 2 + 48)
      const maxY = Math.max(0, (frameHeight * zoom - viewportSize.height) / 2 + 48)
      return {
        x: Math.min(maxX, Math.max(-maxX, pan.x)),
        y: Math.min(maxY, Math.max(-maxY, pan.y))
      }
    },
    [frameWidth, frameHeight, viewportSize.width, viewportSize.height]
  )
  const clampPanRef = useRef(clampPan)
  useLayoutEffect(() => {
    clampPanRef.current = clampPan
  })

  const scaleZoomCentered = useCallback(
    (factor: number): void => {
      setStoredTransform((current) => {
        const previous =
          current.key === imageKey ? current : { key: imageKey, zoom: 1, pan: { x: 0, y: 0 } }
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, previous.zoom * factor))
        const pan =
          zoom === MIN_ZOOM
            ? { x: 0, y: 0 }
            : clampPan(zoomAroundPoint(previous.pan, previous.zoom, zoom, { x: 0, y: 0 }), zoom)
        return { key: imageKey, zoom, pan }
      })
    },
    [imageKey, clampPan]
  )

  const resetView = useCallback((): void => {
    setStoredTransform({ key: imageKey, zoom: 1, pan: { x: 0, y: 0 } })
  }, [imageKey])

  // React's wheel listener is passive; a native listener must cancel browser zoom/scroll.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = viewport.getBoundingClientRect()
      const pointer = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2
      }
      const deltaY =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * (rect.height || 600)
            : event.deltaY
      setStoredTransform((current) => {
        const previous =
          current.key === imageKey ? current : { key: imageKey, zoom: 1, pan: { x: 0, y: 0 } }
        const next = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, previous.zoom * Math.exp(-deltaY * 0.0015))
        )
        return {
          key: imageKey,
          zoom: next,
          pan: clampPan(zoomAroundPoint(previous.pan, previous.zoom, next, pointer), next)
        }
      })
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [imageKey, clampPan])

  // 터치: 캡처 단계에서 먼저 받아, 핀치·끌기 중엔 안쪽 캔버스(그리기)로 이벤트를 넘기지 않는다
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const touches = new Map<number, Point>()
    const gesture: TouchGesture = { pinch: null, drag: null }
    const fromCenter = (point: Point): Point => {
      const rect = viewport.getBoundingClientRect()
      return { x: point.x - rect.left - rect.width / 2, y: point.y - rect.top - rect.height / 2 }
    }
    const twoFingers = (): { distance: number; mid: Point } => {
      const [a, b] = [...touches.values()]
      return {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        mid: fromCenter({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
      }
    }
    const startDrag = (pointerId: number): void => {
      const pointer = touches.get(pointerId)
      if (pointer) gesture.drag = { pointerId, pointer, pan: transformRef.current.pan }
    }
    const onDown = (event: PointerEvent): void => {
      if (event.pointerType !== 'touch') return
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touches.size === 1) {
        // 화면 위에 띄운 버튼을 누를 때는 이미지를 끌지 않는다
        const onControl = (event.target as Element | null)?.closest(
          'button, input, [role="slider"]'
        )
        if (oneFingerPan && !onControl) startDrag(event.pointerId)
        return
      }
      event.stopPropagation()
      if (touches.size !== 2) return
      gesture.drag = null
      const { zoom, pan } = transformRef.current
      gesture.pinch = { ...twoFingers(), zoom, pan }
      onPinchStartRef.current?.()
    }
    const onMove = (event: PointerEvent): void => {
      if (!touches.has(event.pointerId)) return
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const { pinch, drag } = gesture
      if (pinch && touches.size === 2) {
        event.stopPropagation()
        const { distance, mid } = twoFingers()
        const zoom = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, (pinch.zoom * distance) / pinch.distance)
        )
        const anchored = zoomAroundPoint(pinch.pan, pinch.zoom, zoom, pinch.mid)
        setStoredTransform({
          key: imageKey,
          zoom,
          pan: clampPanRef.current(
            { x: anchored.x + mid.x - pinch.mid.x, y: anchored.y + mid.y - pinch.mid.y },
            zoom
          )
        })
      } else if (drag?.pointerId === event.pointerId) {
        // 확대하지 않은 이미지는 핀치처럼 가운데에 둔다: 한 손가락으로 밀어내지 않는다
        const { zoom } = transformRef.current
        if (zoom <= 1) return
        event.stopPropagation()
        setStoredTransform({
          key: imageKey,
          zoom,
          pan: clampPanRef.current(
            {
              x: drag.pan.x + event.clientX - drag.pointer.x,
              y: drag.pan.y + event.clientY - drag.pointer.y
            },
            zoom
          )
        })
      }
    }
    const onEnd = (event: PointerEvent): void => {
      if (!touches.delete(event.pointerId)) return
      if (gesture.pinch && touches.size < 2) {
        gesture.pinch = null
        // 남은 손가락은 그 자리에서 이어 끈다 (그리기 화면에선 아무 일도 하지 않는다)
        const [rest] = touches.keys()
        if (oneFingerPan && rest !== undefined) startDrag(rest)
      }
      if (gesture.drag?.pointerId === event.pointerId) gesture.drag = null
    }
    viewport.addEventListener('pointerdown', onDown, true)
    viewport.addEventListener('pointermove', onMove, true)
    viewport.addEventListener('pointerup', onEnd, true)
    viewport.addEventListener('pointercancel', onEnd, true)
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
    return () => {
      viewport.removeEventListener('pointerdown', onDown, true)
      viewport.removeEventListener('pointermove', onMove, true)
      viewport.removeEventListener('pointerup', onEnd, true)
      viewport.removeEventListener('pointercancel', onEnd, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
    }
  }, [imageKey, oneFingerPan])

  function beginPan(event: ReactPointerEvent): boolean {
    if (event.button !== 1 && !(event.button === 0 && spaceHeld.current)) return false
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    panStart.current = {
      pointer: { x: event.clientX, y: event.clientY },
      pan: transform.pan,
      pointerId: event.pointerId
    }
    setPanning(true)
    return true
  }

  function movePan(event: ReactPointerEvent): boolean {
    const start = panStart.current
    if (!start || start.pointerId !== event.pointerId) return false
    setStoredTransform({
      key: imageKey,
      zoom: transform.zoom,
      pan: clampPan(
        {
          x: start.pan.x + event.clientX - start.pointer.x,
          y: start.pan.y + event.clientY - start.pointer.y
        },
        transform.zoom
      )
    })
    return true
  }

  function endPan(event: ReactPointerEvent): void {
    if (panStart.current?.pointerId !== event.pointerId) return
    panStart.current = null
    setPanning(false)
  }

  return {
    viewportRef,
    frameStyle: {
      width: frameWidth,
      height: frameHeight,
      left: `calc(50% - ${frameWidth / 2}px)`,
      top: `calc(50% - ${frameHeight / 2}px)`,
      transform: `translate3d(${transform.pan.x}px, ${transform.pan.y}px, 0) scale(${transform.zoom})`,
      transformOrigin: 'center center'
    },
    zoomLabel: `${Math.round(transform.zoom * 100)}%`,
    canZoomIn: transform.zoom < MAX_ZOOM - 0.001,
    canZoomOut: transform.zoom > MIN_ZOOM + 0.001,
    zoomIn: () => scaleZoomCentered(1.25),
    zoomOut: () => scaleZoomCentered(1 / 1.25),
    resetView,
    beginPan,
    movePan,
    endPan,
    panning,
    spaceHeld: spaceHeldState
  }
}
