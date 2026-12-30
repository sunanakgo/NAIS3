// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { HISTORY_MAX, HISTORY_MIN, useLayoutStore } from '../src/renderer/src/stores/layout-store'

const invoke = vi.fn()

beforeEach(() => {
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string, request?: { key?: string }) => {
    if (channel !== 'settings:get') return undefined
    return {
      value: request?.key === 'ui_quick_generation_controls' ? '1' : null
    }
  })
  window.nais = { invoke, on: () => () => {} } as NaisApi
})

describe('layout settings', () => {
  it('hydrates the opt-in quick generation controls setting', async () => {
    await useLayoutStore.getState().hydrate()

    expect(useLayoutStore.getState().quickGenerationControlsEnabled).toBe(true)
  })

  it('persists quick generation controls changes', () => {
    useLayoutStore.getState().setQuickGenerationControlsEnabled(false)

    expect(useLayoutStore.getState().quickGenerationControlsEnabled).toBe(false)
    expect(invoke).toHaveBeenCalledWith('settings:set', {
      key: 'ui_quick_generation_controls',
      value: '0'
    })
  })

  it('keeps the classic layout unless the studio layout was chosen', async () => {
    await useLayoutStore.getState().hydrate()
    expect(useLayoutStore.getState().uiLayout).toBe('classic')

    useLayoutStore.getState().setUiLayout('studio')
    expect(useLayoutStore.getState().uiLayout).toBe('studio')
    expect(invoke).toHaveBeenCalledWith('settings:set', { key: 'ui_layout', value: 'studio' })
    useLayoutStore.getState().setUiLayout('classic')
  })

  it('clamps the studio history width and saves it only when asked', () => {
    const { setHistoryWidth } = useLayoutStore.getState()
    setHistoryWidth(HISTORY_MAX + 100, false)
    expect(useLayoutStore.getState().historyWidth).toBe(HISTORY_MAX)
    expect(localStorage.getItem('history_width')).toBeNull()

    setHistoryWidth(HISTORY_MIN - 100)
    expect(useLayoutStore.getState().historyWidth).toBe(HISTORY_MIN)
    expect(localStorage.getItem('history_width')).toBe(String(HISTORY_MIN))
  })
})
