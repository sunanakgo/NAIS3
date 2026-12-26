import { ChevronDown, Lock, SlidersHorizontal } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import {
  baseModelForSelect,
  effectiveSteps,
  generationDefaultsForModel,
  hasEffortToggle,
  isMediumEffortModel
} from '@shared/nai-models'
import { snapNaiResolution } from '@shared/nai-resolution'
import { MODEL_OPTIONS, SAMPLERS } from '../../lib/constants'
import { useT } from '../../lib/i18n'
import { cn } from '../../lib/utils'
import { useGenerationStore } from '../../stores/generation-store'
import { useLayoutStore } from '../../stores/layout-store'
import { AdvancedParamFields, BasicParamFields } from '../params-dialog'

interface SummaryChip {
  key: string
  text: string
  /** 모델 기본값에서 벗어난 값 — 접힌 채로도 눈에 띄게 한다 */
  changed?: boolean
  icon?: React.ReactNode
}

function useSettingsSummary(): SummaryChip[] {
  const t = useT()
  const request = useGenerationStore((s) => s.request)
  const seedLocked = useGenerationStore((s) => s.seedLocked)
  const source = useGenerationStore((s) => s.source)
  const base = baseModelForSelect(request.model)
  const defaults = generationDefaultsForModel(request.model)
  const medium = isMediumEffortModel(request.model)
  const size = source ? snapNaiResolution(source.width, source.height) : request
  const steps = effectiveSteps(request.model, request.steps)
  const chips: SummaryChip[] = [
    {
      key: 'model',
      text:
        (MODEL_OPTIONS.find((option) => option.value === base)?.label ?? base) +
        (hasEffortToggle(request.model) && medium ? ` ${t('ui.effortMedium')}` : '')
    },
    { key: 'size', text: `${size.width}×${size.height}` },
    {
      key: 'steps',
      text: t('ui.stepsValue', steps),
      changed: !medium && steps !== defaults.steps
    },
    {
      key: 'cfg',
      text: `CFG ${request.cfgScale}`,
      changed: request.cfgScale !== defaults.cfgScale
    }
  ]
  if (seedLocked) {
    chips.push({
      key: 'seed',
      text: `${t('ui.seed')} ${request.seed}`,
      changed: true,
      icon: <Lock size={10} aria-hidden />
    })
  }
  // 고급 값은 기본에서 벗어났을 때만 드러낸다
  if (!medium && request.sampler !== defaults.sampler) {
    chips.push({
      key: 'sampler',
      text: SAMPLERS.find((s) => s.value === request.sampler)?.label ?? request.sampler,
      changed: true
    })
  }
  if (!medium && request.cfgRescale > 0) {
    chips.push({ key: 'rescale', text: `Rescale ${request.cfgRescale}`, changed: true })
  }
  if (!medium && request.variety) chips.push({ key: 'variety', text: 'Variety+', changed: true })
  return chips
}

/**
 * 생성 버튼 위의 설정 — 접혀 있어도 지금 값이 보이고, 누르면 그 자리에서 위로 펼쳐진다.
 * 대화상자가 아니라서 프롬프트와 이미지를 보면서 값을 바꿀 수 있다.
 */
export function StudioSettings(): React.JSX.Element {
  const t = useT()
  const open = useLayoutStore((s) => s.paramsOpen)
  const setOpen = useLayoutStore((s) => s.setParamsOpen)
  const chips = useSettingsSummary()
  const [advanced, setAdvanced] = useState(false)
  const panelId = useId()
  const advancedId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="flex min-h-0 flex-col gap-2">
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={t('ui.generationParameters')}
          className="max-h-[46vh] overflow-y-auto rounded-lg border border-line bg-paper p-3"
          onKeyDown={(e) => {
            // 안쪽 선택 목록이 처리한 Esc는 건드리지 않는다
            if (e.key !== 'Escape' || e.defaultPrevented) return
            e.stopPropagation()
            setOpen(false)
            triggerRef.current?.focus()
          }}
        >
          <div className="grid gap-3">
            <BasicParamFields />
            <button
              type="button"
              aria-expanded={advanced}
              aria-controls={advanced ? advancedId : undefined}
              onClick={() => setAdvanced((v) => !v)}
              className="flex h-7 items-center gap-1.5 rounded text-left text-[12.5px] font-medium text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <ChevronDown
                size={14}
                aria-hidden
                className={cn(
                  'transition-transform motion-reduce:transition-none',
                  !advanced && '-rotate-90'
                )}
              />
              {t('ui.studioAdvancedSettings')}
            </button>
            {advanced && (
              <div id={advancedId} className="grid gap-3">
                <AdvancedParamFields />
              </div>
            )}
          </div>
        </div>
      )}
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${t('ui.generationParameters')}: ${chips.map((c) => c.text).join(', ')}`}
        title={t('ui.generationParameters')}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex min-h-9 w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left outline-none transition-colors hover:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent/40',
          open ? 'border-accent/50 bg-accent-soft/40' : 'border-line bg-paper'
        )}
      >
        <SlidersHorizontal size={14} aria-hidden className="shrink-0 text-muted" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px]">
          {chips.map((chip) => (
            <span
              key={chip.key}
              className={cn(
                'inline-flex items-center gap-1 tabular-nums',
                chip.changed ? 'font-medium text-accent-ink' : 'text-muted'
              )}
            >
              {chip.icon}
              {chip.text}
            </span>
          ))}
        </span>
        <ChevronDown
          size={14}
          aria-hidden
          className={cn(
            'shrink-0 text-muted transition-transform motion-reduce:transition-none',
            !open && 'rotate-180'
          )}
        />
      </button>
    </div>
  )
}
