import { describe, expect, it } from 'vitest'
import {
  parseDTextWiki,
  parseGoogleTranslate,
  promptTagAt,
  resolveWikiLanguage,
  toDanbooruTagName,
  parseDanbooruUserId,
  wikiPageUrl
} from '../src/shared/danbooru-wiki'
import { buildTagIndex, createTagSearcher } from '../src/shared/tag-search'

/** text에서 needle의 at번째 글자 위치의 태그 */
function tagAt(text: string, needle: string, at = 0): string | null {
  const index = text.indexOf(needle)
  if (index === -1) throw new Error(`missing ${needle}`)
  return promptTagAt(text, index + at)?.tag ?? null
}

describe('promptTagAt', () => {
  it('쉼표로 나뉜 태그를 단부루 표기로 돌려준다', () => {
    const text = '1girl, long hair, blue eyes'
    expect(tagAt(text, 'long', 2)).toBe('long_hair')
    expect(tagAt(text, 'eyes')).toBe('blue_eyes')
    expect(tagAt(text, '1girl')).toBe('1girl')
  })

  it('구간을 정확히 알려 준다', () => {
    const text = 'solo,  long hair , smile'
    const hit = promptTagAt(text, text.indexOf('hair'))
    expect(hit).toEqual({ tag: 'long_hair', start: 7, end: 16 })
    expect(text.slice(hit!.start, hit!.end)).toBe('long hair')
  })

  it('강조 괄호와 숫자 가중치를 벗긴다', () => {
    expect(tagAt('{{smile}}, [frown]', 'smile')).toBe('smile')
    expect(tagAt('{{smile}}, [frown]', 'frown')).toBe('frown')
    const weighted = '1.3::red ribbon::, -0.5::hat::'
    expect(tagAt(weighted, 'ribbon')).toBe('red_ribbon')
    expect(tagAt(weighted, 'hat')).toBe('hat')
    // 가중치 숫자와 `::` 위는 태그가 아니다
    expect(tagAt(weighted, '1.3')).toBeNull()
    expect(promptTagAt(weighted, weighted.indexOf('::,') + 1)).toBeNull()
  })

  it('artist: 같은 NAI 접두어를 벗기고 접두어 위는 무시한다', () => {
    const text = 'artist:wlop, character:hatsune miku'
    expect(tagAt(text, 'wlop')).toBe('wlop')
    expect(tagAt(text, 'artist')).toBeNull()
    expect(tagAt(text, 'miku')).toBe('hatsune_miku')
  })

  it('`:d`처럼 콜론이 든 태그는 그대로 둔다', () => {
    expect(tagAt('smile, :d, ^_^', ':d', 1)).toBe(':d')
    expect(tagAt('smile, :d, ^_^', '^_^')).toBe('^_^')
  })

  it('주석 줄·조각·빈자리·숫자뿐인 토막은 태그가 아니다', () => {
    expect(tagAt('# long hair', 'long')).toBeNull()
    expect(promptTagAt('#comment', 0)).toBeNull()
    expect(tagAt('   # long hair', 'long')).toBeNull()
    expect(tagAt('<my set>, smile', 'set')).toBeNull()
    expect(tagAt('<my set>, smile', 'smile')).toBe('smile')
    expect(promptTagAt('a, , b', 3)).toBeNull()
    expect(tagAt('smile, 1.5, hat', '1.5')).toBeNull()
    expect(promptTagAt('smile', 5)).toBeNull()
  })

  it('가중치 뒤 공백·줄 중간 #·이모티콘 <3 경계를 정확히 다룬다', () => {
    const weighted = '1.2:: artist:wlop ::'
    expect(tagAt(weighted, 'wlop')).toBe('wlop')
    expect(promptTagAt(weighted, weighted.indexOf('::') + 2)).toBeNull() // `1.2::` 뒤 공백
    expect(tagAt(weighted, 'artist')).toBeNull()
    expect(promptTagAt(weighted, weighted.lastIndexOf(' ::'))).toBeNull() // `::` 앞 공백

    expect(tagAt('charles richter (#compass), smile', 'compass')).toBe('charles_richter_(#compass)')
    expect(tagAt('htol#niq: hotaru no nikki, smile', 'hotaru')).toBe('htol#niq:_hotaru_no_nikki')

    expect(tagAt('<3, smile, blue eyes', 'smile')).toBe('smile')
    expect(tagAt('<3, smile, blue eyes', 'eyes')).toBe('blue_eyes')
  })

  it('끝 공백 위는 태그가 아니다', () => {
    const text = 'smile   , hat'
    expect(promptTagAt(text, 6)).toBeNull()
  })
})

