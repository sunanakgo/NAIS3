import { create } from 'zustand'
import { modelCapabilities } from '@shared/nai-models'
import type { CharacterCard, GenerationRequest, ImageMetadata } from '@shared/types'
import { t } from '../lib/i18n'
import { useCharactersStore } from './characters-store'
import { useGenerationStore } from './generation-store'
import { useLayoutStore } from './layout-store'
import { metadataRequestPatch } from './metadata-store'
import { usePromptPresetsStore } from './prompt-presets-store'
import { readImageMetadata } from './regenerate'
import { toast } from './toast-store'

/** 이미지에서 한 번에 가져오는 묶음 */
export type ImageApplyPart = 'prompt' | 'settings' | 'seed'

const PART_SELECTION: Record<ImageApplyPart, string[]> = {
  prompt: ['prompt', 'negativePrompt', 'characters'],
  settings: [
    'quality',
    'ucPreset',
    'steps',
    'cfgScale',
    'cfgRescale',
    'sampler',
    'noiseSchedule',
    'resolution',
    'variety'
  ],
  seed: ['seed']
}

const PART_MESSAGE = {
  prompt: 'ui.studioPromptApplied',
  settings: 'ui.studioSettingsApplied',
  seed: 'ui.studioSeedApplied'
} as const

/** 가져오기 직전 상태 — 한 번 누르는 동작이 쓰던 프롬프트를 지우므로 되돌릴 수 있어야 한다 */
interface ApplySnapshot {
  request: GenerationRequest
  seedLocked: boolean
  activePresetId: number | null
  enabledCharacters: Pick<CharacterCard, 'id' | 'center'>[]
}

function takeSnapshot(): ApplySnapshot {
  const { request, seedLocked } = useGenerationStore.getState()
  return {
    request,
    seedLocked,
    activePresetId: usePromptPresetsStore.getState().activeId,
    enabledCharacters: useCharactersStore
      .getState()
      .items.filter((c) => c.enabled)
      .map(({ id, center }) => ({ id, center }))
  }
}

interface StudioState {
  /** 비교 기준으로 고정한 이미지. 고정 중에는 보고 있는 이미지와 나란히 보인다 */
  comparePath: string | null
  setComparePath: (filePath: string | null) => void
  /** 히스토리 맨 앞의 대기 칸을 순서를 바꿀 수 있는 목록으로 펼쳤는지 */
  queueListOpen: boolean
  setQueueListOpen: (open: boolean) => void
  undoSnapshot: ApplySnapshot | null
  applyFromImage: (filePath: string, parts: ImageApplyPart[]) => Promise<void>
  /** 가져오기 전 상태로 돌아간다. 그 사이 고친 내용도 잃지 않게, 한 번 더 부르면 다시 돌아온다 */
  undoApply: () => void
}

/**
 * 이미지의 캐릭터만 켠다. 라이브러리에 같은 프롬프트의 카드가 있으면 그 카드를 켜고 없는 것만 새로
 * 만든다 — 한 번 누를 때마다 '가져온 캐릭터'가 쌓이지 않게.
 */
async function applyCharacters(
  characters: ImageMetadata['characterPrompts'],
  maxCharacters: number,
  useCoords: boolean
): Promise<void> {
  const store = useCharactersStore.getState()
  const matched = new Map<number, CharacterCard['center'] | undefined>()
  const missing: NonNullable<ImageMetadata['characterPrompts']> = []
  for (const character of (characters ?? []).slice(0, maxCharacters)) {
    const card = store.items.find(
      (item) =>
        !matched.has(item.id) &&
        item.prompt.trim() === character.prompt.trim() &&
        item.negativePrompt.trim() === character.negativePrompt.trim()
    )
    if (card) matched.set(card.id, useCoords ? character.center : undefined)
    else missing.push(character)
  }
  // 켜져 있던 카드를 모두 끄고 없는 캐릭터만 만든다
  await store.importFromMetadata(missing, maxCharacters)
  for (const [id, center] of matched) {
    useCharactersStore
      .getState()
      .updateCard(id, { enabled: true, ...(center && { center }) }, maxCharacters)
  }
}

export const useStudioStore = create<StudioState>((set, get) => ({
  comparePath: null,
  setComparePath: (comparePath) => set({ comparePath }),
  queueListOpen: false,
  setQueueListOpen: (queueListOpen) => {
    set({ queueListOpen })
    // 목록은 히스토리 안에 펼쳐진다 — 접혀 있으면 함께 연다
    if (queueListOpen && !useLayoutStore.getState().rightOpen)
      useLayoutStore.getState().toggleRight()
  },
  undoSnapshot: null,

  applyFromImage: async (filePath, parts) => {
    const result = await readImageMetadata(filePath).catch((e: unknown) => ({
      error: e instanceof Error ? e.message : String(e)
    }))
    if ('error' in result) {
      toast(result.error || t('ui.metadataNotFound'), 'error')
      return
    }
    const { meta } = result
    const sel = Object.fromEntries(
      parts.flatMap((part) => PART_SELECTION[part]).map((key) => [key, true])
    )
    const gen = useGenerationStore.getState()
    const presets = usePromptPresetsStore.getState()
    set({ undoSnapshot: takeSnapshot() })
    const patch = metadataRequestPatch(meta, sel, gen.promptSplitEnabled)
    // 활성 프리셋은 편집이 자동 저장된다 — 먼저 놓아야 가져온 값이 프리셋을 덮어쓰지 않는다
    if (sel.prompt || sel.steps) presets.setActive(null)
    gen.patchRequest(patch)
    if (sel.seed && meta.seed != null) gen.setSeedLocked(true)
    if (sel.characters) {
      const { model } = useGenerationStore.getState().request
      await applyCharacters(
        meta.characterPrompts,
        modelCapabilities(model).maxCharacters,
        meta.useCoords === true
      )
    }
    if (!useLayoutStore.getState().leftOpen) useLayoutStore.getState().toggleLeft()
    toast(parts.map((part) => t(PART_MESSAGE[part])).join(' '), 'success')
  },

  undoApply: () => {
    const snapshot = get().undoSnapshot
    if (!snapshot) return
    set({ undoSnapshot: takeSnapshot() })
    const gen = useGenerationStore.getState()
    gen.patchRequest({ promptParts: undefined, ...snapshot.request })
    gen.setSeedLocked(snapshot.seedLocked)
    usePromptPresetsStore.getState().setActive(snapshot.activePresetId)
    const { disableAll, updateCard } = useCharactersStore.getState()
    disableAll()
    for (const { id, center } of snapshot.enabledCharacters) {
      updateCard(id, { enabled: true, center }, snapshot.enabledCharacters.length)
    }
    toast(t('ui.studioApplyUndone'), 'info')
  }
}))
