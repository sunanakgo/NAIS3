import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import { cn } from '../../lib/utils'

const STORAGE_KEY = 'studio_sections'
/** 처음부터 접어 두는 단락 — 한 번 정하면 거의 그대로 쓰는 네거티브는 요약만 보여 준다 */
const CLOSED_BY_DEFAULT = ['negative']

function loadClosed(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    return Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : CLOSED_BY_DEFAULT
  } catch {
    return CLOSED_BY_DEFAULT
  }
}

/** 접힘 상태를 기억하는 섹션 상태 */
function useSectionOpen(id: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => !loadClosed().includes(id))
  const toggle = (): void => {
    const next = !open
    const closed = new Set(loadClosed())
    if (next) closed.delete(id)
    else closed.add(id)
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...closed]))
    setOpen(next)
  }
  return [open, toggle]
}

/**
 * 스튜디오 왼쪽 열의 한 단락. 접으면 내용 대신 한 줄 요약(summary)을 보여 줘
 * 무엇이 설정돼 있는지 펼치지 않고도 알 수 있다.
 */
export function StudioSection({
  id,
  title,
  count,
  summary,
  actions,
  className,
  bodyClassName,
  children
}: {
  id: string
  title: string
  count?: number
  summary?: string
  actions?: React.ReactNode
  className?: string
  bodyClassName?: string
  children: React.ReactNode
}): React.JSX.Element {
  const [open, toggle] = useSectionOpen(id)
  const bodyId = useId()
  return (
    <section className={cn('flex shrink-0 flex-col gap-1.5', open && className)}>
      <div className="flex min-h-7 items-center gap-1.5">
        <h3 className="flex min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={toggle}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded text-left text-[12.5px] font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <ChevronDown
              size={14}
              aria-hidden
              className={cn(
                'shrink-0 text-muted transition-transform motion-reduce:transition-none',
                !open && '-rotate-90'
              )}
            />
            <span className="shrink-0">{title}</span>
            {count !== undefined && count > 0 && (
              <span className="shrink-0 rounded bg-accent-soft px-1.5 font-mono text-[11px] text-accent-ink">
                {count}
              </span>
            )}
            {!open && summary && (
              <span className="min-w-0 truncate text-[12px] font-normal text-muted">{summary}</span>
            )}
          </button>
        </h3>
        {actions}
      </div>
      {open && (
        <div id={bodyId} className={cn('flex flex-col gap-1.5', bodyClassName)}>
          {children}
        </div>
      )}
    </section>
  )
}