describe('toDanbooruTagName', () => {
  it('공백을 밑줄로, 대문자를 소문자로', () => {
    expect(toDanbooruTagName('  Long   Hair ')).toBe('long_hair')
  })
})

describe('wikiPageUrl', () => {
  it('슬래시·마침표가 든 태그도 show_or_new?title= 쿼리로 안전하게 만든다', () => {
    expect(wikiPageUrl('fate/stay_night')).toBe(
      'https://danbooru.donmai.us/wiki_pages/show_or_new?title=fate%2Fstay_night'
    )
    expect(wikiPageUrl('c.c.')).toBe('https://danbooru.donmai.us/wiki_pages/show_or_new?title=c.c.')
  })
})

describe('parseDTextWiki', () => {
  it('링크·서식을 평문으로 풀고 관련 태그 절에서 멈춘다', () => {
    const body = [
      'A girl with [[long hair|long]] and [b]blue[/b] eyes. See {{blue_eyes}}.',
      '',
      '[expand=Examples]',
      '!post #123',
      '[/expand]',
      '[expand "More examples"]',
      'hidden line',
      '[/expand]',
      'h4. See also',
      '* [[short hair]]'
    ].join('\n')
    expect(parseDTextWiki(body)).toBe('A girl with long and blue eyes. See blue eyes.')
  })

  it('긴 글은 문장 끝에서 자른다', () => {
    const body = `${'Sentence one is here. '.repeat(40)}`
    const summary = parseDTextWiki(body, 100)
    expect(summary.length).toBeLessThanOrEqual(101)
    expect(summary.endsWith('.') || summary.endsWith('…')).toBe(true)
  })

  it('빈 본문은 빈 문자열', () => {
    expect(parseDTextWiki('   ')).toBe('')
  })
})

describe('parseGoogleTranslate', () => {
  it('조각들을 이어 붙인다', () => {
    expect(
      parseGoogleTranslate([
        [
          ['안녕', 'Hello'],
          ['하세요', ' there']
        ],
        null,
        'en'
      ])
    ).toBe('안녕하세요')
  })

  it('형식이 다르면 null', () => {
    expect(parseGoogleTranslate({})).toBeNull()
    expect(parseGoogleTranslate([[]])).toBeNull()
  })
})

describe('TagSearcher.exact', () => {
  const searcher = createTagSearcher(
    buildTagIndex([
      { value: 'long hair', count: 400, type: 'general' },
      { value: 'long hair between eyes', count: 100, type: 'general' },
      { value: ':d', count: 300, type: 'general' }
    ])
  )

  it('이름이 정확히 같을 때만 찾는다', () => {
    expect(searcher.exact('long_hair')?.tag).toBe('long hair')
    expect(searcher.exact('LONG HAIR')?.count).toBe(400)
    expect(searcher.exact('long')).toBeNull()
    expect(searcher.exact(':d')?.tag).toBe(':d')
    expect(searcher.exact('')).toBeNull()
  })
})

describe('resolveWikiLanguage', () => {
  it('기본은 앱 언어를 따르고, 영어 UI는 번역하지 않는다', () => {
    expect(resolveWikiLanguage(null, 'ko')).toBe('ko')
    expect(resolveWikiLanguage('app', 'zh-CN')).toBe('zh-CN')
    expect(resolveWikiLanguage(null, 'en')).toBeNull()
    expect(resolveWikiLanguage('garbage', 'ko')).toBe('ko')
  })

  it('번역 안 함과 특정 언어 선택은 앱 언어보다 우선한다', () => {
    expect(resolveWikiLanguage('off', 'ko')).toBeNull()
    expect(resolveWikiLanguage('ko', 'en')).toBe('ko')
    expect(resolveWikiLanguage('zh-CN', 'ko')).toBe('zh-CN')
  })
})

describe('parseDanbooruUserId', () => {
  it('숫자, #숫자, user #숫자, 단부루 프로필 주소를 받는다', () => {
    for (const input of [
      '508240',
      ' #508240 ',
      'user #508240',
      'user 508240',
      'user#508240',
      'https://danbooru.donmai.us/users/508240',
      'https://safebooru.donmai.us/users/508240#top',
      'danbooru.donmai.us/users/508240/?tab=x'
    ]) {
      expect(parseDanbooruUserId(input)).toBe(508240)
    }
  })

  it('이름·0·빈 값·외부 호스트 URL은 받지 않는다', () => {
    for (const input of [
      '',
      'alice',
      'user508240',
      '0',
      '12a',
      '-5',
      'https://danbooru.donmai.us/posts/1',
      'https://evil.com/users/508240',
      'https://donmai.us.evil.com/users/508240',
      `user${' '.repeat(5000)}x`
    ]) {
      expect(parseDanbooruUserId(input)).toBeNull()
    }
  })
})
