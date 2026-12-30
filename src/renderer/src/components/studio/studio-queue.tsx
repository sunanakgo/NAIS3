import { useSortable } from '@dnd-kit/sortable'
import { ArrowUpToLine, GripVertical, ListOrdered, Loader2, Trash2, X } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { QueueItem } from '@shared/types'
import { useT } from '../../lib/i18n'
import { useSceneNames } from '../../lib/use-scene-names'
import { cn } from '../../lib/utils'
import { useGenerationStore } from '../../stores/generation-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useScenesStore } from '../../stores/scenes-store'
import { useStudioStore } from '../../stores/studio-store'
import { SortableList } from '../sortable-list'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '../ui/context-menu'
import { TILE_FRAME, TILE_GRID } from './history-tile'

/** 격자 앞자리에 세우는 대기 항목 수 — 큰 배치가 기록을 화면 밖으로 밀어내지 않게 */
const MAX_QUEUE_TILES = 6
/** 목록이 한 번에 그리는 줄 수 — 씬 예약은 수백 장까지 쌓인다 */
const QUEUE_ROWS_STEP = 100

const ROW_BUTTON =
  'grid size-6 shrink-0 place-items-center rounded text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent aria-disabled:pointer-events-none aria-disabled:opacity-30'

/** 직접 알리므로 dnd-kit의 영어 안내는 끈다 */
const SILENT_DRAG = {
  announcements: {
    onDragStart: () => undefined,
    onDragOver: () => undefined,
    onDragEnd: () => undefined,
    onDragCancel: () => undefined
  }
}

const cancelItems = (ids: string[]): void => void window.nais.invoke('queue:cancel', { ids })

