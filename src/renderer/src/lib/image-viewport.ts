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

export function useImageViewport(
  width: number,
  height: number,
  padding = 16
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
