import { closestCenter, DndContext, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import {
  rectSortingStrategy,
  SortableContext,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { ChevronDown, ChevronRight, Palette, Pencil, Plus, Trash2, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useRef, useState, type CSSProperties } from 'react'
import { FOLDER_COLORS, type ListFolder } from '@shared/types'
import { useT } from '../lib/i18n'
import { DRAGGABLE_TOUCH, useDragSensors } from '../lib/drag-sensors'
import { cn } from '../lib/utils'
import { DIVIDER_KEY, rowKey, type DisplayRow, type FolderListItem } from '../lib/folder-list'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from './ui/context-menu'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

/**
 * 캐릭터/조각 공용 폴더 리스트 뷰.
 * - 행 전체가 드래그 표면 (그립 없음). 펼친 카드·이름 편집 중·검색 중엔 드래그 비활성
 * - dnd 변환과 motion 높이 애니메이션을 "같은 요소"에 적용한다 —
 *   래퍼를 나누면 변환된 행이 overflow-hidden 래퍼에 클리핑되어 사라진다
 */

const EASE = [0.22, 1, 0.36, 1] as const

export interface FolderActions {
  rename: (id: number, name: string) => void
  toggleCollapse: (id: number) => void
  setColor: (id: number, color: string | null) => void
  remove: (id: number) => void
  addItem: (folderId: number) => void
}

/** dnd 변환. 리스트 모드는 y만(찌부 방지), 그리드 모드는 x·y 모두 */
function dndStyle(sortable: ReturnType<typeof useSortable>, grid: boolean): CSSProperties {
  const t = sortable.transform
  return {
    transform: t
      ? grid
        ? `translate3d(${Math.round(t.x)}px, ${Math.round(t.y)}px, 0)`
        : `translate3d(0, ${Math.round(t.y)}px, 0)`
      : undefined,
    transition: sortable.transition
  }
}

// dnd-kit supplies callback refs and render-time state through useSortable.
// react-hooks/refs currently treats that entire return object as a ref.
/* eslint-disable react-hooks/refs */
/** 그리드 모드 아이템 타일 (이미지 중심 레퍼런스용) */
function GridItem({
  id,
  disabled,
  children
}: {
  id: string
  disabled: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const sortable = useSortable({ id, disabled })
  return (
    <div
      ref={sortable.setNodeRef}
      style={dndStyle(sortable, true)}
      className={cn(DRAGGABLE_TOUCH, sortable.isDragging && 'z-20 opacity-70')}
      {...(disabled ? {} : sortable.attributes)}
      {...(disabled ? {} : sortable.listeners)}
    >
      {children}
    </div>
  )
}

const FolderRow = memo(
  FolderRowInner,
  // actions는 부모가 매 렌더 새로 만들지만 동작만 담으므로 비교에서 제외
  (a, b) => a.folder === b.folder && a.count === b.count && a.searching === b.searching
) as typeof FolderRowInner

function FolderRowInner({
  folder,
  actions,
  count,
  searching
}: {
  folder: ListFolder
  actions: FolderActions
  count: number
  searching: boolean
}): React.JSX.Element {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const cancelRenameRef = useRef(false)
  const sortable = useSortable({ id: `f-${folder.id}`, disabled: searching || editing })

  // 색이 지정되면 행 배경을 그 색으로 틴트 (surface-2 위에 얹음)
  const tintStyle = folder.color
    ? { backgroundColor: `color-mix(in srgb, ${folder.color} 26%, var(--surface-2))` }
    : undefined

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={sortable.setNodeRef}
          style={{ ...dndStyle(sortable, false), ...tintStyle }}
          className={cn(
            'group flex h-10 items-center gap-1.5 rounded-lg px-1.5',
            !folder.color && 'bg-surface-2',
            sortable.isDragging && 'relative z-20 opacity-75'
          )}
          {...(searching || editing ? {} : sortable.attributes)}
          {...(searching || editing ? {} : sortable.listeners)}
        >
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            className="text-muted"
            onClick={() => actions.toggleCollapse(folder.id)}
          >
            {folder.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          </button>
          {editing ? (
            <Input
              autoFocus
              aria-label={t('ui.rename.d3f4cb8')}
              className="h-7 w-0 flex-1 text-[13px]"
              defaultValue={folder.name}
              onPointerDown={(e) => e.stopPropagation()}
              onBlur={(e) => {
                const cancelled = cancelRenameRef.current
                cancelRenameRef.current = false
                const next = e.target.value.trim()
                if (!cancelled && next && next !== folder.name) actions.rename(folder.id, next)
                setEditing(false)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  cancelRenameRef.current = true
                  setEditing(false)
                }
              }}
            />
          ) : (
            // 이름 클릭 = 접기/펼치기 (이름 변경은 연필 버튼/우클릭으로만)
            <button
              type="button"
              aria-expanded={!folder.collapsed}
              className="min-w-0 flex-1 truncate text-left text-[13px] font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-sm"
              onClick={() => actions.toggleCollapse(folder.id)}
            >
              {folder.name}
              <span className="ml-1.5 font-mono text-[10.5px] font-normal text-faint">{count}</span>
            </button>
          )}
          {/* opacity로 숨김(display 아님) — 팝오버 열 때 트리거가 언마운트돼 앵커를 잃는 문제 방지 */}
          <div
            className={cn(
              'flex items-center gap-0.5 transition-opacity focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100',
              colorOpen ? 'opacity-100' : 'opacity-0'
            )}
          >
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0"
              aria-label={t('ui.addToThisFolder')}
              title={t('ui.addToThisFolder')}
              onClick={() => actions.addItem(folder.id)}
            >
              <Plus size={14} />
            </Button>
            <Popover open={colorOpen} onOpenChange={setColorOpen}>
              <PopoverTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0"
                  aria-label={t('ui.folderColor')}
                  title={t('ui.folderColor')}
                  onPointerDown={(e) => e.stopPropagation()}
                  data-no-drag
                >
                  <Palette size={13} />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-1.5" onPointerDown={(e) => e.stopPropagation()}>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={t('ui.noColor')}
                    aria-pressed={!folder.color}
                    className="grid size-6 place-items-center rounded-md border border-line text-faint outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
                    title={t('ui.noColor')}
                    onClick={() => {
                      actions.setColor(folder.id, null)
                      setColorOpen(false)
                    }}
                  >
                    <X size={13} />
                  </button>
                  {FOLDER_COLORS.map((c, idx) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`${t('ui.folderColor')} ${idx + 1}`}
                      aria-pressed={folder.color === c}
                      className={cn(
                        'size-6 rounded-md border outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-accent/40',
                        folder.color === c ? 'border-ink' : 'border-transparent'
                      )}
                      style={{ backgroundColor: c }}
                      onClick={() => {
                        actions.setColor(folder.id, c)
                        setColorOpen(false)
                      }}
                    />
                  ))}
                </div>
              </PopoverContent>
            </Popover>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0"
              aria-label={t('ui.rename.d3f4cb8')}
              title={t('ui.rename.d3f4cb8')}
              onClick={() => setEditing(true)}
            >
              <Pencil size={13} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0 hover:text-danger-ink"
              aria-label={t('ui.deleteFolderItemsBecomeUncategorized')}
              title={t('ui.deleteFolderItemsBecomeUncategorized')}
              onClick={() => actions.remove(folder.id)}
            >
              <Trash2 size={13} />
            </Button>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => actions.addItem(folder.id)}>
          <Plus size={13} /> {t('ui.addToThisFolder')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            // 우클릭 메뉴가 닫힌 뒤 인라인 편집 시작
            setTimeout(() => setEditing(true), 0)
          }}
        >
          <Pencil size={13} /> {t('ui.rename')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem danger onSelect={() => actions.remove(folder.id)}>
          <Trash2 size={13} /> {t('ui.deleteFolderItemsBecomeUncategorized')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 폴더 섹션 / 미분류 섹션 경계 — 드래그 불가, 드롭 대상(여기로 놓으면 미분류) */
function DividerRow(): React.JSX.Element {
  const t = useT()
  const sortable = useSortable({
    id: DIVIDER_KEY,
    disabled: { draggable: true, droppable: false }
  })
  return (
    <div
      ref={sortable.setNodeRef}
      style={dndStyle(sortable, false)}
      className="flex items-center gap-2 py-0.5"
    >
      <div className="h-px flex-1 bg-line" />
      <span className="text-[10.5px] text-faint">{t('ui.uncategorized')}</span>
      <div className="h-px flex-1 bg-line" />
    </div>
  )
}

function ItemRow({
  id,
  disabled,
  indent,
  children
}: {
  id: string
  disabled: boolean
  indent: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const sortable = useSortable({ id, disabled })
  return (
    <motion.div
      ref={sortable.setNodeRef}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.16, ease: EASE }}
      style={dndStyle(sortable, false)}
      className={cn(
        'overflow-hidden',
        indent && 'ml-5',
        sortable.isDragging && 'relative z-20 opacity-75'
      )}
      {...(disabled ? {} : sortable.attributes)}
      {...(disabled ? {} : sortable.listeners)}
    >
      {children}
    </motion.div>
  )
}

/* eslint-enable react-hooks/refs */

/**
 * 행 카드 — memo로 "자기 item이 바뀔 때만" 리렌더. 스토어가 items 배열을 통째로 갈아도
 * 안 바뀐 카드(같은 item 참조)는 건너뛰어, 슬라이더 드래그/타이핑 시 전량 리렌더를 막는다.
 * render 콜백은 비교에서 제외 — 콜백 출력이 item·expanded 외의 외부 상태에 의존하면
 * 부모가 그 값을 renderKey로 넘겨야 한다 (예: 캐릭터 오버레이의 useCoords).
 */
const ItemCardRow = memo(
  ItemCardRowInner,
  (a, b) =>
    a.item === b.item &&
    a.rowId === b.rowId &&
    a.disabled === b.disabled &&
    a.indent === b.indent &&
    a.expanded === b.expanded &&
    Object.is(a.renderKey, b.renderKey)
) as typeof ItemCardRowInner

function ItemCardRowInner<T extends FolderListItem>({
  rowId,
  item,
  disabled,
  indent,
  expanded,
  renderHeader,
  renderExpanded,
  itemContextMenu,
  itemClassName
}: {
  rowId: string
  item: T
  disabled: boolean
  indent: boolean
  expanded: boolean
  renderKey?: unknown
  renderHeader?: (item: T) => React.ReactNode
  renderExpanded?: (item: T) => React.ReactNode
  itemContextMenu?: (item: T) => React.ReactNode
  itemClassName?: (item: T) => string
}): React.JSX.Element {
  // The memo comparator intentionally ignores render callbacks. Subscribe here so
  // translations produced by those callbacks update without remounting editors.
  useT()
  // 카드 = paper, 내부 박스는 surface-2로 한 단계 대비
  const card = (
    <div className={cn('rounded-lg border border-line bg-paper', itemClassName?.(item))}>
      {renderHeader?.(item)}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: EASE }}
            className="overflow-hidden"
          >
            {renderExpanded?.(item)}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
  return (
    <ItemRow id={rowId} disabled={disabled} indent={indent}>
      {itemContextMenu ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
          <ContextMenuContent>{itemContextMenu(item)}</ContextMenuContent>
        </ContextMenu>
      ) : (
        card
      )}
    </ItemRow>
  )
}

