// @vitest-environment happy-dom
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload'
import { MaskWorkspace } from '../src/renderer/src/components/mask-workspace'
let cleanup = async (): Promise<void> => {}
afterEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('Escape in mask display popover only dismisses the popover', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'ko' })
  window.nais = { invoke: vi.fn().mockResolvedValue({ value: null }) } as unknown as NaisApi
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        getImageData: () => ({ data: new Uint8ClampedArray(64 * 64 * 4) }),
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: vi.fn(),
        clearRect: vi.fn()
      }) as unknown as CanvasRenderingContext2D
  )
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const cancel = vi.fn()
  cleanup = async () => {
    await act(async () => root.unmount())
    div.remove()
  }
  await act(async () =>
    root.render(
      h(MaskWorkspace, {
        imageBase64: 'AAAA',
        width: 64,
        height: 64,
        onConfirm: vi.fn(),
        onCancel: cancel
      })
    )
  )
  const trigger = div.querySelector('button[title="마스크 표시 설정"]') as HTMLButtonElement
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeTruthy()
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true
      })
    )
  )
  expect(cancel).not.toHaveBeenCalled()
  expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull()
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
  )
  expect(cancel).toHaveBeenCalledOnce()
})

it('renders display once per completed stroke, reuses cached brush stamp, and binds keydown once', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'ko' })
  window.nais = { invoke: vi.fn().mockResolvedValue({ value: null }) } as unknown as NaisApi

  const rafQueue: FrameRequestCallback[] = []
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  const addListenerSpy = vi.spyOn(window, 'addEventListener')
  const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(64 * 64 * 4) }))
  const createImageData = vi.fn((w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4)
  }))
  const putImageData = vi.fn()
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        getImageData,
        createImageData,
        putImageData,
        drawImage,
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn()
      }) as unknown as CanvasRenderingContext2D
  )

  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  cleanup = async () => {
    await act(async () => root.unmount())
    div.remove()
  }

  await act(async () =>
    root.render(
      h(MaskWorkspace, {
        imageBase64: 'AAAA',
        width: 64,
        height: 64,
        onConfirm: vi.fn(),
        onCancel: vi.fn()
      })
    )
  )

  const canvases = div.querySelectorAll('canvas')
  const cursorCanvas = canvases[1] as HTMLCanvasElement
  vi.spyOn(cursorCanvas, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 64,
    height: 64,
    right: 64,
    bottom: 64,
    x: 0,
    y: 0,
    toJSON: () => ({})
  })
  cursorCanvas.setPointerCapture = vi.fn()

  getImageData.mockClear()
  createImageData.mockClear()
  drawImage.mockClear()
  const keydownBindingsAfterMount = addListenerSpy.mock.calls.filter(
    ([e]) => e === 'keydown'
  ).length

  await act(async () => {
    cursorCanvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: 10,
        clientY: 10,
        bubbles: true
      })
    )
    cursorCanvas.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 1, clientX: 20, clientY: 20, bubbles: true })
    )
    cursorCanvas.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 1, clientX: 30, clientY: 30, bubbles: true })
    )
    while (rafQueue.length) rafQueue.shift()!(16)
    cursorCanvas.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 1, clientX: 30, clientY: 30, bubbles: true })
    )
  })

  // Completing a stroke runs renderDisplay exactly once (not twice) and reuses display ImageData
  expect(getImageData).toHaveBeenCalledTimes(1)
  // Stamp canvas created once across pointerdown + multiple pointermoves
  expect(createImageData).toHaveBeenCalledTimes(1)
  expect(drawImage).toHaveBeenCalledTimes(2)
  // Keydown listener was not re-bound on re-render
  expect(addListenerSpy.mock.calls.filter(([e]) => e === 'keydown').length).toBe(
    keydownBindingsAfterMount
  )
})
