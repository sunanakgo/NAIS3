// @vitest-environment happy-dom
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FragmentEditorDialog } from '../src/renderer/src/components/fragment-editor-dialog'
import { PromptEditor } from '../src/renderer/src/components/prompt-editor'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { clearTagSuggestionCache } from '../src/renderer/src/lib/tag-suggestions'
import { useFragmentsStore } from '../src/renderer/src/stores/fragments-store'
import type { NaisApi } from '../src/preload/index'
import type { TagEntry } from '../src/shared/tag-search'

let root: Root
let container: HTMLDivElement
const invoke = vi.fn()

function tag(name: string, rank = 1): TagEntry {
  return { tag: name, count: 1000, type: 'general', rank }
}

function setTextareaValue(ta: HTMLTextAreaElement, value: string, cursor = value.length): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, value)
  ta.setSelectionRange(cursor, cursor)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
}

function dispatchKey(
  target: HTMLElement,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {}
): KeyboardEvent {
  const { keyCode, ...rest } = init
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...rest
  })
  if (keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: keyCode })
  }
  target.dispatchEvent(event)
  return event
}

function Harness({
  initial,
  onChange
}: {
  initial: string
  onChange?: (value: string) => void
}): React.JSX.Element {
  const [value, setValue] = useState(initial)
  return h(PromptEditor, {
    value,
    onValueChange: (next) => {
      setValue(next)
      onChange?.(next)
    },
    tokensOverride: null
  })
}

async function mountEditor(
  initial: string,
  onChange?: (value: string) => void
): Promise<HTMLTextAreaElement> {
  await act(async () => root.render(h(Harness, { initial, onChange })))
  return container.querySelector('textarea')!
}

