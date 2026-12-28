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
        url: 'https://danbooru.donmai.us/wiki_pages/show_or_new?title=long_hair'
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

describe('단부루 클라이언트 큐·취소·캐시 경합·오류 처리', async () => {
  const { createDanbooruClient } = await import('../src/main/danbooru-client')
  const auth = { username: 'alice', apiKey: 'secret', userId: 1234 }
  const knownTags = new Set(['tag1', 'tag2', 'tag3', 'long hair'])
  const findTag = async (name: string): Promise<{ type: string; count: number } | null> =>
    knownTags.has(name) ? { type: 'general', count: 100 } : null

  it('verify()는 대기 중인 호버 wiki()보다 먼저 실행된다', async () => {
    vi.useFakeTimers()
    try {
      const order: string[] = []
      let releaseFirst!: () => void
      const firstStarted = new Promise<void>((r) => {
        releaseFirst = r
      })
      let finishFirst!: () => void
      const firstDone = new Promise<void>((r) => {
        finishFirst = r
      })

      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: async (url) => {
          order.push(url)
          if (url.includes('search[name]=tag1')) {
            releaseFirst()
            await firstDone
            return json([{ name: 'tag1', category: 0, post_count: 1 }])
          }
          if (url.includes('/users/777.json')) return json({ id: 777, name: 'alice' })
          if (url.includes('/profile.json')) return json({ id: 777, name: 'alice' })
          return json([{ name: 'tag2', category: 0, post_count: 1 }])
        }
      })

      const w1 = client.wiki('tag1', auth, null)
      await firstStarted
      // tag2가 대기열에 들어간 뒤 verify를 호출
      const w2 = client.wiki('tag2', auth, null)
      const v = client.verify('777', 'key')

      finishFirst()
      await vi.advanceTimersByTimeAsync(5000)
      await Promise.all([w1, w2, v])

      // tag1 다음으로 verify(/users/777.json, /profile.json)가 tag2보다 먼저 실행되어야 한다
      expect(order[0]).toContain('tag1')
      expect(order[1]).toContain('/users/777.json')
      expect(order[2]).toContain('/profile.json')
      expect(order.some((u) => u.includes('tag2'))).toBe(false) // verify 성공 시 clearCache로 구 계정 대기열 취소
    } finally {
      vi.useRealTimers()
    }
  })

  it('새 호버 wiki()가 오면 시작되지 않은 이전 대기열을 취소하고 캐시를 오염시키지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const requested: string[] = []
      let releaseFirst!: () => void
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r
      })
      let firstStartedResolve!: () => void
      const firstStarted = new Promise<void>((r) => {
        firstStartedResolve = r
      })

      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: async (url) => {
          requested.push(url)
          if (url.includes('search[name]=tag1')) {
            firstStartedResolve()
            await firstGate
          }
          const match = /search\[name\]=([^&]+)/.exec(url)
          return json([{ name: match?.[1] ?? 'x', category: 0, post_count: 1 }])
        }
      })

      const p1 = client.wiki('tag1', auth, null)
      await firstStarted
      const p2 = client.wiki('tag2', auth, null)
      // tag2가 대기 중인 상태에서 tag3 요청 -> tag2 즉시 취소
      const p3 = client.wiki('tag3', auth, null)

      releaseFirst()
      await vi.advanceTimersByTimeAsync(3000)
      const [r1, r2, r3] = await Promise.all([p1, p2, p3])
      expect('info' in r1 && r1.info.tag).toBe('tag1')
      expect('error' in r2).toBe(true)
      expect('info' in r3 && r3.info.tag).toBe('tag3')
      expect(requested.some((u) => u.includes('tag2'))).toBe(false)

      // 취소된 tag2는 캐시에 남지 않아 나중에 다시 조회하면 정상 동작한다
      const p2Retry = client.wiki('tag2', auth, null)
      await vi.advanceTimersByTimeAsync(2000)
      const r2Retry = await p2Retry
      expect('info' in r2Retry && r2Retry.info.tag).toBe('tag2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('AbortSignal과 cancelPendingWiki로 대기/진행 중 조회를 취소한다', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      let fetchAborted = false
      let fetchCount = 0
      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: (_url, init) => {
          fetchCount++
          return new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              fetchAborted = true
              reject(new DOMException('Aborted', 'AbortError'))
            })
          })
        }
      })

      const p = client.wiki('tag1', auth, null, false, controller.signal)
      await Promise.resolve()
      await Promise.resolve()
      controller.abort()
      const res = await p
      expect(fetchAborted).toBe(true)
      expect(res).toEqual({ error: 'network' })

      // 대기열에 있는 동안 cancelPendingWiki(tag)를 부르면 fetch를 보내지 않고 즉시 취소된다
      const countBeforeQueued = fetchCount
      const p2 = client.wiki('tag2', auth, null)
      await Promise.resolve()
      await Promise.resolve()
      client.cancelPendingWiki('tag2')
      const res2 = await p2
      expect(fetchCount).toBe(countBeforeQueued)
      expect(res2).toEqual({ error: 'network' })

      // 1초 간격이 지난 뒤 진행 중인 조회도 cancelPendingWiki(tag)로 중단된다
      await vi.advanceTimersByTimeAsync(1100)
      fetchAborted = false
      const p3 = client.wiki('tag3', auth, null)
      await Promise.resolve()
      await Promise.resolve()
      client.cancelPendingWiki('tag3')
      const res3 = await p3
      expect(fetchAborted).toBe(true)
      expect(res3).toEqual({ error: 'network' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clearCache() 이전에 시작한 응답이 늦게 끝나도 새 캐시를 오염시키지 않는다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      let resolveFirst!: (res: Response) => void
      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: async () => {
          calls++
          if (calls === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirst = resolve
            })
          }
          return json([
            { name: 'tag1', category: 0, wiki_page: { title: 'tag1', body: 'Fresh body.' } }
          ])
        }
      })

      const stale = client.wiki('tag1', auth, null)
      await Promise.resolve()
      await Promise.resolve()
      client.clearCache()
      // clearCache 후 예전 fetch가 (abort 무시하고) 예전 응답으로 resolve되더라도 캐시를 건드리지 않는다
      resolveFirst(
        json([{ name: 'tag1', category: 0, wiki_page: { title: 'tag1', body: 'Stale body.' } }])
      )
      await stale

      await vi.advanceTimersByTimeAsync(1500)
      const fresh = await client.wiki('tag1', auth, null)
      expect('info' in fresh && fresh.info.summary).toBe('Fresh body.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('translationFailed 응답은 6시간 캐시하지 않고, refresh=true는 번역 캐시도 우회한다', async () => {
    vi.useFakeTimers()
    try {
      let translateCalls = 0
      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: async (url) => {
          if (url.includes('/tags.json')) {
            return json([
              {
                name: 'long_hair',
                category: 0,
                wiki_page: { title: 'long_hair', body: 'Long hair.' }
              }
            ])
          }
          translateCalls++
          if (translateCalls === 1) return new Response('down', { status: 503 })
          return json([[[`번역 ${translateCalls}`, 'Long hair.']]])
        }
      })

      const first = await client.wiki('long hair', auth, 'ko')
      expect('info' in first && first.info.translationFailed).toBe(true)

      // 5분(ERROR_TTL_MS) 경과 후에는 6시간을 기다리지 않고 다시 시도한다
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000)
      const second = await client.wiki('long hair', auth, 'ko')
      expect('info' in second && second.info.translated).toBe('번역 2')
      expect('info' in second && second.info.translationFailed).toBe(false)

      // refresh=true는 번역 캐시도 건너뛰고 새로 번역한다
      await vi.advanceTimersByTimeAsync(1500)
      const refreshed = await client.wiki('long hair', auth, 'ko', true)
      expect('info' in refreshed && refreshed.info.translated).toBe('번역 3')
    } finally {
      vi.useRealTimers()
    }
  })

  it('Retry-After는 5분으로 상한을 두고, 502/503/504 HTML은 challenge가 아니라 http 오류로 분류한다', async () => {
    vi.useFakeTimers()
    try {
      let mode: '502' | 'cf' | '429' | 'ok' = '502'
      const client = createDanbooruClient({
        version: () => '1.0.0',
        findTag,
        fetch: async () => {
          if (mode === '502') {
            return new Response('<html>502 Bad Gateway</html>', {
              status: 502,
              headers: { 'content-type': 'text/html' }
            })
          }
          if (mode === 'cf') {
            return new Response('<html>Just a moment...</html>', {
              status: 503,
              headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }
            })
          }
          if (mode === '429') {
            return new Response('{}', {
              status: 429,
              headers: { 'content-type': 'application/json', 'retry-after': '86400' }
            })
          }
          return json([{ name: 'tag3', category: 0, post_count: 5 }])
        }
      })

      expect(await client.wiki('tag1', auth, null)).toEqual({ error: 'http', status: 502 })

      await vi.advanceTimersByTimeAsync(1100)
      mode = 'cf'
      expect(await client.wiki('tag2', auth, null)).toEqual({ error: 'challenge', status: 503 })

      await vi.advanceTimersByTimeAsync(1100)
      mode = '429'
      expect(await client.wiki('tag3', auth, null)).toEqual({ error: 'rateLimited', status: 429 })

      // 4분 59초에는 아직 차단 중
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000 + 59_000)
      mode = 'ok'
      expect(await client.wiki('tag3', auth, null)).toEqual({ error: 'rateLimited', status: 429 })

      // 5분 상한이 지나면 Retry-After: 86400이어도 다시 요청 가능
      await vi.advanceTimersByTimeAsync(2000)
      const recovered = await client.wiki('tag3', auth, null)
      expect('info' in recovered && recovered.info.tag).toBe('tag3')
    } finally {
      vi.useRealTimers()
    }
  })
})