/** 그리드 타일 — ItemCardRow와 같은 이유로 memo */
const GridTile = memo(
  GridTileInner,
  (a, b) =>
    a.item === b.item &&
    a.rowId === b.rowId &&
    a.disabled === b.disabled &&
    Object.is(a.renderKey, b.renderKey)
) as typeof GridTileInner

function GridTileInner<T extends FolderListItem>({
  rowId,
  item,
  disabled,
  renderTile
}: {
  rowId: string
  item: T
  disabled: boolean
  renderKey?: unknown
  renderTile: (item: T) => React.ReactNode
}): React.JSX.Element {
  useT()
  return (
    <GridItem id={rowId} disabled={disabled}>
      {renderTile(item)}
    </GridItem>
  )
}

export function FolderListView<T extends FolderListItem>({
  rows,
  searching,
  expandedId,
  folderActions,
  onMove,
  renderHeader,
  renderExpanded,
  itemContextMenu,
  itemClassName,
  renderTile,
  columns,
  emptyText,
  renderKey
}: {
  rows: DisplayRow<T>[]
  searching: boolean
  expandedId: number | null
  folderActions: FolderActions
  onMove: (activeKey: string, overKey: string) => void
  renderHeader?: (item: T) => React.ReactNode
  renderExpanded?: (item: T) => React.ReactNode
  /** 카드 우클릭 메뉴 내용 (ContextMenuItem들) — 지정 시 카드 전체가 트리거 */
  itemContextMenu?: (item: T) => React.ReactNode
  /** 카드 컨테이너에 얹을 클래스 (활성/호버 강조 등) */
  itemClassName?: (item: T) => string
  /** 그리드 모드 — 지정 시 columns 그리드로 타일 렌더 (이미지 중심 레퍼런스용) */
  renderTile?: (item: T) => React.ReactNode
  columns?: number
  emptyText: string
  /** render 콜백이 item·expanded 외에 의존하는 외부 상태 — 바뀌면 memo된 카드 전체를 리렌더 */
  renderKey?: unknown
}): React.JSX.Element {
  const grid = renderTile != null && columns != null
  // 휴대폰에선 손가락으로 끌지 않는다: 쓸면 스크롤, 길게 누르면 항목·폴더 메뉴
  const sensors = useDragSensors(5, false)
  // 폴더 드래그 중엔 소속 카드를 임시로 접는다 — "따라오는지 애매한" UX 제거
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null)

  const visible = rows.filter((r) => {
    if (r.type === 'folder' || r.type === 'divider') return true
    if (r.hidden) return false
    return draggingFolderId === null || r.item.folderId !== draggingFolderId
  })
  const counts = new Map<number, number>()
  for (const r of rows) {
    if (r.type === 'item' && r.item.folderId != null) {
      counts.set(r.item.folderId, (counts.get(r.item.folderId) ?? 0) + 1)
    }
  }

  function handleDragStart(e: DragStartEvent): void {
    const key = String(e.active.id)
    setDraggingFolderId(key.startsWith('f-') ? Number(key.slice(2)) : null)
  }

  function handleDragEnd(e: DragEndEvent): void {
    setDraggingFolderId(null)
    const { active, over } = e
    if (!over || active.id === over.id) return
    onMove(String(active.id), String(over.id))
  }

  if (visible.length === 0) {
    return <p className="mt-8 text-center text-[12px] text-faint">{emptyText}</p>
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      // 그리드는 x·y 자유 이동, 리스트는 세로축 고정
      modifiers={grid ? [] : [restrictToVerticalAxis]}
      onDragStart={handleDragStart}
      onDragCancel={() => setDraggingFolderId(null)}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={visible.map(rowKey)}
        strategy={grid ? rectSortingStrategy : verticalListSortingStrategy}
      >
        <div
          className={grid ? 'grid gap-1.5' : 'flex flex-col gap-1'}
          style={grid ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
        >
          <AnimatePresence initial={false}>
            {visible.map((row) =>
              row.type === 'divider' ? (
                // 폴더/미분류 경계 — 여기 아래로 드롭하면 폴더에서 빠짐
                <div key={DIVIDER_KEY} style={grid ? { gridColumn: '1 / -1' } : undefined}>
                  <DividerRow />
                </div>
              ) : row.type === 'folder' ? (
                // 그리드에서 폴더 행은 전체 폭 차지
                <div key={rowKey(row)} style={grid ? { gridColumn: '1 / -1' } : undefined}>
                  <FolderRow
                    folder={row.folder}
                    actions={folderActions}
                    count={counts.get(row.folder.id) ?? 0}
                    searching={searching}
                  />
                </div>
              ) : grid ? (
                <GridTile
                  key={rowKey(row)}
                  rowId={rowKey(row)}
                  item={row.item}
                  disabled={searching}
                  renderKey={renderKey}
                  renderTile={renderTile!}
                />
              ) : (
                <ItemCardRow
                  key={rowKey(row)}
                  rowId={rowKey(row)}
                  item={row.item}
                  disabled={searching || expandedId === row.item.id}
                  indent={!searching && row.item.folderId != null}
                  expanded={expandedId === row.item.id}
                  renderKey={renderKey}
                  renderHeader={renderHeader}
                  renderExpanded={renderExpanded}
                  itemContextMenu={itemContextMenu}
                  itemClassName={itemClassName}
                />
              )
            )}
          </AnimatePresence>
        </div>
      </SortableContext>
    </DndContext>
  )
}
