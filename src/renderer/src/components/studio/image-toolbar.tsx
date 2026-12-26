import {
  Columns2,
  Copy,
  Dices,
  Download,
  Ellipsis,
  FileText,
  FolderOpen,
  ImageIcon,
  ImageUp,
  Layers,
  Library,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  TextQuote,
  Trash2,
  Undo2,
  Wand2,
  type LucideIcon
} from 'lucide-react'
import { useRef, useState } from 'react'
import type { ImageMetadata } from '@shared/types'
import {
  copyImage,
  removeFromHistory,
  saveImageAs,
  showImageInFolder
} from '../../lib/image-actions'
import { useT } from '../../lib/i18n'
import { cn } from '../../lib/utils'
import { openInDirector } from '../../stores/director-store'
import { setI2iSource, useGenerationStore } from '../../stores/generation-store'
import { addToLibrary } from '../../stores/library-store'
import { useMetadataStore } from '../../stores/metadata-store'
import { addImagesToRefs } from '../../stores/refs-store'
import {
  isGenerationActive,
  regenerateBlockReason,
  regenerateFromImage
} from '../../stores/regenerate'
import { useStudioStore } from '../../stores/studio-store'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { IMAGE_KEYS, toggleCompare } from './image-shortcuts'

/** full: 글자까지 · icons: 아이콘만 · compact: 자주 쓰는 것만 남기고 나머지는 ⋯ 안으로 */
export type ToolbarDensity = 'full' | 'icons' | 'compact'

interface ToolbarItem {
  id: string
  icon: LucideIcon
  label: string
  /** 좁아지면 숨는 짧은 글자 라벨. 없으면 언제나 아이콘만 */
  text?: string
  /** 글자를 단 세로 막대에서 쓰는 라벨. 없으면 text */
  railText?: string
  shortcut?: string
  /** 쓸 수 없는 이유 — 버튼은 포커스를 받되 눌러도 동작하지 않는다 */
  blocked?: string | null
  pressed?: boolean
  primary?: boolean
  /** 좁을 때 ⋯ 안으로 들어가는 동작 */
  overflow?: boolean
  onSelect: () => void
}

/**
 * 보고 있는 이미지의 동작 막대. 우클릭 메뉴에만 있던 동작을 꺼내 두고, 덜 쓰는 것은 ⋯ 안에 모은다.
 * 탭 정지는 하나, 안에서는 놓인 방향의 화살표·Home·End로 옮겨 다닌다 (APG toolbar).
 * 재생성은 맨 끝에 둔다 — 눕든 서든 패널의 오른쪽 아래 모서리라, 막대가 옮겨 가도 손이 기억하는 자리가 같다.
 */
