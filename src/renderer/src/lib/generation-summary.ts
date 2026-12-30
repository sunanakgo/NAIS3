import { useEffect, useMemo, useState } from 'react'
import {
  effectiveGenerationStrength,
  estimateAnlas,
  isOpusUsageDepleted,
  type AnlasEstimate,
  type AnlasEstimateInput
} from '@shared/anlas'
import { generationCharge, type AnlasPaidReason } from '@shared/anlas-guard'
import { snapNaiResolution } from '@shared/nai-resolution'
import { inpaintingModelFor, modelCapabilities } from '@shared/nai-models'
import { sentReferenceCount } from '@shared/precise-reference'
import { useCharactersStore } from '../stores/characters-store'
import { useGenerationStore } from '../stores/generation-store'
import { useCharRefsStore, useVibesStore } from '../stores/refs-store'

export interface PromptTokenTotals {
  pos: number | null
  neg: number | null
}

/** 활성 캐릭터 프롬프트 목록 — 내용이 같으면 같은 배열을 돌려준다 */
export function useEnabledCharacterPrompts(): string[] {
  const joined = useCharactersStore((s) =>
    s.items
      .filter((c) => c.enabled && c.prompt.trim())
      .map((c) => c.prompt)
      .join('\0')
  )
  return useMemo(() => (joined ? joined.split('\0') : []), [joined])
}

/**
 * 토큰 표시: 포지티브는 기본+캐릭터 합산(공홈과 동일), 네거티브는 메인 것만 —
 * 공홈이 메인 네거와 캐릭터 네거를 별개로 세므로 합산하지 않는다 (캐릭 네거는 카드에서 자체 표시)
 */
export function usePromptTokenTotals(): PromptTokenTotals {
  const model = useGenerationStore((s) => s.request.model)
  const prompt = useGenerationStore((s) => s.request.prompt)
  const negativePrompt = useGenerationStore((s) => s.request.negativePrompt)
  const enabledCharPrompts = useEnabledCharacterPrompts()
  const [totals, setTotals] = useState<PromptTokenTotals>({ pos: null, neg: null })
  useEffect(() => {
    const posTexts = [prompt, ...enabledCharPrompts].filter((t) => t.trim())
    const negTexts = [negativePrompt].filter((t) => t.trim())
    if (posTexts.length === 0 && negTexts.length === 0) {
      const timer = setTimeout(() => setTotals({ pos: null, neg: null }))
      return () => clearTimeout(timer)
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts: [...posTexts, ...negTexts], model })
        .then(({ counts }) => {
          if (cancelled) return
          // 캡션별로 센 결과를 그대로 합산한다 (T5만 각 캡션에 EOS 포함).
          const sum = (arr: number[]): number | null =>
            arr.length === 0 ? null : arr.reduce((a, b) => a + b, 0)
          setTotals({
            pos: sum(counts.slice(0, posTexts.length)),
            neg: sum(counts.slice(posTexts.length))
          })
        })
        .catch(() => {
          if (!cancelled) setTotals({ pos: null, neg: null })
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [model, prompt, negativePrompt, enabledCharPrompts])
  return totals
}

/** 실제로 보낼 레퍼런스 수 (Outfit 미지원 모델의 Outfit, V5 인페인트는 제외 — 각 5 Anlas) */
export function useSentReferenceCount(): number {
  const model = useGenerationStore((s) => s.request.model)
  const inpainting = useGenerationStore((s) => Boolean(s.source?.maskBase64))
  const estimateModel = inpainting ? inpaintingModelFor(model) : model
  return useCharRefsStore((s) =>
    sentReferenceCount(
      s.items.filter((c) => c.enabled).map((c) => c.refType),
      estimateModel,
      inpainting
    )
  )
}

/** 현재 설정으로 생성할 때의 Anlas 예상치와, 무료 범위 지킴이가 막을 이유 */
export function useAnlasEstimate(): { anlas: AnlasEstimate; paidReasons: AnlasPaidReason[] } {
  const model = useGenerationStore((s) => s.request.model)
  const width = useGenerationStore((s) => s.request.width)
  const height = useGenerationStore((s) => s.request.height)
  const steps = useGenerationStore((s) => s.request.steps)
  const i2iStrength = useGenerationStore((s) => s.request.i2iStrength)
  const source = useGenerationStore((s) => s.source)
  const batchCount = useGenerationStore((s) => s.batchCount)
  const opusUsage = useGenerationStore((s) => s.opusUsage)
  const subscriptionTier = useGenerationStore((s) => s.subscriptionTier)
  const blockPaid = useGenerationStore((s) => s.anlasGuard.blockPaid)
  const enabledVibes = useVibesStore((s) => s.items.filter((v) => v.enabled).length)
  const unencodedVibes = useVibesStore(
    (s) => s.items.filter((v) => v.enabled && !v.encodedModels?.includes(model)).length
  )
  const charRefCount = useSentReferenceCount()
  const { vibes } = modelCapabilities(model)
  const estimateModel = source?.maskBase64 ? inpaintingModelFor(model) : model
  const size = source ? snapNaiResolution(source.width, source.height) : { width, height }

  const input = useMemo(
    (): AnlasEstimateInput => ({
      model: estimateModel,
      width: size.width,
      height: size.height,
      steps,
      strength: effectiveGenerationStrength(
        Boolean(source),
        Boolean(source?.maskBase64),
        i2iStrength
      ),
      charRefCount,
      isOpus: subscriptionTier === 'opus',
      // 메인 판정(isOpusUsageExhausted)과 같은 기준이어야 미리 알림이 실제 차단과 맞는다
      opusUsageExhausted: opusUsage ? isOpusUsageDepleted(opusUsage) : undefined,
      batchCount,
      vibeCount: vibes ? enabledVibes : 0,
      unencodedVibes: vibes ? unencodedVibes : 0
    }),
    [
      estimateModel,
      size.width,
      size.height,
      steps,
      i2iStrength,
      source,
      subscriptionTier,
      opusUsage,
      batchCount,
      charRefCount,
      enabledVibes,
      unencodedVibes,
      vibes
    ]
  )
  const anlas = useMemo(() => estimateAnlas(input), [input])
  // 무료 범위 지킴이를 켰으면 막힐 요청을 생성 전에 미리 알린다 (실제 차단은 메인)
  const paidReasons = useMemo(
    () =>
      blockPaid && window.nais.runtime !== 'browser'
        ? generationCharge(input, subscriptionTier !== null).reasons
        : [],
    [blockPaid, input, subscriptionTier]
  )
  return { anlas, paidReasons }
}
