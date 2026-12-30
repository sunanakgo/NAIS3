import {
  CheckSquare,
  Copy,
  Crosshair,
  Dices,
  FolderPlus,
  ImageOff,
  ImagePlus,
  Pencil,
  Plus,
  Search,
  TextCursorInput,
  Trash2,
  UserRound,
  X
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CharacterCard } from '@shared/types'
import {
  canEnableAnotherCharacter,
  isMediumEffortModel,
  isV5Model,
  modelCapabilities,
  promptTokenLimit
} from '@shared/nai-models'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { applyClickSelection, useSelectAllShortcut } from '../lib/edit-selection'
import { buildDisplayRows } from '../lib/folder-list'
import {
  DEFAULT_POSITION_GUIDES,
  getPositionableCharacters,
  positionPercent,
  type PositionGuideSettings
} from '../lib/character-position'
import { useCharactersStore } from '../stores/characters-store'
import { useGenerationStore } from '../stores/generation-store'
import { toast } from '../stores/toast-store'
import { askConfirm, askText } from '../stores/dialog-store'
import { FolderListView } from './folder-list-view'
import { CharacterPositionEditor, CharacterPositionPanel } from './character-position-editor'
import { PromptEditor } from './prompt-editor'
import { ContextMenuItem, ContextMenuSeparator } from './ui/context-menu'
import { Button } from './ui/button'
import { ToolbarIconButton, ToolbarIconGroup } from './ui/toolbar-icon-button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Switch } from './ui/switch'

/** V4/V4.5 웹의 5×5 수동 배치 그리드 (실캡처: 0.1~0.9). V5는 자유 배치 편집기를 쓴다. */
const GRID = [0.1, 0.3, 0.5, 0.7, 0.9]

function LegacyPositionPicker({
  center,
  onPick
}: {
  center: { x: number; y: number }
  onPick: (center: { x: number; y: number }) => void
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-5 gap-0.5">
      {GRID.map((y) =>
        GRID.map((x) => (
          <button
            key={`${x}-${y}`}
            className={cn(
              'size-6 rounded-[4px] border border-line transition-colors',
              center.x === x && center.y === y ? 'bg-accent' : 'bg-paper'
            )}
            title={`(${x}, ${y})`}
            onClick={() => onPick({ x, y })}
          />
        ))
      )}
    </div>
  )
}

