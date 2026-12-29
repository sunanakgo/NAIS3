// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { WebSearchMode } from '../src/renderer/src/components/web-search-mode'
import { PAGE_NAV_ANIMATION_MS } from '../src/renderer/src/components/page-nav'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { HOME_URL } from '../src/renderer/src/lib/websearch-url'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'
import { useWebSearchStore } from '../src/renderer/src/stores/websearch-store'
import { useDialogStore } from '../src/renderer/src/stores/dialog-store'

let root: Root
let host: HTMLDivElement
const invoke = vi.fn()
const url = HOME_URL + '/posts?tags=sky'

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  invoke.mockReset()
  window.nais = { invoke, on: () => () => {} } as NaisApi
  useLayoutStore.setState({ uiLayout: 'studio' })
  useLanguageStore.setState({ lang: 'en' })
  useWebSearchStore.setState({ loaded: true, url, quickLinks: [{ name: 'Home', url: HOME_URL }] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(h(WebSearchMode, { active: true })))
  await act(async () => {
    vi.advanceTimersByTime(PAGE_NAV_ANIMATION_MS)
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the full URL, keyboard selection and guest across toolbar changes', async () => {
  const input = host.querySelector('input')!
  expect(input.value).toBe(url)
  const guest = host.querySelector('webview')!
  await act(async () => {
    guest.dispatchEvent(new Event('did-start-loading'))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', ctrlKey: true }))
  })
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull()
  expect(document.activeElement).toBe(input)
  expect(input.selectionEnd).toBe(url.length)
  await act(async () => guest.dispatchEvent(new Event('did-stop-loading')))
  expect(host.querySelector('[role="progressbar"]')).toBeNull()
  await act(async () => root.render(h(WebSearchMode, { active: false })))
  expect(host.querySelector('webview')).toBe(guest)
  await act(async () => {
    useLayoutStore.setState({ uiLayout: 'classic' })
    root.render(h(WebSearchMode, { active: true }))
  })
  expect(host.querySelector('webview')).toBe(guest)
  expect(host.querySelector('input')?.value).toBe(url)
  expect(host.querySelector('button[aria-label="Page zoom 100%"]')).toBeNull()
})

it('adds the current page once and renames the same saved link without losing the query', async () => {
  const star = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Add current page to quick links"]'
  )!
  await act(async () => star.click())
  expect(useDialogStore.getState().textPrompt?.value).toBe('hijiribe.donmai.us')
  await act(async () => useDialogStore.getState()._resolve('Sky'))
  expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Sky')
  await act(async () => star.click())
  expect(useDialogStore.getState().textPrompt?.value).toBe('Sky')
  await act(async () => useDialogStore.getState()._resolve('Clouds'))
  const links = [
    { name: 'Home', url: HOME_URL },
    { name: 'Clouds', url }
  ]
  expect(useWebSearchStore.getState().quickLinks).toEqual(links)
  expect(invoke).toHaveBeenLastCalledWith('settings:set', {
    key: 'websearch_quicklinks',
    value: JSON.stringify(links)
  })
})
