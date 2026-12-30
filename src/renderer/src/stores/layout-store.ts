import { create } from 'zustand'
import { isAndroid } from '../lib/platform'
import { recordNav } from '../lib/nav-history'

export type CenterMode = 'main' | 'scene' | 'director' | 'library' | 'websearch'
/** The one panel a phone shows at a time (lib/platform isCompact) */
export type CompactPane = 'prompt' | 'view' | 'history'
/** classic = 기존 배치, studio = 프롬프트·설정·이미지 동작을 한 화면에 모은 시험 배치 */
export type UiLayout = 'classic' | 'studio'

interface LayoutState {
  leftOpen: boolean
  rightOpen: boolean
  settingsOpen: boolean
  paramsOpen: boolean
  centerMode: CenterMode
  /** 좌측 사이드바 폭 (드래그로 조절, 영속) */
  sidebarWidth: number
  /** 좌측 사이드바 폭 드래그 중 여부 (<webview> 포인터 가로채기 방지) */
  sidebarResizing: boolean
  /** 상단 탭에서 숨긴 페이지 (메인은 숨길 수 없음) */
  hiddenPages: CenterMode[]
  quickGenerationControlsEnabled: boolean
  uiLayout: UiLayout
  /** 스튜디오 배치의 히스토리 폭 (드래그로 조절, 영속) */
  historyWidth: number
  /** 새 설치 첫 실행 온보딩 표시 여부 (메인이 새 DB를 만들 때 onboarding_pending=1을 남긴다) */
  onboardingOpen: boolean
  /** 이번 실행에서 온보딩을 막 마쳤다 — 작업 화면을 페이드인으로 드러낸다 */
  onboardingFinished: boolean
  compactPane: CompactPane
  toggleLeft: () => void
  toggleRight: () => void
  setSettingsOpen: (open: boolean) => void
  setParamsOpen: (open: boolean) => void
  setCenterMode: (mode: CenterMode) => void
  setCompactPane: (pane: CompactPane) => void
  setSidebarWidth: (w: number, save?: boolean) => void
  setSidebarResizing: (resizing: boolean) => void
  setPageHidden: (page: CenterMode, hidden: boolean) => void
  setQuickGenerationControlsEnabled: (enabled: boolean) => void
  setUiLayout: (layout: UiLayout) => void
  setHistoryWidth: (w: number, save?: boolean) => void
  finishOnboarding: () => void
  hydrate: () => Promise<void>
}

export const SIDEBAR_MIN = 340
export const SIDEBAR_MAX = 640
export const SIDEBAR_DEFAULT = 400
/** 기존 배치의 고정 히스토리 폭 */
export const HISTORY_CLASSIC_WIDTH = 240
export const HISTORY_MIN = 200
export const HISTORY_MAX = 520
export const HISTORY_DEFAULT = 300

const clampHistoryWidth = (w: number): number =>
  Math.min(HISTORY_MAX, Math.max(HISTORY_MIN, Math.round(w)))

function persist(key: string, value: boolean): void {
  void window.nais.invoke('settings:set', { key, value: value ? '1' : '0' })
}

