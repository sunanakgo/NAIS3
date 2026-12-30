import type { ElementSize } from './use-element-size'

/** 그림과 히스토리 하단 안내의 공통 바깥 여백(px) */
export const STAGE_PADDING = 10
/** 막대가 아래와 오른쪽을 오가도 32px 버튼과 양쪽 여백은 같다. */
export const DOCK_BOTTOM = 32 + STAGE_PADDING * 2
export const DOCK_RIGHT = DOCK_BOTTOM
/** 오른쪽에 서되 글자까지 보여 주는 폭 */
export const DOCK_RIGHT_WIDE = 132

export interface ViewerDock {
  edge: 'bottom' | 'right'
  /** 막대가 차지할 두께(px) */
  thickness: number
  /** 막대 맞은편에 비워 둘 폭(px). 자리가 남는 만큼 비워 그림을 패널 가운데에 둔다 */
  balance: number
}

export interface ViewerWidths {
  from: number
  to: number
}

/**
 * 동작 막대를 그림이 남긴 빈자리에 앉힌다 — 두 자리 중 그림이 더 크게 남는 쪽.
 * 세로 그림은 좌우가, 가로 그림은 위아래가 비므로 어느 쪽이든 그림을 거의 줄이지 않는다.
 * 글자를 단 넓은 막대는 그림을 줄이거나 가운데에서 밀어내지 않을 때만 쓴다.
 */
export function viewerDock(panel: ElementSize, ratio: number, skipIcons = false): ViewerDock {
  const width = panel.width - STAGE_PADDING * 2
  const height = panel.height - STAGE_PADDING * 2
  const besideDock = Math.min(width - DOCK_RIGHT, height * ratio)
  const aboveDock = Math.min(width, (height - DOCK_BOTTOM) * ratio)
  const clamp = (spare: number, dock: number): number =>
    Math.round(Math.min(dock, Math.max(0, spare)))
  const wide = width - besideDock >= DOCK_RIGHT_WIDE * 2
  if (besideDock <= aboveDock || (skipIcons && !wide)) {
    const spare = height - DOCK_BOTTOM - aboveDock / ratio
    return { edge: 'bottom', thickness: DOCK_BOTTOM, balance: clamp(spare, DOCK_BOTTOM) }
  }
  const thickness = wide ? DOCK_RIGHT_WIDE : DOCK_RIGHT
  return { edge: 'right', thickness, balance: clamp(width - thickness - besideDock, thickness) }
}

/** 넓은 우측 막대와 하단 막대를 오갈 때만 중간의 아이콘 전용 막대를 건너뛴다. */
export function skipIconDock(widths: ViewerWidths, height: number, ratio: number): boolean {
  const narrow = Math.min(widths.from, widths.to)
  const wide = Math.max(widths.from, widths.to)
  return (
    viewerDock({ width: narrow, height }, ratio).edge === 'bottom' &&
    viewerDock({ width: wide, height }, ratio).thickness === DOCK_RIGHT_WIDE
  )
}
