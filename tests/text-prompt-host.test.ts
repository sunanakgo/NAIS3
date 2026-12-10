// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TextPromptHost } from '../src/renderer/src/components/text-prompt-host'
import { Dialog, DialogContent, DialogTitle } from '../src/renderer/src/components/ui/dialog'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { askConfirm, askText, useDialogStore } from '../src/renderer/src/stores/dialog-store'

let root: Root | null = null
let host: HTMLDivElement | null = null

async function mount(node: React.ReactNode): Promise<void> {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

function pressEscape(target: Element): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'en' })
  useDialogStore.setState({ textPrompt: null, confirm: null, _textQueue: [], _confirmQueue: [] })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
  host = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('one Escape cancels only the current text prompt, not the queued one', async () => {
  await mount(h(TextPromptHost))
  let first: string | null | undefined
  let second: string | null | undefined
  await act(async () => {
    void askText('First', 'a').then((v) => (first = v))
    void askText('Second', 'b').then((v) => (second = v))
  })
  const input = document.querySelector('input')!
  await act(async () => pressEscape(input))
  expect(first).toBeNull()
  expect(second).toBeUndefined()
  expect(useDialogStore.getState().textPrompt?.title).toBe('Second')
  expect(document.querySelector('input')!.value).toBe('b')
})

it('a queued danger confirm focuses its cancel button', async () => {
  await mount(h(TextPromptHost))
  await act(async () => {
    void askConfirm('One')
    void askConfirm('Delete?', { danger: true, confirmLabel: 'Delete' })
  })
  const ok = [...document.querySelectorAll('button')].find((b) => b.textContent === 'OK')!
  await act(async () => ok.click())
  expect(useDialogStore.getState().confirm?.title).toBe('Delete?')
  expect(document.activeElement?.textContent).not.toBe('Delete')
})

it('a find bar elsewhere in the app does not stop Escape from closing a dialog', async () => {
  const outsideFind = document.createElement('div')
  outsideFind.setAttribute('data-prompt-find', '')
  document.body.append(outsideFind)
  const onOpenChange = vi.fn()
  await mount(
    h(
      Dialog,
      { open: true, onOpenChange },
      h(DialogContent, { 'aria-describedby': undefined }, h(DialogTitle, null, 'Title'))
    )
  )
  await act(async () => pressEscape(document.querySelector('[role="dialog"]')!))
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

it('a find bar inside the dialog keeps Escape from closing it', async () => {
  const onOpenChange = vi.fn()
  await mount(
    h(
      Dialog,
      { open: true, onOpenChange },
      h(
        DialogContent,
        { 'aria-describedby': undefined },
        h(DialogTitle, null, 'Title'),
        h('div', { 'data-prompt-find': '' })
      )
    )
  )
  await act(async () => pressEscape(document.querySelector('[role="dialog"]')!))
  expect(onOpenChange).not.toHaveBeenCalled()
})
