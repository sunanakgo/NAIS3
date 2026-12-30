import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { emptyState, type BrowserState } from '../src/renderer/src/browser/browser-db'
import {
  exportBrowserWorkspace,
  importBrowserWorkspace
} from '../src/renderer/src/browser/browser-workspace'
import type { GenerationRequest } from '../src/shared/types'

const DEFAULT_REQUEST: GenerationRequest = {
  prompt: '',
  negativePrompt: '',
  model: 'nai-diffusion-5-full',
  width: 832,
  height: 1216,
  steps: 23,
  cfgScale: 7,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: 42,
  variety: false,
  qualityToggle: false,
  ucPreset: 1,
  characterPrompts: [],
  useCoords: false
}

let state: BrowserState
const readState = vi.hoisted(() => vi.fn())
const mutateState = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/browser/browser-db', async (original) => ({
  ...(await original<typeof import('../src/renderer/src/browser/browser-db')>()),
  readBrowserState: readState,
  mutateBrowserState: mutateState
}))

let api: NaisApi
let download: { href: string; download: string; click: () => void }
beforeAll(async () => {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', { createElement: () => download })
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 64
      naturalHeight = 64
      onload?: () => void
      set src(_value: string) {
        this.onload?.()
      }
    }
  )
  await import('../src/renderer/src/browser/install-browser-api')
  api = window.nais
})
beforeEach(() => {
  state = emptyState()
  download = { href: '', download: '', click: vi.fn() }
  readState.mockImplementation(async () => state)
  mutateState.mockImplementation(async (mutator) => mutator(state))
  state.accounts = [
    {
      id: 'account',
      label: 'Private account',
      token: 'SECRET_API_TOKEN',
      active: true,
      prefix: 'SECR',
      suffix: 'OKEN',
      length: 16
    }
  ]
  state.activeAccountId = 'account'
})