function popup(): HTMLElement | null {
  return document.querySelector('[data-prompt-suggestions]')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  clearTagSuggestionCache()
  invoke.mockResolvedValue({ items: [], counts: [0] })
  window.nais = { invoke, on: () => () => {} } as NaisApi
  useLanguageStore.setState({ lang: 'ko' })
  useFragmentsStore.setState({
    ...useFragmentsStore.getInitialState(),
    loaded: true,
    folders: [{ id: 10, name: '배경', collapsed: false, color: null }],
    items: [{ id: 1, name: '오피스', content: 'office, desk', folderId: 10 }]
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  clearTagSuggestionCache()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  invoke.mockReset()
})

describe('PromptEditor tag suggestions', () => {
  it('closes stale suggestions on Enter instead of duplicating text when the caret moved (#104)', async () => {
    invoke.mockImplementation(async (channel, payload) => {
      if (channel === 'tags:search' && payload?.query === 'night sky') {
        return { items: [tag('night sky', 1), tag('night sky (starry)', 2)] }
      }
      if (channel === 'tags:search' && payload?.query === 'long hair') {
        return { items: [tag('long hair', 1), tag('very long hair', 2)] }
      }
      return { items: [], counts: [0] }
    })

    const initial = '1girl, solo, long hair, smile\n<fragment>, night sk'
    const onChange = vi.fn()
    const ta = await mountEditor(initial, onChange)

    await act(async () => {
      setTextareaValue(ta, `${initial}y`)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(popup()?.textContent).toContain('night sky')

    // Move caret back to "long |hair" without even waiting for click passive refresh.
    const movedPos = ta.value.indexOf('hair')
    ta.setSelectionRange(movedPos, movedPos)
    onChange.mockClear()

    let enterEvent!: KeyboardEvent
    await act(async () => {
      enterEvent = dispatchKey(ta, 'Enter')
    })
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    expect(popup()).toBeNull()

    // Clicking "long |hair" opens passive suggestions, and Enter still breaks the line cleanly.
    await act(async () => {
      ta.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(popup()?.textContent).toContain('long hair')

    await act(async () => {
      enterEvent = dispatchKey(ta, 'Enter')
    })
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('drops late in-flight tag search results after the caret moves away', async () => {
    let resolveSearch!: (value: { items: TagEntry[] }) => void
    invoke.mockImplementation((channel) => {
      if (channel === 'tags:search') {
        return new Promise((resolve) => {
          resolveSearch = resolve
        })
      }
      return Promise.resolve({ items: [], counts: [0] })
    })

    const ta = await mountEditor('1girl, ')
    await act(async () => {
      setTextareaValue(ta, '1girl, night')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(invoke).toHaveBeenCalledWith('tags:search', { query: 'night', limit: 8 })

    // Move caret into the space right after the comma before the search resolves.
    ta.setSelectionRange(6, 6)
    await act(async () => {
      ta.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })

    await act(async () => {
      resolveSearch({ items: [tag('night sky', 1)] })
      await Promise.resolve()
    })
    expect(popup()).toBeNull()
  })

  it('does not open passive suggestions on Tab focus and lets Tab leave the field', async () => {
    invoke.mockResolvedValue({ items: [tag('1girl', 1), tag('1girl solo', 2)] })

    const onChange = vi.fn()
    const ta = await mountEditor('1girl, night sky', onChange)

    // Simulate Tabbing into the textarea: focus + Tab keyup + React select.
    await act(async () => {
      ta.focus()
      ta.setSelectionRange(0, 0)
      ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
      ta.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(popup()).toBeNull()

    // Pressing Tab again must not be intercepted or mutate the prompt.
    let tabEvent!: KeyboardEvent
    await act(async () => {
      tabEvent = dispatchKey(ta, 'Tab')
    })
    expect(tabEvent.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    expect(ta.value).toBe('1girl, night sky')
  })

  it('lets Tab leave the field even when passive suggestions are open after a click', async () => {
    invoke.mockResolvedValue({ items: [tag('night sky', 1), tag('night', 2)] })

    const onChange = vi.fn()
    const ta = await mountEditor('1girl, night sky', onChange)

    const pos = ta.value.indexOf('sky')
    ta.setSelectionRange(pos, pos)
    await act(async () => {
      ta.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(popup()?.textContent).toContain('night sky')

    let tabEvent!: KeyboardEvent
    await act(async () => {
      tabEvent = dispatchKey(ta, 'Tab')
    })
    expect(tabEvent.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    expect(ta.value).toBe('1girl, night sky')
    expect(popup()).toBeNull()
  })

  it('does not swallow page-level Escape when passive suggestions were opened by a click', async () => {
    invoke.mockResolvedValue({ items: [tag('night sky', 1)] })

    const onPageBack = vi.fn()
    const onWindowKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      onPageBack()
    }
    window.addEventListener('keydown', onWindowKeyDown)

    try {
      const ta = await mountEditor('1girl, night sky')

      // Plain click opens passive suggestions, yet the first Escape closes them AND lets page Esc run.
      const pos = ta.value.indexOf('sky')
      ta.setSelectionRange(pos, pos)
      await act(async () => {
        ta.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(popup()).not.toBeNull()

      await act(async () => {
        dispatchKey(ta, 'Escape')
      })
      expect(popup()).toBeNull()
      expect(onPageBack).toHaveBeenCalledTimes(1)

      // In contrast, actively typed suggestions still consume the first Escape.
      onPageBack.mockClear()
      await act(async () => {
        setTextareaValue(ta, '1girl, night')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(popup()).not.toBeNull()

      await act(async () => {
        dispatchKey(ta, 'Escape')
      })
      expect(popup()).toBeNull()
      expect(onPageBack).not.toHaveBeenCalled()

      await act(async () => {
        dispatchKey(ta, 'Escape')
      })
      expect(onPageBack).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
    }
  })

  it('opens passive suggestions on arrow-key caret moves and replaces the whole tag on click', async () => {
    invoke.mockImplementation(async (channel, payload) => {
      if (channel === 'tags:search' && payload?.query === 'blue eyes') {
        return { items: [tag('blue sky', 1), tag('blue eyes', 2)] }
      }
      return { items: [], counts: [0] }
    })

    const ta = await mountEditor('1girl, blue eyes, smile')
    const caretInBlueEyes = ta.value.indexOf('eyes')
    await act(async () => {
      ta.focus()
      dispatchKey(ta, 'ArrowLeft')
      ta.setSelectionRange(caretInBlueEyes, caretInBlueEyes)
      ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    const item = Array.from(popup()?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('blue sky')
    )
    expect(item).toBeDefined()

    await act(async () => {
      item!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    expect(ta.value).toBe('1girl, blue sky, smile')
    expect(popup()).toBeNull()
  })

  it('ignores Enter during IME composition when completing a Korean fragment', async () => {
    const ta = await mountEditor('')

    await act(async () => {
      setTextareaValue(ta, '<배경/오피')
    })
    expect(popup()?.textContent).toContain('<배경/오피스>')

    let composingEnter!: KeyboardEvent
    await act(async () => {
      composingEnter = dispatchKey(ta, 'Enter', { isComposing: true })
    })
    expect(composingEnter.defaultPrevented).toBe(false)
    expect(ta.value).toBe('<배경/오피')
    expect(popup()).not.toBeNull()

    let legacyImeEnter!: KeyboardEvent
    await act(async () => {
      legacyImeEnter = dispatchKey(ta, 'Enter', { keyCode: 229 })
    })
    expect(legacyImeEnter.defaultPrevented).toBe(false)
    expect(ta.value).toBe('<배경/오피')
    expect(popup()).not.toBeNull()

    let confirmEnter!: KeyboardEvent
    await act(async () => {
      confirmEnter = dispatchKey(ta, 'Enter')
    })
    expect(confirmEnter.defaultPrevented).toBe(true)
    expect(ta.value).toBe('<배경/오피스>, ')
    expect(popup()).toBeNull()
  })

  it('lets FragmentEditorDialog close on the first Escape when passive suggestions are open', async () => {
    invoke.mockResolvedValue({ items: [tag('office', 1), tag('office desk', 2)] })

    await act(async () => root.render(h(FragmentEditorDialog)))
    await act(async () => useFragmentsStore.getState().openEditor(1))
    const editor = document.querySelector<HTMLTextAreaElement>('[aria-label="조각 내용"]')!

    editor.setSelectionRange(2, 2)
    await act(async () => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(popup()?.getAttribute('data-prompt-suggestions')).toBe('passive')

    await act(async () => {
      dispatchKey(editor, 'Escape')
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})
