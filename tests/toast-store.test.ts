// @vitest-environment happy-dom
import { MotionGlobalConfig } from 'motion/react'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '../src/renderer/src/components/toaster'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { toast, useToastStore } from '../src/renderer/src/stores/toast-store'

function clearToasts(): void {
  for (const item of useToastStore.getState().toasts) useToastStore.getState().dismiss(item.id)
}

function lastId(): number {
  const { toasts } = useToastStore.getState()
  return toasts[toasts.length - 1].id
}

describe('toast auto-dismiss pause', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearToasts()
  })

  afterEach(() => {
    clearToasts()
    vi.useRealTimers()
  })

  it('keeps the toast while focus remains after the mouse leaves', () => {
    toast('saved')
    const id = lastId()
    useToastStore.getState().pause(id, 'hover')
    useToastStore.getState().pause(id, 'focus')
    useToastStore.getState().resume(id, 'hover')
    vi.advanceTimersByTime(10_000)
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([id])

    useToastStore.getState().resume(id, 'focus')
    vi.advanceTimersByTime(2_000)
    expect(useToastStore.getState().toasts).toHaveLength(1)
    vi.advanceTimersByTime(1_000)
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })

  it('keeps the toast while hovered after focus leaves', () => {
    toast('failed', 'error')
    const id = lastId()
    useToastStore.getState().pause(id, 'focus')
    useToastStore.getState().pause(id, 'hover')
    useToastStore.getState().resume(id, 'focus')
    vi.advanceTimersByTime(10_000)
    expect(useToastStore.getState().toasts).toHaveLength(1)

    useToastStore.getState().resume(id, 'hover')
    vi.advanceTimersByTime(5_000)
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })

  it('supports sticky toasts and custom durationMs options', () => {
    const stickyId = toast('persistent error', 'error', { sticky: true })
    const customId = toast('longer notice', 'success', 6000)
    const optsId = toast('custom opts', 'info', { durationMs: 4500 })
    vi.advanceTimersByTime(4_499)
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([stickyId, customId, optsId])
    vi.advanceTimersByTime(1)
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([stickyId, customId])
    vi.advanceTimersByTime(1_500)
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([stickyId])
    vi.advanceTimersByTime(60_000)
    expect(useToastStore.getState().toasts.map((t) => t.id)).toEqual([stickyId])
    useToastStore.getState().dismiss(stickyId)
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })
})

describe('Toaster live regions', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    MotionGlobalConfig.skipAnimations = true
    useLanguageStore.setState({ lang: 'en' })
    clearToasts()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    clearToasts()
    vi.unstubAllGlobals()
    MotionGlobalConfig.skipAnimations = false
  })

  it('announces through persistent regions instead of per-toast live attributes', () => {
    act(() => root.render(h(Toaster)))
    const polite = container.querySelector('[aria-live="polite"]')
    const assertive = container.querySelector('[aria-live="assertive"]')
    // 토스트가 없을 때도 영역이 있어야 모달의 hideOthers가 건너뛰고 새 토스트를 읽는다
    expect(polite).not.toBeNull()
    expect(assertive).not.toBeNull()

    act(() => {
      toast('saved', 'success')
      toast('failed', 'error')
    })
    expect(polite!.textContent).toContain('saved')
    expect(polite!.textContent).not.toContain('failed')
    expect(assertive!.textContent).toContain('failed')
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(2)
  })

  it('stays paused after the mouse leaves while the close button keeps focus', () => {
    vi.useFakeTimers()
    try {
      act(() => root.render(h(Toaster)))
      act(() => toast('saved'))
      const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
      const card = close.parentElement!
      act(() => {
        card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null }))
        close.focus()
        card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }))
      })
      act(() => vi.advanceTimersByTime(10_000))
      expect(useToastStore.getState().toasts).toHaveLength(1)

      act(() => close.blur())
      act(() => vi.advanceTimersByTime(3_000))
      expect(useToastStore.getState().toasts).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
