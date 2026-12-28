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

// 데이터 캔버스에 실제로 그려진 순서를 기록하는 가짜 2D 컨텍스트.
// 전체 clearRect는 기록을 비우므로, 최종 기록이 같으면 같은 마스크라는 뜻이다
interface RecordingContext {
  ops: string[]
}
function recordingContext(canvas: HTMLCanvasElement): RecordingContext {
  const ops: string[] = []
  const ctx = {
    ops,
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('beginPath'),
    arc: (...args: number[]) => ops.push(`arc ${args.join(',')}`),
    fill(this: { globalCompositeOperation?: string }) {
      ops.push(`fill ${this.globalCompositeOperation}`)
    },
    fillRect: (...args: number[]) => ops.push(`fillRect ${args.join(',')}`),
    clearRect: (x: number, y: number, w: number, h: number) => {
      if (x <= 0 && y <= 0 && w >= canvas.width && h >= canvas.height) ops.length = 0
      else ops.push(`clearRect ${x},${y},${w},${h}`)
    },
    putImageData: () => ops.push('putImageData'),
    drawImage: () => ops.push('drawImage'),
    getImageData: () => ({ data: new Uint8ClampedArray(canvas.width * canvas.height * 4) }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    setLineDash: () => {},
    strokeRect: () => {}
  }
  return ctx as unknown as RecordingContext
}

async function mountRecordingWorkspace(initialMaskBase64?: string): Promise<{
  div: HTMLDivElement
  cursorCanvas: HTMLCanvasElement
  dataOps: () => string[]
  images: { onload: (() => void) | null }[]
}> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'en' })
  window.nais = { invoke: vi.fn().mockResolvedValue({ value: null }) } as unknown as NaisApi
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1)
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const images: { onload: (() => void) | null; src: string }[] = []
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null
      src = ''
      constructor() {
        images.push(this)
      }
    }
  )
  const contexts = new Map<HTMLCanvasElement, RecordingContext>()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    let ctx = contexts.get(this)
    if (!ctx) {
      ctx = recordingContext(this)
      contexts.set(this, ctx)
    }
    return ctx as unknown as CanvasRenderingContext2D
  })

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
        initialMaskBase64,
        width: 64,
        height: 64,
        onConfirm: vi.fn(),
        onCancel: vi.fn()
      })
    )
  )
  const cursorCanvas = div.querySelectorAll('canvas')[1] as HTMLCanvasElement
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
  // 화면에 붙지 않은 64×64 캔버스 중 가장 먼저 컨텍스트를 얻은 것이 데이터 캔버스다
  // (초기 마스크 디코딩용 캔버스는 그 뒤에 생긴다)
  const dataOps = (): string[] => {
    const data = [...contexts.entries()].find(
      ([canvas]) => !div.contains(canvas) && canvas.width === 64 && canvas.height === 64
    )
    expect(data).toBeTruthy()
    return [...data![1].ops]
  }
  return { div, cursorCanvas, dataOps, images }
}

function pointer(canvas: HTMLCanvasElement, type: string, x: number, y: number): void {
  canvas.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true })
  )
}
function historyKey(shiftKey: boolean): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      ctrlKey: true,
      shiftKey,
      bubbles: true,
      cancelable: true
    })
  )
}
// 실행 취소 → 다시 실행은 기록만으로 캔버스를 처음부터 다시 만든다. 덧그린 결과와 같아야 한다
async function expectCanvasMatchesHistory(dataOps: () => string[]): Promise<void> {
  const incremental = dataOps()
  await act(async () => {
    historyKey(false)
    historyKey(true)
  })
  expect(incremental).toEqual(dataOps())
}

