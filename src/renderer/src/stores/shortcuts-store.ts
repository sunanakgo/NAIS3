import { create } from 'zustand'
import type { MessageId } from '@shared/i18n'
import { modelCapabilities } from '@shared/nai-models'
import { t } from '../lib/i18n'
import { PARAMS_MODAL, hasOpenModal } from '../lib/modal-guard'
import { useCharactersStore } from './characters-store'
import { useFragmentsStore } from './fragments-store'
import { useGenerationStore } from './generation-store'
import { useLayoutStore } from './layout-store'
import { useCharRefsStore, useVibesStore } from './refs-store'
import { useScenesStore } from './scenes-store'
import { useSidePageStore } from './side-page-store'
import { toast } from './toast-store'

export type ShortcutAction =
  | 'generate'
  | 'toggleLeft'
  | 'toggleRight'
  | 'openSettings'
  | 'modeMain'
  | 'modeScene'
  | 'modeDirector'
  | 'openCharacter'
  | 'openFragment'
  | 'openVibe'
  | 'openCharRef'
  | 'openParams'
  | 'resetFragmentCounters'

export const SHORTCUT_LABELS: Record<ShortcutAction, MessageId> = {
  generate: 'ui.generateGenerateScenes',
  toggleLeft: 'ui.togglePromptPanel',
  toggleRight: 'ui.toggleHistoryPanel',
  openSettings: 'ui.openSettings',
  modeMain: 'ui.mainMode',
  modeScene: 'ui.sceneMode',
  modeDirector: 'ui.directorMode',
  openCharacter: 'ui.openCharacters',
  openFragment: 'ui.openFragments',
  openVibe: 'ui.openVibes',
  openCharRef: 'ui.openReferences',
  openParams: 'ui.openGenerationParameters',
  resetFragmentCounters: 'ui.resetSequentialFragmentCounters'
}

const DEFAULTS: Record<ShortcutAction, string> = {
  generate: 'Mod+Enter',
  toggleLeft: 'Mod+[',
  toggleRight: 'Mod+]',
  openSettings: 'Mod+,',
  modeMain: 'Mod+1',
  modeScene: 'Mod+2',
  modeDirector: 'Mod+3',
  openCharacter: 'Mod+D',
  openFragment: 'Mod+F',
  openVibe: 'Mod+I',
  openCharRef: 'Mod+Shift+I',
  openParams: 'Mod+P',
  resetFragmentCounters: 'Mod+Shift+R'
}

const isMac = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac')

const IGNORED_KEYS = new Set([
  'Meta',
  'Control',
  'Shift',
  'Alt',
  'Dead',
  'Process',
  'Unidentified',
  ''
])

function normalizeSavedCombo(combo: string): string {
  if (combo === ' ') return 'Space'
  if (combo.endsWith('+ ')) return `${combo.slice(0, -1)}Space`
  return combo
}

/** KeyboardEvent → 정규화 콤보 문자열 (예: "Mod+Enter") */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (e.isComposing || IGNORED_KEYS.has(e.key)) return null
  const parts: string[] = []
  if (e.metaKey || e.ctrlKey) parts.push('Mod')
  if (e.shiftKey) parts.push('Shift')
  if (e.altKey) parts.push('Alt')
  const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key
  parts.push(key)
  return parts.join('+')
}

/** 표시용 (⌘/Ctrl, ↵ 등). '+' 키와 Space도 손실 없이 표시한다. */
export function formatCombo(combo: string): string {
  const tokens: string[] = []
  let rest = combo
  for (const prefix of ['Mod+', 'Shift+', 'Alt+'] as const) {
    if (rest.startsWith(prefix)) {
      tokens.push(prefix.slice(0, -1))
      rest = rest.slice(prefix.length)
    }
  }
  if (rest) tokens.push(rest)
  return tokens
    .map((tok) => {
      if (tok === 'Mod') return isMac ? '⌘' : 'Ctrl'
      if (tok === 'Shift') return '⇧'
      if (tok === 'Alt') return isMac ? '⌥' : 'Alt'
      if (tok === 'Enter') return '↵'
      if (tok === ' ' || tok === 'Space') return 'Space'
      return tok
    })
    .join(' ')
}

interface ShortcutsState {
  bindings: Record<ShortcutAction, string>
  recording: ShortcutAction | null
  setRecording: (a: ShortcutAction | null) => void
  setBinding: (a: ShortcutAction, combo: string) => void
  resetDefaults: () => void
  hydrate: () => Promise<void>
}

function runAction(action: ShortcutAction): void {
  const layout = useLayoutStore.getState()
  switch (action) {
    case 'generate': {
      if (layout.centerMode === 'scene') {
        // 모든 프리셋의 예약 총합 기준 (씬 생성 버튼과 동일)
        if (useScenesStore.getState().reservedTotal > 0)
          void useScenesStore.getState().generateReserved()
      } else {
        void useGenerationStore.getState().generate()
      }
      break
    }
    case 'toggleLeft':
      layout.toggleLeft()
      break
    case 'toggleRight':
      layout.toggleRight()
      break
    case 'openSettings':
      layout.setSettingsOpen(true)
      break
    case 'modeMain':
      layout.setCenterMode('main')
      break
    case 'modeScene':
      if (!layout.hiddenPages.includes('scene')) layout.setCenterMode('scene')
      break
    case 'modeDirector':
      if (!layout.hiddenPages.includes('director')) layout.setCenterMode('director')
      break
    case 'openCharacter':
      toggleOverlay('char')
      break
    case 'openFragment':
      toggleOverlay('frag')
      break
    case 'openVibe':
      toggleOverlay('vibe')
      break
    case 'openCharRef':
      toggleOverlay('cref')
      break
    case 'openParams':
      if (!layout.leftOpen) {
        layout.toggleLeft()
        layout.setParamsOpen(true)
      } else {
        layout.setParamsOpen(!layout.paramsOpen)
      }
      break
    case 'resetFragmentCounters':
      void useFragmentsStore
        .getState()
        .resetSequential()
        .then(() => toast(t('ui.sequentialFragmentCountersReset'), 'success'))
      break
  }
}

