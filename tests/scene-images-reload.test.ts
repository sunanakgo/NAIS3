// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { useScenesStore } from '../src/renderer/src/stores/scenes-store'

afterEach(() => vi.restoreAllMocks())

type SceneImages = ReturnType<typeof useScenesStore.getState>['images']

function images(count: number): SceneImages {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    filePath: `/${i + 1}.png`
  })) as unknown as SceneImages
}

it('keeps the already loaded window when the selected scene reloads', async () => {
  const invoke = vi.fn(async () => ({ items: [], total: 0 }))
  window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
  useScenesStore.setState({ selectedId: 1, images: images(130), favoritesOnly: false })

  await useScenesStore.getState().loadImages(1, true)

  expect(invoke).toHaveBeenCalledWith('scenes:images', {
    sceneId: 1,
    limit: 130,
    offset: 0,
    favoritesOnly: false
  })
})

it('loads one page when a scene is selected', async () => {
  const invoke = vi.fn(async () => ({ items: [], total: 0 }))
  window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
  useScenesStore.setState({ selectedId: 1, images: images(130), favoritesOnly: false })

  useScenesStore.getState().select(2)
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled())

  expect(invoke).toHaveBeenCalledWith('scenes:images', {
    sceneId: 2,
    limit: 80,
    offset: 0,
    favoritesOnly: false
  })
})
