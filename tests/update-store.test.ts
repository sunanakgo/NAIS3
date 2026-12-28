// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcEventMap } from '../src/shared/types'
import { t, useLanguageStore } from '../src/renderer/src/lib/i18n'
import { useToastStore } from '../src/renderer/src/stores/toast-store'
import { bindUpdateEvents, useUpdateStore } from '../src/renderer/src/stores/update-store'

type UpdatePayload = IpcEventMap['update:status']

function clearToasts(): void {
  for (const item of useToastStore.getState().toasts) useToastStore.getState().dismiss(item.id)
}

describe('update store', () => {
  let listener: ((payload: UpdatePayload) => void) | null = null
  let invoke: ReturnType<typeof vi.fn>
  let unbind: (() => void) | null = null

  beforeEach(() => {
    listener = null
    invoke = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'nais', {
      configurable: true,
      value: {
        invoke,
        on: vi.fn((channel: string, cb: (payload: UpdatePayload) => void) => {
          if (channel === 'update:status') listener = cb
          return () => {
            if (listener === cb) listener = null
          }
        })
      }
    })
    useLanguageStore.setState({ lang: 'en' })
    useUpdateStore.setState({ status: 'idle', version: undefined, percent: 0 })
    clearToasts()
    unbind = bindUpdateEvents()
  })

  afterEach(() => {
    unbind?.()
    unbind = null
    clearToasts()
  })

  function emit(payload: UpdatePayload): void {
    expect(listener).not.toBeNull()
    listener!(payload)
  }

  it('shows backup failure directly without install-error double wrapping', () => {
    emit({ state: 'available', version: '1.0.37-nightly.20261228.1' })
    emit({ state: 'error', reason: 'backup', message: 'disk full' })

    expect(useUpdateStore.getState()).toMatchObject({
      status: 'available',
      version: '1.0.37-nightly.20261228.1',
      percent: 0
    })
    const toasts = useToastStore.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('error')
    expect(toasts[0].message).toBe(t('ui.nightlyUpdateBackupFailedValue', 'disk full'))
    expect(toasts[0].message).not.toContain('release page')
  })

  it('formats network and install failure messages', () => {
    emit({ state: 'available', version: '1.0.37' })

    emit({ state: 'error', reason: 'network', message: 'ECONNRESET' })
    expect(useToastStore.getState().toasts.map((item) => item.message)).toEqual([
      t('ui.updateNetworkDisconnectedTryAgain')
    ])

    emit({ state: 'error', reason: 'install', message: 'ditto failed', releasePageOpened: true })
    expect(useToastStore.getState().toasts.map((item) => item.message)).toEqual([
      t('ui.automaticInstallFailedOpeningTheReleasePageValue', 'ditto failed')
    ])

    emit({ state: 'error', reason: 'install', message: 'HTTP 500', releasePageOpened: false })
    expect(useToastStore.getState().toasts.map((item) => item.message)).toEqual([
      t('ui.updateInstallFailedDownloadFromTheReleasePageValue', 'HTTP 500')
    ])
  })

  it('dismisses sticky error toast and clears version/percent on state none', () => {
    vi.useFakeTimers()
    try {
      emit({ state: 'available', version: '1.0.37-nightly.20261228.1' })
      emit({ state: 'error', reason: 'backup', message: 'disk full' })
      vi.advanceTimersByTime(60_000)
      expect(useToastStore.getState().toasts).toHaveLength(1)

      emit({ state: 'none' })

      expect(useToastStore.getState().toasts).toHaveLength(0)
      expect(useUpdateStore.getState()).toMatchObject({
        status: 'none',
        version: undefined,
        percent: 0
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears optimistic downloading state when main replies with none', () => {
    emit({ state: 'available', version: '1.0.37' })
    emit({ state: 'error', reason: 'network', message: 'timeout' })
    expect(useToastStore.getState().toasts).toHaveLength(1)

    useUpdateStore.getState().start()

    expect(invoke).toHaveBeenCalledWith('update:start', undefined)
    expect(useToastStore.getState().toasts).toHaveLength(0)
    expect(useUpdateStore.getState()).toMatchObject({ status: 'downloading', percent: 0 })

    emit({ state: 'none' })
    expect(useUpdateStore.getState()).toMatchObject({ status: 'none', percent: 0 })
  })
})
