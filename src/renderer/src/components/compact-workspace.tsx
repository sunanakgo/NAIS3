import { History, Image, PenLine, type LucideIcon } from 'lucide-react'
import { useEffect } from 'react'
import type { QueueStatus } from '@shared/types'
import type { MessageId } from '@shared/i18n'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore, type CompactPane } from '../stores/layout-store'
import { CenterView } from './center-view'
import { HistoryPanel } from './history-panel'
import { PAGES } from './page-nav'
import { PromptPanel } from './prompt-panel'

function isGenerating(queue: QueueStatus | null): boolean {
  return queue?.items.some((i) => i.state === 'pending' || i.state === 'generating') ?? false
}

/**
 * 휴대폰 작업 화면 — 프롬프트, 가운데 페이지(이미지·씬 등), 히스토리를 한 번에 하나씩 보여 주고 아래 탭으로 오간다.
 * 안 보이는 칸도 마운트된 채로 숨겨 두어 입력 중이던 프롬프트나 스크롤 위치가 그대로 남는다
 */
export function CompactWorkspace(): React.JSX.Element {
  const pane = useLayoutStore((s) => s.compactPane)

  useEffect(() => {
    const show = (next: CompactPane): void => {
      if (useLayoutStore.getState().compactPane !== next) {
        useLayoutStore.getState().setCompactPane(next)
      }
    }
    // 생성을 시작하면 결과가 나올 화면으로 — 프롬프트 칸에서 눌렀을 때만 (히스토리를 보던 중이면 두고)
    const offQueue = useGenerationStore.subscribe((s, prev) => {
      if (
        isGenerating(s.queue) &&
        !isGenerating(prev.queue) &&
        useLayoutStore.getState().compactPane === 'prompt'
      ) {
        show('view')
      }
    })
    // 뒤로 가기 등으로 페이지가 바뀌어도 그 페이지를 보여 준다
    const offLayout = useLayoutStore.subscribe((s, prev) => {
      if (s.centerMode !== prev.centerMode) show('view')
    })
    return () => {
      offQueue()
      offLayout()
    }
  }, [])

  return (
    // 가로로 눕히면 세로 공간이 귀하다 — 탭을 오른쪽 세로 막대로 옮긴다
    <div className="flex min-w-0 flex-1 flex-col gap-2 landscape:flex-row">
      <div className={cn('flex min-h-0 min-w-0 flex-1', pane !== 'prompt' && 'hidden')}>
        <PromptPanel />
      </div>
      <main className={cn('relative flex min-h-0 min-w-0 flex-1', pane !== 'view' && 'hidden')}>
        <CenterView />
      </main>
      <div className={cn('flex min-h-0 min-w-0 flex-1', pane !== 'history' && 'hidden')}>
        <HistoryPanel />
      </div>
      <PaneTabs />
    </div>
  )
}

/** 아래 탭 — 엄지가 닿는 자리. 가운데 칸은 상단에서 고른 페이지 이름을 단다 */
function PaneTabs(): React.JSX.Element {
  const t = useT()
  const pane = useLayoutStore((s) => s.compactPane)
  const setPane = useLayoutStore((s) => s.setCompactPane)
  const centerMode = useLayoutStore((s) => s.centerMode)
  const generating = useGenerationStore((s) => isGenerating(s.queue))
  const pausedIdle = useGenerationStore(
    (s) => Boolean(s.queue?.paused) && !s.queue?.items.some((i) => i.state === 'generating')
  )
  const page = PAGES.find((p) => p.id === centerMode)
  const tabs: { id: CompactPane; label: MessageId; icon: LucideIcon }[] = [
    { id: 'prompt', label: 'ui.prompt', icon: PenLine },
    {
      id: 'view',
      label: centerMode === 'main' || !page ? 'ui.image' : page.label,
      icon: page?.icon ?? Image
    },
    { id: 'history', label: 'ui.history', icon: History }
  ]
  return (
    <nav
      aria-label={t('ui.workspacePanes')}
      className="flex shrink-0 gap-1 rounded-xl border border-line bg-surface p-1 landscape:w-20 landscape:flex-col"
    >
      {tabs.map((tab) => {
        const active = pane === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => setPane(tab.id)}
            className={cn(
              'relative flex h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11.5px] font-medium transition-colors landscape:h-auto',
              active ? 'bg-ink/[0.08] text-ink' : 'text-muted hover:text-ink'
            )}
          >
            <span className="relative">
              <tab.icon className="size-5" aria-hidden />
              {/* 다른 칸을 보는 동안에도 생성이 돌고 있음을 알린다 */}
              {tab.id === 'view' && generating && (
                <span
                  aria-hidden
                  className={cn(
                    'absolute -right-1 -top-0.5 size-2 rounded-full bg-accent ring-2 ring-surface motion-reduce:animate-none',
                    !pausedIdle && 'animate-pulse'
                  )}
                />
              )}
            </span>
            {t(tab.label)}
          </button>
        )
      })}
    </nav>
  )
}
