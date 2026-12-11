import { beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({
  credentials: null as null | { username: string; apiKey: string; userId: number },
  saved: [] as unknown[],
  lang: 'ko' as string | null,
  wikiLang: null as string | null,
  localTags: new Set<string>()
}))

vi.mock('electron', () => ({ app: { getVersion: () => '9.9.9' } }))
vi.mock('../src/main/tags', () => ({
  findTag: async (name: string) =>
    env.localTags.has(name) ? { tag: name, count: 42, type: 'general', rank: 0 } : null
}))
vi.mock('../src/main/db/settings', () => ({
  getSetting: (key: string) =>
    key === 'ui_language' ? env.lang : key === 'danbooru_wiki_language' ? env.wikiLang : null,
  getDanbooruCredentials: () => env.credentials,
  setDanbooruCredentials: (value: unknown) => {
    env.saved.push(value)
  },
  deleteDanbooruCredentials: () => {
    env.credentials = null
  }
}))

const danbooru = await import('../src/main/danbooru')

type Call = { url: string; init: RequestInit }

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    ...init
  })
}

/** 경로 앞부분 → 응답. 부른 순서대로 calls에 남는다 */
function fakeFetch(routes: Record<string, () => Response>): { calls: Call[] } {
  const calls: Call[] = []
  danbooru.__resetDanbooruForTests(async (url, init) => {
    calls.push({ url, init })
    const path = url.replace(/^https:\/\/[^/]+/, '')
    const key = Object.keys(routes).find((prefix) => path.startsWith(prefix))
    if (!key) throw new Error(`unexpected ${url}`)
    return routes[key]()
  })
  return { calls }
}

const TRANSLATED = [[['긴 머리카락.', 'Long hair.']]]

beforeEach(() => {
  env.credentials = { username: 'alice', apiKey: 'secret-key', userId: 1234 }
  env.saved = []
  env.lang = 'ko'
  env.wikiLang = null
  env.localTags = new Set(['long hair', 'longhair'])
})