function toggleOverlay(target: 'char' | 'frag' | 'vibe' | 'cref'): void {
  const caps = modelCapabilities(useGenerationStore.getState().request.model)
  if ((target === 'vibe' && !caps.vibes) || (target === 'cref' && !caps.characterReferences)) {
    toast(t('ui.notYetSupportedByTheSelectedModel'), 'info')
    return
  }
  const layout = useLayoutStore.getState()
  if (!layout.leftOpen) layout.toggleLeft()
  const chars = useCharactersStore.getState()
  const frags = useFragmentsStore.getState()
  const vibes = useVibesStore.getState()
  const crefs = useCharRefsStore.getState()
  const open = {
    char: chars.overlayOpen,
    frag: frags.overlayOpen,
    vibe: vibes.overlayOpen,
    cref: crefs.overlayOpen
  }
  const willOpen = !open[target]
  chars.setOverlayOpen(false)
  frags.setOverlayOpen(false)
  vibes.setOverlayOpen(false)
  crefs.setOverlayOpen(false)
  if (!willOpen) return
  if (target === 'char') chars.setOverlayOpen(true)
  else if (target === 'frag') frags.setOverlayOpen(true)
  else if (target === 'vibe') vibes.setOverlayOpen(true)
  else crefs.setOverlayOpen(true)
}

export const useShortcutsStore = create<ShortcutsState>((set, get) => ({
  bindings: { ...DEFAULTS },
  recording: null,
  setRecording: (recording) => set({ recording }),
  setBinding: (a, combo) => {
    const current = get().bindings
    const conflict = (Object.entries(current) as [ShortcutAction, string][]).find(
      ([action, existing]) => action !== a && existing === combo
    )
    if (conflict) {
      toast(t('ui.shortcutAlreadyInUse', t(SHORTCUT_LABELS[conflict[0]])), 'error')
      return
    }
    const bindings = { ...current, [a]: combo }
    set({ bindings, recording: null })
    void window.nais.invoke('settings:set', { key: 'shortcuts', value: JSON.stringify(bindings) })
  },
  resetDefaults: () => {
    set({ bindings: { ...DEFAULTS }, recording: null })
    void window.nais.invoke('settings:set', {
      key: 'shortcuts',
      value: JSON.stringify(DEFAULTS)
    })
  },
  hydrate: async () => {
    const { value } = await window.nais.invoke('settings:get', { key: 'shortcuts' })
    if (value) {
      try {
        const parsed = JSON.parse(value) as Partial<Record<ShortcutAction, string>>
        const normalized: Partial<Record<ShortcutAction, string>> = {}
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string') normalized[k as ShortcutAction] = normalizeSavedCombo(v)
        }
        set({ bindings: { ...DEFAULTS, ...normalized } })
      } catch {
        /* 무시 */
      }
    }
  }
}))

/** 전역 키다운 핸들러 — App에서 1회 바인딩 */
export function bindShortcuts(): () => void {
  const handler = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.repeat || e.isComposing) return
    const st = useShortcutsStore.getState()
    // 단축키 녹화 중이면 여기서 처리하지 않음 (설정 UI가 직접 캡처)
    if (st.recording) return
    // 온보딩·설정·사이드 페이지·인페인트·모달 뒤에서 생성·탭 전환이 일어나지 않게.
    // 파라미터 대화상자는 단축키(openParams)로 닫을 수 있어야 하므로 막지 않고,
    // 팝오버(role="dialog")도 모달이 아니므로 막지 않는다.
    const layout = useLayoutStore.getState()
    if (layout.onboardingOpen || layout.settingsOpen) return
    if (useSidePageStore.getState().page) return
    if (useGenerationStore.getState().inpaintTarget) return
    if (hasOpenModal([PARAMS_MODAL])) return
    const combo = comboFromEvent(e)
    if (!combo) return
    const entry = (Object.entries(st.bindings) as [ShortcutAction, string][]).find(
      ([, c]) => c === combo
    )
    if (!entry) return
    // 파라미터 대화상자가 열려 있으면 그 대화상자를 닫는 단축키만 통과시킨다
    if (entry[0] !== 'openParams' && hasOpenModal()) return
    // 텍스트 입력 중엔 Enter 단독 등은 방해하지 않되, Mod 조합 단축키는 허용
    const target = e.target as HTMLElement | null
    const typing =
      target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
    if (typing && !e.metaKey && !e.ctrlKey) return
    e.preventDefault()
    runAction(entry[0])
  }
  window.addEventListener('keydown', handler)
  return () => window.removeEventListener('keydown', handler)
}
