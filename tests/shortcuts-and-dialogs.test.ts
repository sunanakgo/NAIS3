// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { useDialogStore, askConfirm, askText } from '../src/renderer/src/stores/dialog-store'
import { useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'
import { useVibesStore } from '../src/renderer/src/stores/refs-store'
import {
  bindShortcuts,
  comboFromEvent,
  formatCombo,
  useShortcutsStore
} from '../src/renderer/src/stores/shortcuts-store'
import { useSidePageStore } from '../src/renderer/src/stores/side-page-store'
import { useToastStore } from '../src/renderer/src/stores/toast-store'

const invoke = vi.fn(async () => ({ value: null }))

beforeEach(() => {
  invoke.mockClear()
  window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
  useShortcutsStore.getState().resetDefaults()
  useLayoutStore.setState({
    leftOpen: true,
    rightOpen: true,
    settingsOpen: false,
    paramsOpen: false,
    onboardingOpen: false,
    centerMode: 'main',
    hiddenPages: []
  })
  useSidePageStore.setState({ page: null })
  useGenerationStore.setState({ inpaintTarget: null })
  useVibesStore.setState({ overlayOpen: false })
  useToastStore.setState({ toasts: [] })
  useDialogStore.setState({ textPrompt: null, confirm: null, _textQueue: [], _confirmQueue: [] })
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('shortcuts-store formatting and guards', () => {
  it('preserves plus and space keys when formatting combos', () => {
    expect(formatCombo('Mod++')).toMatch(/\+$/)
    expect(formatCombo('Mod+Space')).toMatch(/Space$/)
    expect(formatCombo('Mod+ ')).toMatch(/Space$/)
    expect(comboFromEvent(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true }))).toBe(
      'Mod+Space'
    )
    expect(comboFromEvent(new KeyboardEvent('keydown', { key: 'Dead', altKey: true }))).toBeNull()
    expect(comboFromEvent(new KeyboardEvent('keydown', { key: 'Process' }))).toBeNull()
  })

  it('rejects duplicate bindings with an error toast and clears recording on reset', () => {
    useShortcutsStore.getState().setRecording('toggleRight')
    useShortcutsStore.getState().setBinding('toggleRight', 'Mod+[')
    expect(useShortcutsStore.getState().bindings.toggleRight).toBe('Mod+]')
    expect(useShortcutsStore.getState().recording).toBe('toggleRight')
    expect(useToastStore.getState().toasts.some((i) => i.type === 'error')).toBe(true)

    useShortcutsStore.getState().resetDefaults()
    expect(useShortcutsStore.getState().recording).toBeNull()
  })

  it('blocks background shortcuts when settings, dialogs, side pages, or repeats are active', () => {
    const unbind = bindShortcuts()

    useLayoutStore.setState({ settingsOpen: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    useLayoutStore.setState({ settingsOpen: false })

    useSidePageStore.setState({ page: { id: 'mosaic', render: () => null } })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    useSidePageStore.setState({ page: null })

    const dlg = document.createElement('div')
    dlg.setAttribute('role', 'dialog')
    dlg.setAttribute('data-app-modal', '')
    document.body.appendChild(dlg)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    dlg.remove()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true, repeat: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(false)

    unbind()
  })

  it('respects hiddenPages, checks model capabilities for Vibes, and opens Params when left panel is collapsed', () => {
    const unbind = bindShortcuts()
    useLayoutStore.setState({ hiddenPages: ['scene'], leftOpen: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', ctrlKey: true }))
    expect(useLayoutStore.getState().centerMode).toBe('main')

    useGenerationStore.setState((s) => ({
      request: { ...s.request, model: 'nai-diffusion-5-full' }
    }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', ctrlKey: true }))
    expect(useVibesStore.getState().overlayOpen).toBe(false)
    expect(useLayoutStore.getState().leftOpen).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    expect(useLayoutStore.getState().paramsOpen).toBe(true)
    unbind()
  })

  it('closes the params dialog with Mod+P while it is open', () => {
    const unbind = bindShortcuts()
    useLayoutStore.setState({ paramsOpen: true })
    const params = document.createElement('div')
    params.setAttribute('role', 'dialog')
    params.setAttribute('data-app-modal', 'params')
    document.body.appendChild(params)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))
    expect(useLayoutStore.getState().paramsOpen).toBe(false)
    unbind()
  })

  it('only lets Mod+P through while the params dialog is open', () => {
    const unbind = bindShortcuts()
    useLayoutStore.setState({ paramsOpen: true })
    const params = document.createElement('div')
    params.setAttribute('role', 'dialog')
    params.setAttribute('data-app-modal', 'params')
    document.body.appendChild(params)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', ctrlKey: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().centerMode).toBe('main')
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    unbind()
  })

  it('blocks Mod+P when another modal is open above the params dialog', () => {
    const unbind = bindShortcuts()
    useLayoutStore.setState({ paramsOpen: true })
    const params = document.createElement('div')
    params.setAttribute('role', 'dialog')
    params.setAttribute('data-app-modal', 'params')
    const confirm = document.createElement('div')
    confirm.setAttribute('role', 'dialog')
    confirm.setAttribute('data-app-modal', '')
    document.body.append(params, confirm)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))
    expect(useLayoutStore.getState().paramsOpen).toBe(true)
    unbind()
  })

  it('does not let an open popover block global shortcuts', () => {
    const unbind = bindShortcuts()
    // Radix PopoverContent renders role="dialog" inside a popper wrapper but is not a modal.
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-radix-popper-content-wrapper', '')
    const popover = document.createElement('div')
    popover.setAttribute('role', 'dialog')
    popover.setAttribute('data-state', 'open')
    wrapper.appendChild(popover)
    document.body.appendChild(wrapper)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))
    expect(useLayoutStore.getState().leftOpen).toBe(false)
    unbind()
  })

  it('closes the params dialog when the left panel closes and keeps it closed on reopen', () => {
    useLayoutStore.setState({ paramsOpen: true })
    useLayoutStore.getState().toggleLeft()
    expect(useLayoutStore.getState().leftOpen).toBe(false)
    expect(useLayoutStore.getState().paramsOpen).toBe(false)

    useLayoutStore.getState().toggleLeft()
    expect(useLayoutStore.getState().leftOpen).toBe(true)
    expect(useLayoutStore.getState().paramsOpen).toBe(false)
  })
})

describe('dialog-store queueing', () => {
  it('queues concurrent askText and askConfirm requests so every promise settles', async () => {
    const p1 = askText('First', 'a')
    const p2 = askText('Second', 'b')
    expect(useDialogStore.getState().textPrompt?.title).toBe('First')

    useDialogStore.getState()._resolve('alpha')
    await expect(p1).resolves.toBe('alpha')
    expect(useDialogStore.getState().textPrompt?.title).toBe('Second')

    useDialogStore.getState()._resolve(null)
    await expect(p2).resolves.toBeNull()

    const c1 = askConfirm('One')
    const c2 = askConfirm('Two', { danger: true })
    useDialogStore.getState()._resolveConfirm(false)
    await expect(c1).resolves.toBe(false)
    expect(useDialogStore.getState().confirm?.title).toBe('Two')
    useDialogStore.getState()._resolveConfirm(true)
    await expect(c2).resolves.toBe(true)
  })
})