export function CharacterOverlay(): React.JSX.Element {
  const t = useT()
  const setOverlayOpen = useCharactersStore((s) => s.setOverlayOpen)
  const folders = useCharactersStore((s) => s.folders)
  const items = useCharactersStore((s) => s.items)
  const createCard = useCharactersStore((s) => s.createCard)
  const updateCard = useCharactersStore((s) => s.updateCard)
  const disableAll = useCharactersStore((s) => s.disableAll)
  const activateRandom = useCharactersStore((s) => s.activateRandom)
  const removeCard = useCharactersStore((s) => s.removeCard)
  const duplicateCard = useCharactersStore((s) => s.duplicateCard)
  const pickThumbnail = useCharactersStore((s) => s.pickThumbnail)
  const clearThumbnail = useCharactersStore((s) => s.clearThumbnail)
  const createFolder = useCharactersStore((s) => s.createFolder)
  const renameFolder = useCharactersStore((s) => s.renameFolder)
  const toggleCollapse = useCharactersStore((s) => s.toggleCollapse)
  const setFolderColor = useCharactersStore((s) => s.setFolderColor)
  const removeFolder = useCharactersStore((s) => s.removeFolder)
  const move = useCharactersStore((s) => s.move)
  const useCoords = useGenerationStore((s) => s.request.useCoords)
  const model = useGenerationStore((s) => s.request.model)
  const source = useGenerationStore((s) => s.source)
  const reqWidth = useGenerationStore((s) => s.request.width)
  const reqHeight = useGenerationStore((s) => s.request.height)
  const outputWidth = source ? source.width : reqWidth
  const outputHeight = source ? source.height : reqHeight
  const patch = useGenerationStore((s) => s.patchRequest)
  const maxCharacters = modelCapabilities(model).maxCharacters
  const tokenLimit = promptTokenLimit(model)
  const v5 = isV5Model(model)

  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState<number | null>(null)
  // 편집/랜덤 후보 모드 — 클릭=토글, Shift=구간, Ctrl+A=현재 목록 전체
  const [selectionMode, setSelectionMode] = useState<'edit' | 'random' | null>(null)
  const editMode = selectionMode === 'edit'
  const randomMode = selectionMode === 'random'
  const [positionEditorOpen, setPositionEditorOpen] = useState(false)
  const [positionGuides, setPositionGuides] =
    useState<PositionGuideSettings>(DEFAULT_POSITION_GUIDES)

  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [bulkPromptOpen, setBulkPromptOpen] = useState(false)
  const anchorRef = useRef<number | null>(null)
  const toggleSelectionMode = (mode: 'edit' | 'random'): void => {
    setSelectionMode((current) => (current === mode ? null : mode))
    setSelected(new Set())
    setExpandedId(null)
    anchorRef.current = null
  }
  /** 썸네일 호버 미리보기 — 카드 오른쪽 바깥에 고정 위치로 (카드 내용을 가리지 않게) */
  const [hoverPreview, setHoverPreview] = useState<{
    src: string
    top: number
    left: number
  } | null>(null)

  const showPreview = (e: React.MouseEvent, src: string): void => {
    const card = (e.currentTarget as HTMLElement).closest('[data-char-card]')
    if (!card) return
    const rect = card.getBoundingClientRect()
    const size = 176
    const top = Math.max(
      8,
      Math.min(rect.top + rect.height / 2 - size / 2, window.innerHeight - size - 8)
    )
    const rightSpace = window.innerWidth - (rect.right + 10)
    const left =
      rightSpace >= size + 8
        ? rect.right + 10
        : Math.max(8, Math.min(rect.left - size - 10, window.innerWidth - size - 8))
    setHoverPreview({ src, top, left })
  }

  const searching = search.trim().length > 0
  const rows = useMemo(() => {
    const all = buildDisplayRows(folders, items)
    if (!searching) return all
    const q = search.trim().toLowerCase()
    return all.filter(
      (r) =>
        r.type === 'item' &&
        (r.item.name.toLowerCase().includes(q) || r.item.prompt.toLowerCase().includes(q))
    )
  }, [folders, items, searching, search])

  const enabledCount = items.filter((c) => c.enabled && c.prompt.trim()).length
  const anyEnabled = items.some((c) => c.enabled)
  const positionableCharacters = useMemo(
    () => getPositionableCharacters(items, model),
    [items, model]
  )
  const canPositionCharacters = positionableCharacters.length >= 2
  const positioningEnabled = useCoords && canPositionCharacters
  const openPositionEditor = (): void => {
    if (!canPositionCharacters) return
    patch({ useCoords: true })
    setPositionEditorOpen(true)
  }
  const positionCharacter = (id: number, center: { x: number; y: number }): void =>
    updateCard(id, { center })
  const setPositioning = (enabled: boolean): void => {
    if (!canPositionCharacters) {
      toast(t('ui.positioningNeedsTwoPromptedCharactersValue', positionableCharacters.length))
      return
    }
    patch({ useCoords: enabled })
  }

  // 화면에 보이는 순서의 카드 id들 (Shift 구간/Ctrl+A 기준)
  const visibleIds = useMemo(
    () => rows.flatMap((r) => (r.type === 'item' && !r.hidden ? [r.item.id] : [])),
    [rows]
  )
  const usableIds = useMemo(
    () => new Set(items.filter((item) => item.prompt.trim()).map((item) => item.id)),
    [items]
  )
  const selectableIds = randomMode ? visibleIds.filter((id) => usableIds.has(id)) : visibleIds
  useSelectAllShortcut(selectionMode !== null, () => setSelected(new Set(selectableIds)))
  const selectItem = (id: number, e: React.MouseEvent): void => {
    if (!selectableIds.includes(id)) return
    setSelected((prev) => applyClickSelection(prev, selectableIds, id, e, anchorRef))
  }

  const callRandomCharacter = (): void => {
    const picked = activateRandom(selected)
    if (!picked) return
    const label = picked.name.trim() || picked.prompt.trim().slice(0, 40)
    toast(t('ui.randomlyActivatedValue', label), 'success')
  }

  const bulkDelete = async (): Promise<void> => {
    if (
      !(await askConfirm(t('ui.deleteSelected'), {
        message: t('ui.deletesValueSelectedCharacters', selected.size),
        confirmLabel: t('ui.delete'),
        danger: true
      }))
    )
      return
    for (const id of selected) removeCard(id)
    setSelected(new Set())
  }
  const bulkDuplicate = async (): Promise<void> => {
    for (const id of visibleIds.filter((id) => selected.has(id))) await duplicateCard(id)
    setSelected(new Set())
  }

  // 기본 프롬프트 + 캐릭터 프롬프트가 모델별 토큰 한도를 합산 공유 (공홈 실측)
  const basePrompt = useGenerationStore((s) => s.request.prompt)
  const positiveTexts = useMemo(
    () =>
      [
        basePrompt,
        ...items.filter((c) => c.enabled && c.prompt.trim()).map((c) => c.prompt)
      ].filter((t) => t.trim()),
    [basePrompt, items]
  )
  const [counted, setCounted] = useState<{ model: string; texts: string[]; total: number } | null>(
    null
  )
  const charTokens =
    positiveTexts.length === 0
      ? 0
      : counted?.model === model && counted.texts === positiveTexts
        ? counted.total
        : null
  useEffect(() => {
    if (positiveTexts.length === 0) return
    let cancelled = false
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts: positiveTexts, model })
        .then(({ counts }) => {
          if (!cancelled)
            setCounted({ model, texts: positiveTexts, total: counts.reduce((a, b) => a + b, 0) })
        })
        .catch(() => {
          if (!cancelled) setCounted(null)
        })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [model, positiveTexts])

  // 선택 모드 헤더 — 스위치/좌표 등 편집 상호작용 제거
  const renderHeaderSelection = (char: CharacterCard): React.ReactNode => {
    const checked = selected.has(char.id)
    const unavailable = randomMode && !char.prompt.trim()
    return (
      <div
        className={cn(
          'flex h-10 select-none items-center gap-2 px-2',
          unavailable ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'
        )}
        title={unavailable ? t('ui.emptyPromptCharactersCannotBeSelected') : undefined}
        onClick={(e) => selectItem(char.id, e)}
      >
        <span
          className={cn(
            'grid size-4 shrink-0 place-items-center rounded border-2',
            checked ? 'border-accent bg-accent text-on-accent' : 'border-line'
          )}
        >
          {checked && <span className="text-[9px] leading-none">✓</span>}
        </span>
        {char.thumbnail ? (
          <img
            src={`data:image/webp;base64,${char.thumbnail}`}
            className="size-8 shrink-0 rounded-md object-cover"
            loading="lazy"
            decoding="async"
            alt=""
            draggable={false}
          />
        ) : (
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-2 text-faint">
            <UserRound size={15} strokeWidth={1.5} />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
          {char.name || char.prompt.slice(0, 40) || (
            <span className="text-faint">{t('ui.emptyCharacter')}</span>
          )}
        </span>
      </div>
    )
  }

  const renderHeader = (char: CharacterCard): React.ReactNode => (
    <div
      data-char-card
      className={cn('flex h-10 items-center gap-2 px-2', !char.enabled && 'opacity-55')}
    >
      <Switch
        checked={char.enabled}
        aria-label={char.name || t('ui.character')}
        onCheckedChange={(v) => {
          if (v && !canEnableAnotherCharacter(model, enabledCount)) {
            toast(t('ui.maxCharactersReached', maxCharacters), 'info')
            return
          }
          updateCard(char.id, { enabled: v }, maxCharacters)
        }}
      />
      {char.thumbnail ? (
        <img
          src={`data:image/webp;base64,${char.thumbnail}`}
          className="size-8 shrink-0 rounded-md object-cover"
          loading="lazy"
          decoding="async"
          alt=""
          onMouseEnter={(e) => showPreview(e, char.thumbnail)}
          onMouseLeave={() => setHoverPreview(null)}
        />
      ) : (
        <div className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-2 text-faint">
          <UserRound size={15} strokeWidth={1.5} />
        </div>
      )}
      <button
        className="min-w-0 flex-1 truncate text-left text-[13px] text-ink"
        title={t('ui.clickToEdit')}
        onClick={() => setExpandedId((prev) => (prev === char.id ? null : char.id))}
      >
        {char.name || char.prompt.slice(0, 40) || (
          <span className="text-faint">{t('ui.emptyCharacter')}</span>
        )}
      </button>
      {positioningEnabled && positionableCharacters.some((c) => c.id === char.id) && !v5 && (
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-1.5 font-mono text-[11px]">
              <Crosshair size={13} />
              {char.center.x},{char.center.y}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto">
            <LegacyPositionPicker
              center={char.center}
              onPick={(c) => updateCard(char.id, { center: c })}
            />
          </PopoverContent>
        </Popover>
      )}
      {positioningEnabled && positionableCharacters.some((c) => c.id === char.id) && v5 && (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-1.5 font-mono text-[11px]"
          title={t('ui.v5FreePositionEditor')}
          onClick={openPositionEditor}
        >
          <Crosshair size={13} />
          {positionPercent(char.center.x)}, {positionPercent(char.center.y)}
        </Button>
      )}
    </div>
  )

  const renderExpanded = (char: CharacterCard): React.ReactNode => (
    <div className="flex flex-col gap-1.5 px-2 pb-2">
      <div className="flex gap-1.5">
        <Input
          className="h-8 flex-1 bg-surface-2 text-[12.5px]"
          value={char.name}
          placeholder={t('ui.name')}
          onChange={(e) => updateCard(char.id, { name: e.target.value })}
        />
        {/* F12: 썸네일이 있으면 "이미지 제거"로 (옆의 캐릭터 삭제와 구분되게 이미지 아이콘 명시) */}
        {char.thumbnail ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 gap-1 px-2 text-[12px] hover:text-danger-ink"
            title={t('ui.removeCharacterThumbnail')}
            onClick={() => void clearThumbnail(char.id)}
          >
            <ImageOff size={14} /> {t('ui.remove')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 gap-1 px-2 text-[12px]"
            onClick={() => void pickThumbnail(char.id)}
          >
            <ImagePlus size={14} /> {t('ui.image')}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-8 w-8 p-0 hover:text-danger-ink"
          title={t('ui.deleteCharacter')}
          onClick={() => removeCard(char.id)}
        >
          <Trash2 size={14} />
        </Button>
      </div>
      {/* resize-y: 우하단 핸들로 세로 크기 조절. 초기 크기 상향 (F11) */}
      <PromptEditor
        className="h-40 max-h-[520px] min-h-20 resize-y bg-surface-2"
        value={char.prompt}
        tokenModel={model}
        tokenLimit={tokenLimit}
        placeholder="girl, ..."
        onValueChange={(v) => updateCard(char.id, { prompt: v })}
      />
      {isMediumEffortModel(model) && (
        // 칸에 글자가 있으면 placeholder가 안 보이므로 안내를 항상 표시
        <p className="text-[11.5px] leading-snug text-faint">
          {t('ui.negativeUnusedAtMediumEffort')}
        </p>
      )}
      <PromptEditor
        negative
        className="h-24 max-h-96 min-h-14 resize-y bg-surface-2"
        value={char.negativePrompt}
        // Medium effort는 캐릭터 UC를 보내지 않으므로 토큰 수도 세지 않음
        tokenModel={isMediumEffortModel(model) ? undefined : model}
        tokenLimit={tokenLimit}
        placeholder={t('ui.characterNegative')}
        onValueChange={(v) => updateCard(char.id, { negativePrompt: v })}
      />
    </div>
  )

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-[4px] gap-y-1">
        <Button
          size="icon"
          variant="ghost"
          className="size-[28px]"
          title={t('ui.close')}
          onClick={() => setOverlayOpen(false)}
        >
          <X size={15} />
        </Button>
        <span className="text-[13px] font-medium">{t('ui.character')}</span>
        {enabledCount > 0 && (
          <span
            className={cn(
              'rounded-full px-[5px] font-mono text-[10.5px]',
              enabledCount >= maxCharacters
                ? 'bg-danger/15 text-danger-ink'
                : 'bg-accent-soft text-accent-ink'
            )}
            title={t('ui.activeCharactersValueValue', enabledCount, maxCharacters)}
          >
            {enabledCount}/{maxCharacters}
          </span>
        )}
        {anyEnabled && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 px-1 text-[11px]"
            title={t('ui.disableAllActiveCharacters')}
            onClick={disableAll}
          >
            {t('ui.disableAll')}
          </Button>
        )}
        <div className="flex flex-1 items-center justify-between gap-1 whitespace-nowrap">
          <span
            className={cn(
              'text-[10.5px]',
              charTokens !== null && charTokens > tokenLimit ? 'text-danger-ink' : 'text-faint'
            )}
            title={t('ui.basePromptCharacterPromptsCombinedSharedTokenLimit', tokenLimit)}
          >
            {t('ui.characterPromptTokens')}{' '}
            <span className="inline-block min-w-[9ch] font-mono">
              {charTokens ?? '—'}/{tokenLimit}
            </span>
          </span>
          <label
            className="flex items-center gap-1 text-[11.5px] text-muted"
            title={
              canPositionCharacters
                ? t('ui.offAiSChoiceNaiDecidesPositions')
                : t('ui.positioningRequiresTwoCharacters')
            }
          >
            {t('ui.setPositions')}
            <Switch
              aria-label={t('ui.setPositions')}
              aria-disabled={!canPositionCharacters}
              className={cn(!canPositionCharacters && 'cursor-not-allowed opacity-50')}
              checked={positioningEnabled}
              onCheckedChange={setPositioning}
            />
          </label>
        </div>
      </div>

      {v5 && positioningEnabled && (
        <CharacterPositionPanel
          characters={positionableCharacters}
          width={outputWidth}
          height={outputHeight}
          guides={positionGuides}
          onPosition={positionCharacter}
          onExpand={openPositionEditor}
        />
      )}

      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
          <Input
            className="pl-7"
            value={search}
            placeholder={t('ui.searchNameOrPrompt')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* 툴바 — 왼쪽 절반은 아이콘 버튼이 1/n씩, 오른쪽 절반은 추가 버튼 */}
      <div className="grid grid-cols-2 gap-1.5">
        <ToolbarIconGroup>
          <ToolbarIconButton
            icon={<FolderPlus size={17} />}
            label={t('ui.addFolder')}
            onClick={() => void createFolder(t('ui.newFolder'))}
          />
          <ToolbarIconButton
            icon={<Dices size={17} />}
            label={t('ui.randomCharacter')}
            pressed={randomMode}
            onClick={() => toggleSelectionMode('random')}
          />
          <ToolbarIconButton
            icon={<CheckSquare size={17} />}
            label={t('ui.editMode')}
            pressed={editMode}
            hint={t('ui.editModeMultiSelectClickToToggleShiftClickForRangeCtrlAForAll')}
            onClick={() => toggleSelectionMode('edit')}
          />
        </ToolbarIconGroup>
        <Button variant="accent" onClick={() => void createCard(null, maxCharacters)}>
          <Plus size={16} /> {t('ui.character')}
        </Button>
      </div>

      {/* 랜덤 후보 선택 바 — 선택 범위를 유지한 채 여러 번 다시 뽑을 수 있다 */}
      {randomMode && (
        <div className="flex flex-wrap items-center gap-1 border-b border-line pb-2 text-[12px]">
          <span className="text-muted">
            {t('ui.chooseRandomCharacterCandidatesShiftClickToSelectARange')}
          </span>
          <span className="text-muted">{t('ui.valueItems', selected.size)}</span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(selectableIds))}>
            {t('ui.all')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={selected.size === 0}
            onClick={() => setSelected(new Set())}
          >
            {t('ui.clear')}
          </Button>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="accent"
            className="gap-1"
            disabled={selected.size === 0}
            onClick={callRandomCharacter}
          >
            <Dices size={12} /> {t('ui.randomCall')}
          </Button>
        </div>
      )}

      {/* 편집 모드 일괄 작업 바 — 검색 아래 */}
      {editMode && (
        <div className="flex flex-wrap items-center gap-1 border-b border-line pb-2 text-[12px]">
          <span className="text-muted">{t('ui.valueItems', selected.size)}</span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(visibleIds))}>
            {t('ui.all')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={selected.size === 0}
            onClick={() => setSelected(new Set())}
          >
            {t('ui.clear')}
          </Button>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            className="gap-1"
            disabled={selected.size === 0}
            onClick={() => void bulkDuplicate()}
          >
            <Copy size={12} /> {t('ui.duplicate')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="gap-1"
            disabled={selected.size === 0}
            onClick={() => setBulkPromptOpen(true)}
          >
            <TextCursorInput size={12} /> {t('ui.injectPrompt')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="gap-1 text-danger-ink hover:text-danger-ink"
            disabled={selected.size === 0}
            onClick={() => void bulkDelete()}
          >
            <Trash2 size={12} /> {t('ui.delete')}
          </Button>
        </div>
      )}

      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden no-scrollbar"
        onScroll={() => setHoverPreview(null)}
      >
        <FolderListView
          rows={rows}
          searching={searching}
          expandedId={selectionMode ? null : expandedId}
          // 헤더가 item 밖 상태(좌표 토글/편집 선택)에 의존 — 바뀌면 카드 리렌더
          renderKey={`${model}:${positioningEnabled}:${positionableCharacters.map((c) => c.id).join(',')}:${selectionMode ?? ''}:${Array.from(selected).join(',')}`}
          folderActions={{
            rename: renameFolder,
            toggleCollapse,
            setColor: setFolderColor,
            remove: removeFolder,
            addItem: (folderId) => void createCard(folderId, maxCharacters)
          }}
          onMove={move}
          itemClassName={(char) =>
            cn(
              'transition-colors hover:border-muted/60', // F2: 호버 강조
              selectionMode
                ? selected.has(char.id) && 'border-accent ring-1 ring-accent/40'
                : char.enabled && 'border-accent/60 bg-accent-soft' // F3: 활성 강조
            )
          }
          renderHeader={selectionMode ? renderHeaderSelection : renderHeader}
          renderExpanded={renderExpanded}
          itemContextMenu={(char) => (
            <>
              <ContextMenuItem
                onSelect={async () => {
                  const name = await askText(t('ui.rename'), char.name)
                  if (name != null) updateCard(char.id, { name })
                }}
              >
                <Pencil size={13} /> {t('ui.rename')}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void duplicateCard(char.id)}>
                <Copy size={13} /> {t('ui.duplicate')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem danger onSelect={() => removeCard(char.id)}>
                <Trash2 size={13} /> {t('ui.delete')}
              </ContextMenuItem>
            </>
          )}
          emptyText={
            items.length === 0 ? t('ui.addACharacterToGetStarted') : t('ui.noSearchResults')
          }
        />
      </div>

      {bulkPromptOpen && (
        <BulkPromptDialog
          count={selected.size}
          onApply={(pos, neg) => {
            const byIdCard = new Map(items.map((c) => [c.id, c]))
            for (const id of selected) {
              const card = byIdCard.get(id)
              if (!card) continue
              updateCard(id, {
                ...(pos ? { prompt: appendBelow(card.prompt, pos) } : {}),
                ...(neg ? { negativePrompt: appendBelow(card.negativePrompt, neg) } : {})
              })
            }
            setBulkPromptOpen(false)
          }}
          onClose={() => setBulkPromptOpen(false)}
        />
      )}

      {hoverPreview &&
        createPortal(
          <img
            src={`data:image/webp;base64,${hoverPreview.src}`}
            className="pointer-events-none fixed z-50 size-44 rounded-lg border border-line object-cover shadow-2xl"
            style={{ top: hoverPreview.top, left: hoverPreview.left }}
            alt=""
          />,
          document.body
        )}

      {v5 && (
        <CharacterPositionEditor
          open={positionEditorOpen && canPositionCharacters}
          characters={positionableCharacters}
          width={outputWidth}
          height={outputHeight}
          guides={positionGuides}
          onGuidesChange={setPositionGuides}
          onPosition={positionCharacter}
          onClose={() => setPositionEditorOpen(false)}
        />
      )}
    </div>
  )
}

/** 기존 프롬프트 하단(새 줄)에 이어붙임 — 비어 있으면 그대로 */
function appendBelow(base: string, add: string): string {
  const b = base.trimEnd()
  const a = add.trim()
  if (!b) return a
  return `${b}\n${a}`
}

/** 선택 캐릭터들의 프롬프트 하단에 일괄 주입 */
function BulkPromptDialog({
  count,
  onApply,
  onClose
}: {
  count: number
  onApply: (positive: string, negative: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const [positive, setPositive] = useState('')
  const [negative, setNegative] = useState('')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md p-4">
        <DialogTitle className="mb-1">{t('ui.bulkPromptInjection')}</DialogTitle>
        <p className="mb-3 text-[12px] text-muted">
          {t('ui.appendsToTheBottomNewLineOfThePromptsOfValueSelectedCharactersEm89cacee', count)}
        </p>
        <div className="flex flex-col gap-2">
          <div>
            <p className="mb-1 text-[11.5px] text-muted">{t('ui.addToPositive')}</p>
            <PromptEditor
              className="h-24 min-h-16 resize-y bg-surface-2"
              value={positive}
              tokensOverride={null}
              placeholder={t('ui.eGSmileLookingAtViewer')}
              onValueChange={setPositive}
            />
          </div>
          <div>
            <p className="mb-1 text-[11.5px] text-muted">{t('ui.addToNegative')}</p>
            <PromptEditor
              className="h-20 min-h-16 resize-y bg-surface-2"
              value={negative}
              tokensOverride={null}
              placeholder={t('ui.optional')}
              onValueChange={setNegative}
            />
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('ui.cancel')}
          </Button>
          <Button
            variant="accent"
            disabled={!positive.trim() && !negative.trim()}
            onClick={() => onApply(positive, negative)}
          >
            {t('ui.apply')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
