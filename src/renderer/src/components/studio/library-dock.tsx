import { useEffect, useRef } from 'react'
import { modelCapabilities } from '@shared/nai-models'
import { useT } from '../../lib/i18n'
import { useGenerationStore } from '../../stores/generation-store'
import { useCharRefsStore, useVibesStore } from '../../stores/refs-store'
import { CharacterOverlay } from '../character-overlay'
import { FragmentOverlay } from '../fragment-overlay'
import { RefOverlay } from '../ref-overlay'
import { cn } from '../../lib/utils'
import { toggleDock, useDockKind } from './library-dock-state'

/**
 * 캐릭터·조각·레퍼런스 보관함 — 프롬프트를 덮지 않고 그 옆에 도킹된다.
 * 프롬프트를 보면서 고를 수 있고, 창이 좁으면(컨테이너 쿼리) 미리보기 위에 겹쳐 뜬다.
 */
export function LibraryDock({ overlay }: { overlay: boolean }): React.JSX.Element | null {
  const t = useT()
  const kind = useDockKind()
  const model = useGenerationStore((s) => s.request.model)
  const { vibes, characterReferences } = modelCapabilities(model)

  // 모델 전환으로 미지원이 된 보관함이 열린 채 남지 않게 닫는다
  useEffect(() => {
    if (!vibes) useVibesStore.getState().setOverlayOpen(false)
    if (!characterReferences) useCharRefsStore.getState().setOverlayOpen(false)
  }, [vibes, characterReferences])

  // 닫히면서 포커스가 사라지면 서랍을 연 버튼으로 돌려준다
  const openerRef = useRef<Element | null>(null)
  const open = kind !== null
  useEffect(() => {
    if (!open) return
    openerRef.current = document.activeElement
    return () => {
      if (document.activeElement && document.activeElement !== document.body) return
      if (openerRef.current instanceof HTMLElement) openerRef.current.focus()
    }
  }, [open])

  if (!kind) return null
  return (
    <aside
      aria-label={t('ui.studioLibraryDrawer')}
      className={cn(
        'absolute inset-y-0 left-0 z-20 mr-3 w-[380px] max-w-full shrink-0 rounded-xl border border-line bg-surface p-3 shadow-lg',
        !overlay && '@min-[840px]:static @min-[840px]:shadow-none'
      )}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.stopPropagation()
        toggleDock(kind, kind)
      }}
    >
      {kind === 'char' ? (
        <CharacterOverlay />
      ) : kind === 'frag' ? (
        <FragmentOverlay />
      ) : (
        <RefOverlay key={kind} kind={kind} />
      )}
    </aside>
  )
}