export const useLayoutStore = create<LayoutState>((set, get) => ({
  leftOpen: true,
  rightOpen: true,
  settingsOpen: false,
  paramsOpen: false,
  centerMode: 'main',
  sidebarWidth: Math.min(
    SIDEBAR_MAX,
    Math.max(SIDEBAR_MIN, Number(localStorage.getItem('sidebar_width')) || SIDEBAR_DEFAULT)
  ),
  sidebarResizing: false,
  setSidebarWidth: (w, save = true) => {
    const clamped = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)))
    set({ sidebarWidth: clamped })
    if (save) localStorage.setItem('sidebar_width', String(clamped))
  },
  setSidebarResizing: (sidebarResizing) => set({ sidebarResizing }),
  hiddenPages: [],
  quickGenerationControlsEnabled: false,
  setQuickGenerationControlsEnabled: (quickGenerationControlsEnabled) => {
    set({ quickGenerationControlsEnabled })
    persist('ui_quick_generation_controls', quickGenerationControlsEnabled)
  },
  uiLayout: 'classic',
  setUiLayout: (uiLayout) => {
    // 파라미터는 배치마다 다른 자리(대화상자 / 인라인)에 열리므로 넘나들지 않게 닫는다
    set({ uiLayout, paramsOpen: false })
    void window.nais.invoke('settings:set', { key: 'ui_layout', value: uiLayout })
  },
  historyWidth: clampHistoryWidth(Number(localStorage.getItem('history_width')) || HISTORY_DEFAULT),
  setHistoryWidth: (w, save = true) => {
    const historyWidth = clampHistoryWidth(w)
    set({ historyWidth })
    if (save) localStorage.setItem('history_width', String(historyWidth))
  },
  setCenterMode: (centerMode) => {
    if (centerMode !== get().centerMode) recordNav() // 마우스 뒤로/앞으로용 히스토리
    set({ centerMode })
  },
  setPageHidden: (page, hidden) => {
    if (page === 'main') return // 메인은 항상 표시
    const hiddenPages = hidden
      ? [...new Set([...get().hiddenPages, page])]
      : get().hiddenPages.filter((p) => p !== page)
    set({ hiddenPages })
    void window.nais.invoke('settings:set', {
      key: 'ui_hidden_pages',
      value: JSON.stringify(hiddenPages)
    })
    // 지금 보고 있는 탭을 숨기면 메인으로
    if (hidden && get().centerMode === page) get().setCenterMode('main')
  },
  toggleLeft: () => {
    const leftOpen = !get().leftOpen
    // 파라미터 대화상자는 좌측 패널 안에 있으므로 패널을 닫으면 함께 닫는다.
    // 그대로 두면 패널을 다시 열 때 대화상자가 되살아난다.
    set(leftOpen ? { leftOpen } : { leftOpen, paramsOpen: false })
    persist('ui_left_open', leftOpen)
  },
  toggleRight: () => {
    const rightOpen = !get().rightOpen
    set({ rightOpen })
    persist('ui_right_open', rightOpen)
  },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setParamsOpen: (paramsOpen) => set({ paramsOpen }),
  compactPane: 'prompt',
  setCompactPane: (compactPane) => set({ compactPane }),
  onboardingOpen: false,
  onboardingFinished: false,
  finishOnboarding: () => {
    set({ onboardingOpen: false, onboardingFinished: true })
    void window.nais.invoke('settings:set', { key: 'onboarding_pending', value: '0' })
  },
  hydrate: async () => {
    const [left, right, hidden, quickGenerationControls, onboarding, layout] = await Promise.all([
      window.nais.invoke('settings:get', { key: 'ui_left_open' }),
      window.nais.invoke('settings:get', { key: 'ui_right_open' }),
      window.nais.invoke('settings:get', { key: 'ui_hidden_pages' }),
      window.nais.invoke('settings:get', { key: 'ui_quick_generation_controls' }),
      window.nais.invoke('settings:get', { key: 'onboarding_pending' }),
      window.nais.invoke('settings:get', { key: 'ui_layout' })
    ])
    let hiddenPages: CenterMode[] = []
    try {
      if (hidden.value) hiddenPages = JSON.parse(hidden.value) as CenterMode[]
    } catch {
      // 손상된 값은 무시
    }
    set({
      leftOpen: left.value !== '0',
      rightOpen: right.value !== '0',
      hiddenPages,
      quickGenerationControlsEnabled: quickGenerationControls.value === '1',
      uiLayout: !isAndroid && layout.value === 'studio' ? 'studio' : 'classic',
      // 키가 없는 기존 설치는 온보딩을 보지 않는다
      onboardingOpen: onboarding.value === '1'
    })
  }
}))
