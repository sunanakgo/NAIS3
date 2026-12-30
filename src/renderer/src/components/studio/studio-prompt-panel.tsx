import { Coins, Puzzle, Square } from 'lucide-react'
import { useCallback } from 'react'
import { formatAnlasEstimate } from '@shared/anlas'
import { formatAnlasPaidReasons } from '@shared/anlas-guard'
import { isMediumEffortModel, promptTokenLimit } from '@shared/nai-models'
import { useAnlasEstimate, usePromptTokenTotals } from '../../lib/generation-summary'
import { useT } from '../../lib/i18n'
import { useGenerationStore } from '../../stores/generation-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useScenesStore } from '../../stores/scenes-store'
import { PromptEditor } from '../prompt-editor'
import {
  BatchStepper,
  QueuePauseButton,
  QueuePauseStatus,
  SplitPromptFields,
  SyntaxHelp,
  TokenBadge
} from '../prompt-panel'
import { PromptPresetBar } from '../prompt-preset-bar'
import { SourceBanner } from '../source-banner'
import { Button } from '../ui/button'
import { toggleDock, useDockKind } from './library-dock-state'
import { StudioCharacters } from './studio-characters'
import { StudioReferences } from './studio-references'
import { StudioSection } from './studio-section'
import { StudioSettings } from './studio-settings'

/**
 * 스튜디오 배치의 왼쪽 열 — 생성에 들어가는 것(프롬프트·캐릭터·레퍼런스·설정)이 위에서 아래로
 * 한 줄로 이어지고, 설정 요약과 생성 버튼은 항상 바닥에 고정된다.
 */
export function StudioPromptPanel(): React.JSX.Element {
  return (
    <aside className="flex h-full flex-col rounded-xl border border-line bg-surface">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full flex-col gap-3 p-3">
          <SourceBanner />
          <PromptPresetBar />
          <PromptFields />
          <StudioCharacters />
          <StudioReferences />
        </div>
      </div>
      <GenerateFooter />
    </aside>
  )
}

/** 토큰 합계는 한 번만 세어 두 칸이 나눠 쓴다 */
function PromptFields(): React.JSX.Element {
  const tokens = usePromptTokenTotals()
  return (
    <>
      <PromptSection tokens={tokens.pos} />
      <NegativeSection tokens={tokens.neg} />
    </>
  )
}

function PromptSection({ tokens }: { tokens: number | null }): React.JSX.Element {
  const t = useT()
  const model = useGenerationStore((s) => s.request.model)
  const prompt = useGenerationStore((s) => s.request.prompt)
  const promptParts = useGenerationStore((s) => s.request.promptParts)
  const splitEnabled = useGenerationStore((s) => s.promptSplitEnabled)
  const patch = useGenerationStore((s) => s.patchRequest)
  const patchPromptParts = useGenerationStore((s) => s.patchPromptParts)
  const limit = promptTokenLimit(model)
  const dock = useDockKind()
  const onChange = useCallback((value: string) => patch({ prompt: value }), [patch])

  return (
    <section
      aria-label={t('ui.prompt')}
      className={`flex flex-1 shrink-0 flex-col gap-1.5 ${splitEnabled ? 'min-h-[320px]' : 'min-h-[184px]'}`}
    >
      <div className="flex min-h-7 items-center gap-1.5">
        <h3 className="text-[12.5px] font-medium">{t('ui.prompt')}</h3>
        <SyntaxHelp />
        <span className="flex-1" />
        {splitEnabled && <TokenBadge tokens={tokens} limit={limit} />}
        <Button
          size="sm"
          variant={dock === 'frag' ? 'default' : 'ghost'}
          className="shrink-0 px-2 text-[12px]"
          aria-expanded={dock === 'frag'}
          title={t('ui.studioFragmentsOpen')}
          onClick={() => toggleDock('frag', dock)}
        >
          <Puzzle size={13} aria-hidden /> {t('ui.fragments')}
        </Button>
      </div>
      {splitEnabled ? (
        <SplitPromptFields
          parts={promptParts ?? { base: prompt, additional: '', detail: '' }}
          onChange={patchPromptParts}
        />
      ) : (
        // 늘어난 칸의 높이는 퍼센트로 풀리지 않아 입력창이 두 줄로 줄어든다 — 칸에 붙여 채운다
        <div className="relative min-h-0 flex-1">
          <PromptEditor
            ariaLabel={t('ui.prompt')}
            className="absolute inset-0"
            value={prompt}
            tokensOverride={tokens}
            tokenLimit={limit}
            placeholder={t('ui.value1girlTagAutocompleteFragment')}
            onValueChange={onChange}
          />
        </div>
      )}
    </section>
  )
}