describe('browser runtime regressions', () => {
  it('exports portable data without credentials and preserves local accounts on import', async () => {
    state.settings = {
      main_params: '{"prompt":"hello"}',
      scene_casts: '[]',
      nai_token: 'SECRET_SETTING'
    }
    await api.invoke('backup:export', undefined)
    const json = Buffer.from(download.href.split(',')[1], 'base64').toString('utf8')
    expect(json).not.toContain('SECRET')
    expect(json).not.toContain('Private account')
    const restored = emptyState()
    restored.accounts = state.accounts
    restored.activeAccountId = state.activeAccountId
    importBrowserWorkspace(restored, JSON.parse(json))
    expect(restored.settings.main_params).toContain('hello')
    expect(restored.accounts[0].token).toBe('SECRET_API_TOKEN')
    expect(restored.activeAccountId).toBe('account')
    expect(() => importBrowserWorkspace(restored, { _app: 'NAIS3', tables: {} })).toThrow()
  })

  it('does not import credentials from legacy browser backups', () => {
    const legacy = emptyState()
    legacy.accounts = [{ ...state.accounts[0], token: 'FOREIGN_TOKEN' }]
    legacy.activeAccountId = 'foreign'
    importBrowserWorkspace(state, legacy)
    expect(state.accounts[0].token).toBe('SECRET_API_TOKEN')
    expect(state.activeAccountId).toBe('account')
  })

  it('reads and saves imported library images even without history entries', async () => {
    state.libraryImages = [
      {
        id: 1,
        name: 'import.png',
        filePath: 'data:image/png;base64,YQ==',
        base64: 'YQ==',
        thumbnail: 'YQ==',
        width: 64,
        height: 64,
        stackId: null
      }
    ]
    const filePath = state.libraryImages[0].filePath
    expect(await api.invoke('images:readForSource', { filePath })).toEqual({
      base64: 'YQ==',
      width: 64,
      height: 64
    })
    expect(await api.invoke('images:saveAs', { filePath })).toEqual({ saved: true })
    expect(download.href).toBe(filePath)
  })

  it('duplicates a prompt preset with all content under a translated name', async () => {
    state.settings.ui_language = 'zh-CN'
    const source = {
      id: 7,
      name: 'Portrait',
      prompt: '1girl',
      negativePrompt: 'lowres',
      params: { steps: 28 },
      promptParts: { base: '1girl', additional: 'smile', detail: '' }
    }
    state.nextId = 8
    state.promptPresets = [source, { ...source, id: 3, name: 'Other' }]
    const { id } = await api.invoke('promptPresets:duplicate', { id: 7 })
    expect(state.promptPresets.map((preset) => preset.id)).toEqual([7, 3, id])
    expect(state.promptPresets[2]).toEqual({ ...source, id, name: 'Portrait 副本' })
    expect(state.promptPresets[2].promptParts).not.toBe(source.promptParts)
    expect(await api.invoke('promptPresets:duplicate', { id: 999 })).toEqual({ id: 0 })
    expect(state.promptPresets).toHaveLength(3)
  })

  it('maps stored base64 thumbnails to the URL fields of list responses', async () => {
    const thumb = 'data:image/webp;base64,YQ=='
    state.images = [
      {
        id: 1,
        filePath: 'data:image/png;base64,YQ==',
        thumbnail: 'YQ==',
        kind: 'generated',
        seed: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        base64: 'YQ==',
        payloadJson: null,
        sceneId: 3,
        favorite: false
      }
    ]
    state.scenes = [
      {
        id: 3,
        presetId: 2,
        name: 'scene',
        prompt: '',
        negativePrompt: '',
        width: 832,
        height: 1216,
        reserveCount: 0,
        reserves: {},
        thumbnail: 'YQ==',
        thumbnailPath: 'data:image/png;base64,YQ==',
        imageCount: 1,
        hasFavorite: false
      }
    ]
    state.libraryStacks = [{ id: 5, name: 'stack', count: 0, coverThumbnail: '' }]
    state.libraryImages = [
      {
        id: 6,
        name: 'a.png',
        filePath: 'x',
        thumbnail: 'YQ==',
        width: 1,
        height: 1,
        stackId: 5,
        base64: 'YQ=='
      },
      {
        id: 7,
        name: 'b.png',
        filePath: 'y',
        thumbnail: '',
        width: 1,
        height: 1,
        stackId: null,
        base64: ''
      }
    ]

    const history = await api.invoke('images:list', { limit: 10, offset: 0 })
    expect(history.items[0]).toMatchObject({ id: 1, thumbnailUrl: thumb })
    expect(history.items[0]).not.toHaveProperty('thumbnail')

    const scenes = await api.invoke('scenes:list', { presetId: 2 })
    expect(scenes.items[0]).toMatchObject({ id: 3, thumbnailUrl: thumb })
    expect(scenes.items[0]).not.toHaveProperty('thumbnail')
    expect((await api.invoke('scenes:get', { id: 3 })).scene).toMatchObject({ thumbnailUrl: thumb })

    const androidThumb = 'https://localhost/_capacitor_file_/thumbs/2.webp'
    state.images.push(
      {
        id: 2,
        filePath: 'https://localhost/_capacitor_content_/media/2',
        thumbUrl: androidThumb,
        thumbnail: '',
        kind: 'generated',
        seed: 2,
        createdAt: '2026-01-01T00:00:01.000Z',
        base64: '',
        payloadJson: null,
        sceneId: 3,
        favorite: true
      },
      {
        id: 3,
        filePath: 'data:image/png;base64,YQ==',
        thumbnail: '',
        kind: 'generated',
        seed: null,
        createdAt: '2026-01-01T00:00:02.000Z',
        base64: 'YQ==',
        payloadJson: null,
        sceneId: 3,
        favorite: false
      }
    )
    const sceneImages = await api.invoke('scenes:images', { sceneId: 3, limit: 10, offset: 0 })
    expect(sceneImages).toEqual({
      total: 3,
      items: [
        {
          id: 1,
          filePath: 'data:image/png;base64,YQ==',
          thumbnailUrl: thumb,
          seed: 1,
          favorite: false
        },
        {
          id: 2,
          filePath: 'https://localhost/_capacitor_content_/media/2',
          thumbnailUrl: androidThumb,
          seed: 2,
          favorite: true
        },
        {
          id: 3,
          filePath: 'data:image/png;base64,YQ==',
          thumbnailUrl: '',
          seed: null,
          favorite: false
        }
      ]
    })

    const library = await api.invoke('library:list', { limit: 10, offset: 0 })
    expect(library.items).toEqual([expect.objectContaining({ id: 7, thumbnailUrl: '' })])
    expect(library.stacks).toEqual([{ id: 5, name: 'stack', count: 1, coverUrl: thumb }])
    expect(state.libraryStacks[0]).toHaveProperty('coverThumbnail')
  })

  it('expands split, character, and sequential prompts at generation time without consuming preview counters', async () => {
    state.fragments = [{ id: 1, name: 'Words', content: 'first\nsecond', folderId: null }]
    const generated: {
      request: { prompt: string; characterPrompts: { prompt: string }[] }
      vibes: unknown[]
    }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (url.endsWith('/tokens')) return Response.json({ counts: [1] })
        if (url.endsWith('/generate')) {
          generated.push(body)
          return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
        }
        return Response.json({ anlas: 100, tier: 'opus' })
      })
    )
    await api.invoke('frags:resetSequential', undefined)
    await api.invoke('tokens:count', { texts: ['<*Words>'], model: 'nai-diffusion-4-5-full' })
    await api.invoke('gen:setDelay', { ms: 0 })
    const { ids } = await api.invoke('queue:enqueue', {
      request: {
        ...DEFAULT_REQUEST,
        seed: 42,
        promptParts: { base: '# <*Words>\n<*Words>', additional: '', detail: '' },
        characterPrompts: [{ prompt: '<Words>', negativePrompt: '<a|a>', enabled: true }]
      },
      count: 2
    })
    await vi.waitFor(async () => {
      const queue = await api.invoke('queue:status', undefined)
      expect(queue.items.filter((item) => ids.includes(item.id)).map((item) => item.state)).toEqual(
        ['done', 'done']
      )
      expect(queue.running).toBe(false)
    })
    expect(generated.map((item) => item.request.prompt.trim())).toEqual(['first', 'second'])
    expect(generated[0].request.characterPrompts[0].prompt).toMatch(/^(first|second)$/)
  })

  it('resumes waiting browser generations in the order chosen while paused', async () => {
    const seeds: number[] = []
    let releaseFirst!: () => void
    const first = new Promise<void>((resolve) => (releaseFirst = resolve))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/generate')) {
          seeds.push(JSON.parse(String(init.body)).request.seed)
          if (seeds.length === 1) await first
          return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
        }
        return Response.json({ anlas: 100, tier: 'opus' })
      })
    )
    await api.invoke('gen:setDelay', { ms: 0 })
    const { ids } = await api.invoke('queue:enqueue', {
      request: { ...DEFAULT_REQUEST, seed: 10 },
      count: 3
    })
    await vi.waitFor(() => expect(seeds).toEqual([10]))
    await api.invoke('queue:setPaused', { paused: true })
    releaseFirst()
    await vi.waitFor(async () =>
      expect(await api.invoke('queue:status', undefined)).toMatchObject({
        running: false,
        paused: true
      })
    )
    await api.invoke('queue:reorder', { ids: [ids[2], ids[1]] })
    expect(await api.invoke('queue:status', undefined)).toMatchObject({
      running: false,
      paused: true
    })
    expect(seeds).toEqual([10])
    await api.invoke('queue:setPaused', { paused: false })
    await vi.waitFor(() => expect(seeds).toEqual([10, 12, 11]))
    await vi.waitFor(async () =>
      expect((await api.invoke('queue:status', undefined)).running).toBe(false)
    )
  })

  it('chooses a random character independently for each queued browser generation', async () => {
    const generated: { request: { characterPrompts: { prompt: string }[] } }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (url.endsWith('/generate')) {
          generated.push(body)
          return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
        }
        return Response.json({ anlas: 100, tier: 'opus' })
      })
    )
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.9)
    await api.invoke('gen:setDelay', { ms: 0 })

    const { ids } = await api.invoke('queue:enqueue', {
      request: {
        ...DEFAULT_REQUEST,
        seed: 42,
        characterPrompts: [{ prompt: 'previous', negativePrompt: '', enabled: true }]
      },
      count: 2,
      randomCharacterPrompts: [
        { prompt: 'alpha', negativePrompt: '', enabled: true },
        { prompt: 'beta', negativePrompt: '', enabled: true }
      ]
    })
    await vi.waitFor(async () => {
      const status = await api.invoke('queue:status', undefined)
      expect(
        status.items.filter((item) => ids.includes(item.id)).map((item) => item.state)
      ).toEqual(['done', 'done'])
    })

    expect(generated.map((item) => item.request.characterPrompts[0].prompt)).toEqual([
      'alpha',
      'beta'
    ])
    random.mockRestore()
  })
  it.each(['scenes:delete', 'scenes:bulkDelete', 'scenePresets:delete'] as const)(
    'stops queued jobs for scenes removed by %s and keeps the running image out of them',
    async (channel) => {
      state.scenePresets = [
        { id: 1, name: 'Kept', defaultWidth: null, defaultHeight: null },
        { id: 2, name: 'Doomed', defaultWidth: null, defaultHeight: null }
      ] as BrowserState['scenePresets']
      state.scenes = [
        { id: 5, presetId: 2, name: 'Doomed', imageCount: 0, reserves: {}, reserveCount: 0 }
      ] as unknown as BrowserState['scenes']
      let releaseGeneration!: () => void
      const generationStarted = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url.endsWith('/generate')) {
            generationStarted()
            await new Promise<void>((resolve) => (releaseGeneration = resolve))
            return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
          }
          return Response.json({ anlas: 100, tier: 'opus' })
        })
      )
      await api.invoke('gen:setDelay', { ms: 0 })
      const { ids } = await api.invoke('queue:enqueue', {
        request: { ...DEFAULT_REQUEST, sceneId: 5 },
        count: 3
      })
      await vi.waitFor(() => expect(generationStarted).toHaveBeenCalledTimes(1))

      if (channel === 'scenes:delete') await api.invoke(channel, { id: 5 })
      else if (channel === 'scenes:bulkDelete') await api.invoke(channel, { ids: [5] })
      else await api.invoke(channel, { id: 2 })

      releaseGeneration()
      await vi.waitFor(async () => {
        const status = await api.invoke('queue:status', undefined)
        expect(status.running).toBe(false)
        expect(
          status.items.filter((item) => ids.includes(item.id)).map((item) => item.state)
        ).toEqual(['done', 'cancelled', 'cancelled'])
      })
      expect(generationStarted).toHaveBeenCalledTimes(1)
      expect(state.images[0].sceneId).toBeNull()
    }
  )

  describe('vibes restored from image metadata', () => {
    const MODEL = 'nai-diffusion-4-5-full'
    beforeEach(() => {
      state.settings.ui_language = 'en'
      state.vibes = [
        {
          id: 9,
          name: 'Metadata vibe 1',
          thumbnail: 'U09VUkNF',
          enabled: true,
          strength: 0.5,
          infoExtracted: 0.7,
          encodedReady: true,
          encodedModels: [MODEL],
          encodedOnly: true,
          folderId: null
        }
      ] as BrowserState['vibes']
      state.vibeEncodings = { [`9:${MODEL}:0.7`]: 'RU5DT0RFRA==' }
    })

    async function runOne(model: string): Promise<{ generated: unknown[]; error?: string }> {
      const generated: unknown[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
          if (url.endsWith('/generate')) {
            generated.push(JSON.parse(String(init.body)))
            return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
          }
          return Response.json({ anlas: 100, tier: 'opus' })
        })
      )
      await api.invoke('gen:setDelay', { ms: 0 })
      const { ids } = await api.invoke('queue:enqueue', {
        request: { ...DEFAULT_REQUEST, model },
        count: 1
      })
      let error: string | undefined
      await vi.waitFor(async () => {
        const status = await api.invoke('queue:status', undefined)
        const item = status.items.find((candidate) => candidate.id === ids[0])
        expect(['done', 'failed']).toContain(item?.state)
        error = item?.error
      })
      return { generated, error }
    }

    it('sends the stored encoding instead of the thumbnail', async () => {
      const { generated, error } = await runOne(MODEL)
      expect(error).toBeUndefined()
      expect(generated).toEqual([
        expect.objectContaining({
          vibes: [
            expect.objectContaining({ id: 9, encodedBase64: 'RU5DT0RFRA==', encodedOnly: true })
          ]
        })
      ])
    })

    it('stops before generating when there is no encoding for the model', async () => {
      const { generated, error } = await runOne('nai-diffusion-4-5-curated')
      expect(generated).toEqual([])
      expect(error).toContain("can't be re-encoded")
      expect(error).toContain(`${MODEL} (IE 0.7)`)
    })

    it('keeps Info fixed when updating an encoding-only vibe', async () => {
      await api.invoke('vibes:update', { id: 9, patch: { infoExtracted: 0.3, strength: 0.9 } })
      expect(state.vibes[0]).toMatchObject({ infoExtracted: 0.7, strength: 0.9 })
    })
  })

  it('excludes device-local images and resets scene/stack covers when exporting with excludeImages', () => {
    state.fragments = [{ id: 1, name: 'style', content: 'anime', folderId: null }]
    state.images = [
      {
        id: 2,
        filePath: 'https://localhost/_capacitor_content_/media/2',
        uri: 'content://media/external/images/media/2',
        thumbUri: 'file:///data/user/0/com.sunanakgo.nais3/files/thumbs/2.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/2.webp',
        thumbnail: '',
        base64: '',
        kind: 'generated',
        seed: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        payloadJson: null,
        sceneId: 3,
        favorite: true
      }
    ]
    state.scenes = [
      {
        id: 3,
        presetId: 1,
        name: 'Scene 1',
        prompt: '1girl',
        negativePrompt: '',
        width: 832,
        height: 1216,
        reserveCount: 0,
        reserves: {},
        thumbnail: '',
        thumbnailPath: 'https://localhost/_capacitor_content_/media/2',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/2.webp',
        imageCount: 1,
        hasFavorite: true
      }
    ]
    state.libraryImages = [
      {
        id: 4,
        name: 'ref.png',
        filePath: 'https://localhost/_capacitor_file_/library/ref.png',
        uri: 'file:///data/user/0/com.sunanakgo.nais3/files/library/ref.png',
        thumbUri: 'file:///data/user/0/com.sunanakgo.nais3/files/thumbs/4.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/4.webp',
        thumbnail: '',
        base64: '',
        width: null,
        height: null,
        stackId: 5
      }
    ]
    state.libraryStacks = [{ id: 5, name: 'Favorites', count: 1, coverThumbnail: 'YQ==' }]

    const exported = exportBrowserWorkspace(state, { excludeImages: true })
    expect(exported.workspace.fragments).toEqual(state.fragments)
    expect(exported.workspace.images).toEqual([])
    expect(exported.workspace.libraryImages).toEqual([])
    expect(exported.workspace.scenes[0]).toEqual({
      id: 3,
      presetId: 1,
      name: 'Scene 1',
      prompt: '1girl',
      negativePrompt: '',
      width: 832,
      height: 1216,
      reserveCount: 0,
      reserves: {},
      thumbnail: '',
      thumbnailPath: '',
      imageCount: 0,
      hasFavorite: false
    })
    expect('thumbUrl' in exported.workspace.scenes[0]).toBe(false)
    expect(exported.workspace.libraryStacks).toEqual([
      { id: 5, name: 'Favorites', count: 0, coverThumbnail: '' }
    ])
    // Original in-memory state must remain untouched
    expect(state.images).toHaveLength(1)
    expect(state.scenes[0].imageCount).toBe(1)
    expect(state.scenes[0].thumbUrl).toBe('https://localhost/_capacitor_file_/thumbs/2.webp')
  })

  it.each(['vibes:add', 'crefs:add', 'library:import'] as const)(
    'opens the file picker outside mutateBrowserState for %s so IndexedDB never deadlocks',
    async (channel) => {
      let releasePicker!: () => void
      const pickerInput: {
        type: string
        accept: string
        multiple: boolean
        files: File[]
        onchange?: () => void
        oncancel?: () => void
        click: () => void
      } = {
        type: '',
        accept: '',
        multiple: false,
        files: [],
        click: () => {
          releasePicker = () => pickerInput.oncancel?.()
        }
      }
      const prevDoc = globalThis.document
      vi.stubGlobal('document', {
        createElement: (tag: string) => (tag === 'input' ? pickerInput : download)
      })
      mutateState.mockClear()
      try {
        const pending = api.invoke(channel, { folderId: null, stackId: null } as never)
        await vi.waitFor(() => expect(releasePicker).toBeTypeOf('function'))
        // While the OS file picker is open, mutateBrowserState must NOT have been entered
        expect(mutateState).not.toHaveBeenCalled()
        // Another mutation can still run concurrently without blocking
        await api.invoke('settings:set', { key: 'concurrent_check', value: 'ok' })
        expect(state.settings.concurrent_check).toBe('ok')
        releasePicker()
        expect(await pending).toEqual({ count: 0 })
      } finally {
        vi.stubGlobal('document', prevDoc)
      }
    }
  )
})

