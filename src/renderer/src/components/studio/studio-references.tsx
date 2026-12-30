import { ImageUp, Layers, X } from 'lucide-react'
import { modelCapabilities } from '@shared/nai-models'
import { useT } from '../../lib/i18n'
import { useGenerationStore } from '../../stores/generation-store'
import { useCharRefsStore, useVibesStore } from '../../stores/refs-store'
import { Button } from '../ui/button'
import { toggleDock, useDockKind } from './library-dock-state'
import { StudioSection } from './studio-section'

interface ReferenceTile {
  key: string
  name: string
  thumbnail: string
  label: string
  strength: number
  turnOff: () => void
}

/** 켜진 바이브·레퍼런스를 썸네일로 보여 준다. 모델이 지원하지 않으면 이유를 글로 적는다 */
export function StudioReferences(): React.JSX.Element {
  const t = useT()
  const model = useGenerationStore((s) => s.request.model)
  const vibes = useVibesStore((s) => s.items)
  const updateVibe = useVibesStore((s) => s.update)
  const crefs = useCharRefsStore((s) => s.items)
  const updateCref = useCharRefsStore((s) => s.update)
  const dock = useDockKind()
  const capabilities = modelCapabilities(model)

  const tiles: ReferenceTile[] = [
    ...(capabilities.vibes
      ? vibes
          .filter((item) => item.enabled)
          .map((item) => ({
            key: `vibe-${item.id}`,
            name: item.name,
            thumbnail: item.thumbnail,
            label: t('ui.vibes'),
            strength: item.strength,
            turnOff: () => updateVibe(item.id, { enabled: false })
          }))
      : []),
    ...(capabilities.characterReferences
      ? crefs
          .filter((item) => item.enabled)
          .map((item) => ({
            key: `charref-${item.id}`,
            name: item.name,
            thumbnail: item.thumbnail,
            label: t('ui.reference'),
            strength: item.strength,
            turnOff: () => updateCref(item.id, { enabled: false })
          }))
      : [])
  ]

  const dockButton = (
    kind: 'vibe' | 'charref',
    label: string,
    supported: boolean,
    icon: React.ReactNode
  ): React.JSX.Element => (
    <Button
      size="sm"
      variant={dock === kind ? 'default' : 'ghost'}
      className="shrink-0 px-2 text-[12px] aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      aria-expanded={dock === kind}
      aria-disabled={!supported}
      title={supported ? undefined : t('ui.notYetSupportedByTheSelectedModel')}
      onClick={() => {
        if (supported) toggleDock(kind, dock)
      }}
    >
      {icon} {label}
    </Button>
  )

  return (
    <StudioSection
      id="references"
      title={t('ui.reference')}
      count={tiles.length}
      summary={tiles.map((tile) => tile.name).join(', ')}
      actions={
        <>
          {dockButton('vibe', t('ui.vibes'), capabilities.vibes, <Layers size={13} aria-hidden />)}
          {dockButton(
            'charref',
            t('ui.reference'),
            capabilities.characterReferences,
            <ImageUp size={13} aria-hidden />
          )}
        </>
      }
    >
      {tiles.length === 0 ? (
        <p className="pl-5 text-[12px] text-faint">
          {capabilities.vibes || capabilities.characterReferences
            ? t('ui.studioNoActiveReferences')
            : t('ui.notYetSupportedByTheSelectedModel')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {tiles.map((tile) => (
            <li
              key={tile.key}
              className="flex items-center gap-2 rounded-lg border border-line bg-paper p-1.5"
            >
              {tile.thumbnail && (
                <img
                  src={`data:image/webp;base64,${tile.thumbnail}`}
                  alt=""
                  className="size-9 rounded-md object-cover"
                />
              )}
              <span className="flex max-w-36 flex-col leading-tight">
                <span className="truncate text-[12px] font-medium">{tile.name}</span>
                <span className="text-[11px] text-muted">
                  {tile.label} · {tile.strength.toFixed(2)}
                </span>
              </span>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label={t('ui.studioTurnOffValue', tile.name)}
                title={t('ui.studioTurnOffValue', tile.name)}
                onClick={tile.turnOff}
              >
                <X size={13} />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </StudioSection>
  )
}
