import { History, Trash2, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { hasActiveSearchFilter } from '@shared/search-query'
import type { HistoryItem } from '@shared/types'
import { thumbnailFallback } from '../../lib/constants'
import { dayLabel, groupByDay, parseCreatedAt } from '../../lib/history-groups'
import { useLanguageStore, useT } from '../../lib/i18n'
import { removeFromHistory } from '../../lib/image-actions'
import { useToday } from '../../lib/use-today'
import { KindBadge } from '../../lib/kind-icon'
import { cn } from '../../lib/utils'
import { STAGE_PADDING } from '../../lib/viewer-dock'
import { askConfirm } from '../../stores/dialog-store'
import { useGenerationStore } from '../../stores/generation-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useStudioStore } from '../../stores/studio-store'
import { toast } from '../../stores/toast-store'
import { ImageActions } from '../image-context-menu'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/context-menu'
import { ImageSearchCount, ImageSearchPanel, ImageSearchPill } from '../image-filter-bar'
import { TILE_FRAME, TILE_GRID } from './history-tile'
import { handleImageShortcut } from './image-shortcuts'
import { StudioQueue } from './studio-queue'

/** 배지를 달지 않는 일반 생성 — 브라우저 작업 공간은 'generated'로 기록한다 */
const PLAIN_KINDS = new Set(['t2i', 'generated'])

/** 화살표 키로 옮겨 갈 타일. 위아래는 바로 윗줄·아랫줄에서 가장 가까운 칸을 고른다 */
function nextTile(tiles: HTMLElement[], current: HTMLElement, key: string): HTMLElement | null {
  const index = tiles.indexOf(current)
  if (key === 'ArrowRight') return tiles[index + 1] ?? null
  if (key === 'ArrowLeft') return tiles[index - 1] ?? null
  if (key === 'Home') return tiles[0] ?? null
  if (key === 'End') return tiles[tiles.length - 1] ?? null
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null
  const from = current.getBoundingClientRect()
  const candidates = key === 'ArrowDown' ? tiles.slice(index + 1) : tiles.slice(0, index).reverse()
  const first = candidates.find((tile) =>
    key === 'ArrowDown'
      ? tile.getBoundingClientRect().top >= from.bottom
      : tile.getBoundingClientRect().bottom <= from.top
  )
  if (!first) return null
  const rowTop = first.getBoundingClientRect().top
  return candidates
    .filter((tile) => Math.abs(tile.getBoundingClientRect().top - rowTop) < 2)
    .reduce((best, tile) =>
      Math.abs(tile.getBoundingClientRect().left - from.left) <
      Math.abs(best.getBoundingClientRect().left - from.left)
        ? tile
        : best
    )
}

/** 스튜디오 배치의 히스토리 — 폭에 맞춰 여러 줄로 늘어나는 격자. 만드는 중인 이미지도 맨 앞에 선다 */
export function StudioHistory(): React.JSX.Element {
  const t = useT()
  const lang = useLanguageStore((s) => s.lang)
  const history = useGenerationStore((s) => s.history)
  const historyTotal = useGenerationStore((s) => s.historyTotal)
  const historyUnfilteredTotal = useGenerationStore((s) => s.historyUnfilteredTotal)
  const historyFilter = useGenerationStore((s) => s.historyFilter)
  const setHistoryFilter = useGenerationStore((s) => s.setHistoryFilter)
  const loadMoreHistory = useGenerationStore((s) => s.loadMoreHistory)
  const refreshHistory = useGenerationStore((s) => s.refreshHistory)
  const viewingFilePath = useGenerationStore((s) => s.viewingFilePath)
  const comparePath = useStudioStore((s) => s.comparePath)
  const view = useGenerationStore((s) => s.view)
  const setCenterMode = useLayoutStore((s) => s.setCenterMode)
  const filtered = hasActiveSearchFilter(historyFilter)
  const hasMore = history.length < historyTotal
  const scrollRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const searchPillRef = useRef<HTMLButtonElement>(null)
  const searchPanelId = useId()
  const hintId = useId()
  const [searchOpen, setSearchOpen] = useState(false)
  // 탭 정지는 한 칸뿐 — 마지막으로 포커스한 칸, 없으면 보고 있는 칸, 그것도 없으면 첫 칸
  const [focusedId, setFocusedId] = useState<number | null>(null)
  const groups = useMemo(() => groupByDay(history), [history])
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(lang, { timeStyle: 'short' }), [lang])
  const today = useToday()
  const tabStop =
    history.find((item) => item.id === focusedId)?.id ??
    history.find((item) => item.filePath === viewingFilePath)?.id ??
    history[0]?.id

  // 공간을 차지하는 스크롤바도 오른쪽 여백에 포함해 썸네일과 안내 상자의 끝을 맞춘다.
  useEffect(() => {
    const scroller = scrollRef.current
    const body = bodyRef.current
    if (!scroller || !body) return
    const observer = new ResizeObserver(() => {
      // 여백만 바뀐다. 패널을 열자마자 모든 타일을 다시 렌더하지 않는다.
      body.style.setProperty(
        '--scrollbar-width',
        `${scroller.offsetWidth - scroller.clientWidth}px`
      )
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasMore) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMoreHistory()
      },
      { root: scrollRef.current, rootMargin: '400px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, history.length, loadMoreHistory])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [historyFilter])

  const clearAll = async (): Promise<void> => {
    const ok = await askConfirm(t('ui.clearAllHistory'), {
      message: t(
        'ui.clearsValueGenerationRecordsIncludingSceneGalleriesImageFilesInT1cb5e46',
        historyUnfilteredTotal.toLocaleString()
      ),
      confirmLabel: t('ui.clearAll'),
      danger: true
    })
    if (!ok) return
    const { count } = await window.nais.invoke('images:clearAll', undefined)
    view(null)
    void refreshHistory()
    toast(t('ui.clearedValueRecordsFilesPreserved', count.toLocaleString()), 'success')
  }

  const openItem = (item: HistoryItem, e: React.MouseEvent): void => {
    // novelai.net 히스토리와 같은 조합 — 보는 이미지를 바꾸지 않고 값만 가져온다
    const settings = e.ctrlKey || e.metaKey
    if (settings || e.shiftKey) {
      void useStudioStore
        .getState()
        .applyFromImage(item.filePath, [
          ...(settings ? (['prompt', 'settings'] as const) : []),
          ...(e.shiftKey ? (['seed'] as const) : [])
        ])
      return
    }
    view(item.filePath)
    setCenterMode('main')
  }

  const removeItem = (item: HistoryItem): void => {
    // 지운 칸에 있던 포커스를 이웃 칸으로 넘긴다
    const index = history.findIndex((h) => h.id === item.id)
    const neighbor = history[index + 1] ?? history[index - 1]
    const tile = scrollRef.current?.querySelector<HTMLElement>(`[data-history-id="${item.id}"]`)
    if (neighbor && tile?.parentElement?.contains(document.activeElement)) {
      scrollRef.current
        ?.querySelector<HTMLElement>(`[data-history-id="${neighbor.id}"]`)
        ?.focus({ preventScroll: true })
    }
    void removeFromHistory(item.id, item.filePath)
  }

  const onTileKeyDown = (e: React.KeyboardEvent, item: HistoryItem): void => {
    if (e.key === 'Delete') {
      e.preventDefault()
      removeItem(item)
      return
    }
    if (handleImageShortcut(e, item.filePath)) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const tiles = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-history-id]') ?? [])]
    const next = nextTile(tiles, e.currentTarget as HTMLElement, e.key)
    if (!next) return
    e.preventDefault()
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
  }

  return (
    <aside
      aria-label={t('ui.history')}
      className="flex h-full w-full flex-col rounded-xl border border-line bg-surface"
    >
      <div className="drag studio-panel-header flex items-center gap-2 border-b border-line px-3">
        <History size={14} className="shrink-0 text-muted" aria-hidden />
        <h2 className="truncate text-[13px] font-medium">{t('ui.history')}</h2>
        <ImageSearchPill
          open={searchOpen}
          filter={historyFilter}
          panelId={searchPanelId}
          buttonRef={searchPillRef}
          onToggle={() => setSearchOpen((v) => !v)}
          className="ml-auto"
        />
        <span className="font-mono text-[11px] text-muted">
          {historyUnfilteredTotal.toLocaleString()}
        </span>
        {!filtered && historyUnfilteredTotal > 0 && (
          <button
            type="button"
            className="no-drag grid size-7 place-items-center rounded text-muted outline-none transition-colors hover:text-danger-ink focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label={t('ui.clearAll')}
            title={t('ui.clearAll')}
            onClick={() => void clearAll()}
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1 flex-col">
        <ImageSearchPanel
          id={searchPanelId}
          scope="history"
          compact
          filter={historyFilter}
          onChange={setHistoryFilter}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          anchorRef={searchPillRef}
          className="inset-x-1.5 top-1.5"
        />
        <ImageSearchCount
          filter={historyFilter}
          total={historyTotal}
          unfilteredTotal={historyUnfilteredTotal}
        />
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto py-2 [scrollbar-gutter:stable]"
          style={{
            paddingLeft: STAGE_PADDING,
            paddingRight: `max(0px, ${STAGE_PADDING}px - var(--scrollbar-width, 0px))`
          }}
        >
          <StudioQueue hideTiles={filtered} />
          {history.length === 0 && filtered ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-[12px] text-muted">{t('ui.searchNoResults')}</p>
              <button
                type="button"
                className="rounded-md border border-line px-2 py-1 text-[11.5px] text-muted transition-colors hover:bg-surface-2 hover:text-ink"
                onClick={() => setHistoryFilter({})}
              >
                {t('ui.searchReset')}
              </button>
            </div>
          ) : history.length === 0 ? (
            <p className="mt-8 text-center text-[12px] text-muted">{t('ui.nothingYet')}</p>
          ) : (
            groups.map((group) => {
              const label = group.day === null ? t('ui.history') : dayLabel(group.day, today, lang)
              return (
                <section key={group.day ?? 'unknown'} aria-label={label} className="mb-3">
                  <h3 className="mb-1.5 text-[12px] text-muted">{label}</h3>
                  <HistoryGrid items={group.items} onRemove={removeItem}>
                    {group.items.map((item) => (
                      <HistoryTile
                        key={item.id}
                        item={item}
                        timeFormat={timeFormat}
                        viewing={viewingFilePath === item.filePath}
                        comparing={comparePath === item.filePath}
                        tabStop={tabStop === item.id}
                        hintId={hintId}
                        onFocus={() => setFocusedId(item.id)}
                        onOpen={(e) => openItem(item, e)}
                        onRemove={() => removeItem(item)}
                        onKeyDown={(e) => onTileKeyDown(e, item)}
                      />
                    ))}
                  </HistoryGrid>
                </section>
              )
            })
          )}
          {hasMore && <div ref={sentinelRef} className="h-px" aria-hidden />}
        </div>
        {history.length > 0 && (
          <p
            id={hintId}
            className="mt-[6px] flex min-h-[32px] shrink-0 items-center justify-center rounded-md bg-surface-2 px-[8px] py-[5px] text-center text-[11.5px] leading-snug break-keep text-muted"
            style={{
              marginLeft: STAGE_PADDING,
              marginRight: `max(${STAGE_PADDING}px, var(--scrollbar-width, 0px))`,
              marginBottom: STAGE_PADDING
            }}
          >
            {t(
              'ui.studioHistoryClickHint',
              navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl'
            )}
          </p>
        )}
      </div>
    </aside>
  )
}

/** 히스토리를 펼칠 때 썸네일마다 메뉴를 마운트하지 않고 같은 격자에서 하나를 공유한다. */
function HistoryGrid({
  items,
  onRemove,
  children
}: {
  items: HistoryItem[]
  onRemove: (item: HistoryItem) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [targetId, setTargetId] = useState<number | null>(null)
  const target = targetId === null ? null : items.find((item) => item.id === targetId)
  const pick = (event: React.SyntheticEvent): void => {
    const tile = (event.target as Element).closest<HTMLElement>('[data-tile-id]')
    if (tile) setTargetId(Number(tile.dataset.tileId))
    else event.preventDefault()
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={pick}
        onPointerDown={(event) => {
          // 터치·펜은 contextmenu보다 먼저 길게 누르기로 열릴 수 있다.
          if (event.pointerType !== 'mouse') pick(event)
        }}
      >
        <ul className={TILE_GRID}>{children}</ul>
      </ContextMenuTrigger>
      {target && (
        <ContextMenuContent>
          <ImageActions filePath={target.filePath} onDelete={() => onRemove(target)} />
        </ContextMenuContent>
      )}
    </ContextMenu>
  )
}

function HistoryTile({
  item,
  timeFormat,
  viewing,
  comparing,
  tabStop,
  hintId,
  onFocus,
  onOpen,
  onRemove,
  onKeyDown
}: {
  item: HistoryItem
  timeFormat: Intl.DateTimeFormat
  viewing: boolean
  comparing: boolean
  tabStop: boolean
  hintId: string
  onFocus: () => void
  onOpen: (e: React.MouseEvent) => void
  onRemove: () => void
  onKeyDown: (e: React.KeyboardEvent) => void
}): React.JSX.Element {
  const t = useT()
  const createdAt = parseCreatedAt(item.createdAt)
  const time = createdAt === null ? '' : timeFormat.format(createdAt)
  return (
    <li data-tile-id={item.id} className="group relative">
      <button
        type="button"
        data-history-id={item.id}
        tabIndex={tabStop ? 0 : -1}
        aria-label={t('ui.studioImageValue', time, item.seed ?? '?')}
        aria-current={viewing ? 'true' : undefined}
        aria-describedby={hintId}
        aria-keyshortcuts="Delete"
        title={`${time} · ${t('ui.seed')} ${item.seed ?? '?'}`}
        onFocus={onFocus}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        className={cn(
          TILE_FRAME,
          'block w-full outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
          viewing && 'border-accent ring-1 ring-accent'
        )}
      >
        {item.thumbnailUrl && (
          <img
            src={item.thumbnailUrl}
            className="size-full object-contain"
            loading="lazy"
            {...thumbnailFallback(item.filePath)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('nais/file-path', item.filePath)
              e.dataTransfer.effectAllowed = 'copy'
            }}
            alt=""
          />
        )}
        {/* 대부분인 일반 생성에는 배지를 달지 않는다 — 다른 종류만 눈에 띄게 */}
        {!PLAIN_KINDS.has(item.kind) && <KindBadge kind={item.kind} />}
        {comparing && (
          <span className="absolute inset-x-0 bottom-0 bg-accent py-0.5 text-[11px] font-medium text-on-accent">
            {t('ui.studioCompareBase')}
          </span>
        )}
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('ui.removeFromHistoryFilePreserved')}
        title={t('ui.removeFromHistoryFilePreserved')}
        onClick={onRemove}
        className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity hover:bg-danger hover:text-on-danger group-hover:opacity-100 motion-reduce:transition-none"
      >
        <X size={13} aria-hidden />
      </button>
    </li>
  )
}
