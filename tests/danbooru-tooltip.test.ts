// @vitest-environment happy-dom
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PromptEditor } from '../src/renderer/src/components/prompt-editor'
import { TagWikiTooltip } from '../src/renderer/src/components/tag-wiki-tooltip'
import { textOffsetAtPoint } from '../src/renderer/src/lib/mirror-hit-test'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { clearTagSuggestionCache } from '../src/renderer/src/lib/tag-suggestions'
import {
  useDanbooruStore,
  useDanbooruTooltipActive
} from '../src/renderer/src/stores/danbooru-store'
import type { NaisApi } from '../src/preload/index'
import type { DanbooruWikiResult } from '../src/shared/danbooru-wiki'
import type { TagEntry } from '../src/shared/tag-search'

let root: Root
let container: HTMLDivElement
const invoke = vi.fn()

function tag(name: string, rank = 1): TagEntry {
  return { tag: name, count: 1000, type: 'general', rank }
}

/** Range.prototype.getClientRects를 글자당 10px 폭 직사각형으로 모킹 (happy-dom 레이아웃 대체) */
function mockRangeRects(charWidth = 10, lineHeight = 20): { calls: number } {
  const stats = { calls: 0 }
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    stats.calls++
    const left = this.startOffset * charWidth
    const right = this.endOffset * charWidth
    const rect = {
      left,
      right,
      top: 0,
      bottom: lineHeight,
      width: Math.max(0, right - left),
      height: lineHeight,
      x: left,
      y: 0,
      toJSON: () => ({})
    } as DOMRect
    return [rect] as unknown as DOMRectList
  })
  return stats
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  clearTagSuggestionCache()
  invoke.mockResolvedValue({ items: [], counts: [0] })
  window.nais = { invoke, on: () => () => {} } as NaisApi
  useLanguageStore.setState({ lang: 'en' })
  useDanbooruStore.setState({
    loaded: true,
    account: { username: 'alice', userId: 777 },
    enabled: true,
    language: 'app'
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

describe('useDanbooruTooltipActive', () => {
  it('렌더 본문이 아닌 effect에서 load하고, 무관한 language 변경에 재렌더하지 않는다', async () => {
    let renders = 0
    let active = false
    let invokedDuringRender = false

    useDanbooruStore.setState({ loaded: false, account: null, enabled: true, language: 'app' })
    invoke.mockImplementation(async (channel) => {
      if (channel === 'danbooru:getAccount') return { account: { username: 'alice', userId: 777 } }
      if (channel === 'settings:get') return { value: null }
      return {}
    })

    function Probe(): React.JSX.Element {
      renders++
      const before = invoke.mock.calls.length
      active = useDanbooruTooltipActive()
      if (invoke.mock.calls.length > before) invokedDuringRender = true
      return h('div', null, String(active))
    }

    await act(async () => {
      root.render(h(Probe))
    })
    expect(invokedDuringRender).toBe(false)
    expect(active).toBe(true)

    const rendersAfterLoad = renders
    await act(async () => {
      useDanbooruStore.setState({ language: 'ko' })
    })
    expect(renders).toBe(rendersAfterLoad)
  })
})

describe('textOffsetAtPoint (이분 탐색)', () => {
  it('긴 텍스트에서도 O(log N) getClientRects 호출로 정확한 오프셋을 찾는다', () => {
    const div = document.createElement('div')
    div.textContent = 'a'.repeat(1000)
    document.body.append(div)
    const stats = mockRangeRects(10, 20)

    const offset = textOffsetAtPoint(div, 735, 10)
    expect(offset).toBe(73)
    // 1000글자에서 이분 탐색: 전체 1 + log2(1000) ≈ 10 + 검증 1 = 12회 수준 (선형 1000회 아님)
    expect(stats.calls).toBeLessThan(20)
    div.remove()
  })
})

describe('PromptEditor 위키 툴팁 상호작용', () => {
  it('알 수 없는 단어 위에서는 로딩 툴팁을 띄우지 않고 자동완성도 유지한다', async () => {
    mockRangeRects(10, 20)
    invoke.mockImplementation(async (channel, req) => {
      if (channel === 'tags:search' && req?.exact) {
        return { items: req.query === 'long_hair' ? [tag('long hair')] : [] }
      }
      if (channel === 'tags:search') {
        return { items: [tag('long hair', 1)] }
      }
      return {
        info: {
          tag: 'long_hair',
          aliasedFrom: null,
          category: 'general',
          postCount: 1,
          summary: 'desc',
          translated: null,
          translationFailed: false,
          otherNames: [],
          url: 'https://danbooru.donmai.us/wiki_pages/show_or_new?title=long_hair'
        }
      }
    })

    function Harness(): React.JSX.Element {
      const [value, setValue] = useState('unknownword, lon')
      return h(PromptEditor, { value, onValueChange: setValue, tokensOverride: null })
    }

    await act(async () => root.render(h(Harness)))
    const ta = container.querySelector('textarea')!

    // 자동완성 열기
    await act(async () => {
      ta.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        ta,
        'unknownword, long'
      )
      ta.setSelectionRange(17, 17)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(120)
    })
    expect(document.querySelector('[data-prompt-suggestions]')).not.toBeNull()

    // unknownword 위로 호버 (글자 오프셋 3 -> x=35)
    await act(async () => {
      ta.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 35, clientY: 10 }))
      await vi.advanceTimersByTimeAsync(500)
    })

    // 툴팁은 열리지 않고 자동완성은 살아 있어야 한다
    expect(document.querySelector('[data-tag-wiki-tooltip]')).toBeNull()
    expect(document.querySelector('[data-prompt-suggestions]')).not.toBeNull()
  })

  it('조상 스크롤·창 리사이즈·외부 value 변경·포커스 없는 Escape로 닫히고, Escape는 모달로 전파되지 않는다', async () => {
    mockRangeRects(10, 20)
    invoke.mockImplementation(async (channel, req) => {
      if (channel === 'tags:search' && req?.exact) return { items: [tag('long hair')] }
      if (channel === 'danbooru:wiki') {
        return {
          info: {
            tag: 'long_hair',
            aliasedFrom: null,
            category: 'general',
            postCount: 100,
            summary: 'Long hair summary.',
            translated: null,
            translationFailed: false,
            otherNames: [],
            url: 'https://danbooru.donmai.us/wiki_pages/show_or_new?title=long_hair'
          }
        }
      }
      return { items: [], counts: [0] }
    })

    let setExternalValue!: (v: string) => void
    function Harness(): React.JSX.Element {
      const [value, setValue] = useState('long hair')
      setExternalValue = setValue
      return h(
        'div',
        { className: 'ancestor-scroll' },
        h(PromptEditor, { value, onValueChange: setValue, tokensOverride: null })
      )
    }

    await act(async () => root.render(h(Harness)))
    const ta = container.querySelector('textarea')!
    const ancestor = container.querySelector('.ancestor-scroll')!

    const openTooltip = async (): Promise<void> => {
      await act(async () => {
        ta.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 25, clientY: 10 }))
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(document.querySelector('[data-tag-wiki-tooltip]')).not.toBeNull()
    }

    // 1) 포커스 없는 상태에서 Escape -> 툴팁 닫히고, 바깥 버블 리스너(모달 등)에는 전파되지 않음
    await openTooltip()
    const modalEscape = vi.fn()
    window.addEventListener('keydown', modalEscape)
    await act(async () => {
      const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      document.body.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
    })
    window.removeEventListener('keydown', modalEscape)
    expect(document.querySelector('[data-tag-wiki-tooltip]')).toBeNull()
    expect(modalEscape).not.toHaveBeenCalled()

    // 2) 툴팁 내부 스크롤은 닫지 않고, 조상 스크롤은 닫는다
    await openTooltip()
    const tooltip = document.querySelector('[data-tag-wiki-tooltip]')!
    await act(async () => {
      tooltip.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(document.querySelector('[data-tag-wiki-tooltip]')).not.toBeNull()
    await act(async () => {
      ancestor.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(document.querySelector('[data-tag-wiki-tooltip]')).toBeNull()

    // 3) 창 리사이즈로 닫힘
    await openTooltip()
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(document.querySelector('[data-tag-wiki-tooltip]')).toBeNull()

    // 4) 외부 value 변경으로 닫힘
    await openTooltip()
    await act(async () => {
      setExternalValue('short hair')
    })
    expect(document.querySelector('[data-tag-wiki-tooltip]')).toBeNull()
  })
})

describe('TagWikiTooltip 접근성·취소·하단 플립', () => {
  it('대화형 팝오버 접근성 속성을 갖추고, 로딩 중 언마운트 시 cancelWiki를 호출한다', async () => {
    let resolveWiki!: (res: DanbooruWikiResult) => void
    invoke.mockImplementation((channel) => {
      if (channel === 'danbooru:wiki') {
        return new Promise<DanbooruWikiResult>((resolve) => {
          resolveWiki = resolve
        })
      }
      return Promise.resolve(undefined)
    })

    await act(async () => {
      root.render(
        h(TagWikiTooltip, {
          tag: 'fate/stay_night',
          anchor: { x: 100, y: 100 },
          onPointerEnter: () => {},
          onPointerLeave: () => {}
        })
      )
    })

    const popover = document.querySelector('[data-tag-wiki-tooltip]')!
    expect(popover.getAttribute('role')).toBe('dialog')
    expect(popover.getAttribute('aria-label')).toBeTruthy()
    const refreshBtn = popover.querySelector('button')!
    expect(refreshBtn.getAttribute('type')).toBe('button')
    expect(refreshBtn.getAttribute('aria-label')).toBeTruthy()
    const link = popover.querySelector('a')!
    expect(link.getAttribute('href')).toBe(
      'https://danbooru.donmai.us/wiki_pages/show_or_new?title=fate%2Fstay_night'
    )
    expect(link.getAttribute('aria-label')).toBeTruthy()
    const spinner = popover.querySelector('svg.animate-spin')
    expect(spinner?.getAttribute('class')).toContain('motion-reduce:animate-none')

    // 로딩 중 언마운트 -> danbooru:cancelWiki 호출
    await act(async () => root.unmount())
    expect(invoke).toHaveBeenCalledWith('danbooru:cancelWiki', { tag: 'fate/stay_night' })
    resolveWiki({ unknown: true })
    root = createRoot(container)
  })

  it('화면 하단 근처에서 로딩이 끝나 높이가 커져도 자가 닫힘되지 않는다', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    let resolveWiki!: (res: DanbooruWikiResult) => void
    invoke.mockImplementation((channel) => {
      if (channel === 'danbooru:wiki') {
        return new Promise<DanbooruWikiResult>((resolve) => {
          resolveWiki = resolve
        })
      }
      return Promise.resolve(undefined)
    })

    const onEnter = vi.fn()
    const onLeave = vi.fn()
    // anchor.y = 330 -> spaceBelow = 600 - 348 - 8 = 244 (>= 240이라 처음엔 아래 배치)
    // 로딩 완료 후 height가 280으로 커지면 아래→위로 뒤집힌다
    let currentHeight = 60
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this.hasAttribute?.('data-tag-wiki-tooltip') ? currentHeight : 0
      }
    })

    try {
      await act(async () => {
        root.render(
          h(TagWikiTooltip, {
            tag: 'long_hair',
            anchor: { x: 100, y: 330 },
            onPointerEnter: onEnter,
            onPointerLeave: onLeave
          })
        )
      })
      const popover = document.querySelector('[data-tag-wiki-tooltip]') as HTMLElement
      // 사용자가 로딩 중인 툴팁 위로 마우스를 올림
      await act(async () => {
        popover.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })

      // 로딩 완료 + 높이 280 -> 아래→위 플립 + 브라우저 합성 mouseleave 발생
      currentHeight = 280
      await act(async () => {
        resolveWiki({
          info: {
            tag: 'long_hair',
            aliasedFrom: null,
            category: 'general',
            postCount: 10,
            summary: 'Long text',
            translated: null,
            translationFailed: false,
            otherNames: [],
            url: 'https://danbooru.donmai.us/wiki_pages/show_or_new?title=long_hair'
          }
        })
      })
      await act(async () => {
        popover.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      })
      // 플립 직후 합성 mouseleave로는 닫히지 않아야 한다
      expect(onLeave).not.toHaveBeenCalled()
    } finally {
      if (origOffsetHeight)
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight)
    }
  })
})
