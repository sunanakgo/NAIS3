// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueueStatus, Scene, SceneImage } from '../src/shared/types'
import { SceneDetail } from '../src/renderer/src/components/scene-detail'
import { useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { useScenesStore } from '../src/renderer/src/stores/scenes-store'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import type { NaisApi } from '../src/preload'

// Grid tiles render inside ImageContextMenu — count its renders to see whether frames touch the grid
const tileRenders = vi.hoisted(() => ({ count: 0 }))
const platform = vi.hoisted(() => ({ isAndroid: false, compact: false }))
vi.mock('../src/renderer/src/lib/platform', () => ({
  get isAndroid() {
    return platform.isAndroid
  },
  useCompactLayout: () => platform.compact
}))
vi.mock('../src/renderer/src/components/image-context-menu', async () => {
  const { createElement } = await import('react')
  return {
    ImageContextMenu: ({ children }: { children: React.ReactNode }) => {
      tileRenders.count++
      return createElement('div', null, children)
    }
  }
})

const SCENE: Scene = {
  id: 7,
  presetId: 1,
  name: 'Scene',
  prompt: '',
  negativePrompt: '',
  width: 832,
  height: 1216,
  reserveCount: 0,
  reserves: {},
  thumbnailUrl: '',
  thumbnailPath: '',
  imageCount: 1,
  hasFavorite: false
}

const image = (id: number, thumbnailUrl = ''): SceneImage => ({
  id,
  filePath: `/scene/${id}.png`,
  thumbnailUrl,
  seed: null,
  favorite: false
})

function queue(generating: boolean): QueueStatus {
  return {
    items: [
      {
        id: 'q1',
        state: generating ? 'generating' : 'done',
        request: { sceneId: SCENE.id } as QueueStatus['items'][number]['request']
      }
    ],
    running: generating,
    paused: false,
    delayMs: 0
  }
}

const streamSrcs = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('img')]
    .map((img) => img.getAttribute('src') ?? '')
    .filter((src) => src.startsWith('data:image/png'))

