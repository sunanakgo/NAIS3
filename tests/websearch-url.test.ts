import { describe, expect, it } from 'vitest'
import {
  defaultQuickLinks,
  HOME_URL,
  localizeQuickLink,
  toTagQuery,
  toUrl
} from '../src/renderer/src/lib/websearch-url'

const tagsOf = (url: string): string | null => new URL(url).searchParams.get('tags')

describe('toTagQuery', () => {
  it('joins the words of one phrase into one Danbooru tag', () => {
    expect(toTagQuery('long hair')).toBe('long_hair')
    expect(toTagQuery('  long   hair  ')).toBe('long_hair')
    expect(toTagQuery('long_hair')).toBe('long_hair')
  })

  it('treats comma-separated phrases as separate tags', () => {
    expect(toTagQuery('1girl, long hair, blue eyes')).toBe('1girl long_hair blue_eyes')
    expect(toTagQuery('1girl,, ,long hair,')).toBe('1girl long_hair')
  })
})

describe('toUrl', () => {
  it('opens the home page for empty input', () => {
    expect(toUrl('   ')).toBe(HOME_URL)
    expect(toUrl(' , ')).toBe(HOME_URL)
  })

  it('searches one tag per phrase', () => {
    expect(tagsOf(toUrl('long hair'))).toBe('long_hair')
    expect(tagsOf(toUrl('1girl, long hair'))).toBe('1girl long_hair')
    expect(toUrl('long hair')).toBe(`${HOME_URL}/posts?tags=long_hair`)
  })

  it('keeps tags that contain dots as searches', () => {
    expect(tagsOf(toUrl('c.c.'))).toBe('c.c.')
    expect(tagsOf(toUrl('1.5'))).toBe('1.5')
  })

  it('keeps explicit http and https URLs as they are', () => {
    expect(toUrl('http://example.com/a b')).toBe('http://example.com/a b')
    expect(toUrl('HTTPS://danbooru.donmai.us')).toBe('HTTPS://danbooru.donmai.us')
  })

  it('opens domains over https, with ports, paths, queries and fragments', () => {
    expect(toUrl('danbooru.donmai.us')).toBe('https://danbooru.donmai.us')
    expect(toUrl('example.com:8443/path')).toBe('https://example.com:8443/path')
    expect(toUrl('example.com?q=1')).toBe('https://example.com?q=1')
    expect(toUrl('example.com#top')).toBe('https://example.com#top')
  })

  it('opens localhost and IP addresses over http', () => {
    expect(toUrl('localhost:5173')).toBe('http://localhost:5173')
    expect(toUrl('192.168.0.1:8080')).toBe('http://192.168.0.1:8080')
    expect(toUrl('192.168.0.1/admin?x=1')).toBe('http://192.168.0.1/admin?x=1')
    expect(toUrl('[::1]:3000')).toBe('http://[::1]:3000')
  })

  it('searches address-like text that contains spaces', () => {
    expect(tagsOf(toUrl('example.com other'))).toBe('example.com_other')
  })
})

describe('toUrl with non-web input', () => {
  it('searches instead of opening other schemes and userinfo tricks', () => {
    for (const input of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'chrome://settings',
      'steam://run/1',
      'user@example.com',
      'example.com@evil.com'
    ]) {
      const url = new URL(toUrl(input))
      expect(url.origin, input).toBe(new URL(HOME_URL).origin)
      expect(url.searchParams.has('tags'), input).toBe(true)
    }
  })
})

describe('localizeQuickLink', () => {
  it('shows the default translate link in the current language', () => {
    const [, , translateKo] = defaultQuickLinks('ko')
    expect(localizeQuickLink(translateKo, 'en')).toEqual(defaultQuickLinks('en')[2])
    expect(localizeQuickLink(translateKo, 'zh-CN')).toEqual(defaultQuickLinks('zh-CN')[2])
    expect(localizeQuickLink(defaultQuickLinks('en')[2], 'ko')).toEqual(translateKo)
  })

  it('keeps links the user named or pointed elsewhere', () => {
    const renamed = { name: 'Translate', url: defaultQuickLinks('ko')[2].url }
    expect(localizeQuickLink(renamed, 'en')).toBe(renamed)
    const moved = {
      name: defaultQuickLinks('ko')[2].name,
      url: 'https://translate.google.com/?sl=ja&tl=en&op=translate'
    }
    expect(localizeQuickLink(moved, 'en')).toBe(moved)
    const other = { name: 'Danbooru', url: HOME_URL }
    expect(localizeQuickLink(other, 'en')).toBe(other)
  })
})