describe('browser queue pause', () => {
  /** Each /generate call waits until the test releases it */
  function gatedGenerate(): { started: () => number; release: () => void } {
    const gates: (() => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/generate')) {
          await new Promise<void>((resolve) => gates.push(resolve))
          return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
        }
        return Response.json({ anlas: 100, tier: 'opus' })
      })
    )
    let released = 0
    return {
      started: () => gates.length,
      release: () => gates[released++]()
    }
  }

  async function itemStates(ids: string[]): Promise<string[]> {
    const status = await api.invoke('queue:status', undefined)
    return status.items.filter((item) => ids.includes(item.id)).map((item) => item.state)
  }

  it('stops the next item from starting while paused and continues it on resume', async () => {
    const generation = gatedGenerate()
    await api.invoke('gen:setDelay', { ms: 0 })
    const { ids } = await api.invoke('queue:enqueue', { request: DEFAULT_REQUEST, count: 3 })
    await vi.waitFor(() => expect(generation.started()).toBe(1))

    await api.invoke('queue:setPaused', { paused: true })
    expect(await api.invoke('queue:status', undefined)).toMatchObject({
      running: true,
      paused: true
    })

    generation.release()
    await vi.waitFor(async () => {
      expect((await api.invoke('queue:status', undefined)).running).toBe(false)
    })
    expect(await itemStates(ids)).toEqual(['done', 'pending', 'pending'])
    expect((await api.invoke('queue:status', undefined)).paused).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(generation.started()).toBe(1)

    await api.invoke('queue:setPaused', { paused: false })
    expect((await api.invoke('queue:status', undefined)).paused).toBe(false)
    await vi.waitFor(() => expect(generation.started()).toBe(2))
    generation.release()
    await vi.waitFor(() => expect(generation.started()).toBe(3))
    generation.release()
    await vi.waitFor(async () => {
      expect(await itemStates(ids)).toEqual(['done', 'done', 'done'])
      expect(await api.invoke('queue:status', undefined)).toMatchObject({
        running: false,
        paused: false
      })
    })
  })

  it('clears the pause once the last active item finishes', async () => {
    const generation = gatedGenerate()
    await api.invoke('gen:setDelay', { ms: 0 })
    const changes: boolean[] = []
    const unsubscribe = api.on('queue:changed', (status) => changes.push(status.paused))
    try {
      const { ids } = await api.invoke('queue:enqueue', { request: DEFAULT_REQUEST, count: 1 })
      await vi.waitFor(() => expect(generation.started()).toBe(1))
      await api.invoke('queue:setPaused', { paused: true })
      expect((await api.invoke('queue:status', undefined)).paused).toBe(true)

      generation.release()
      await vi.waitFor(async () => {
        expect(await itemStates(ids)).toEqual(['done'])
        expect(await api.invoke('queue:status', undefined)).toMatchObject({
          running: false,
          paused: false
        })
      })
      expect(changes).toContain(true)
      expect(changes.at(-1)).toBe(false)
    } finally {
      unsubscribe()
    }
  })

  it('clears the pause when the paused items are cancelled, and ignores a pause with nothing active', async () => {
    const generation = gatedGenerate()
    await api.invoke('gen:setDelay', { ms: 0 })
    await api.invoke('queue:setPaused', { paused: true })
    expect((await api.invoke('queue:status', undefined)).paused).toBe(false)

    const { ids } = await api.invoke('queue:enqueue', { request: DEFAULT_REQUEST, count: 2 })
    await vi.waitFor(() => expect(generation.started()).toBe(1))
    await api.invoke('queue:setPaused', { paused: true })
    generation.release()
    await vi.waitFor(async () => {
      expect((await api.invoke('queue:status', undefined)).running).toBe(false)
    })
    expect(await itemStates(ids)).toEqual(['done', 'pending'])
    expect((await api.invoke('queue:status', undefined)).paused).toBe(true)

    await api.invoke('queue:cancel', { ids: [ids[1]] })
    expect(await itemStates(ids)).toEqual(['done', 'cancelled'])
    expect((await api.invoke('queue:status', undefined)).paused).toBe(false)
    expect(generation.started()).toBe(1)
  })

  it('interrupts the inter-item delay on pause and preserves remaining wait on resume', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url.endsWith('/generate')) {
            startedAt.push(Date.now())
            return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
          }
          return Response.json({ anlas: 100, tier: 'opus' })
        })
      )
      await api.invoke('gen:setDelay', { ms: 1000 })
      const { ids } = await api.invoke('queue:enqueue', { request: DEFAULT_REQUEST, count: 2 })
      await vi.advanceTimersByTimeAsync(300)
      expect(startedAt).toHaveLength(1)

      await api.invoke('queue:setPaused', { paused: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(await api.invoke('queue:status', undefined)).toMatchObject({
        running: false,
        paused: true
      })

      // Redundant pause is a no-op and does not emit queue:changed
      let changeCount = 0
      const unsubscribe = api.on('queue:changed', () => {
        changeCount++
      })
      try {
        await api.invoke('queue:setPaused', { paused: true })
        expect(changeCount).toBe(0)
      } finally {
        unsubscribe()
      }

      await vi.advanceTimersByTimeAsync(200)
      await api.invoke('queue:setPaused', { paused: false })
      await vi.advanceTimersByTimeAsync(499)
      expect(startedAt).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(startedAt).toHaveLength(2)
      expect(startedAt[1] - startedAt[0]).toBe(1000)
      expect(await itemStates(ids)).toEqual(['done', 'done'])
      expect(await api.invoke('queue:status', undefined)).toMatchObject({
        running: false,
        paused: false
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('interrupts the inter-item delay immediately when remaining pending items are cancelled', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url.endsWith('/generate')) {
            return Response.json({ base64: 'YQ==', payloadJson: '{}', vibeEncodings: [] })
          }
          return Response.json({ anlas: 100, tier: 'opus' })
        })
      )
      await api.invoke('gen:setDelay', { ms: 5000 })
      const { ids } = await api.invoke('queue:enqueue', { request: DEFAULT_REQUEST, count: 2 })
      await vi.advanceTimersByTimeAsync(100)
      expect(await itemStates(ids)).toEqual(['done', 'pending'])
      expect((await api.invoke('queue:status', undefined)).running).toBe(true)

      await api.invoke('queue:cancel', { ids: [ids[1]] })
      await vi.advanceTimersByTimeAsync(0)
      expect(await itemStates(ids)).toEqual(['done', 'cancelled'])
      expect((await api.invoke('queue:status', undefined)).running).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
