import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { modelCapabilities } from '@shared/nai-models'
import { useT } from '../../lib/i18n'
import { PAGE_SWAP, PAGE_TURN } from '../../lib/page-turn'
import { subscribePanelWidths } from '../../lib/panel-widths'
import { cn } from '../../lib/utils'
import { useGenerationStore } from '../../stores/generation-store'
import { useCharRefsStore, useVibesStore } from '../../stores/refs-store'
import { CharacterOverlay } from '../character-overlay'
import { FragmentOverlay } from '../fragment-overlay'
import { RefOverlay } from '../ref-overlay'
import {
  LIBRARY_WIDTH,
  libraryDockWidth,
  toggleDock,
  useDockKind,
  type DockKind
} from './library-dock-state'

const CLOSED = { width: 0, marginRight: '0rem' }
const OPEN = { width: LIBRARY_WIDTH, marginRight: '0.75rem' }

/**
 * 캐릭터·조각·레퍼런스·바이브 보관함 — 프롬프트를 덮지 않고 그 옆에 도킹된다.
 * 프롬프트를 보면서 고를 수 있고, 창이 좁으면 미리보기 위에 겹쳐 뜬다.
 */
export function LibraryDock({ overlay }: { overlay: boolean }): React.JSX.Element {
  const kind = useDockKind()
  const model = useGenerationStore((s) => s.request.model)
  const { vibes, characterReferences } = modelCapabilities(model)

  // 모델 전환으로 미지원이 된 보관함이 열린 채 남지 않게 닫는다
  useEffect(() => {
    if (!vibes) useVibesStore.getState().setOverlayOpen(false)
    if (!characterReferences) useCharRefsStore.getState().setOverlayOpen(false)
  }, [vibes, characterReferences])

  return (
    <AnimatePresence initial={false}>
      {kind && <Drawer key="library" kind={kind} overlay={overlay} />}
    </AnimatePresence>
  )
}

function Drawer({ kind, overlay }: { kind: DockKind; overlay: boolean }): React.JSX.Element {
  const t = useT()
  const present = useIsPresent()
  const reduced = useReducedMotion()
  const ref = useRef<HTMLElement>(null)
  const width = useSyncExternalStore(subscribePanelWidths, libraryDockWidth)
  const docked = !overlay && width > 0
  const transition = reduced ? PAGE_SWAP : PAGE_TURN

  // 닫히는 동안에도 서랍이 남아 있다. 포커스가 안에 있으면 바로 열기 버튼으로 돌려준다.
  useEffect(() => {
    if (!present) return
    const drawer = ref.current
    const opener = document.activeElement
    if (!(opener instanceof HTMLElement) || drawer?.contains(opener)) return
    return () => {
      if (document.activeElement === document.body || drawer?.contains(document.activeElement)) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [present, kind])

  // 겹침 경계를 넘을 때는 히스토리와 동시에 자리를 내줘야 뷰어 폭이 도중에 반대로 튀지 않는다.
  // 안쪽 목록 폭은 고정하고, 보관함끼리 전환할 땐 같은 칸을 쓴다.
  return (
    <motion.div
      inert={!present}
      className="z-20 min-w-0 shrink-0"
      initial={false}
      animate={{ maxWidth: docked ? width : 0 }}
      transition={transition}
    >
      <motion.div
        initial={CLOSED}
        animate={OPEN}
        exit={CLOSED}
        transition={transition}
        className={cn(
          'relative h-full max-w-[100cqw] overflow-clip rounded-xl shadow-lg',
          docked && 'shadow-none'
        )}
      >
        <aside
          ref={ref}
          aria-label={t('ui.studioLibraryDrawer')}
          className="absolute inset-y-0 right-0 max-w-[100cqw] rounded-xl border border-line bg-surface p-3"
          style={{ width: OPEN.width }}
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
      </motion.div>
    </motion.div>
  )
}
