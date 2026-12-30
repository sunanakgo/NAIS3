import {
  CalendarPlus,
  CalendarX,
  Ellipsis,
  FileDown,
  FileUp,
  FolderArchive,
  Pencil,
  RectangleHorizontal,
  RectangleVertical,
  Square,
  type LucideIcon
} from 'lucide-react'
import { useState } from 'react'
import { useT } from '../../lib/i18n'
import { useScenesStore } from '../../stores/scenes-store'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Segmented } from '../ui/segmented'
import { MenuAction } from './menu-action'

/**
 * 씬 도구 모음의 오른쪽 — 늘 쓰는 예약·편집·열 수만 꺼내 두고, 파일을 주고받는 일과
 * 카드 비율은 이름과 함께 ⋯ 안에 둔다.
 */
export function SceneTools({
  onExportJson,
  onImportJson,
  onExportZip,
  onClearReserves
}: {
  onExportJson: () => void
  onImportJson: () => void
  onExportZip: () => void
  onClearReserves: () => void
}): React.JSX.Element {
  const t = useT()
  const editMode = useScenesStore((s) => s.editMode)
  const setEditMode = useScenesStore((s) => s.setEditMode)
  const columns = useScenesStore((s) => s.columns)
  const setColumns = useScenesStore((s) => s.setColumns)
  const adjustReserveAll = useScenesStore((s) => s.adjustReserveAll)
  const hasScenes = useScenesStore((s) => s.scenes.length > 0)
  return (
    <div className="ml-auto flex items-center gap-1">
      <ToolButton
        icon={CalendarPlus}
        label={t('ui.queue1ForAll')}
        disabled={!hasScenes}
        onClick={() => void adjustReserveAll(1)}
      />
      <ToolButton
        icon={Pencil}
        label={t('ui.editMode')}
        pressed={editMode}
        onClick={() => setEditMode(!editMode)}
      />
      <Segmented
        value={String(columns)}
        options={['2', '3', '4', '5'].map((n) => ({
          value: n,
          label: n,
          name: t('ui.columnCount', n)
        }))}
        onChange={(n) => setColumns(Number(n))}
        label={t('ui.cardColumns')}
        className="mx-1"
        itemClassName="w-7"
      />
      <MoreMenu
        onExportJson={onExportJson}
        onImportJson={onImportJson}
        onExportZip={onExportZip}
        onClearReserves={onClearReserves}
      />
    </div>
  )
}

/** 자리가 있으면 글자까지, 좁으면 아이콘만 */
function ToolButton({
  icon: Icon,
  label,
  pressed,
  disabled,
  onClick
}: {
  icon: LucideIcon
  label: string
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button
      variant={pressed ? 'accent' : 'ghost'}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="px-2 text-[12.5px] @max-[690px]:size-8 @max-[690px]:px-0"
    >
      <Icon size={15} aria-hidden className="shrink-0" />
      <span className="@max-[690px]:hidden">{label}</span>
    </Button>
  )
}

function MoreMenu({
  onExportJson,
  onImportJson,
  onExportZip,
  onClearReserves
}: Parameters<typeof SceneTools>[0]): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const cardOrientation = useScenesStore((s) => s.cardOrientation)
  const setCardOrientation = useScenesStore((s) => s.setCardOrientation)
  const reserved = useScenesStore((s) => s.scenes.some((scene) => scene.reserveCount > 0))
  const close = (run: () => void) => () => {
    setOpen(false)
    run()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('ui.studioMoreActions')}
          title={t('ui.studioMoreActions')}
        >
          <Ellipsis size={16} aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col p-1">
        <div className="mb-1 flex flex-col gap-1.5 border-b border-line px-2 pb-2 pt-1">
          <span aria-hidden className="text-[11.5px] text-muted">
            {t('ui.studioCardShape')}
          </span>
          <Segmented
            value={cardOrientation}
            options={[
              {
                value: 'portrait',
                label: <Shape icon={RectangleVertical} text={t('ui.studioCardPortrait')} />
              },
              {
                value: 'landscape',
                label: <Shape icon={RectangleHorizontal} text={t('ui.studioCardLandscape')} />
              },
              {
                value: 'square',
                label: <Shape icon={Square} text={t('ui.studioCardSquare')} />
              }
            ]}
            onChange={setCardOrientation}
            label={t('ui.studioCardShape')}
            className="flex"
            itemClassName="flex-auto px-2"
          />
        </div>
        {window.nais.runtime !== 'browser' && (
          <>
            <MenuAction icon={FileDown} label={t('ui.exportJson')} onSelect={close(onExportJson)} />
            <MenuAction icon={FileUp} label={t('ui.importJson')} onSelect={close(onImportJson)} />
            <MenuAction
              icon={FolderArchive}
              label={t('ui.exportZip')}
              onSelect={close(onExportZip)}
            />
          </>
        )}
        <MenuAction
          icon={CalendarX}
          label={t('ui.cancelAllQueued')}
          danger
          disabled={!reserved}
          onSelect={close(onClearReserves)}
        />
      </PopoverContent>
    </Popover>
  )
}

function Shape({ icon: Icon, text }: { icon: LucideIcon; text: string }): React.JSX.Element {
  return (
    <span className="flex items-center gap-1">
      <Icon size={13} aria-hidden /> {text}
    </span>
  )
}
