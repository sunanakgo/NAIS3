// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageMetadata } from '@shared/types'
import { UC_PRESETS_V45_FULL } from '@shared/nai-presets'
import type { NaisApi } from '../src/preload/index'
import { useArtistTagsStore } from '../src/renderer/src/stores/artist-tags-store'
import { metadataRequestPatch, useMetadataStore } from '../src/renderer/src/stores/metadata-store'
import { useVibesStore } from '../src/renderer/src/stores/refs-store'
import { useToastStore } from '../src/renderer/src/stores/toast-store'

const BASE_META: ImageMetadata = {
  prompt: '1girl',
  negativePrompt: `${UC_PRESETS_V45_FULL[1]}, blurry`,
  ucPreset: 1,
  qualityToggle: true,
  variety: false,
  steps: 28,
  cfgScale: 6,
  cfgRescale: 0,
  sampler: 'k_euler',
  noiseSchedule: 'karras',
  width: 832,
  height: 1216,
  seed: 42
}

describe('metadataRequestPatch UC preset handling', () => {
  it('uses None (4) and preserves merged negative when ucPreset is unchecked', () => {
    const patch = metadataRequestPatch(BASE_META, { negativePrompt: true, ucPreset: false }, false)
    expect(patch.ucPreset).toBe(4)
    expect(patch.negativePrompt).toBe(BASE_META.negativePrompt)
  })

  it('uses None (4) instead of Heavy (0) when image metadata has no ucPreset', () => {
    const patch = metadataRequestPatch(
      { ...BASE_META, negativePrompt: 'blurry', ucPreset: undefined },
      { negativePrompt: true, ucPreset: true },
      false
    )
    expect(patch.ucPreset).toBe(4)
    expect(patch.negativePrompt).toBe('blurry')
  })

  it('strips UC preset and applies preset index when ucPreset is checked', () => {
    const patch = metadataRequestPatch(BASE_META, { negativePrompt: true, ucPreset: true }, false)
    expect(patch.ucPreset).toBe(1)
    expect(patch.negativePrompt).toBe('blurry')
  })
})

describe('async dialog stores race and error guards', () => {
  beforeEach(() => {
    useArtistTagsStore.setState({ open: false, loading: false, tags: [], error: null })
    useMetadataStore.setState({ open: false, loading: false, meta: null, error: null })
    useToastStore.setState({ toasts: [] })
  })

  it('ignores stale artist tag responses and clears loading on rejection', async () => {
    let resolveFirst!: (v: { tags: { label: string; score: number }[] }) => void
    let resolveSecond!: (v: { tags: { label: string; score: number }[] }) => void
    const invoke = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockImplementationOnce(() => new Promise((r) => (resolveSecond = r)))
      .mockRejectedValueOnce(new Error('network down'))
    window.nais = { invoke, on: () => () => {} } as unknown as NaisApi

    const first = useArtistTagsStore.getState().show({ filePath: '/a.png' })
    const second = useArtistTagsStore.getState().show({ filePath: '/b.png' })
    resolveSecond({ tags: [{ label: 'artist:b', score: 0.9 }] })
    await second
    resolveFirst({ tags: [{ label: 'artist:a', score: 0.95 }] })
    await first

    expect(useArtistTagsStore.getState().tags.map((t) => t.label)).toEqual(['artist:b'])

    await useArtistTagsStore.getState().show({ filePath: '/c.png' })
    expect(useArtistTagsStore.getState().loading).toBe(false)
    expect(useArtistTagsStore.getState().error).toBe('network down')
  })

  it('closes metadata dialog and clears loading on rejection', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('read failed'))
    window.nais = { invoke, on: () => () => {} } as unknown as NaisApi

    await useMetadataStore.getState().show({ filePath: '/bad.png' })
    expect(useMetadataStore.getState().open).toBe(false)
    expect(useMetadataStore.getState().loading).toBe(false)
    expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true)
  })
})

describe('refs-store pending patch flush', () => {
  it('flushes debounced updates before duplicate and load', async () => {
    const calls: string[] = []
    const invoke = vi.fn(async (channel: string) => {
      calls.push(channel)
      if (channel === 'vibes:list') return { folders: [], items: [] }
      return {}
    })
    window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
    useVibesStore.setState({
      folders: [],
      items: [
        {
          id: 7,
          folderId: null,
          name: 'old',
          enabled: true,
          strength: 0.6,
          infoExtracted: 0.7,
          thumbnail: '',
          encodedOnly: false,
          encodedModels: [],
          sortOrder: 0
        }
      ] as unknown as ReturnType<typeof useVibesStore.getState>['items'],
      loaded: true
    })

    useVibesStore.getState().update(7, { strength: 0.85 })
    await useVibesStore.getState().duplicate(7)

    expect(calls[0]).toBe('vibes:update')
    expect(calls[1]).toBe('vibes:duplicate')
    expect(calls[2]).toBe('vibes:list')
  })

  it('flushes debounced updates before load', async () => {
    const calls: [string, unknown][] = []
    window.nais = {
      invoke: vi.fn(async (channel: string, payload: unknown) => {
        calls.push([channel, payload])
        return channel === 'vibes:list' ? { folders: [], items: [] } : {}
      }),
      on: () => () => {}
    } as unknown as NaisApi
    useVibesStore.setState({ folders: [], items: [vibe(8)], loaded: true })

    useVibesStore.getState().update(8, { strength: 0.4 })
    await useVibesStore.getState().load()

    expect(calls.map(([c]) => c)).toEqual(['vibes:update', 'vibes:list'])
    expect(calls[0][1]).toEqual({ id: 8, patch: { strength: 0.4 } })
  })

  it('still duplicates when the pending update fails', async () => {
    const calls: string[] = []
    window.nais = {
      invoke: vi.fn(async (channel: string) => {
        calls.push(channel)
        if (channel === 'vibes:update') throw new Error('offline')
        return channel === 'vibes:list' ? { folders: [], items: [] } : {}
      }),
      on: () => () => {}
    } as unknown as NaisApi
    useVibesStore.setState({ folders: [], items: [vibe(9)], loaded: true })

    useVibesStore.getState().update(9, { strength: 0.3 })
    await useVibesStore.getState().duplicate(9)

    expect(calls).toEqual(['vibes:update', 'vibes:duplicate', 'vibes:list'])
  })
})

function vibe(id: number): ReturnType<typeof useVibesStore.getState>['items'][number] {
  return {
    id,
    folderId: null,
    name: 'v',
    enabled: true,
    strength: 0.6,
    infoExtracted: 0.7,
    thumbnail: '',
    encodedOnly: false,
    encodedModels: [],
    sortOrder: 0
  } as unknown as ReturnType<typeof useVibesStore.getState>['items'][number]
}
