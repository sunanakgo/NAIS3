// @vitest-environment happy-dom
import './happy-dom-animations'
import { Profiler, act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { PromptPanel } from '../src/renderer/src/components/prompt-panel'
import { SourceBanner } from '../src/renderer/src/components/source-banner'
import { Titlebar } from '../src/renderer/src/components/titlebar'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { useCharactersStore } from '../src/renderer/src/stores/characters-store'
import { DEFAULT_REQUEST, useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const invoke = vi.fn().mockImplementation(async (channel: string) => {
    if (channel === 'promptPresets:list') return { items: [] }
    if (channel === 'tokens:count') return { counts: [1] }
    return { value: null }
  })
  window.nais = {
    invoke,
    on: () => () => {}
  } as NaisApi
  useLanguageStore.setState({ lang: 'en' })
  useGenerationStore.setState({
    request: { ...DEFAULT_REQUEST },
    queue: null,
    source: null,
    hydrated: true
  })
  useLayoutStore.setState({
    centerMode: 'main',
    onboardingOpen: false,
    onboardingFinished: true,
    quickGenerationControlsEnabled: true
  })
  useCharactersStore.setState({
    items: [
      {
        id: 1,
        name: 'Alice',
        prompt: '1girl',
        negativePrompt: '',
        thumbnail: '',
        enabled: true,
        center: { x: 0.5, y: 0.5 },
        folderId: null,
        sortOrder: 0
      }
    ],
    folders: [],
    overlayOpen: false
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('narrowed Zustand selectors', () => {
  it('does not re-render Titlebar or SourceBanner on prompt edits', async () => {
    useGenerationStore.setState({
      source: {
        imageBase64: 'AAAA',
        width: 832,
        height: 1216
      }
    })
    let titlebarRenders = 0
    let bannerRenders = 0
    await act(async () =>
      root.render(
        h(
          'div',
          null,
          h(Profiler, { id: 'titlebar', onRender: () => void titlebarRenders++ }, h(Titlebar)),
          h(Profiler, { id: 'banner', onRender: () => void bannerRenders++ }, h(SourceBanner))
        )
      )
    )

    const initialTitlebar = titlebarRenders
    const initialBanner = bannerRenders

    await act(async () => {
      useGenerationStore.getState().patchRequest({ prompt: '1girl, solo' })
      useGenerationStore.getState().patchRequest({ negativePrompt: 'lowres' })
    })

    expect(titlebarRenders).toBe(initialTitlebar)
    expect(bannerRenders).toBe(initialBanner)

    // Changing a relevant field (steps / i2iStrength) still updates the matching component
    await act(async () => {
      useGenerationStore.getState().patchRequest({ steps: 32 })
    })
    expect(titlebarRenders).toBe(initialTitlebar + 1)
    expect(bannerRenders).toBe(initialBanner)
  })

  it('does not re-render PromptPanel when character position or negative prompt changes', async () => {
    let panelRenders = 0
    await act(async () =>
      root.render(h(Profiler, { id: 'panel', onRender: () => void panelRenders++ }, h(PromptPanel)))
    )
    const afterMount = panelRenders

    await act(async () => {
      useCharactersStore.setState((s) => ({
        items: s.items.map((c) => ({ ...c, center: { x: 0.3, y: 0.7 }, negativePrompt: 'bad' }))
      }))
    })

    expect(panelRenders).toBe(afterMount)

    // Editing an enabled character's positive prompt still updates PromptPanel
    await act(async () => {
      useCharactersStore.setState((s) => ({
        items: s.items.map((c) => ({ ...c, prompt: '1girl, smile' }))
      }))
    })
    expect(panelRenders).toBeGreaterThan(afterMount)
  })
})