it('keeps the mask in step with history when undo is pressed mid-stroke', async () => {
  const { cursorCanvas, dataOps } = await mountRecordingWorkspace()
  await act(async () => {
    pointer(cursorCanvas, 'pointerdown', 5, 5)
    pointer(cursorCanvas, 'pointermove', 15, 5)
    pointer(cursorCanvas, 'pointerup', 15, 5)
  })
  await act(async () => {
    pointer(cursorCanvas, 'pointerdown', 10, 40)
    pointer(cursorCanvas, 'pointermove', 30, 40)
    historyKey(false)
    pointer(cursorCanvas, 'pointermove', 50, 40)
    pointer(cursorCanvas, 'pointerup', 50, 40)
  })
  const ops = dataOps()
  // 첫 획은 취소됐고, 둘째 획은 시작점부터 끝까지 남아 있어야 한다
  expect(ops.some((op) => op.startsWith('arc 5,5,'))).toBe(false)
  expect(ops.some((op) => op.startsWith('arc 10,40,'))).toBe(true)
  await expectCanvasMatchesHistory(dataOps)
})

it('keeps the mask in step with history when fill is pressed mid-stroke', async () => {
  const { div, cursorCanvas, dataOps } = await mountRecordingWorkspace()
  const fill = div.querySelector('button[title="Fill mask"]') as HTMLButtonElement
  expect(fill).toBeTruthy()
  await act(async () => {
    pointer(cursorCanvas, 'pointerdown', 10, 40)
    pointer(cursorCanvas, 'pointermove', 30, 40)
    fill.click()
    pointer(cursorCanvas, 'pointermove', 50, 40)
    pointer(cursorCanvas, 'pointerup', 50, 40)
  })
  await expectCanvasMatchesHistory(dataOps)
})

it('keeps strokes drawn before the initial mask finishes decoding', async () => {
  const { cursorCanvas, dataOps, images } = await mountRecordingWorkspace('AAAA')
  expect(images).toHaveLength(1)
  await act(async () => {
    pointer(cursorCanvas, 'pointerdown', 10, 40)
    pointer(cursorCanvas, 'pointermove', 30, 40)
    images[0].onload!()
    pointer(cursorCanvas, 'pointermove', 50, 40)
    pointer(cursorCanvas, 'pointerup', 50, 40)
  })
  const ops = dataOps()
  expect(ops[0]).toBe('putImageData')
  expect(ops.some((op) => op.startsWith('arc 10,40,'))).toBe(true)
  await expectCanvasMatchesHistory(dataOps)
})

it('leaves shortcuts to an app modal above an inline workspace, but not to its own dialog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'en' })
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
  // 앱 모달(설정·라이트박스·인페인트 대화상자 등)이 위에 떠 있는 상태
  const modal = document.createElement('div')
  modal.setAttribute('data-app-modal', '')
  modal.setAttribute('data-state', 'open')
  document.body.append(modal)
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  cleanup = async () => {
    await act(async () => root.unmount())
    div.remove()
    modal.remove()
  }
  const props = {
    imageBase64: 'AAAA',
    width: 64,
    height: 64,
    onConfirm: vi.fn(),
    onCancel: vi.fn()
  }
  const rectangle = (): HTMLButtonElement =>
    div.querySelector('button[title="Rectangle mask (R)"]') as HTMLButtonElement
  const pressR = (): Promise<void> =>
    act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true })
      )
    })

  // 디렉터 화면 안에 놓인 작업대 — 모달 뒤에 가려져 있으니 단축키를 처리하지 않는다
  await act(async () => root.render(h(MaskWorkspace, props)))
  expect(rectangle().getAttribute('aria-pressed')).toBe('false')
  await pressR()
  expect(rectangle().getAttribute('aria-pressed')).toBe('false')

  // 모달이 닫히면 다시 처리한다
  modal.setAttribute('data-state', 'closed')
  await pressR()
  expect(rectangle().getAttribute('aria-pressed')).toBe('true')
  await act(async () => root.unmount())

  // 대화상자 안의 작업대(escapeHandlerRef를 받은 쪽)는 자기 대화상자가 열려 있어도 처리한다
  modal.setAttribute('data-state', 'open')
  const root2 = createRoot(div)
  cleanup = async () => {
    await act(async () => root2.unmount())
    div.remove()
    modal.remove()
  }
  await act(async () =>
    root2.render(h(MaskWorkspace, { ...props, escapeHandlerRef: { current: null } }))
  )
  expect(rectangle().getAttribute('aria-pressed')).toBe('false')
  await pressR()
  expect(rectangle().getAttribute('aria-pressed')).toBe('true')
})
