// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { StudioViewer } from '../src/renderer/src/components/studio/studio-viewer'
import { imageUrl } from '../src/renderer/src/lib/constants'
import { DOCK_BOTTOM, DOCK_RIGHT } from '../src/renderer/src/lib/viewer-dock'
import { useCharactersStore } from '../src/renderer/src/stores/characters-store'
import { useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'
import { useStudioStore } from '../src/renderer/src/stores/studio-store'

const panel = { width: 870, height: 860 }
const observers = new Set<PanelObserver>()
class PanelObserver {
  constructor(private notify: (entries: { contentRect: typeof panel }[]) => void) {}
  observe(): void {
    observers.add(this)
    this.measure()
  }
  measure(): void {
    this.notify([{ contentRect: panel }])
  }
  disconnect(): void {
    observers.delete(this)
  }
}

async function resize(width: number): Promise<void> {
  panel.width = width
  await act(async () => observers.forEach((observer) => observer.measure()))
}

const pending = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
class NextImage {
  src = ''
  naturalWidth = 1216
  naturalHeight = 832
  decode(): Promise<void> {
    if (this.src === imageUrl('portrait')) {
      this.naturalWidth = 832
      this.naturalHeight = 1216
    }
    const task = Promise.withResolvers<void>()
    pending.set(this.src, task)
    return task.promise
  }
  removeAttribute(name: string): void {
    if (name === 'src') this.src = ''
  }
}

const cancel = vi.fn()
const animate = vi.fn(() => ({ cancel, currentTime: 40 }) as unknown as Animation)
let host: HTMLDivElement
let root: Root
const picture = (): HTMLImageElement => host.querySelector('img')!
const vertical = (): boolean =>
  host.querySelector('[role="toolbar"]')!.getAttribute('aria-orientation') === 'vertical'
async function select(path: string): Promise<void> {
  await act(async () => useGenerationStore.getState().view(path))
}

beforeEach(async () => {
  panel.width = 870
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Image', NextImage)
  vi.stubGlobal('ResizeObserver', PanelObserver)
  window.nais = {
    invoke: vi.fn().mockResolvedValue({ error: 'no metadata' }),
    on: () => () => {}
  } as NaisApi
  useGenerationStore.setState({ viewingFilePath: 'portrait', previewPng: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(StudioViewer)))
  const stage = picture().closest<HTMLElement>('[tabindex]')!
  const bar = stage.nextElementSibling as HTMLElement
  stage.animate = bar.animate = animate.mockClear()
  cancel.mockClear()
  Object.defineProperties(picture(), {
    naturalWidth: { value: 832 },
    naturalHeight: { value: 1216 }
  })
  await act(async () => picture().dispatchEvent(new Event('load')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  useCharactersStore.setState({ overlayOpen: false })
  useLayoutStore.setState(useLayoutStore.getInitialState())
  useStudioStore.setState({ comparePath: null })
  document.documentElement.style.removeProperty('font-size')
  host.remove()
  pending.clear()
  vi.unstubAllGlobals()
})

it('keeps the vertical divider beside the base image while picking and clearing a comparison', async () => {
  const toggle = async (): Promise<void> => {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-toolbar-id="compare"]')!.click()
    )
  }
  await toggle()
  const divider = (): Element | null =>
    host.querySelector('figure + [role="separator"][aria-orientation="vertical"]')
  expect(host.querySelectorAll('figure')).toHaveLength(1)
  expect(divider()).not.toBeNull()

  await select('landscape')
  expect(divider()?.nextElementSibling?.querySelector('img')?.getAttribute('src')).toBe(
    imageUrl('landscape')
  )

  await select('portrait')
  expect(host.querySelectorAll('figure')).toHaveLength(1)
  expect(divider()).not.toBeNull()
  await toggle()
  expect(divider()).toBeNull()
})

it('keeps zoom controls in sync with the fitted image through a panel resize', async () => {
  const zoom = (): string | null => host.querySelector('[aria-keyshortcuts="1"]')!.textContent
  expect(zoom()).toBe('71%')
  await resize(416)
  expect(zoom()).toBe('50%')
  await resize(870)
  expect(zoom()).toBe('71%')
})

it('pans against the latest panel bounds when resizing keeps the same zoom percentage', async () => {
  const stage = picture().closest<HTMLElement>('[tabindex]')!
  const press = async (key: string): Promise<void> => {
    await act(async () => {
      stage.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  }
  await press('1')
  await press('ArrowRight')
  expect(picture().style.transform).toContain('translate(0px, 0px)')

  // 원본 폭 832px. 높이와 배율은 같지만 옮길 수 있는 가로 범위가 생긴다.
  await resize(780)
  await press('ArrowRight')
  expect(picture().style.transform).toMatch(/translate\(-[\d.]+px, 0px\)/)
})

it('uses the final drawer width and skips intermediate toolbars even on a quick reversal', async () => {
  // 창 1632px - 양 패널 700px - 여백 4 × 15px - 테두리 2px = 870px
  vi.stubGlobal('innerWidth', 1632)
  document.documentElement.style.fontSize = '20px'
  await act(async () => useLayoutStore.setState({ uiLayout: 'studio' }))
  Object.defineProperties(host.querySelector('section')!, {
    clientWidth: { get: () => panel.width },
    offsetWidth: { get: () => panel.width + 2 }
  })
  const toggle = (overlayOpen: boolean): Promise<void> =>
    act(async () => useCharactersStore.setState({ overlayOpen }))
  const buttons = (): number => host.querySelectorAll('[data-toolbar-id]').length
  expect(vertical()).toBe(true)
  await toggle(true)
  await resize(800)
  expect(vertical()).toBe(false)
  const count = buttons()
  expect(animate).toHaveBeenNthCalledWith(
    1,
    [{ marginBottom: `-${DOCK_BOTTOM}px` }, { marginBottom: '0px' }],
    expect.any(Object)
  )
  await toggle(false)
  await resize(828)
  expect(vertical()).toBe(false)
  expect(buttons()).toBe(count)
  await resize(870)
  expect(vertical()).toBe(true)

  await toggle(true)
  await resize(475)
  expect(buttons()).toBe(count)
  await resize(800)
  expect(vertical()).toBe(true)
})

it('releases the right rail independently of the shrinking panel and keeps the new bar visible', async () => {
  expect(vertical()).toBe(true)
  await resize(560)
  expect(vertical()).toBe(false)
  await resize(470)
  expect(animate).toHaveBeenCalledTimes(2)
  expect(animate).toHaveBeenNthCalledWith(
    1,
    [
      expect.objectContaining({ marginRight: `${DOCK_RIGHT}px` }),
      expect.objectContaining({ marginRight: '0px' })
    ],
    expect.any(Object)
  )
  expect(animate).toHaveBeenNthCalledWith(2, [{ opacity: 0.4 }, { opacity: 1 }], expect.any(Object))
  expect(cancel).not.toHaveBeenCalled()
})

it('animates a dock change once per crossing and cancels it on reversal', async () => {
  await select('landscape')
  await act(async () => pending.get(imageUrl('landscape'))!.resolve())
  expect(vertical()).toBe(false)
  expect(animate).not.toHaveBeenCalled()

  await resize(1320)
  expect(vertical()).toBe(true)
  await resize(1360)
  expect(animate).toHaveBeenCalledTimes(2)
  expect(cancel).not.toHaveBeenCalled()

  await resize(1100)
  expect(vertical()).toBe(false)
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(animate).toHaveBeenCalledTimes(4)
  expect(animate).toHaveBeenNthCalledWith(
    3,
    expect.any(Array),
    expect.objectContaining({ delay: -100 })
  )
})

it('switches the image and dock together, ignoring superseded decodes', async () => {
  await select('skipped')
  await select('landscape')
  expect(picture().getAttribute('src')).toBe(imageUrl('portrait'))
  expect(vertical()).toBe(true)

  await act(async () => pending.get(imageUrl('landscape'))!.resolve())
  expect(picture().getAttribute('src')).toBe(imageUrl('landscape'))
  expect(vertical()).toBe(false)
  await act(async () => pending.get(imageUrl('skipped'))!.reject())
  expect(useGenerationStore.getState().viewingFilePath).toBe('landscape')
})

it('keeps the current zoom on cancellation and resets it after a real switch', async () => {
  await act(async () => picture().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(picture().style.transform).toContain('scale')
  await select('skipped')
  await select('portrait')
  await act(async () => pending.get(imageUrl('skipped'))!.resolve())
  expect(picture().style.transform).toContain('scale')

  await select('landscape')
  await act(async () => pending.get(imageUrl('landscape'))!.resolve())
  await select('portrait')
  await act(async () => pending.get(imageUrl('portrait'))!.resolve())
  expect(vertical()).toBe(true)
  expect(picture().style.transform).toBe('')
})

it('discards a pending file when the viewer switches to a preview', async () => {
  await select('landscape')
  await act(async () => {
    useGenerationStore.setState({ viewingFilePath: null, previewPng: 'preview' })
  })
  await act(async () => pending.get(imageUrl('landscape'))!.resolve())
  expect(picture().getAttribute('src')).toBe('data:image/png;base64,preview')
  expect(host.querySelector('[role="toolbar"]')).toBeNull()
})
