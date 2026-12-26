import type { ElementSize } from './use-element-size'

/** 배율 1은 언제나 칸에 맞춘 크기. 그보다 작게는 줄이지 않는다 */
export const MIN_ZOOM = 1
export const MAX_ZOOM = 16
/** 버튼·단축키로 밟는 단계 (이미지 1픽셀 = 화면 1픽셀을 1로) */
const PIXEL_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16]
/** 이보다 덜 달라지는 단계는 건너뛴다 — 눌렀는데 그대로인 것처럼 보이지 않게 */
const STEP_MARGIN = 1.1

/**
 * 확대 상태. x·y는 칸 가운데에 놓인 그림 위의 지점(0~1)이다.
 * 픽셀이 아니라 비율로 들고 있어 칸 크기가 바뀌거나 크기가 다른 두 그림을 함께 움직여도 같은 곳을 본다.
 */
export interface ZoomView {
  zoom: number
  x: number
  y: number
}

export const FIT_VIEW: ZoomView = { zoom: MIN_ZOOM, x: 0.5, y: 0.5 }

/** object-fit: contain으로 놓인 그림의 크기 */
export function containSize(box: ElementSize, image: ElementSize): ElementSize {
  if (box.width <= 0 || box.height <= 0 || image.width <= 0 || image.height <= 0) {
    return { width: 0, height: 0 }
  }
  const scale = Math.min(box.width / image.width, box.height / image.height)
  return { width: image.width * scale, height: image.height * scale }
}

function clampAxis(center: number, box: number, shown: number): number {
  if (shown <= box) return 0.5
  const half = box / 2 / shown
  return Math.min(1 - half, Math.max(half, center))
}

/** 그림 바깥이 칸 안으로 들어오지 않게 하고, 칸보다 좁은 방향은 가운데에 둔다 */
export function clampView(view: ZoomView, box: ElementSize, fitted: ElementSize): ZoomView {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom))
  return {
    zoom,
    x: clampAxis(view.x, box.width, fitted.width * zoom),
    y: clampAxis(view.y, box.height, fitted.height * zoom)
  }
}

/** point(칸 가운데에서 잰 px) 아래의 그림을 그 자리에 둔 채 배율만 바꾼다 */
export function zoomAt(
  view: ZoomView,
  zoom: number,
  box: ElementSize,
  fitted: ElementSize,
  point = { x: 0, y: 0 }
): ZoomView {
  if (fitted.width <= 0 || fitted.height <= 0) return FIT_VIEW
  const from = clampView(view, box, fitted)
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
  const shift = (offset: number, size: number): number =>
    offset / (size * from.zoom) - offset / (size * next)
  return clampView(
    {
      zoom: next,
      x: from.x + shift(point.x, fitted.width),
      y: from.y + shift(point.y, fitted.height)
    },
    box,
    fitted
  )
}

/** 그림을 dx·dy px만큼 끌어 옮긴다 */
export function panBy(
  view: ZoomView,
  dx: number,
  dy: number,
  box: ElementSize,
  fitted: ElementSize
): ZoomView {
  if (fitted.width <= 0 || fitted.height <= 0) return FIT_VIEW
  const from = clampView(view, box, fitted)
  return clampView(
    {
      zoom: from.zoom,
      x: from.x - dx / (fitted.width * from.zoom),
      y: from.y - dy / (fitted.height * from.zoom)
    },
    box,
    fitted
  )
}

/**
 * 한 단계 확대·축소한 배율. pixelZoom은 이미지 1픽셀이 화면 1픽셀이 되는 배율이다.
 * 100%, 200%처럼 딱 떨어지는 값을 밟고, 줄이다 보면 칸에 맞춘 크기에서 멈춘다.
 */
export function stepZoom(zoom: number, pixelZoom: number, direction: 'in' | 'out'): number {
  const steps = PIXEL_STEPS.map((step) => step * pixelZoom).filter((step) => step > MIN_ZOOM)
  if (direction === 'in') {
    return Math.min(MAX_ZOOM, steps.find((step) => step > zoom * STEP_MARGIN) ?? MAX_ZOOM)
  }
  return steps.reverse().find((step) => step < zoom / STEP_MARGIN) ?? MIN_ZOOM
}

/** 맞춤 상태에서 한 번에 들어가는 배율 — 실제 크기. 이미 그만큼 크게 보이면 두 배 */
export function detailZoom(pixelZoom: number): number {
  return pixelZoom > STEP_MARGIN ? Math.min(MAX_ZOOM, pixelZoom) : 2
}

/** 칸을 꽉 채운 object-contain 이미지에 거는 transform */
export function viewTransform(view: ZoomView, fitted: ElementSize): string | undefined {
  if (view.zoom <= MIN_ZOOM) return undefined
  const x = (0.5 - view.x) * fitted.width * view.zoom
  const y = (0.5 - view.y) * fitted.height * view.zoom
  return `translate(${x}px, ${y}px) scale(${view.zoom})`
}
