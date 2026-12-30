import {
  DndContext,
  DragOverlay,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import {
  ArrowLeft,
  CheckSquare,
  FileDown,
  ImagePlus,
  Layers,
  Library,
  Pencil,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  Square,
  Trash2,
  Ungroup,
  Upload
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { hasActiveSearchFilter } from '@shared/search-query'
import type { LibraryImage, LibraryStack } from '@shared/types'
import { imageUrl, thumbnailFallback } from '../lib/constants'
import { useT } from '../lib/i18n'
import { DRAGGABLE_TOUCH, useDragSensors } from '../lib/drag-sensors'
import { isAndroid, useCompactLayout } from '../lib/platform'
import { cn } from '../lib/utils'
import { askConfirm, askText } from '../stores/dialog-store'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore } from '../stores/layout-store'
import { useLibraryStore } from '../stores/library-store'
import { toast } from '../stores/toast-store'
import { isLeavingDropZone, useDragEndCleanup } from '../lib/drop-zone'
import { DropOverlay } from './drop-overlay'
import { ImageContextMenu } from './image-context-menu'
import { ImageSearchCount, ImageSearchPanel, ImageSearchPill } from './image-filter-bar'
import { Lightbox } from './lightbox'
import { Button } from './ui/button'
import { Segmented } from './ui/segmented'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from './ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

/**
 * 라이브러리 — 사용자가 직접 모아두는 큐레이션 컬렉션 (NAIS2 라이브러리 이식).
 * 씬 모드의 그리드/편집 모드/페이지네이션 패턴을 큐레이션용으로 축약.
 */

// 카드 비율은 해상도와 무관하게 고정 (씬 모드와 동일 — 혼합 해상도에서도 레이아웃 균일)
const CARD_ASPECT = { portrait: '832 / 1216', landscape: '1216 / 832', square: '1 / 1' } as const
type CardOrientation = keyof typeof CARD_ASPECT

function dndStyle(sortable: ReturnType<typeof useSortable>): CSSProperties {
  const t = sortable.transform
  return {
    transform: t ? `translate3d(${Math.round(t.x)}px, ${Math.round(t.y)}px, 0)` : undefined,
    transition: sortable.transition,
    // 드래그 중 원본은 자리만 차지 (커서는 DragOverlay 클론이 따라감)
    opacity: sortable.isDragging ? 0.35 : undefined
  }
}
export function LibraryMode(): React.JSX.Element {
  const t = useT()
  const stacks = useLibraryStore((s) => s.stacks)
  const images = useLibraryStore((s) => s.images)
  const total = useLibraryStore((s) => s.total)
  const loading = useLibraryStore((s) => s.loading)
  const loaded = useLibraryStore((s) => s.loaded)
  const currentStack = useLibraryStore((s) => s.currentStack)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const storedColumns = useLibraryStore((s) => s.columns)
  const compact = useCompactLayout()
  // 휴대폰 폭엔 5열이 너무 잘고 툴바도 넘친다: 2~4열만 고르게 하고, 저장된 5열은 4열로 보인다
  const columns = compact ? Math.min(storedColumns, 4) : storedColumns
  const columnChoices = compact ? [2, 3, 4] : [2, 3, 4, 5]
  const cardOrientation = useLibraryStore((s) => s.cardOrientation)
  const setCardOrientation = useLibraryStore((s) => s.setCardOrientation)
  const editMode = useLibraryStore((s) => s.editMode)
  const selection = useLibraryStore((s) => s.selection)
  const load = useLibraryStore((s) => s.load)
  const openStack = useLibraryStore((s) => s.openStack)
  const setColumns = useLibraryStore((s) => s.setColumns)
  const setEditMode = useLibraryStore((s) => s.setEditMode)
  const toggleSelected = useLibraryStore((s) => s.toggleSelected)
  const rangeSelect = useLibraryStore((s) => s.rangeSelect)
  const selectAll = useLibraryStore((s) => s.selectAll)
  const clearSelection = useLibraryStore((s) => s.clearSelection)
  const importDialog = useLibraryStore((s) => s.importDialog)
  const importPaths = useLibraryStore((s) => s.importPaths)
  const importBase64 = useLibraryStore((s) => s.importBase64)
  const remove = useLibraryStore((s) => s.remove)
  const reorder = useLibraryStore((s) => s.reorder)
  const stackSelected = useLibraryStore((s) => s.stackSelected)
  const unstackSelected = useLibraryStore((s) => s.unstackSelected)
  const deleteStack = useLibraryStore((s) => s.deleteStack)
  const renameStack = useLibraryStore((s) => s.renameStack)
  const exportSelected = useLibraryStore((s) => s.exportSelected)
  const exportStack = useLibraryStore((s) => s.exportStack)
  const moveToStack = useLibraryStore((s) => s.moveToStack)
  const createStackWith = useLibraryStore((s) => s.createStackWith)
  const unfilteredTotal = useLibraryStore((s) => s.unfilteredTotal)
  const filter = useLibraryStore((s) => s.filter)
  const setFilter = useLibraryStore((s) => s.setFilter)
  const searchAllStacks = useLibraryStore((s) => s.searchAllStacks)
  const setSearchAllStacks = useLibraryStore((s) => s.setSearchAllStacks)
  const indexing = useGenerationStore((s) => s.searchIndex?.indexing === true)
  // 필터 중엔 일부만 보이므로 드래그 정렬·스택 드롭을 끈다 (보이지 않는 이미지 순서가 꼬인다)
  const filtered = hasActiveSearchFilter(filter)
  const showStackBadge = filtered && searchAllStacks
  const searchPillRef = useRef<HTMLButtonElement>(null)
  const searchPanelId = useId()
  const [searchOpen, setSearchOpen] = useState(false)

  const [dragOver, setDragOver] = useState(false)
  useDragEndCleanup(() => setDragOver(false))
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)
  const lightboxIdx = lightboxPath ? images.findIndex((i) => i.filePath === lightboxPath) : -1
  // 보던 이미지가 목록에서 빠지면(삭제·새로고침) 닫힌 상태로 정리 — 나중에 다시 로드돼도 저절로 열리지 않게
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (lightboxPath && lightboxIdx < 0 && !loading) setLightboxPath(null)
  }, [lightboxPath, lightboxIdx, loading])
  const sentinelRef = useRef<HTMLDivElement>(null)

  // 드래그 재정렬 (5px 이동해야 시작 — 클릭과 구분). DragOverlay 클론 방식은 씬 그리드와 동일.
  // 휴대폰에선 편집 모드에서만 손가락으로 집는다: 평소엔 쓸면 스크롤, 길게 누르면 메뉴
  const sensors = useDragSensors(5, editMode)
  const [dragImg, setDragImg] = useState<LibraryImage | null>(null)
  const onDragStart = (e: DragStartEvent): void => {
    setDragImg(images.find((i) => `img-${i.id}` === e.active.id) ?? null)
  }
  // 편집 모드에서 선택된 이미지를 끌면 선택 전체가 함께 움직인다 (스택 드롭/우클릭 공용)
  const idsWith = (id: number): number[] => (editMode && selection.has(id) ? [...selection] : [id])

  const onDragEnd = (e: DragEndEvent): void => {
    setDragImg(null)
    const { active, over } = e
    if (!over || active.id === over.id) return
    // 스택 카드 위에 드롭 → 그 스택으로 이동
    const overId = String(over.id)
    if (overId.startsWith('stack-')) {
      const dragId = Number(String(active.id).slice(4))
      void moveToStack(idsWith(dragId), Number(overId.slice(6)))
      return
    }
    const keys = images.map((i) => `img-${i.id}`)
    const from = keys.indexOf(String(active.id))
    const to = keys.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    void reorder(arrayMove(images, from, to).map((i) => i.id))
  }

  useEffect(() => {
    if (!loaded) void load(true)
  }, [loaded, load])

  // 무한 스크롤 — 바닥 근처 도달 시 다음 페이지 (씬 상세와 동일)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && images.length < total && !loading) void load(false)
      },
      { rootMargin: '800px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [images.length, total, loading, load])

  // ESC — 라이트박스 > 열린 검색 패널 > 필터 해제 > 스택 루트 복귀 순
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (lightboxIdx >= 0) return
      if (searchOpen) {
        setSearchOpen(false)
        return
      }
      const state = useLibraryStore.getState()
      if (hasActiveSearchFilter(state.filter)) state.setFilter({})
      else if (state.currentStack) openStack(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIdx, searchOpen, openStack])

  // 색인이 다 채워지면 필터 결과를 다시 받는다 (백필 중엔 빠진 이미지가 있었다)
  const wasIndexing = useRef(indexing)
  useEffect(() => {
    if (
      wasIndexing.current &&
      !indexing &&
      hasActiveSearchFilter(useLibraryStore.getState().filter)
    ) {
      void load(true)
    }
    wasIndexing.current = indexing
  }, [indexing, load])

  async function confirmDelete(ids: number[]): Promise<void> {
    if (
      await askConfirm(t('ui.deleteImages'), {
        message: t('ui.deletesValueImagesFromTheLibraryTheCopiedFilesWillBeRemovedToo', ids.length),
        confirmLabel: t('ui.delete'),
        danger: true
      })
    )
      void remove(ids)
  }

  async function onDrop(e: React.DragEvent): Promise<void> {
    e.preventDefault()
    setDragOver(false)
    // 히스토리 썸네일 등 내부 드래그
    const internalPath = e.dataTransfer.getData('nais/file-path')
    if (internalPath) {
      void importPaths([internalPath])
      return
    }
    // 외부 파일 — base64로 읽어 메인에 전달 (preview-pane과 동일 방식)
    const allFiles = [...(e.dataTransfer.files ?? [])]
    const files = allFiles.filter((f) => f.type.startsWith('image/'))
    if (files.length === 0) {
      if (allFiles.length > 0) toast(t('ui.imageFilesOnly'), 'info')
      return
    }
    const read = (f: File): Promise<{ name: string; base64: string }> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (ev) =>
          resolve({ name: f.name, base64: (ev.target?.result as string) ?? '' })
        reader.onerror = () => reject(reader.error ?? new Error('read error'))
        reader.onabort = () => reject(new Error('read aborted'))
        reader.readAsDataURL(f)
      })
    const results = await Promise.allSettled(files.map(read))
    const ok = results
      .filter(
        (r): r is PromiseFulfilledResult<{ name: string; base64: string }> =>
          r.status === 'fulfilled'
      )
      .map((r) => r.value)
    if (ok.length < files.length) toast(t('ui.fileReadFailed'), 'error')
    if (ok.length > 0) void importBase64(ok)
  }

  const empty =
    loaded && !loading && !filtered && images.length === 0 && stacks.length === 0 && !currentStack
  const emptyStack = loaded && !loading && !filtered && images.length === 0 && !!currentStack
  const noResults = loaded && !loading && filtered && images.length === 0

  return (
    <div
      className={cn(
        'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-surface transition-colors',
        dragOver ? 'border-accent' : 'border-line'
      )}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('Files') ||
          e.dataTransfer.types.includes('nais/file-path')
        ) {
          e.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (isLeavingDropZone(e)) setDragOver(false)
      }}
      onDrop={(e) => void onDrop(e)}
    >
      {/* 툴바 — 제목 묶음과 버튼 묶음. 한 줄에 다 안 들어가면(휴대폰) 버튼 묶음이 통째로 다음 줄
          오른쪽으로 내려가고, 제목은 글자 단위로 꺾이지 않는다 */}
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-1.5 gap-y-2 border-b border-line px-3',
          studio ? 'studio-panel-header' : 'py-2'
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {currentStack ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0 gap-1 whitespace-nowrap"
                onClick={() => openStack(null)}
              >
                <ArrowLeft size={15} /> {t('ui.library')}
              </Button>
              <span
                className="min-w-0 truncate text-[13.5px] font-semibold"
                title={currentStack.name}
              >
                {currentStack.name}
              </span>
              <button
                className="grid size-6 shrink-0 place-items-center rounded text-faint transition-colors hover:text-ink"
                title={t('ui.renameStack')}
                aria-label={t('ui.renameStack')}
                onClick={async () => {
                  const name = await askText(t('ui.stackName'), currentStack.name)
                  if (name) void renameStack(currentStack.id, name)
                }}
              >
                <Pencil size={12} />
              </button>
            </>
          ) : (
            <>
              <Library size={15} className="shrink-0 text-accent-ink" />
              <span className="whitespace-nowrap text-[13.5px] font-semibold">
                {t('ui.library')}
              </span>
            </>
          )}
          {/* 필터 중의 일치 수는 그리드 우하단에 뜬다 */}
          {!filtered && <span className="font-mono text-[11px] text-faint">{total}</span>}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ImageSearchPill
            open={searchOpen}
            filter={filter}
            panelId={searchPanelId}
            buttonRef={searchPillRef}
            onToggle={() => setSearchOpen((v) => !v)}
            className="mr-1"
          />

          {/* 카드 비율: 세로/가로/정사각 (씬 모드와 동일 순환) */}
          <IconBtn
            icon={
              cardOrientation === 'portrait' ? (
                <RectangleVertical size={16} />
              ) : cardOrientation === 'landscape' ? (
                <RectangleHorizontal size={16} />
              ) : (
                <Square size={16} />
              )
            }
            tip={
              cardOrientation === 'portrait'
                ? t('ui.portraitCardsClickLandscape')
                : cardOrientation === 'landscape'
                  ? t('ui.landscapeCardsClickSquare')
                  : t('ui.squareCardsClickPortrait')
            }
            onClick={() =>
              setCardOrientation(
                cardOrientation === 'portrait'
                  ? 'landscape'
                  : cardOrientation === 'landscape'
                    ? 'square'
                    : 'portrait'
              )
            }
          />
          {/* 열 수 (2~5) */}
          {studio ? (
            <Segmented
              value={String(columns)}
              options={columnChoices.map((n) => ({
                value: String(n),
                label: n,
                name: t('ui.columnCount', n)
              }))}
              onChange={(n) => setColumns(Number(n))}
              label={t('ui.cardColumns')}
              itemClassName="w-7"
            />
          ) : (
            <div
              role="group"
              aria-label={t('ui.cardColumns')}
              className="flex items-center gap-0.5 rounded-md bg-surface-2 p-0.5"
            >
              {columnChoices.map((n) => (
                <button
                  key={n}
                  onClick={() => setColumns(n)}
                  aria-label={t('ui.columnCount', n)}
                  aria-pressed={columns === n}
                  className={cn(
                    'grid size-6 place-items-center rounded text-[11.5px] touch:size-8 font-medium transition-colors',
                    columns === n ? 'bg-paper text-ink shadow-sm' : 'text-faint hover:text-ink'
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          )}
          {/* 스택 안에서는 스택 전체를 "스택이름_001…"로 내보내기 (파일명 충돌 방지) */}
          {currentStack && (
            <IconBtn
              icon={<FileDown size={16} />}
              tip={t('ui.exportEntireStackValue001', currentStack.name)}
              onClick={() => void exportStack(currentStack)}
            />
          )}
          <IconBtn
            icon={<CheckSquare size={16} />}
            tip={t('ui.editModeMultiSelect')}
            active={editMode}
            onClick={() => setEditMode(!editMode)}
          />
          <IconBtn
            icon={<Upload size={16} />}
            tip={t('ui.addImages')}
            onClick={() => void importDialog()}
          />
        </div>
      </div>

      {/* 그리드 — 검색 패널과 결과 수는 그 위에 떠 있다 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ImageSearchPanel
          id={searchPanelId}
          scope="library"
          filter={filter}
          onChange={setFilter}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          anchorRef={searchPillRef}
          searchAllStacks={searchAllStacks}
          onSearchAllStacksChange={setSearchAllStacks}
          footer={
            images.length > 1 && (
              <p className="px-0.5 text-[11px] text-faint">{t('ui.searchDragSortDisabled')}</p>
            )
          }
          className="right-3 top-2 w-[min(440px,calc(100%-24px))]"
        />
        <ImageSearchCount filter={filter} total={total} unfilteredTotal={unfilteredTotal} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {noResults ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-faint">
              <p className="text-[13px] font-medium">{t('ui.searchNoResults')}</p>
              <Button size="sm" onClick={() => setFilter({})}>
                {t('ui.searchReset')}
              </Button>
            </div>
          ) : emptyStack && currentStack ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-faint">
              <ImagePlus size={40} strokeWidth={1.2} className="opacity-40" />
              <p className="text-[13px] text-muted">{t('ui.emptyStackHint')}</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (
                    await askConfirm(t('ui.unstack'), {
                      message: t(
                        'ui.unstackValueTheImagesAreNotDeletedAndReturnToUncategorized',
                        currentStack.name
                      ),
                      confirmLabel: t('ui.unstack')
                    })
                  )
                    void deleteStack(currentStack.id)
                }}
              >
                <Ungroup size={13} /> {t('ui.unstack')}
              </Button>
            </div>
          ) : empty ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-balance break-keep text-faint">
              <ImagePlus size={44} strokeWidth={1.2} className="opacity-40" />
              {/* 휴대폰엔 끌어다 놓기가 없다: 히스토리의 길게 누르기 메뉴로 넣는다 */}
              <p className="text-[14px] font-medium">
                {t(isAndroid ? 'ui.addImagesHere' : 'ui.addOrDragImagesHere')}
              </p>
              <p className="text-[12px] opacity-60">
                {t(
                  isAndroid
                    ? 'ui.longPressAHistoryImageToAddItToTheLibrary'
                    : 'ui.youCanAlsoDropHistoryThumbnailsHere'
                )}
              </p>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              onDragStart={onDragStart}
              onDragCancel={() => setDragImg(null)}
              onDragEnd={onDragEnd}
            >
              <SortableContext
                items={images.map((i) => `img-${i.id}`)}
                strategy={rectSortingStrategy}
              >
                <div
                  className="grid gap-3"
                  style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                  {!currentStack &&
                    !filtered &&
                    stacks.map((stack) => (
                      <StackCard
                        key={`s-${stack.id}`}
                        stack={stack}
                        orientation={cardOrientation}
                        onOpen={() => openStack(stack)}
                        onRename={async () => {
                          const name = await askText(t('ui.stackName'), stack.name)
                          if (name) void renameStack(stack.id, name)
                        }}
                        onExport={() => void exportStack(stack)}
                        onUnstack={async () => {
                          if (
                            await askConfirm(t('ui.unstack'), {
                              message: t(
                                'ui.unstackValueTheImagesAreNotDeletedAndReturnToUncategorized',
                                stack.name
                              ),
                              confirmLabel: t('ui.clear')
                            })
                          )
                            void deleteStack(stack.id)
                        }}
                      />
                    ))}
                  {images.map((img) => {
                    const targetIds = idsWith(img.id)
                    const targetImages =
                      editMode && selection.has(img.id)
                        ? images.filter((item) => selection.has(item.id))
                        : [img]
                    const anyInStack = targetImages.some((item) => item.stackId != null)
                    const anyUnstacked = targetImages.some((item) => item.stackId == null)
                    return (
                      <ImageCard
                        key={img.id}
                        img={img}
                        orientation={cardOrientation}
                        checked={selection.has(img.id)}
                        editMode={editMode}
                        sortDisabled={filtered}
                        stackBadge={showStackBadge ? img.stackName : undefined}
                        onClick={(e) =>
                          editMode
                            ? e.shiftKey
                              ? rangeSelect(img.id)
                              : toggleSelected(img.id)
                            : setLightboxPath(img.filePath)
                        }
                        onDelete={() => void confirmDelete(targetIds)}
                        menuExtra={
                          <>
                            <ContextMenuSeparator />
                            {anyInStack && (
                              <ContextMenuItem onSelect={() => void moveToStack(targetIds, null)}>
                                <Ungroup size={13} className="text-hue-orange" />{' '}
                                {t('ui.removeFromStack')}
                              </ContextMenuItem>
                            )}
                            {anyUnstacked && (
                              <ContextMenuSub>
                                <ContextMenuSubTrigger>
                                  <Layers size={13} className="text-hue-cyan" />{' '}
                                  {t('ui.addToStack')}
                                </ContextMenuSubTrigger>
                                <ContextMenuSubContent>
                                  {stacks.map((s) => (
                                    <ContextMenuItem
                                      key={s.id}
                                      onSelect={() => void moveToStack(targetIds, s.id)}
                                    >
                                      <Layers size={13} className="text-faint" /> {s.name}
                                    </ContextMenuItem>
                                  ))}
                                  {stacks.length > 0 && <ContextMenuSeparator />}
                                  <ContextMenuItem
                                    onSelect={async () => {
                                      const name = await askText(
                                        t('ui.stackName'),
                                        '',
                                        t('ui.eGCoverCandidates')
                                      )
                                      if (name) void createStackWith(name, targetIds)
                                    }}
                                  >
                                    <Plus size={13} /> {t('ui.newStack')}
                                  </ContextMenuItem>
                                </ContextMenuSubContent>
                              </ContextMenuSub>
                            )}
                          </>
                        }
                      />
                    )
                  })}
                </div>
              </SortableContext>
              {/* 드래그 중 커서를 따라가는 가벼운 클론 */}
              <DragOverlay dropAnimation={null}>
                {dragImg && (
                  <div
                    className="overflow-hidden rounded-lg border border-accent bg-surface-2 shadow-xl"
                    style={{ aspectRatio: CARD_ASPECT[cardOrientation] }}
                  >
                    <img
                      src={dragImg.thumbnailUrl || imageUrl(dragImg.filePath)}
                      className="h-full w-full object-cover"
                      draggable={false}
                      alt=""
                    />
                  </div>
                )}
              </DragOverlay>
              <div ref={sentinelRef} className="h-1" />
            </DndContext>
          )}
        </div>
      </div>

      {/* 편집 모드 일괄 작업 바 */}
      {editMode && (
        <div className="flex items-center gap-2 border-t border-line bg-surface-2/60 px-3 py-2">
          <span className="text-[12.5px] text-muted">{t('ui.valueSelected', selection.size)}</span>
          <Button size="sm" variant="ghost" onClick={selectAll}>
            {t('ui.selectAll')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={selection.size === 0}
            onClick={clearSelection}
          >
            {t('ui.deselectAll')}
          </Button>
          <div className="flex-1" />
          {currentStack ? (
            <Button
              size="sm"
              variant="ghost"
              className="gap-1"
              disabled={selection.size === 0}
              onClick={() => void unstackSelected()}
            >
              <Ungroup size={13} /> {t('ui.removeFromStack')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="gap-1"
              disabled={selection.size < 2}
              onClick={async () => {
                const name = await askText(t('ui.stackName'), '', t('ui.eGCoverCandidates'))
                if (name) void stackSelected(name)
              }}
            >
              <Layers size={13} /> {t('ui.createStack')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="gap-1"
            disabled={selection.size === 0}
            title={t('ui.copyTheSelectedImagesToAFolderNamed001002InTheirArrangedOrder')}
            onClick={() => void exportSelected()}
          >
            <FileDown size={13} /> {t('ui.export')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="gap-1 text-danger-ink hover:text-danger-ink"
            disabled={selection.size === 0}
            onClick={() => void confirmDelete([...selection])}
          >
            <Trash2 size={13} /> {t('ui.delete')}
          </Button>
        </div>
      )}

      <DropOverlay
        show={dragOver}
        icon={ImagePlus}
        label={t('ui.dropHereToAddToTheLibrary')}
        sub={
          currentStack ? t('ui.addToValueStack', currentStack.name) : t('ui.safelyStoredAsCopies')
        }
      />

      {lightboxIdx >= 0 && (
        <Lightbox
          filePaths={images.map((i) => i.filePath)}
          index={lightboxIdx}
          onIndex={(next) => setLightboxPath(images[next]?.filePath ?? null)}
          onClose={() => setLightboxPath(null)}
          allowLibraryAdd={false}
        />
      )}
    </div>
  )
}

// dnd-kit useSortable은 렌더 중 ref/listener props를 JSX에 전달하는 것이 공식 사용 패턴이다.
/* eslint-disable react-hooks/refs */
function ImageCard({
  img,
  orientation,
  checked,
  editMode,
  onClick,
  onDelete,
  menuExtra,
  sortDisabled = false,
  stackBadge
}: {
  img: LibraryImage
  orientation: CardOrientation
  checked: boolean
  editMode: boolean
  onClick: (e: React.MouseEvent) => void
  onDelete: () => void
  menuExtra?: React.ReactNode
  /** 필터 중 — 끌어서 정렬·스택 이동을 막는다 */
  sortDisabled?: boolean
  /** 전체 스택 검색 결과에서 이 이미지가 든 스택 이름 */
  stackBadge?: string | null
}): React.JSX.Element {
  const sortable = useSortable({ id: `img-${img.id}`, disabled: sortDisabled })
  return (
    <ImageContextMenu
      filePath={img.filePath}
      onDelete={onDelete}
      hideLibraryAdd
      extra={menuExtra}
      // 휴대폰 편집 모드에선 길게 누르기가 카드를 집는다. 일괄 작업은 아래 막대에 있다
      disabled={isAndroid && editMode}
    >
      <div
        ref={sortable.setNodeRef}
        {...sortable.attributes}
        {...sortable.listeners}
        className={cn(
          'group relative cursor-pointer overflow-hidden rounded-lg border bg-surface-2 transition',
          DRAGGABLE_TOUCH,
          editMode && checked ? 'border-accent ring-2 ring-accent/40' : 'border-line'
        )}
        style={{ aspectRatio: CARD_ASPECT[orientation], ...dndStyle(sortable) }}
        title={img.name}
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onClick(e as unknown as React.MouseEvent)
          }
        }}
      >
        <img
          src={img.thumbnailUrl || imageUrl(img.filePath)}
          className="h-full w-full object-cover"
          draggable={false}
          loading="lazy"
          decoding="async"
          {...thumbnailFallback(img.filePath)}
          alt=""
        />
        {stackBadge && (
          <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex max-w-[calc(100%-12px)] items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
            <Layers size={10} className="shrink-0" />
            <span className="truncate">{stackBadge}</span>
          </span>
        )}
        {editMode && (
          <span
            className={cn(
              'absolute right-1.5 top-1.5 grid size-5 place-items-center rounded border-2 transition',
              checked ? 'border-accent bg-accent text-on-accent' : 'border-white/80 bg-black/30'
            )}
          >
            {checked && <span className="text-[11px] leading-none">✓</span>}
          </span>
        )}
      </div>
    </ImageContextMenu>
  )
}

function StackCard({
  stack,
  orientation,
  onOpen,
  onRename,
  onExport,
  onUnstack
}: {
  stack: LibraryStack
  orientation: CardOrientation
  onOpen: () => void
  onRename: () => void
  onExport: () => void
  onUnstack: () => void
}): React.JSX.Element {
  const t = useT()
  // 라이브러리 이미지를 끌어다 놓으면 이 스택으로 이동 (onDragEnd에서 stack- 접두어로 판별)
  const drop = useDroppable({ id: `stack-${stack.id}` })
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={drop.setNodeRef}
          role="button"
          tabIndex={0}
          aria-label={stack.name}
          className={cn(
            'group relative cursor-pointer rounded-lg outline-none transition focus-visible:ring-2 focus-visible:ring-accent/60',
            drop.isOver && 'ring-2 ring-accent/50'
          )}
          style={{ aspectRatio: CARD_ASPECT[orientation] }}
          onClick={onOpen}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onOpen()
            }
          }}
        >
          {/* 스택 느낌 — 뒤에 살짝 어긋난 레이어가 보이도록 커버에 우하단 여백을 둔다 */}
          <div className="absolute inset-0 left-1.5 top-1.5 rounded-lg border border-line bg-surface-2" />
          <div
            className={cn(
              'absolute inset-0 bottom-1.5 right-1.5 overflow-hidden rounded-lg border bg-surface-2 transition',
              drop.isOver ? 'border-accent' : 'border-line group-hover:border-muted/60'
            )}
          >
            {stack.coverUrl ? (
              <img
                src={stack.coverUrl}
                className="h-full w-full object-cover"
                draggable={false}
                loading="lazy"
                decoding="async"
                {...thumbnailFallback(null)}
                alt=""
              />
            ) : (
              <div className="grid h-full w-full place-items-center text-faint">
                <Layers size={26} strokeWidth={1.3} />
              </div>
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pb-1.5 pt-6">
              <div className="flex items-end justify-between gap-1">
                <span className="truncate text-[13px] font-semibold text-white drop-shadow">
                  {stack.name}
                </span>
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 text-[11px] font-medium text-white">
                  <Layers size={11} /> {stack.count}
                </span>
              </div>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onRename}>
          <Pencil size={13} /> {t('ui.rename')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onExport}>
          <FileDown size={13} /> {t('ui.exportValue001', stack.name)}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem danger onSelect={onUnstack}>
          <Ungroup size={13} /> {t('ui.unstackKeepsImages')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/* eslint-enable react-hooks/refs */
function IconBtn({
  icon,
  tip,
  active,
  onClick
}: {
  icon: React.ReactNode
  tip: string
  active?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          aria-label={tip}
          aria-pressed={active === undefined ? undefined : active}
          className={cn(
            'grid size-8 place-items-center rounded-md transition-colors',
            active ? 'bg-accent text-on-accent' : 'text-muted hover:bg-surface-2 hover:text-ink'
          )}
        >
          {icon}
        </button>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}
