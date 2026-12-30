import {
  HISTORY_CLASSIC_WIDTH,
  HISTORY_MAX,
  HISTORY_MIN,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  useLayoutStore
} from '../stores/layout-store'

const PANEL_GAP = 12
// 창 양옆 여백(px-3 두 번)과, 패널이 넓어져도 메인 영역에 남겨 둘 최소 폭
const WINDOW_PADDING = 24
const MAIN_MIN = 320

// 히스토리는 그림을 고르는 곳이라, 좁은 창에서는 그림을 보는 메인 영역에 먼저 자리를 내준다
const STUDIO_MAIN_MIN = 420

/** 스튜디오 히스토리의 최대 폭 — 지금 프롬프트 패널 폭과 메인 최소 폭을 남긴다 */
export function historyMax(): number {
  const { leftOpen, sidebarWidth } = useLayoutStore.getState()
  return Math.max(
    HISTORY_MIN,
    Math.min(
      HISTORY_MAX,
      window.innerWidth -
        (leftOpen ? sidebarWidth + PANEL_GAP : 0) -
        PANEL_GAP -
        WINDOW_PADDING -
        STUDIO_MAIN_MIN
    )
  )
}

/** 화면에 그릴 히스토리 폭 — 기존 배치는 고정 폭 */
export function renderedHistoryWidth(): number {
  const { uiLayout, historyWidth } = useLayoutStore.getState()
  return uiLayout === 'studio' ? Math.min(historyWidth, historyMax()) : HISTORY_CLASSIC_WIDTH
}

/** 창 폭과 히스토리 패널 열림에 따른 프롬프트 패널 최대 폭 */
export function sidebarMax(): number {
  const rightOpen = useLayoutStore.getState().rightOpen
  return Math.max(
    SIDEBAR_MIN,
    Math.min(
      SIDEBAR_MAX,
      window.innerWidth -
        (rightOpen ? renderedHistoryWidth() + PANEL_GAP : 0) -
        PANEL_GAP -
        WINDOW_PADDING -
        MAIN_MIN
    )
  )
}

// SidePageHost의 px-3과 gap-3은 글꼴 크기를 따른다. 접는 동안의 DOM 폭은 쓰지 않는다.
export function targetMainWidth(gap: number): number {
  const { leftOpen, rightOpen, sidebarWidth } = useLayoutStore.getState()
  const left = leftOpen ? Math.min(sidebarWidth, sidebarMax()) + gap : 0
  const right = rightOpen ? renderedHistoryWidth() + gap : 0
  return window.innerWidth - 2 * gap - left - right
}

/** 창 크기와 레이아웃 스토어를 함께 구독 — 계산한 폭이 실제로 바뀔 때만 다시 그린다 */
export function subscribePanelWidths(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  const unsubscribe = useLayoutStore.subscribe(onChange)
  return () => {
    window.removeEventListener('resize', onChange)
    unsubscribe()
  }
}

export function panelGap(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75
}