export function ImageToolbar({
  filePath,
  meta,
  density,
  vertical,
  info
}: {
  filePath: string
  meta: ImageMetadata | null | undefined
  density: ToolbarDensity
  /** 그림 오른쪽에 세워 둔 모습 — 위아래 화살표로 옮겨 다닌다. full이면 모든 버튼에 글자를 단다 */
  vertical: boolean
  /** 막대에 자리가 없어 ⋯ 맨 위로 옮긴 정보 */
  info: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  const generating = useGenerationStore((s) => isGenerationActive(s.queue))
  const comparing = useStudioStore((s) => s.comparePath !== null)
  const undoSnapshot = useStudioStore((s) => s.undoSnapshot)
  const { applyFromImage, undoApply } = useStudioStore.getState()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState('regenerate')

  const noMeta = meta === null ? t('ui.metadataNotFound') : null
  const reason = meta ? regenerateBlockReason(meta) : null
  const allGroups: { label: string; items: ToolbarItem[] }[] = [
    {
      label: t('ui.studioImageActions'),
      items: [
        {
          id: 'i2i',
          icon: ImageIcon,
          label: 'I2I',
          railText: 'I2I',
          overflow: true,
          onSelect: () => void setI2iSource(filePath)
        },
        {
          id: 'inpaint',
          icon: Layers,
          label: t('ui.inpaint'),
          railText: t('ui.inpaint'),
          overflow: true,
          onSelect: () => void useGenerationStore.getState().startInpaintFromPath(filePath)
        },
        {
          id: 'director',
          icon: Wand2,
          label: t('ui.openInDirectorTools'),
          railText: t('ui.director'),
          overflow: true,
          onSelect: () => void openInDirector(filePath)
        },
        {
          id: 'compare',
          icon: Columns2,
          label: comparing ? t('ui.studioCompareEnd') : t('ui.studioCompare'),
          railText: t('ui.studioCompare'),
          shortcut: IMAGE_KEYS.compare,
          pressed: comparing,
          onSelect: () => toggleCompare(filePath)
        },
        {
          id: 'library',
          icon: Library,
          label: t('ui.addToLibrary'),
          railText: t('ui.library'),
          overflow: true,
          onSelect: () => void addToLibrary([filePath])
        },
        {
          id: 'save',
          icon: Download,
          label: t('ui.saveAs'),
          railText: t('ui.studioSave'),
          overflow: true,
          onSelect: () => void saveImageAs(filePath)
        }
      ]
    },
    {
      label: t('ui.viewMetadata'),
      items: [
        // 맨 앞에 끼워 넣는다 — 모서리 쪽 버튼이 밀리면 방금 누른 자리에 다른 동작이 들어온다
        ...(undoSnapshot
          ? [
              {
                id: 'undo',
                icon: Undo2,
                label: t('ui.studioUndoApply'),
                text: t('ui.studioUndoApply'),
                railText: t('ui.studioUndo'),
                onSelect: undoApply
              }
            ]
          : []),
        {
          id: 'prompt',
          icon: TextQuote,
          label: t('ui.studioUsePrompt'),
          text: t('ui.prompt'),
          shortcut: IMAGE_KEYS.prompt,
          blocked: noMeta,
          onSelect: () => void applyFromImage(filePath, ['prompt'])
        },
        {
          id: 'settings',
          icon: SlidersHorizontal,
          label: t('ui.studioUseSettings'),
          text: t('ui.settings'),
          shortcut: IMAGE_KEYS.settings,
          blocked: noMeta,
          onSelect: () => void applyFromImage(filePath, ['settings'])
        },
        {
          id: 'seed',
          icon: Dices,
          label: t('ui.studioUseSeed'),
          text: t('ui.seed'),
          shortcut: IMAGE_KEYS.seed,
          blocked: noMeta,
          onSelect: () => void applyFromImage(filePath, ['seed'])
        }
      ]
    },
    {
      label: t('ui.regenerate'),
      items: [
        {
          id: 'regenerate',
          icon: RefreshCw,
          label: t('ui.regenerateWithTheSameSettingsAndANewSeed'),
          text: t('ui.regenerate'),
          shortcut: IMAGE_KEYS.regenerate,
          primary: true,
          blocked: generating
            ? t('ui.cannotRegenerateWhileGenerating')
            : (noMeta ?? (reason ? t(reason) : null)),
          onSelect: () => void regenerateFromImage(filePath)
        }
      ]
    }
  ]

  const compact = density === 'compact'
  const groups = allGroups.map((group) => ({
    ...group,
    items: compact ? group.items.filter((item) => !item.overflow) : group.items
  }))
  const overflow = compact
    ? allGroups.flatMap((group) => group.items.filter((item) => item.overflow))
    : []

  // 되돌리기처럼 사라질 수 있는 버튼에 탭 정지가 남으면 막대에 들어갈 수 없으므로 재생성으로 돌린다
  const ids = [...groups.flatMap((group) => group.items.map((item) => item.id)), 'more']
  const tabStop = ids.includes(activeId) ? activeId : 'regenerate'

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const step = (vertical ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowRight: 1, ArrowLeft: -1 })[
      e.key
    ]
    if (step === undefined && e.key !== 'Home' && e.key !== 'End') return
    const buttons = [
      ...(toolbarRef.current?.querySelectorAll<HTMLButtonElement>('[data-toolbar-id]') ?? [])
    ]
    const current = buttons.findIndex((button) => button === document.activeElement)
    if (current < 0) return
    e.preventDefault()
    const next =
      step === undefined
        ? e.key === 'Home'
          ? 0
          : buttons.length - 1
        : (current + step + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  const labeled = vertical && density === 'full'
  const itemClass = cn(
    'inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/50 aria-disabled:cursor-not-allowed aria-disabled:opacity-45',
    labeled ? 'justify-start' : 'justify-center'
  )
  const visibleText = (item: ToolbarItem): string | undefined => {
    if (vertical) return labeled ? (item.railText ?? item.text) : undefined
    return density === 'full' || (item.primary && !compact) ? item.text : undefined
  }

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={t('ui.studioImageActions')}
      aria-orientation={vertical ? 'vertical' : undefined}
      className={cn('flex justify-end gap-1', vertical ? 'flex-col' : 'flex-wrap items-center')}
      onKeyDown={onKeyDown}
    >
      {groups.map((group, index) => (
        <div
          key={group.label}
          role="group"
          aria-label={group.label}
          className={cn('flex gap-0.5', vertical && 'flex-col')}
        >
          {index > 0 && (
            <span
              role="separator"
              aria-orientation={vertical ? 'horizontal' : 'vertical'}
              className={cn(
                'self-center bg-line',
                vertical ? 'my-1 h-px' : 'mx-1 h-5 w-px',
                labeled ? 'mx-2 self-stretch' : vertical && 'w-5'
              )}
            />
          )}
          {group.items.map((item) => {
            const text = visibleText(item)
            return (
              <button
                key={item.id}
                type="button"
                data-toolbar-id={item.id}
                tabIndex={tabStop === item.id ? 0 : -1}
                aria-label={item.label}
                aria-disabled={item.blocked ? true : undefined}
                aria-pressed={item.pressed}
                aria-keyshortcuts={item.shortcut}
                title={item.blocked ?? `${item.label}${item.shortcut ? ` (${item.shortcut})` : ''}`}
                onFocus={() => setActiveId(item.id)}
                onClick={() => {
                  if (!item.blocked) item.onSelect()
                }}
                className={cn(
                  itemClass,
                  text && 'px-2',
                  item.primary
                    ? 'bg-accent-soft font-medium text-accent-ink hover:bg-accent-soft/70'
                    : item.pressed
                      ? 'bg-accent-soft text-accent-ink'
                      : 'text-muted hover:bg-surface-2 hover:text-ink'
                )}
              >
                <item.icon size={15} aria-hidden className="shrink-0" />
                {text && <span className="truncate">{text}</span>}
              </button>
            )
          })}
          {index === 0 && (
            <MoreMenu
              filePath={filePath}
              overflow={overflow}
              info={info}
              side={vertical ? 'left' : 'top'}
              text={labeled ? t('ui.studioMoreActions') : undefined}
              tabIndex={tabStop === 'more' ? 0 : -1}
              onFocus={() => setActiveId('more')}
              className={cn(
                itemClass,
                labeled && 'px-2',
                'text-muted hover:bg-surface-2 hover:text-ink'
              )}
            />
          )}
        </div>
      ))}
    </div>
  )
}

