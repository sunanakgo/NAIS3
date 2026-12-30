// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LibraryDock } from '../src/renderer/src/components/studio/library-dock'
import { toggleDock } from '../src/renderer/src/components/studio/library-dock-state'
import { DEFAULT_REQUEST, useGenerationStore } from '../src/renderer/src/stores/generation-store'
import './happy-dom-animations'

let host: HTMLDivElement
let root: Root
const drawer = (): HTMLElement | null => host.querySelector('aside')

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('nais', { runtime: 'browser' })
  useGenerationStore.setState({ request: { ...DEFAULT_REQUEST, model: 'nai-diffusion-4-5-full' } })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render([
      h('button', { key: 'open' }, 'open'),
      h(LibraryDock, { key: 'dock', overlay: false })
    ])
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  toggleDock('frag', 'frag')
  vi.unstubAllGlobals()
})

it('keeps one drawer in place when switching between libraries', async () => {
  await act(async () => toggleDock('char', null))
  const panel = drawer()
  expect(panel).not.toBeNull()
  await act(async () => toggleDock('charref', 'char'))
  expect(drawer()).toBe(panel)
  await act(async () => toggleDock('vibe', 'charref'))
  expect(drawer()).toBe(panel)
  await act(async () => toggleDock('frag', 'vibe'))
  expect(drawer()).toBe(panel)
  expect(host.querySelectorAll('aside')).toHaveLength(1)
})

it('restores focus and disables interaction during exit, including a rapid reopen', async () => {
  const opener = host.querySelector('button')!
  opener.focus()
  await act(async () => toggleDock('frag', null))
  const panel = drawer()!
  const close = panel.querySelector('button')!
  close.focus()
  await act(async () =>
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  )
  expect(document.activeElement).toBe(opener)
  expect(drawer()?.closest('[inert]')).toBeTruthy()

  await act(async () => toggleDock('char', null))
  expect(drawer()).toBe(panel)
  expect(panel.closest('[inert]')).toBeNull()
  await act(async () => toggleDock('char', 'char'))
  await vi.waitFor(() => expect(drawer()).toBeNull())
})