function NegativeSection({ tokens }: { tokens: number | null }): React.JSX.Element {
  const t = useT()
  const model = useGenerationStore((s) => s.request.model)
  const negativePrompt = useGenerationStore((s) => s.request.negativePrompt)
  const patch = useGenerationStore((s) => s.patchRequest)
  const medium = isMediumEffortModel(model)
  const onChange = useCallback((value: string) => patch({ negativePrompt: value }), [patch])
  return (
    <StudioSection
      id="negative"
      title={t('ui.negative')}
      summary={negativePrompt.replace(/\s+/g, ' ')}
      bodyClassName="h-28"
    >
      {medium && (
        <p className="shrink-0 text-[11.5px] leading-snug text-faint">
          {t('ui.negativeUnusedAtMediumEffort')}
        </p>
      )}
      <PromptEditor
        negative
        ariaLabel={t('ui.negative')}
        className="min-h-0 flex-1"
        value={negativePrompt}
        tokensOverride={medium ? null : tokens}
        tokenLimit={promptTokenLimit(model)}
        placeholder={t('ui.appendedAfterTheUcPreset')}
        onValueChange={onChange}
      />
    </StudioSection>
  )
}

/** 버튼 안의 비용 — 누르기 전에 얼마가 드는지 알 수 있게 라벨과 함께 보인다 */
function CostTag({ total, free }: { total: number; free: boolean }): React.JSX.Element {
  const t = useT()
  return (
    <span className="inline-flex items-center gap-1 rounded bg-on-accent/15 px-1.5 py-0.5 text-[12px] font-medium tabular-nums">
      {free ? (
        t('ui.free')
      ) : (
        <>
          <Coins size={12} aria-hidden /> {total}
        </>
      )}
    </span>
  )
}

function GenerateFooter(): React.JSX.Element {
  const t = useT()
  const isScene = useLayoutStore((s) => s.centerMode === 'scene')
  const sceneReserved = useScenesStore((s) => s.reservedTotal)
  const generateReserved = useScenesStore((s) => s.generateReserved)
  const batchCount = useGenerationStore((s) => s.batchCount)
  const generate = useGenerationStore((s) => s.generate)
  const cancelAll = useGenerationStore((s) => s.cancelAll)
  const queueCount = useGenerationStore(
    (s) =>
      s.queue?.items.filter((i) => i.state === 'pending' || i.state === 'generating').length ?? 0
  )
  const { anlas, paidReasons } = useAnlasEstimate()
  const generating = queueCount > 0
  const free = anlas.total === 0

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
      <StudioSettings />
      {!isScene && paidReasons.length > 0 && (
        <p className="px-1 text-[11.5px] text-danger-ink" role="status">
          {t('ui.anlasGuardWillBlockValue', formatAnlasPaidReasons(paidReasons, t))}
        </p>
      )}
      {(!isScene || !generating) && (
        <div className="flex items-center gap-2">
          <BatchStepper />
          {isScene ? (
            <Button
              variant="accent"
              size="lg"
              className="flex-1 gap-2"
              disabled={sceneReserved === 0}
              title={
                sceneReserved === 0
                  ? t('ui.queueScenesWithBeforeGenerating')
                  : t('ui.generateValueQueuedImagesAcrossAllPresetsInPresetOrder', sceneReserved)
              }
              onClick={() => void generateReserved()}
            >
              {t('ui.generateScenes')}
              {sceneReserved > 0 && (
                <span className="text-[12px]">{t('ui.valueImages', sceneReserved)}</span>
              )}
            </Button>
          ) : (
            <Button
              variant="accent"
              size="lg"
              className="min-w-0 flex-1 gap-2"
              title={formatAnlasEstimate(anlas, batchCount, t)}
              aria-label={`${t(generating ? 'ui.studioQueueMore' : 'ui.generate')}, ${
                free ? t('ui.free') : t('ui.studioCostValue', anlas.total)
              }`}
              onClick={() => void generate()}
            >
              <span className="truncate">
                {t(generating ? 'ui.studioQueueMore' : 'ui.generate')}
              </span>
              <CostTag total={anlas.total} free={free} />
            </Button>
          )}
        </div>
      )}
      {generating && <QueuePauseStatus />}
      {generating && (
        <div className="flex items-center gap-2">
          {isScene && <BatchStepper />}
          <QueuePauseButton />
          <Button variant="danger" size="lg" className="flex-1" onClick={() => void cancelAll()}>
            <Square size={13} aria-hidden /> {t('ui.cancel')} ({queueCount})
          </Button>
        </div>
      )}
    </div>
  )
}
