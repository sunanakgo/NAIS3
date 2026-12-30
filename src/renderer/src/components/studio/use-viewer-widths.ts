import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { panelGap, targetMainWidth } from '../../lib/panel-widths'
import type { ViewerWidths } from '../../lib/viewer-dock'
import { useLayoutStore } from '../../stores/layout-store'
import { libraryDockWidth, useDockKind } from './library-dock-state'

/** 패널을 접고 펼 때만 도착 폭을 한 번 구한다. 창 크기 변경과 손잡이 드래그는 실측을 따른다. */
export function useViewerWidths(
  ref: RefObject<HTMLElement | null>,
  width: number | undefined
): ViewerWidths | null {
  const left = useLayoutStore((s) => s.leftOpen)
  const right = useLayoutStore((s) => s.rightOpen)
  const dragging = useLayoutStore((s) => s.sidebarResizing)
  const library = useDockKind() !== null
  const [widths, setWidths] = useState<ViewerWidths | null>(null)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    const viewer = ref.current
    if (!mounted.current || !viewer) {
      mounted.current = true
      return
    }
    const gap = panelGap()
    const main = targetMainWidth(gap)
    const drawer = library ? libraryDockWidth(gap) : 0
    const from = viewer.clientWidth
    const borders = viewer.offsetWidth - from
    const to = Math.round(main - drawer - borders)
    if (!from || !(to > 0) || from === to) {
      setWidths(null)
      return
    }
    // 접다가 바로 펼치면 직전 목표를 출발점으로 삼아 같은 두 배치 사이를 되짚는다.
    setWidths((prev) => ({ from: prev?.from === to ? prev.to : from, to }))
  }, [ref, left, right, library])

  useLayoutEffect(() => {
    if (!widths) return
    const cancel = (): void => setWidths(null)
    window.addEventListener('resize', cancel)
    return () => window.removeEventListener('resize', cancel)
  }, [widths])

  if (widths && (dragging || width === widths.to)) setWidths(null)
  return widths
}
