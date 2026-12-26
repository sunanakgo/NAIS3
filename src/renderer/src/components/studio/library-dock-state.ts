import { useCharactersStore } from '../../stores/characters-store'
import { useFragmentsStore } from '../../stores/fragments-store'
import { useCharRefsStore, useVibesStore } from '../../stores/refs-store'

export type DockKind = 'char' | 'frag' | 'vibe' | 'charref'

const setters: Record<DockKind, (open: boolean) => void> = {
  char: (open) => useCharactersStore.getState().setOverlayOpen(open),
  frag: (open) => useFragmentsStore.getState().setOverlayOpen(open),
  vibe: (open) => useVibesStore.getState().setOverlayOpen(open),
  charref: (open) => useCharRefsStore.getState().setOverlayOpen(open)
}

/** 지금 열린 보관함 — 기존 배치의 오버레이와 같은 스토어 플래그를 써서 단축키가 그대로 통한다 */
export function useDockKind(): DockKind | null {
  const char = useCharactersStore((s) => s.overlayOpen)
  const frag = useFragmentsStore((s) => s.overlayOpen)
  const vibe = useVibesStore((s) => s.overlayOpen)
  const charref = useCharRefsStore((s) => s.overlayOpen)
  return char ? 'char' : frag ? 'frag' : vibe ? 'vibe' : charref ? 'charref' : null
}

/** 보관함은 한 번에 하나만 열린다. 이미 열린 것을 다시 고르면 닫는다 */
export function toggleDock(kind: DockKind, current: DockKind | null): void {
  for (const key of Object.keys(setters) as DockKind[]) {
    setters[key](key === kind && current !== kind)
  }
}