describe('단부루 위키 조회', () => {
  it('계정 User-Agent와 Basic 인증으로 묻고 요약을 번역한다', async () => {
    const { calls } = fakeFetch({
      '/tags.json': () =>
        json([
          {
            name: 'long_hair',
            category: 0,
            post_count: 5_000_000,
            wiki_page: { title: 'long_hair', body: 'Long hair.', other_names: ['長髪'] }
          }
        ]),
      '/translate_a/single': () => json(TRANSLATED)
    })

    const result = await danbooru.getDanbooruWiki('long hair')
    expect(result).toEqual({
      info: {
        tag: 'long_hair',
        aliasedFrom: null,
        category: 'general',
        postCount: 5_000_000,
        summary: 'Long hair.',
        translated: '긴 머리카락.',
        translationFailed: false,
        otherNames: ['長髪'],
        url: 'https://danbooru.donmai.us/wiki_pages/long_hair'
      }
    })

    const headers = calls[0].init.headers as Record<string, string>
    expect(headers['User-Agent']).toBe('NAIS3/9.9.9 (user #1234)')
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from('alice:secret-key').toString('base64')}`
    )
    // API 키는 URL에 싣지 않는다
    expect(calls.every((call) => !call.url.includes('secret-key'))).toBe(true)
    expect(calls[1].url).toContain('client=gtx')
    expect(calls[1].url).toContain('tl=ko')
  })

  it('캐시와 동시 요청 합치기로 같은 태그를 두 번 묻지 않는다', async () => {
    const { calls } = fakeFetch({
      '/tags.json': () => json([{ name: 'long_hair', category: 0, post_count: 1 }])
    })
    env.lang = 'en'
    const [a, b] = await Promise.all([
      danbooru.getDanbooruWiki('long hair'),
      danbooru.getDanbooruWiki('long_hair')
    ])
    await danbooru.getDanbooruWiki('Long Hair')
    expect(a).toEqual(b)
    expect(calls).toHaveLength(1)
    // 영어 UI는 번역하지 않는다
    expect('info' in a && a.info.translated).toBeNull()
  })

  it('번역 언어 설정을 따른다 (번역 안 함 / 영어 UI에서 한국어)', async () => {
    const { calls } = fakeFetch({
      '/tags.json': () =>
        json([
          { name: 'long_hair', category: 0, wiki_page: { title: 'long_hair', body: 'Long hair.' } }
        ]),
      '/translate_a/single': () => json(TRANSLATED)
    })
    env.wikiLang = 'off'
    const off = await danbooru.getDanbooruWiki('long hair')
    expect('info' in off && off.info.translated).toBeNull()
    expect(calls.some((call) => call.url.includes('translate'))).toBe(false)

    env.lang = 'en'
    env.wikiLang = 'ko'
    const ko = await danbooru.getDanbooruWiki('long hair')
    expect('info' in ko && ko.info.translated).toBe('긴 머리카락.')
    expect(calls.at(-1)?.url).toContain('tl=ko')
  })

  it('별칭을 한 번 따라간다', async () => {
    const { calls } = fakeFetch({
      '/tags.json?search[name]=longhair': () =>
        json([{ name: 'longhair', antecedent_alias: { consequent_name: 'long_hair' } }]),
      '/tags.json?search[name]=long_hair': () =>
        json([{ name: 'long_hair', category: 0, post_count: 7 }])
    })
    env.lang = null
    const result = await danbooru.getDanbooruWiki('longhair')
    expect('info' in result && result.info.tag).toBe('long_hair')
    expect('info' in result && result.info.aliasedFrom).toBe('longhair')
    expect(calls).toHaveLength(2)
  })

  it('로컬 목록에 없는 이름과 계정 없는 상태는 네트워크를 쓰지 않는다', async () => {
    const { calls } = fakeFetch({})
    expect(await danbooru.getDanbooruWiki('not a real tag')).toEqual({ unknown: true })
    env.credentials = null
    expect(await danbooru.getDanbooruWiki('long hair')).toEqual({ error: 'noAccount' })
    expect(calls).toHaveLength(0)
  })

  it('Cloudflare 챌린지(HTML)와 429를 구분하고, 429 뒤에는 잠시 묻지 않는다', async () => {
    let mode: 'html' | '429' = 'html'
    const { calls } = fakeFetch({
      '/tags.json': () =>
        mode === 'html'
          ? new Response('<html>Just a moment...</html>', {
              status: 403,
              headers: { 'content-type': 'text/html' }
            })
          : new Response('{}', {
              status: 429,
              headers: { 'content-type': 'application/json', 'retry-after': '30' }
            })
    })
    env.lang = null
    expect(await danbooru.getDanbooruWiki('long hair')).toEqual({ error: 'challenge', status: 403 })

    mode = '429'
    expect(await danbooru.getDanbooruWiki('longhair')).toEqual({
      error: 'rateLimited',
      status: 429
    })
    // 차단 시간 동안은 요청 자체를 보내지 않는다 (캐시도 남기지 않음)
    expect(await danbooru.getDanbooruWiki('longhair')).toEqual({
      error: 'rateLimited',
      status: 429
    })
    expect(calls).toHaveLength(2)
  })

  it('번역이 실패해도 원문 요약은 보여 준다', async () => {
    fakeFetch({
      '/tags.json': () =>
        json([{ name: 'long_hair', wiki_page: { title: 'long_hair', body: 'Long hair.' } }]),
      '/translate_a/single': () => new Response('nope', { status: 503 })
    })
    const result = await danbooru.getDanbooruWiki('long hair')
    expect('info' in result && result.info.summary).toBe('Long hair.')
    expect('info' in result && result.info.translated).toBeNull()
    expect('info' in result && result.info.translationFailed).toBe(true)
  })

  it('요청 사이에 1초 간격을 둔다', async () => {
    const times: number[] = []
    danbooru.__resetDanbooruForTests(async () => {
      times.push(Date.now())
      return json([])
    })
    env.lang = null
    await Promise.all([danbooru.getDanbooruWiki('long hair'), danbooru.getDanbooruWiki('longhair')])
    // 각 태그 = tags.json + tag_aliases.json → 4번, 매번 1초 이상 띄운다
    expect(times).toHaveLength(4)
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(990)
    }
  }, 10_000)
})

describe('단부루 계정 연결', () => {
  const header = (call: Call, name: string): string | undefined =>
    (call.init.headers as Record<string, string>)[name]
  const user777 = (): Response => json({ id: 777, name: 'alice' })
  const failure = (status: number, error: string, message: string) => (): Response =>
    new Response(JSON.stringify({ success: false, error, message }), {
      status,
      headers: { 'content-type': 'application/json' }
    })

  it('숫자 ID로 이름을 받아 API 키를 확인하고 저장한다', async () => {
    const { calls } = fakeFetch({
      '/users/777.json': user777,
      '/profile.json': () => json({ id: 777, name: 'Alice' })
    })
    const result = await danbooru.connectDanbooruAccount(' 777 ', ' key ')
    expect(result).toEqual({ account: { username: 'Alice', userId: 777 } })
    expect(env.saved).toEqual([{ username: 'Alice', apiKey: 'key', userId: 777 }])

    expect(calls.map((call) => call.url)).toEqual([
      'https://danbooru.donmai.us/users/777.json?only=id,name',
      'https://danbooru.donmai.us/profile.json?only=id,name'
    ])
    // 첫 요청부터 진짜 ID를 User-Agent에 넣고, 공개 정보 요청에는 키를 보내지 않는다
    expect(calls.map((call) => header(call, 'User-Agent'))).toEqual([
      'NAIS3/9.9.9 (user #777)',
      'NAIS3/9.9.9 (user #777)'
    ])
    expect(header(calls[0], 'Authorization')).toBeUndefined()
    expect(header(calls[1], 'Authorization')).toBe(
      `Basic ${Buffer.from('alice:key').toString('base64')}`
    )
  })

  it('프로필 주소나 #ID도 받는다', async () => {
    fakeFetch({ '/users/777.json': user777, '/profile.json': user777 })
    for (const input of ['https://danbooru.donmai.us/users/777', 'user #777']) {
      expect(await danbooru.connectDanbooruAccount(input, 'key')).toEqual({
        account: { username: 'alice', userId: 777 }
      })
    }
  })

  it('숫자 ID가 아니면 요청하지 않는다', async () => {
    const { calls } = fakeFetch({})
    expect(await danbooru.connectDanbooruAccount('alice', 'key')).toEqual({
      error: 'userNotFound'
    })
    expect(calls).toEqual([])
    expect(env.saved).toEqual([])
  })

  it('없는 ID는 userNotFound', async () => {
    fakeFetch({
      '/users/9.json': failure(404, 'ActiveRecord::RecordNotFound', 'That record was not found.')
    })
    expect(await danbooru.connectDanbooruAccount('9', 'key')).toEqual({
      error: 'userNotFound',
      status: 404
    })
    expect(env.saved).toEqual([])
  })

  it('키가 틀리면 단부루의 설명과 함께 실패하고 저장하지 않는다', async () => {
    fakeFetch({
      '/users/777.json': user777,
      '/profile.json': failure(401, 'SessionLoader::AuthenticationFailure', 'Invalid API key')
    })
    expect(await danbooru.connectDanbooruAccount('777', 'wrong')).toEqual({
      error: 'unauthorized',
      status: 401,
      message: 'Invalid API key'
    })
    expect(env.saved).toEqual([])
  })

  it('권한이 없는 키는 단부루의 설명을 같이 돌려준다', async () => {
    fakeFetch({
      '/users/777.json': user777,
      '/profile.json': failure(403, 'User::PrivilegeError', 'Access denied')
    })
    expect(await danbooru.connectDanbooruAccount('777', 'scoped')).toEqual({
      error: 'unauthorized',
      status: 403,
      message: 'Access denied'
    })
    expect(env.saved).toEqual([])
  })

  it('다른 계정의 키는 받아들이지 않는다', async () => {
    fakeFetch({
      '/users/777.json': user777,
      '/profile.json': () => json({ id: 888, name: 'bob' })
    })
    expect(await danbooru.connectDanbooruAccount('777', 'bobs-key')).toEqual({
      error: 'unauthorized'
    })
    expect(env.saved).toEqual([])
  })
})