/** 만드는 중·기다리는 이미지. 기록과 같은 크기의 칸으로 보여 주고, 펼치면 순서를 바꾸는 목록이 된다 */
export function StudioQueue({ hideTiles }: { hideTiles: boolean }): React.JSX.Element | null {
  const t = useT()
  const items = useGenerationStore((s) => s.queue?.items)
  const listOpen = useStudioStore((s) => s.queueListOpen)
  const generating = useMemo(() => (items ?? []).filter((i) => i.state === 'generating'), [items])
  const pending = useMemo(() => (items ?? []).filter((i) => i.state === 'pending'), [items])
  const showList = listOpen && pending.length > 0
  const headingRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // 뷰어의 진행 막대에서 펼쳤는데 기록을 한참 내려 보던 중이면 목록이 화면 밖에 있다
    if (listOpen) headingRef.current?.scrollIntoView({ block: 'nearest' })
  }, [listOpen])
  if (generating.length + pending.length === 0 || (hideTiles && !showList)) return null
  const tiles = pending.slice(0, Math.max(0, MAX_QUEUE_TILES - generating.length))

  return (
    <section aria-label={t('ui.studioQueue')} className="mb-3">
      <div ref={headingRef} className="mb-1.5 flex min-h-6 items-center gap-1">
        <h3 className="mr-auto truncate text-[12px] text-muted">
          {t(generating.length > 0 ? 'ui.generating' : 'ui.studioQueue')}
        </h3>
        {showList && (
          <button
            type="button"
            aria-label={t('ui.studioQueueClear')}
            title={t('ui.studioQueueClear')}
            onClick={() => cancelItems(pending.map((item) => item.id))}
            className={cn(ROW_BUTTON, 'hover:text-danger-ink')}
          >
            <Trash2 size={13} aria-hidden />
          </button>
        )}
        {pending.length > 0 && (
          <QueueListToggle
            count={pending.length}
            className={showList ? 'bg-surface-2 text-ink' : 'text-muted'}
          />
        )}
      </div>
      {showList ? (
        <>
          {generating.map((item) => (
            <GeneratingRow key={item.id} item={item} />
          ))}
          <QueueList pending={pending} />
        </>
      ) : (
        <ul className={TILE_GRID}>
          {generating.map((item) => (
            <GeneratingTile key={item.id} />
          ))}
          {tiles.map((item) => (
            <PendingTile key={item.id} item={item} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** 대기 장수를 적은 단추. 히스토리의 대기열 목록을 펴고 접는다 */
export function QueueListToggle({
  count,
  compact = false,
  className
}: {
  count: number
  /** 폭이 좁은 자리 — 숫자만 보이고 이름은 aria-label로 */
  compact?: boolean
  className?: string
}): React.JSX.Element {
  const t = useT()
  const open = useStudioStore((s) => s.queueListOpen)
  const setOpen = useStudioStore((s) => s.setQueueListOpen)
  const historyOpen = useLayoutStore((s) => s.rightOpen)
  const expanded = open && historyOpen
  const label = t('ui.studioPendingValue', count.toLocaleString())
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={compact ? label : undefined}
      title={compact ? label : t('ui.studioQueue')}
      onClick={() => setOpen(!expanded)}
      className={cn(
        'flex min-h-6 shrink-0 items-center rounded text-[12px] tabular-nums outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent',
        compact ? 'gap-1 px-1' : 'gap-1.5 px-1.5',
        className
      )}
    >
      <ListOrdered size={13} aria-hidden className="shrink-0" />
      {compact ? count.toLocaleString() : label}
    </button>
  )
}

/** 줄에 적을 이름 — 씬 예약은 씬·출연 이름, 나머지는 프롬프트 */
function useItemTitle(items: QueueItem[]): (item: QueueItem) => string {
  const names = useSceneNames(items.map((item) => item.request.sceneId))
  const casts = useScenesStore((s) => s.casts)
  return ({ request, reservation }) => {
    const scene = request.sceneId === undefined ? undefined : names.get(request.sceneId)
    if (!scene) return request.prompt.replace(/\s+/g, ' ').trim().slice(0, 200)
    const cast = casts.find((c) => c.id === reservation?.castId)?.name
    return cast ? `${scene} · ${cast}` : scene
  }
}

function QueueList({ pending }: { pending: QueueItem[] }): React.JSX.Element {
  const t = useT()
  const reorderQueue = useGenerationStore((s) => s.reorderQueue)
  const hintId = useId()
  const [limit, setLimit] = useState(QUEUE_ROWS_STEP)
  const [announcement, setAnnouncement] = useState('')
  const listRef = useRef<HTMLUListElement>(null)
  const focused = useRef<{ index: number; control: string } | null>(null)
  const following = useRef<string | null>(null)
  const shown = pending.slice(0, limit)
  const titleOf = useItemTitle(shown)

  useLayoutEffect(() => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-queue-id]') ?? [])]
    // 키보드로 옮긴 줄은 보이는 범위 안에 둔다
    const followed = following.current
    following.current = null
    if (followed) {
      rows.find((row) => row.dataset.queueId === followed)?.scrollIntoView({ block: 'nearest' })
    }
    // 포커스가 있던 줄이 시작되거나 빠졌으면 그 자리에 온 줄이 포커스를 이어받는다
    const lost = focused.current
    if (!lost || document.activeElement !== document.body) return
    rows[Math.min(lost.index, rows.length - 1)]
      ?.querySelector<HTMLElement>(`[data-control="${lost.control}"]`)
      ?.focus()
  }, [pending, limit])

  const commit = (ids: string[], moved: string): void => {
    const item = pending.find((candidate) => candidate.id === moved)
    if (!item) return
    void reorderQueue(ids)
    setAnnouncement(
      t('ui.studioQueueMovedValue', titleOf(item).slice(0, 60), ids.indexOf(moved) + 1)
    )
  }
  const move = (id: string, to: number, follow: boolean): void => {
    const ids = pending.map((item) => item.id)
    const from = ids.indexOf(id)
    const target = Math.max(0, Math.min(ids.length - 1, to))
    if (from < 0 || from === target) return
    ids.splice(target, 0, ...ids.splice(from, 1))
    if (follow) following.current = id
    commit(ids, id)
  }

  return (
    <>
      <p id={hintId} hidden>
        {t('ui.studioQueueHandleHint')}
      </p>
      <span role="status" className="sr-only">
        {announcement}
      </span>
      <SortableList
        ids={shown.map((item) => item.id)}
        accessibility={SILENT_DRAG}
        onReorder={(ids, moved) =>
          commit([...ids, ...pending.slice(limit).map((item) => item.id)], moved)
        }
      >
        <ul
          ref={listRef}
          aria-label={t('ui.studioQueue')}
          className="relative max-h-[45vh] overflow-y-auto rounded-md border border-line bg-paper"
          onFocus={(e) => {
            const id = e.target.closest<HTMLElement>('[data-queue-id]')?.dataset.queueId
            const { control } = e.target.dataset
            const index = shown.findIndex((item) => item.id === id)
            focused.current = control && index >= 0 ? { index, control } : null
          }}
          onBlur={() => {
            // 줄이 사라져 잃은 포커스에는 불리지 않는다 — 사용자가 옮겨 간 포커스만 놓아준다
            focused.current = null
          }}
        >
          {shown.map((item, index) => (
            <QueueRow
              key={item.id}
              item={item}
              index={index}
              count={pending.length}
              title={titleOf(item)}
              hintId={hintId}
              onMove={(to, follow) => move(item.id, to, follow)}
            />
          ))}
          {pending.length > limit && (
            <li>
              <button
                type="button"
                onClick={() => {
                  // 남은 줄이 없어 이 단추가 사라지면 새로 나온 첫 줄로 이어 간다
                  focused.current = { index: limit, control: 'handle' }
                  setLimit(limit + QUEUE_ROWS_STEP)
                }}
                className="min-h-8 w-full text-[12px] text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                {t(
                  'ui.studioQueueShowMoreValue',
                  Math.min(QUEUE_ROWS_STEP, pending.length - limit).toLocaleString()
                )}
              </button>
            </li>
          )}
        </ul>
      </SortableList>
    </>
  )
}

function QueueRow({
  item,
  index,
  count,
  title,
  hintId,
  onMove
}: {
  item: QueueItem
  index: number
  count: number
  title: string
  hintId: string
  /** follow: 옮긴 줄이 보이게 스크롤한다. 마우스로 여러 줄을 잇달아 올릴 때는 따라가지 않는다 */
  onMove: (to: number, follow: boolean) => void
}): React.JSX.Element {
  const t = useT()
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } =
    useSortable({ id: item.id })
  const { width, height, seed } = item.request
  const details = `${width}×${height} · ${t('ui.seed')} ${seed}`

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          ref={setNodeRef}
          data-queue-id={item.id}
          style={{
            transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined,
            transition
          }}
          className={cn(
            'relative flex items-center gap-1 border-b border-line bg-paper px-1 py-1 last:border-b-0 motion-reduce:transition-none!',
            isDragging && 'z-10 bg-surface-2'
          )}
        >
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...listeners}
            data-control="handle"
            aria-label={t('ui.studioQueueHandleValue', `${index + 1}. ${title.slice(0, 60)}`)}
            aria-describedby={hintId}
            aria-haspopup="menu"
            title={t('ui.studioQueueHandleHint')}
            className={cn(ROW_BUTTON, 'cursor-grab touch-none active:cursor-grabbing')}
            onClick={(e) => {
              const { left, bottom } = e.currentTarget.getBoundingClientRect()
              e.currentTarget.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, clientX: left, clientY: bottom })
              )
            }}
            onKeyDown={(e) => {
              const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1 }[
                e.key
              ]
              if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return
              e.preventDefault()
              onMove(to, true)
            }}
          >
            <GripVertical size={14} aria-hidden />
          </button>
          <span className="min-w-4 shrink-0 text-right text-[11px] text-muted tabular-nums">
            {index + 1}
          </span>
          <div className="ml-0.5 min-w-0 flex-1" title={`${title}\n${details}`}>
            <p className="truncate text-[12px] leading-snug">{title}</p>
            <p className="truncate text-[11px] leading-snug text-muted tabular-nums">{details}</p>
          </div>
          <button
            type="button"
            data-control="next"
            aria-disabled={index === 0}
            aria-label={`${t('ui.studioQueueNext')}: ${index + 1}. ${title.slice(0, 60)}`}
            title={t('ui.studioQueueNext')}
            onClick={(e) => onMove(0, e.detail === 0)}
            className={ROW_BUTTON}
          >
            <ArrowUpToLine size={13} aria-hidden />
          </button>
          <button
            type="button"
            data-control="remove"
            aria-label={`${t('ui.studioRemoveFromQueue')}: ${index + 1}. ${title.slice(0, 60)}`}
            title={t('ui.studioRemoveFromQueue')}
            onClick={() => cancelItems([item.id])}
            className={cn(ROW_BUTTON, 'hover:text-danger-ink')}
          >
            <X size={13} aria-hidden />
          </button>
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={index === 0} onSelect={() => onMove(0, true)}>
          {t('ui.studioQueueNext')}
        </ContextMenuItem>
        <ContextMenuItem disabled={index === 0} onSelect={() => onMove(index - 1, true)}>
          {t('ui.studioQueueMoveUp')}
        </ContextMenuItem>
        <ContextMenuItem disabled={index === count - 1} onSelect={() => onMove(index + 1, true)}>
          {t('ui.studioQueueMoveDown')}
        </ContextMenuItem>
        <ContextMenuItem disabled={index === count - 1} onSelect={() => onMove(count - 1, true)}>
          {t('ui.studioQueueMoveLast')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem danger onSelect={() => cancelItems([item.id])}>
          {t('ui.studioRemoveFromQueue')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function useReturnToLive(): () => void {
  const setCenterMode = useLayoutStore((s) => s.setCenterMode)
  return () => {
    useGenerationStore.setState({ viewPinned: false })
    setCenterMode('main')
  }
}

function useProgressPercent(): number {
  return useGenerationStore((s) =>
    s.progress?.totalSteps ? (s.progress.stepIx / s.progress.totalSteps) * 100 : 0
  )
}

function GeneratingRow({ item }: { item: QueueItem }): React.JSX.Element {
  const t = useT()
  const title = useItemTitle([item])(item)
  const pct = useProgressPercent()
  const returnToLive = useReturnToLive()
  return (
    <button
      type="button"
      title={t('ui.returnToLivePreview')}
      onClick={returnToLive}
      className="relative mb-1.5 flex min-h-9 w-full items-center gap-2 overflow-hidden rounded-md border border-accent/60 bg-paper px-2 text-left text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Loader2
        size={14}
        aria-hidden
        className="shrink-0 animate-spin text-accent-ink motion-reduce:animate-none"
      />
      <span className="truncate">{title}</span>
      <span className="absolute inset-x-0 bottom-0 h-0.5 bg-surface-2">
        <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
      </span>
    </button>
  )
}

function GeneratingTile(): React.JSX.Element {
  const t = useT()
  const previewPng = useGenerationStore((s) => s.previewPng)
  const started = useGenerationStore((s) => s.progress !== null)
  const pct = useProgressPercent()
  const returnToLive = useReturnToLive()
  return (
    <li>
      <button
        type="button"
        aria-label={t('ui.returnToLivePreview')}
        title={t('ui.returnToLivePreview')}
        onClick={returnToLive}
        className={cn(
          TILE_FRAME,
          'grid w-full place-items-center border-accent/60 outline-none focus-visible:ring-2 focus-visible:ring-accent'
        )}
      >
        {started && previewPng ? (
          <img
            src={`data:image/png;base64,${previewPng}`}
            alt=""
            className="size-full object-contain"
          />
        ) : (
          <Loader2
            size={18}
            aria-hidden
            className="animate-spin text-accent-ink motion-reduce:animate-none"
          />
        )}
        <span className="absolute inset-x-0 bottom-0 h-1 bg-surface-2">
          <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
        </span>
      </button>
    </li>
  )
}

function PendingTile({ item }: { item: QueueItem }): React.JSX.Element {
  const t = useT()
  return (
    <li className={cn(TILE_FRAME, 'grid place-items-center border-dashed text-[12px] text-muted')}>
      {t('ui.studioWaiting')}
      <button
        type="button"
        aria-label={t('ui.studioRemoveFromQueue')}
        title={t('ui.studioRemoveFromQueue')}
        onClick={() => cancelItems([item.id])}
        className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-surface-2 text-muted outline-none hover:bg-danger hover:text-on-danger focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X size={13} aria-hidden />
      </button>
    </li>
  )
}
