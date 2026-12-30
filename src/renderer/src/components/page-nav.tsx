import { Globe, Image, LayoutGrid, Library, Wand2, type LucideIcon } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import type { MessageId } from '@shared/i18n'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { isAndroid } from '../lib/platform'
import { SLIDE_DURATION_MS, useSlidingIndicator } from '../lib/use-sliding-indicator'
import { useLayoutStore, type CenterMode } from '../stores/layout-store'
import { SEGMENT_THUMB, SEGMENT_TRACK } from './ui/segmented'

type Page = CenterMode

const ALL_PAGES: { id: Page; label: MessageId; icon: LucideIcon }[] = [
  { id: 'main', label: 'ui.main', icon: Image },
  { id: 'scene', label: 'ui.scene', icon: LayoutGrid },
  { id: 'director', label: 'ui.director', icon: Wand2 },
  { id: 'library', label: 'ui.library', icon: Library },
  { id: 'websearch', label: 'ui.web', icon: Globe }
]

/** 웹 탭은 Electron <webview>로 그리므로 안드로이드 앱에는 없다 */
export const PAGES = isAndroid ? ALL_PAGES.filter((p) => p.id !== 'websearch') : ALL_PAGES

/** 탭 전환 pill 애니메이션 길이 — 무거운 작업은 이만큼 기다렸다 시작하면 pill이 끊기지 않는다 */
export const PAGE_NAV_ANIMATION_MS = SLIDE_DURATION_MS

/**
 * 상단 중앙 페이지 네비게이션 (NAIS2 AnimatedNavBar 이식).
 *
 * 활성 pill은 메인 스레드와 떨어져 움직여야 한다 — 페이지 전환은 큰 화면(라이브러리 그리드,
 * 웹 검색의 <webview> 등)을 통째로 마운트하므로 그동안 메인 스레드가 막히기 때문이다.
 * 그래서
 *  1. pill은 FLIP으로 transform만 WAAPI 애니메이션 → 시작만 되면 컴포지터가 재생한다.
 *  2. 클릭하면 pill부터 옮기고, 실제 페이지 전환(setCenterMode)은 그 프레임이 그려진 뒤로 미룬다.
 * (예전 motion layoutId 방식은 매 프레임 JS로 돌아서, 마운트가 끝날 때까지 pill이 멈췄다)
 */
export const PageNav = memo(function PageNav({
  compact = false
}: {
  /** 휴대폰 타이틀 바 — 아이콘만 두고, 누르면 아래 탭도 그 페이지(view)로 */
  compact?: boolean
}): React.JSX.Element {
  const t = useT()
  const centerMode = useLayoutStore((s) => s.centerMode)
  const hiddenPages = useLayoutStore((s) => s.hiddenPages)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const visible = PAGES.filter((p) => p.id === 'main' || !hiddenPages.includes(p.id))

  // 클릭 직후 ~ 실제 전환 전까지 pill이 먼저 가 있을 탭. 스토어가 바뀌면(우리 전환이든 단축키든) 버린다
  const [pending, setPending] = useState<{ id: Page; from: Page } | null>(null)
  if (pending && pending.from !== centerMode) setPending(null)
  const shown = pending?.id ?? centerMode

  const { trackRef, indicatorRef, setItem } = useSlidingIndicator<HTMLElement>(
    shown,
    visible.map((page) => page.id).join(',')
  )
  const scheduled = useRef<{ frame: number; timer: number } | null>(null)

  function cancelScheduled(): void {
    if (!scheduled.current) return
    cancelAnimationFrame(scheduled.current.frame)
    clearTimeout(scheduled.current.timer)
    scheduled.current = null
  }
  useEffect(() => cancelScheduled, [])

  function select(id: Page): void {
    cancelScheduled()
    if (compact) useLayoutStore.getState().setCompactPane('view')
    if (id === centerMode) {
      setPending(null)
      return
    }
    const from = centerMode
    setPending({ id, from })
    // rAF는 다음 페인트 직전, 그 안의 setTimeout은 페인트 직후 — pill 애니메이션이 컴포지터에
    // 넘어간 다음에 무거운 페이지 마운트를 시작한다
    const entry = { frame: 0, timer: 0 }
    entry.frame = requestAnimationFrame(() => {
      entry.timer = window.setTimeout(() => {
        scheduled.current = null
        // 그 사이 단축키 등으로 이미 다른 곳으로 갔다면 덮어쓰지 않는다
        if (useLayoutStore.getState().centerMode === from) {
          useLayoutStore.getState().setCenterMode(id)
        }
      }, 0)
    })
    scheduled.current = entry
  }

  return (
    <nav
      ref={trackRef}
      aria-label={t('ui.pages')}
      className={cn(
        'no-drag pointer-events-auto flex items-center gap-1 p-1',
        studio
          ? SEGMENT_TRACK
          : 'relative rounded-full border border-line/70 bg-surface/95 shadow-md backdrop-blur'
      )}
    >
      {/* 활성 pill — 움직이는 요소라 backdrop-filter는 두지 않는다(매 프레임 배경을 다시 흐리게 그림) */}
      <div
        ref={indicatorRef}
        aria-hidden
        className={cn(
          'inset-y-1',
          studio
            ? SEGMENT_THUMB
            : 'pointer-events-none absolute left-0 rounded-full border border-ink/10 bg-ink/[0.08] shadow-sm opacity-0 will-change-transform'
        )}
        style={{ transformOrigin: '0 0' }}
      />
      {visible.map((page) => {
        const active = shown === page.id
        return (
          <button
            key={page.id}
            ref={(el) => {
              setItem(page.id, el)
            }}
            onClick={() => select(page.id)}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative z-10 rounded-full font-medium transition-colors',
              compact ? 'grid size-9 place-items-center' : 'px-4 py-1.5 text-[13px]',
              active ? 'text-ink' : 'text-muted hover:text-ink'
            )}
          >
            {compact ? (
              <>
                <page.icon className="size-[18px]" aria-hidden />
                <span className="sr-only">{t(page.label)}</span>
              </>
            ) : (
              <span className="flex items-center gap-2 whitespace-nowrap">
                <page.icon className="size-4" />
                {t(page.label)}
              </span>
            )}
          </button>
        )
      })}
    </nav>
  )
})
