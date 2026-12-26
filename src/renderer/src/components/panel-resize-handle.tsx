import { useIsPresent } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'
import { useLayoutStore } from '../stores/layout-store'

/**
 * 패널 안쪽 가장자리의 폭 조절 손잡이. 드래그·방향키(Shift는 크게)·Home/End·더블클릭(기본값)을 받는다.
 * side는 패널이 놓인 쪽 — 오른쪽 패널은 왼쪽으로 끌어야 넓어진다.
 */
export function PanelResizeHandle({
  side,
  label,
  width,
  min,
  max,
  onResize,
  onReset,
  onResizingChange
}: {
  side: 'left' | 'right'
  label: string
  width: number
  min: number
  max: number
  /** 드래그 중에는 save=false, 놓을 때 save=true로 한 번 부른다 */
  onResize: (width: number, save: boolean) => void
  onReset: () => void
  onResizingChange: (resizing: boolean) => void
}): React.JSX.Element {
  const [resizing, setResizing] = useState(false)
  // 진행 중인 드래그를 끝내고 그때까지의 폭을 저장한다 (놓기·창 전환·패널 닫힘·언마운트 공통)
  const finishDragRef = useRef<(() => void) | null>(null)
  const present = useIsPresent()
  const direction = side === 'left' ? 1 : -1
  const clamp = (w: number): number => Math.min(max, Math.max(min, w))

  useEffect(() => () => finishDragRef.current?.(), [])
  useEffect(() => {
    if (!present) finishDragRef.current?.()
  }, [present])

  const setBusy = (busy: boolean): void => {
    setResizing(busy)
    onResizingChange(busy)
    useLayoutStore.getState().setSidebarResizing(busy)
  }

  const startResize = (e: React.MouseEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    finishDragRef.current?.()
    setBusy(true)
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = 'col-resize'
    const startX = e.clientX
    const startW = width
    let latest = startW
    const onMove = (ev: MouseEvent): void => {
      latest = clamp(startW + (ev.clientX - startX) * direction)
      onResize(latest, false)
    }
    const finish = (): void => {
      setBusy(false)
      document.body.style.cursor = prevCursor
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('blur', finish)
      finishDragRef.current = null
      onResize(latest, true)
    }
    finishDragRef.current = finish
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', finish)
    window.addEventListener('blur', finish)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const step = (e.shiftKey ? 48 : 16) * direction
    const next = {
      ArrowLeft: width - step,
      ArrowRight: width + step,
      Home: min,
      End: max
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    onResize(clamp(next), true)
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={cn(
        'absolute inset-y-0 z-10 w-1.5 cursor-col-resize outline-none transition-colors hover:bg-accent/30 focus-visible:bg-accent/50',
        side === 'left' ? 'right-0' : 'left-0',
        resizing && 'bg-accent/40'
      )}
      onMouseDown={startResize}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  )
}