describe('SceneDetail streaming tile', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    platform.isAndroid = false
    platform.compact = false
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    window.nais = {
      invoke: vi.fn(async () => ({ counts: [], items: [], total: 0 }))
    } as unknown as NaisApi
    useLanguageStore.setState({ lang: 'en' })
    useScenesStore.setState({ images: [image(1)], imagesTotal: 1, imagesLoading: false })
    useGenerationStore.setState({ queue: queue(true), previewPng: null })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('shows the latest frame while streaming and holds it after streaming ends', async () => {
    await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
    expect(streamSrcs(container)).toEqual([])

    await act(async () => useGenerationStore.setState({ previewPng: 'AAA' }))
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,AAA'])

    await act(async () => useGenerationStore.setState({ previewPng: 'BBB' }))
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,BBB'])

    // Item finished: the store clears the frame, the tile keeps the last one until the image loads
    await act(async () => useGenerationStore.setState({ queue: queue(false), previewPng: null }))
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,BBB'])
  })

  it('does not re-render the image grid for each streamed frame', async () => {
    await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
    await act(async () => useGenerationStore.setState({ previewPng: 'AAA' }))
    const before = tileRenders.count

    for (const frame of ['BBB', 'CCC', 'DDD']) {
      await act(async () => useGenerationStore.setState({ previewPng: frame }))
    }
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,DDD'])
    expect(tileRenders.count).toBe(before)
  })

  it('keeps the held frame in a scene with no images until the finished image arrives', async () => {
    useScenesStore.setState({ images: [], imagesTotal: 0, imagesLoading: false })
    await act(async () => root.render(h(SceneDetail, { scene: { ...SCENE, imageCount: 0 } })))
    await act(async () => useGenerationStore.setState({ previewPng: 'AAA' }))

    // Item finished but the scene's image list has not reloaded yet: the grid must stay mounted
    await act(async () => useGenerationStore.setState({ queue: queue(false), previewPng: null }))
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,AAA'])

    // Reload starts: the same tile (and its held frame) survives
    await act(async () => useScenesStore.setState({ imagesLoading: true }))
    expect(streamSrcs(container)).toEqual(['data:image/png;base64,AAA'])
  })

  it('shows no streaming tile when streaming ends without any frame', async () => {
    await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
    await act(async () => useGenerationStore.setState({ queue: queue(false) }))
    expect(streamSrcs(container)).toEqual([])
    expect(container.querySelector('.ring-accent\\/50')).toBeNull()
  })

  it('omits srcset while gridWidth is 0 and emits srcset/sizes once measured', async () => {
    const observed = new Map<Element, ResizeObserverCallback>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private cb: ResizeObserverCallback) {}
        observe = (el: Element): void => {
          observed.set(el, this.cb)
        }
        disconnect = vi.fn()
      }
    )

    const thumb = 'nais-image://local/?thumb=image&id=1&v=2026-01-02%2003%3A04%3A05~10'
    useGenerationStore.setState({ queue: queue(false), previewPng: null })
    useScenesStore.setState({
      images: [image(1, thumb), image(2, '')],
      imagesTotal: 2,
      imagesLoading: false
    })
    await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
    const imgs = [...container.querySelectorAll('img')]
    const grid = imgs[0].closest('.grid')!
    expect(imgs).toHaveLength(2)
    expect(imgs[0].getAttribute('src')).toBe(thumb)
    // Before layout measurement (gridWidth === 0), omit srcset/sizes so originals are not fetched eagerly
    expect(imgs[0].hasAttribute('srcset')).toBe(false)
    expect(imgs[0].hasAttribute('sizes')).toBe(false)
    expect(imgs[0].getAttribute('loading')).toBe('lazy')
    expect(imgs[0].getAttribute('decoding')).toBe('async')
    expect(imgs[1].getAttribute('src')).toBe('nais-image://local/?path=%2Fscene%2F2.png')
    expect(imgs[1].hasAttribute('srcset')).toBe(false)
    expect(imgs[1].hasAttribute('sizes')).toBe(false)
    expect(imgs[1].getAttribute('loading')).toBe('lazy')
    expect(imgs[1].getAttribute('decoding')).toBe('async')
    expect(observed.has(grid)).toBe(true)

    // Once ResizeObserver reports the grid width, srcset and px sizes are emitted
    await act(async () => {
      observed.get(grid)?.(
        [{ contentRect: { width: 900 } } as ResizeObserverEntry],
        {} as ResizeObserver
      )
    })
    // 900 quantized to 32px -> 928; 3 cols with 8px gap -> ceil((928 - 16) / 3) = 304px
    expect(imgs[0].getAttribute('srcset')).toBe(
      `${thumb} 438w, nais-image://local/?path=%2Fscene%2F1.png 832w`
    )
    expect(imgs[0].getAttribute('sizes')).toBe('304px')
    expect(imgs[1].hasAttribute('srcset')).toBe(false)
    expect(imgs[1].hasAttribute('sizes')).toBe(false)
  })

  it('measures clientWidth synchronously on desktop mount to emit srcset/sizes immediately', async () => {
    const clientWidthSpy = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValue(900)
    try {
      const thumb = 'nais-image://local/?thumb=image&id=1&v=2026-01-02%2003%3A04%3A05~10'
      useGenerationStore.setState({ queue: queue(false), previewPng: null })
      useScenesStore.setState({
        images: [image(1, thumb)],
        imagesTotal: 1,
        imagesLoading: false
      })
      await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
      const img = container.querySelector('img')!
      expect(img.getAttribute('srcset')).toBe(
        `${thumb} 438w, nais-image://local/?path=%2Fscene%2F1.png 832w`
      )
      expect(img.getAttribute('sizes')).toBe('304px')
    } finally {
      clientWidthSpy.mockRestore()
    }
  })

  it('disables srcset, sizes, and ResizeObserver on Android', async () => {
    platform.isAndroid = true
    const observed = new Set<Element>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = (el: Element): void => {
          observed.add(el)
        }
        disconnect = vi.fn()
      }
    )
    const clientWidthSpy = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValue(900)
    try {
      const thumb = 'https://localhost/_capacitor_file_/thumbs/1.webp'
      useGenerationStore.setState({ queue: queue(false), previewPng: null })
      useScenesStore.setState({
        images: [image(1, thumb)],
        imagesTotal: 1,
        imagesLoading: false
      })
      await act(async () => root.render(h(SceneDetail, { scene: SCENE })))
      const img = container.querySelector('img')!
      const grid = img.closest('.grid')!
      expect(img.getAttribute('src')).toBe(thumb)
      expect(img.hasAttribute('srcset')).toBe(false)
      expect(img.hasAttribute('sizes')).toBe(false)
      expect(img.getAttribute('draggable')).toBe('false')
      expect(observed.has(grid)).toBe(false)
    } finally {
      clientWidthSpy.mockRestore()
    }
  })
})