function MoreMenu({
  filePath,
  overflow,
  info,
  side,
  text,
  tabIndex,
  onFocus,
  className
}: {
  filePath: string
  overflow: ToolbarItem[]
  info: React.ReactNode
  side: 'top' | 'left'
  text?: string
  tabIndex: number
  onFocus: () => void
  className: string
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const historyItem = useGenerationStore((s) => s.history.find((h) => h.filePath === filePath))
  const actions: { icon: LucideIcon; label: string; danger?: boolean; run: () => void }[] = [
    ...overflow.map(({ icon, label, onSelect }) => ({ icon, label, run: onSelect })),
    { icon: Copy, label: t('ui.copyImage'), run: () => void copyImage(filePath) },
    {
      icon: FileText,
      label: t('ui.viewMetadata'),
      run: () => void useMetadataStore.getState().show({ filePath })
    },
    {
      icon: FolderOpen,
      label: t('ui.showInFileExplorer'),
      run: () => void showImageInFolder(filePath)
    },
    {
      icon: Sparkles,
      label: t('ui.addAsVibeReference'),
      run: () => void addImagesToRefs('vibe', [filePath])
    },
    {
      icon: ImageUp,
      label: t('ui.addAsCharacterReference'),
      run: () => void addImagesToRefs('charref', [filePath])
    },
    ...(historyItem
      ? [
          {
            icon: Trash2,
            label: t('ui.removeFromHistoryFilePreserved'),
            danger: true,
            run: () => void removeFromHistory(historyItem.id, filePath)
          }
        ]
      : [])
  ]
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-toolbar-id="more"
          tabIndex={tabIndex}
          aria-label={t('ui.studioMoreActions')}
          title={t('ui.studioMoreActions')}
          onFocus={onFocus}
          className={className}
        >
          <Ellipsis size={16} aria-hidden className="shrink-0" />
          {text && <span className="truncate">{text}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side={side} className="flex w-64 flex-col p-1">
        {info && <div className="mb-1 border-b border-line px-1 pb-1">{info}</div>}
        {actions.map(({ icon: Icon, label, danger, run }) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              setOpen(false)
              run()
            }}
            className={cn(
              'flex min-h-8 items-center gap-2 rounded px-2 text-left text-[12.5px] outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent/40',
              danger ? 'mt-1 border-t border-line text-danger-ink' : 'text-ink'
            )}
          >
            <Icon size={14} aria-hidden className={danger ? undefined : 'text-muted'} />
            {label}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
