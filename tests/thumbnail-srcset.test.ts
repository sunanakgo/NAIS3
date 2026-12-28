// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { thumbnailFallback, thumbnailSrcSet } from '../src/renderer/src/lib/constants'

const THUMB = 'nais-image://local/?thumb=image&id=1&v=2026-01-02%2003%3A04%3A05~10'
const ORIGINAL = 'nais-image://local/?path=%2Fscene%2F1.png'

describe('thumbnailSrcSet', () => {
  it('offers the stored thumbnail at its real width and the original at full width', () => {
    // 832×1216 fits 640 on the long edge, so the thumbnail is 438 wide
    expect(thumbnailSrcSet(THUMB, '/scene/1.png', 832, 1216)).toBe(
      `${THUMB} 438w, ${ORIGINAL} 832w`
    )
    expect(thumbnailSrcSet(THUMB, '/scene/1.png', 1216, 832)).toBe(
      `${THUMB} 640w, ${ORIGINAL} 1216w`
    )
  })

  it('skips srcset when there is no thumbnail or it is not smaller than the original', () => {
    expect(thumbnailSrcSet('', '/scene/1.png', 832, 1216)).toBeUndefined()
    expect(thumbnailSrcSet(THUMB, '', 832, 1216)).toBeUndefined()
    expect(thumbnailSrcSet(THUMB, '/scene/1.png', 640, 640)).toBeUndefined()
    expect(thumbnailSrcSet(THUMB, '/scene/1.png', 400, 600)).toBeUndefined()
    expect(thumbnailSrcSet(THUMB, '/scene/1.png', 0, 0)).toBeUndefined()
  })

  it('skips srcset when thumbnailUrl equals original or either URL is a data URL', () => {
    expect(thumbnailSrcSet(ORIGINAL, '/scene/1.png', 832, 1216)).toBeUndefined()
    expect(
      thumbnailSrcSet(
        'https://localhost/_capacitor_content_/media/1',
        'https://localhost/_capacitor_content_/media/1',
        832,
        1216
      )
    ).toBeUndefined()
    expect(thumbnailSrcSet('data:image/webp;base64,AAA', '/scene/1.png', 832, 1216)).toBeUndefined()
    expect(thumbnailSrcSet(THUMB, 'data:image/png;base64,AAA', 832, 1216)).toBeUndefined()
    expect(
      thumbnailSrcSet('data:image/webp;base64,AAA', 'data:image/png;base64,BBB', 832, 1216)
    ).toBeUndefined()
  })
})

describe('thumbnailFallback with srcset', () => {
  function img(currentSrc: string): HTMLImageElement {
    const el = document.createElement('img')
    el.setAttribute('src', THUMB)
    el.setAttribute('srcset', `${THUMB} 438w, ${ORIGINAL} 832w`)
    Object.defineProperty(el, 'currentSrc', { value: currentSrc, configurable: true })
    return el
  }

  it('switches to the original when the thumbnail fails', () => {
    const el = img(THUMB)
    thumbnailFallback('/scene/1.png').onError({ currentTarget: el })
    expect(el.hasAttribute('srcset')).toBe(false)
    expect(el.getAttribute('src')).toBe(ORIGINAL)
  })

  it('retries the thumbnail when the original fails and hides immediately if the thumbnail also fails', () => {
    const el = img(ORIGINAL)
    const { onError } = thumbnailFallback('/scene/1.png')
    onError({ currentTarget: el })
    expect(el.hasAttribute('srcset')).toBe(false)
    expect(el.getAttribute('src')).toBe(THUMB)
    expect(el.dataset.origFailed).toBe('1')
    expect(el.style.visibility).toBe('')
    // the thumbnail fails too → hides immediately without requesting the dead original a second time
    Object.defineProperty(el, 'currentSrc', { value: THUMB, configurable: true })
    onError({ currentTarget: el })
    expect(el.getAttribute('src')).toBe(THUMB)
    expect(el.style.visibility).toBe('hidden')
  })

  it('clears origFailed on load so a recovered element can fall back normally later', () => {
    const el = img(ORIGINAL)
    const { onError, onLoad } = thumbnailFallback('/scene/1.png')
    onError({ currentTarget: el })
    expect(el.dataset.origFailed).toBe('1')
    onLoad({ currentTarget: el })
    expect(el.dataset.origFailed).toBeUndefined()
    expect(el.style.visibility).toBe('')
  })
})
