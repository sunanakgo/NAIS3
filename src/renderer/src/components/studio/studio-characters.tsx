import { Library, UserRound, X } from 'lucide-react'
import { memo } from 'react'
import type { CharacterCard } from '@shared/types'
import { useT } from '../../lib/i18n'
import { useCharactersStore } from '../../stores/characters-store'
import { PromptEditor } from '../prompt-editor'
import { Button } from '../ui/button'
import { toggleDock, useDockKind } from './library-dock-state'
import { StudioSection } from './studio-section'

/** 내용 길이에 맞춘 입력창 높이 — 짧은 태그 몇 개에 빈 칸을 크게 잡지 않는다 */
function editorHeight(text: string): number {
  const lines = text.split('\n').reduce((sum, line) => sum + Math.ceil((line.length + 1) / 44), 0)
  return Math.min(168, Math.max(56, lines * 20 + 18))
}

const StudioCharacterCard = memo(function StudioCharacterCard({
  card
}: {
  card: CharacterCard
}): React.JSX.Element {
  const t = useT()
  const updateCard = useCharactersStore((s) => s.updateCard)
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-line bg-paper p-2">
      <div className="flex items-center gap-2">
        {card.thumbnail ? (
          <img
            src={`data:image/webp;base64,${card.thumbnail}`}
            alt=""
            className="size-7 shrink-0 rounded-md object-cover"
          />
        ) : (
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-surface-2 text-faint">
            <UserRound size={14} aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{card.name}</span>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 shrink-0"
          aria-label={t('ui.studioTurnOffValue', card.name)}
          title={t('ui.studioTurnOffValue', card.name)}
          onClick={() => updateCard(card.id, { enabled: false })}
        >
          <X size={14} />
        </Button>
      </div>
      <div style={{ height: editorHeight(card.prompt) }} className="flex">
        <PromptEditor
          ariaLabel={`${card.name} ${t('ui.prompt')}`}
          className="min-h-0 flex-1"
          value={card.prompt}
          tokensOverride={null}
          onValueChange={(prompt) => updateCard(card.id, { prompt })}
        />
      </div>
    </li>
  )
})

/** 켜진 캐릭터를 프롬프트 바로 아래에서 고친다. 전체 목록은 옆 서랍에서 고른다 */
export function StudioCharacters(): React.JSX.Element {
  const t = useT()
  const items = useCharactersStore((s) => s.items)
  const dock = useDockKind()
  const enabled = items.filter((item) => item.enabled)
  return (
    <StudioSection
      id="characters"
      title={t('ui.character')}
      count={enabled.length}
      summary={enabled.map((item) => item.name).join(', ')}
      actions={
        <Button
          size="sm"
          variant={dock === 'char' ? 'default' : 'ghost'}
          className="shrink-0 px-2 text-[12px]"
          aria-expanded={dock === 'char'}
          onClick={() => toggleDock('char', dock)}
        >
          <Library size={13} aria-hidden /> {t('ui.studioManageCharacters')}
        </Button>
      }
    >
      {enabled.length === 0 ? (
        <p className="pl-5 text-[12px] text-faint">{t('ui.studioNoActiveCharacters')}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {enabled.map((card) => (
            <StudioCharacterCard key={card.id} card={card} />
          ))}
        </ul>
      )}
    </StudioSection>
  )
}
