import { useCallback, useMemo, useRef, useState } from 'react'
import type { ElementSize } from './use-element-size'
import {
  clampView,
  detailZoom,
  FIT_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  panBy,
  stepZoom,
  zoomAt,
  type ZoomView
} from './zoom-view'

/** 그림이 놓인 칸을 잰 값 */
export interface ZoomPane {
  box: ElementSize
  /** 칸에 맞춘 그림의 크기 */
  fitted: ElementSize
  /** 이미지 1픽셀이 화면 1픽셀이 되는 배율 */
  pixelZoom: number
}

export interface ImageZoom {
  view: ZoomView
  zoomed: boolean
  /** 화면 픽셀 기준 배율(%). 그림을 재기 전엔 null */
  percent: number | null
  canZoomIn: boolean
  /** 버튼·단축키로 바뀔 때만 부드럽게 움직인다. 휠과 끌기는 손을 바로 따라와야 한다 */
  animate: boolean
  setPane: (pane: ZoomPane | null) => void
  update: (next: (view: ZoomView) => ZoomView, animate?: boolean) => void
  zoomIn: () => void
  zoomOut: () => void
  pan: (dx: number, dy: number) => void
  reset: () => void
  /** 실제 크기로 (맞춤이 이미 그쯤이면 두 배로) */
  showDetail: () => void
  /** showDetail이 실제 크기가 아니라 두 배로 가는지 */
  detailIsDouble: boolean
}

/** 한 그림(비교 중에는 두 그림)이 함께 쓰는 확대 상태. key가 바뀌면 전체가 보이는 상태로 돌아간다 */
export function useImageZoom(key: string): ImageZoom {
  const [stored, setStored] = useState({ key, view: FIT_VIEW, animate: false })
  const [pane, setPane] = useState<ZoomPane | null>(null)
  const latestPane = useRef<ZoomPane | null>(null)
  const measure = useCallback((next: ZoomPane | null) => {
    latestPane.current = next
    setPane(next)
  }, [])
  const current = stored.key === key ? stored : { key, view: FIT_VIEW, animate: false }
  // A를 확대하고 B를 거쳐 A로 돌아와도 이전 확대 위치가 되살아나지 않게 한다.
  if (stored.key !== key) setStored(current)

  const update = useCallback(
    (next: (view: ZoomView) => ZoomView, animate = false): void => {
      setStored((prev) => ({ key, view: next(prev.key === key ? prev.view : FIT_VIEW), animate }))
    },
    [key]
  )

  // 패널 폭이 계속 달라져도 보이는 위치와 배율이 같으면 도구는 그대로 쓴다.
  // 버튼과 단축키는 누르는 시점의 실제 칸 크기로 계산한다.
  const { x, y, zoom } = pane ? clampView(current.view, pane.box, pane.fitted) : FIT_VIEW
  const percent = pane ? Math.round((zoom / pane.pixelZoom) * 100) : null
  const detailIsDouble = pane ? detailZoom(pane.pixelZoom) !== pane.pixelZoom : false
  return useMemo(() => {
    const zoomTo = (target: (zoom: number, pixelZoom: number) => number): void => {
      const pane = latestPane.current
      if (!pane) return
      update((from) => zoomAt(from, target(from.zoom, pane.pixelZoom), pane.box, pane.fitted), true)
    }
    return {
      view: { x, y, zoom },
      zoomed: zoom > MIN_ZOOM + 0.001,
      percent,
      canZoomIn: zoom < MAX_ZOOM - 0.001,
      animate: current.animate,
      setPane: measure,
      update,
      zoomIn: () => zoomTo((zoom, pixelZoom) => stepZoom(zoom, pixelZoom, 'in')),
      zoomOut: () => zoomTo((zoom, pixelZoom) => stepZoom(zoom, pixelZoom, 'out')),
      pan: (dx, dy) => {
        const pane = latestPane.current
        if (pane) update((from) => panBy(from, dx, dy, pane.box, pane.fitted), true)
      },
      reset: () => update(() => FIT_VIEW, true),
      showDetail: () => zoomTo((_, pixelZoom) => detailZoom(pixelZoom)),
      detailIsDouble
    }
  }, [x, y, zoom, percent, detailIsDouble, current.animate, measure, update])
}
