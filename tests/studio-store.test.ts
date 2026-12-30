// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { useCharactersStore } from '../src/renderer/src/stores/characters-store'
import { DEFAULT_REQUEST, useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { usePromptPresetsStore } from '../src/renderer/src/stores/prompt-presets-store'
import { useStudioStore } from '../src/renderer/src/stores/studio-store'
import { useToastStore } from '../src/renderer/src/stores/toast-store'
import type { CharacterCard, ImageMetadata } from '../src/shared/types'

const META: ImageMetadata = {
  prompt: 'from image',
  negativePrompt: 'image negative',
  seed: 42,
  steps: 20,
  cfgScale: 6,
  width: 1024,
  height: 1024,
  useCoords: true,
  characterPrompts: [
    { prompt: 'known', negativePrompt: '', center: { x: 0.1, y: 0.9 } },
    { prompt: 'unknown', negativePrompt: '', center: { x: 0.9, y: 0.1 } }
  ]
}

const card = (id: number, prompt: string, enabled: boolean): CharacterCard => ({
  id,
  name: prompt,
  prompt,
  negativePrompt: '',
  thumbnail: '',
  enabled,
  center: { x: 0.5, y: 0.5 },
  folderId: null
})

const enabledPrompts = (): string[] =>
  useCharactersStore
    .getState()
    .items.filter((c) => c.enabled)
    .map((c) => c.prompt)
    .sort()

let metadata: unknown

beforeEach(() => {
  metadata = { meta: META }
  let nextId = 100
  window.nais = {
    invoke: vi.fn(async (channel: string) => {
      if (channel === 'images:readMetadata') return metadata
      if (channel === 'chars:create') return { id: nextId++ }
      return undefined
    }),
    on: () => () => {}
  } as unknown as NaisApi
  useGenerationStore.setState({
    request: { ...DEFAULT_REQUEST, prompt: 'mine', negativePrompt: 'my negative', seed: 7 },
    seedLocked: false
  })
  usePromptPresetsStore.setState({ activeId: 3 })
  useCharactersStore.setState({
    folders: [],
    items: [card(1, 'known', false), card(2, 'other', true)]
  })
  useStudioStore.setState({ comparePath: null, undoSnapshot: null })
  useToastStore.setState({ toasts: [] })
})

describe('applying parts of an image', () => {
  it('takes only the requested part', async () => {
    await useStudioStore.getState().applyFromImage('a.png', ['seed'])

    const { request, seedLocked } = useGenerationStore.getState()
    expect(request).toMatchObject({ prompt: 'mine', seed: 42, steps: DEFAULT_REQUEST.steps })
    expect(seedLocked).toBe(true)
    expect(enabledPrompts()).toEqual(['other'])
  })

  it('releases the active preset and reuses matching character cards', async () => {
    await useStudioStore.getState().applyFromImage('a.png', ['prompt'])

    expect(useGenerationStore.getState().request).toMatchObject({ prompt: 'from image', seed: 7 })
    expect(usePromptPresetsStore.getState().activeId).toBeNull()
    expect(enabledPrompts()).toEqual(['known', 'unknown'])
    const { items } = useCharactersStore.getState()
    expect(items.filter((c) => c.prompt === 'known')).toHaveLength(1)
    // 위치 지정을 쓴 이미지는 있던 카드도 그 이미지의 자리로 옮겨야 같은 구도가 나온다
    expect(items.find((c) => c.id === 1)?.center).toEqual({ x: 0.1, y: 0.9 })
  })

  it('goes back to the previous state and forward again without losing edits', async () => {
    await useStudioStore.getState().applyFromImage('a.png', ['prompt', 'settings', 'seed'])
    useGenerationStore.getState().patchRequest({ prompt: 'from image, edited' })

    useStudioStore.getState().undoApply()
    expect(useGenerationStore.getState()).toMatchObject({
      request: { prompt: 'mine', negativePrompt: 'my negative', seed: 7 },
      seedLocked: false
    })
    expect(usePromptPresetsStore.getState().activeId).toBe(3)
    expect(enabledPrompts()).toEqual(['other'])

    useStudioStore.getState().undoApply()
    expect(useGenerationStore.getState()).toMatchObject({
      request: { prompt: 'from image, edited', seed: 42 },
      seedLocked: true
    })
    expect(enabledPrompts()).toEqual(['known', 'unknown'])
  })

  it('changes nothing when the image has no metadata', async () => {
    metadata = { error: 'no metadata' }
    await useStudioStore.getState().applyFromImage('a.png', ['prompt'])

    expect(useGenerationStore.getState().request.prompt).toBe('mine')
    expect(useStudioStore.getState().undoSnapshot).toBeNull()
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: 'no metadata' }
    ])
  })
})
