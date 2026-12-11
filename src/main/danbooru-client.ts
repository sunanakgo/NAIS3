/**
 * 단부루 태그 위키 클라이언트 (Electron 없이 동작 — 데스크톱 메인과 브라우저 개발 게이트웨이가 같이 쓴다).
 *
 * 레이트 리밋·봇 차단 대비:
 * - 사용자의 단부루 계정(숫자 ID + API 키)이 있어야만 요청한다. 단부루의 Cloudflare 규칙은
 *   User-Agent에 `user #<숫자 ID>`가 없는 API 요청을 막으므로, 연결 확인을 포함한 모든 요청에
 *   `User-Agent: NAIS3/x (user #id)`를 붙인다. 계정 이름(Basic 인증에 필요)은 ID로 받아 온다.
 * - 요청은 하나씩, 최소 1초 간격 (danbooru-uploader와 같은 간격).
 * - 로컬 태그 목록에 없는 이름은 묻지 않는다. 결과·실패는 메모리에 캐시하고 같은
 *   태그의 동시 요청은 하나로 합친다.
 * - 429면 Retry-After 동안 모든 요청을 멈춘다.
 */
import {
  DANBOORU_SITE,
  categoryName,
  parseDTextWiki,
  parseGoogleTranslate,
  toDanbooruTagName,
  wikiPageUrl,
  type DanbooruErrorCode,
  type DanbooruFailure,
  type DanbooruWikiInfo,
  type DanbooruWikiResult,
  parseDanbooruUserId
} from '../shared/danbooru-wiki'

const REQUEST_INTERVAL_MS = 1000
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_RETRY_AFTER_MS = 60_000
const HIT_TTL_MS = 6 * 60 * 60 * 1000
const ERROR_TTL_MS = 5 * 60 * 1000
const CACHE_LIMIT = 500

const TAG_FIELDS =
  'name,category,post_count,wiki_page[title,body,other_names,is_deleted],antecedent_alias[consequent_name]'

export interface DanbooruCredentials {
  username: string
  apiKey: string
  userId: number
}

/** 요청 하나에 붙일 신원. username·apiKey가 없으면 인증 없이 보낸다 (User-Agent의 ID는 늘 붙인다) */
type RequestAuth = { userId: number; username?: string; apiKey?: string }

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface DanbooruClientOptions {
  /** User-Agent에 넣을 앱 버전 */
  version: () => string
  /** 로컬 태그 목록에서 정확히 같은 이름 (공백 표기). 없으면 null */
  findTag: (name: string) => Promise<{ type: string; count: number } | null>
  fetch?: FetchLike
}

export interface DanbooruClient {
  /**
   * 숫자 ID로 계정 이름을 받아 온 뒤(/users/<id>.json), 그 이름과 API 키를
   * /profile.json으로 확인해 돌려준다
   */
  verify(
    userIdInput: string,
    apiKey: string
  ): Promise<{ credentials: DanbooruCredentials } | DanbooruFailure>
  /** 태그 하나의 위키 요약. lang이 있으면 번역, refresh면 캐시를 건너뛴다 */
  wiki(
    rawTag: string,
    auth: DanbooruCredentials | null,
    lang: string | null,
    refresh?: boolean
  ): Promise<DanbooruWikiResult>
  clearCache(): void
}

export class DanbooruError extends Error {
  constructor(
    readonly code: DanbooruErrorCode,
    readonly status?: number,
    /** 단부루가 오류 JSON의 message로 돌려준 설명 */
    readonly detail?: string
  ) {
    super(status ? `${code} (HTTP ${status})` : code)
  }
}

interface TagRow {
  name?: unknown
  category?: unknown
  post_count?: unknown
  wiki_page?: {
    title?: unknown
    body?: unknown
    other_names?: unknown
    is_deleted?: unknown
  } | null
  antecedent_alias?: { consequent_name?: unknown } | null
}

type CacheEntry = { expires: number; value: Promise<DanbooruWikiResult> }

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function authHeader(username: string, apiKey: string): string {
  return `Basic ${Buffer.from(`${username}:${apiKey}`, 'utf-8').toString('base64')}`
}

function isChallenge(response: Response): boolean {
  if (response.headers.get('cf-mitigated')) return true
  const type = response.headers.get('content-type') ?? ''
  return !type.includes('json')
}

const MAX_DETAIL_LENGTH = 200

/** 오류 응답 JSON의 message (`{ success: false, error, message }`). 없으면 undefined */
async function errorDetail(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { message?: unknown } | null
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    return message ? message.slice(0, MAX_DETAIL_LENGTH) : undefined
  } catch {
    return undefined
  }
}

function toErrorResult(error: unknown): DanbooruFailure {
  if (!(error instanceof DanbooruError)) return { error: 'network' }
  const result: DanbooruFailure = { error: error.code }
  if (error.status) result.status = error.status
  if (error.detail) result.message = error.detail
  return result
}

export function createDanbooruClient(options: DanbooruClientOptions): DanbooruClient {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init))
  let queue: Promise<unknown> = Promise.resolve()
  let lastRequestAt = 0
  let blockedUntil = 0
  const cache = new Map<string, CacheEntry>()
  const translations = new Map<string, Promise<string>>()

  function userAgent(userId: number): string {
    let version = '0'
    try {
      version = options.version()
    } catch {
      // 테스트 환경
    }
    return `NAIS3/${version} (user #${userId})`
  }

  /** 큐에 넣어 한 번에 하나씩, 1초 간격으로 보낸다 */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const now = Date.now()
      if (now < blockedUntil) throw new DanbooruError('rateLimited', 429)
      const wait = lastRequestAt + REQUEST_INTERVAL_MS - now
      if (wait > 0) await sleep(wait)
      try {
        return await task()
      } finally {
        lastRequestAt = Date.now()
      }
    })
    queue = run.catch(() => undefined)
    return run
  }

  async function getJson(path: string, auth: RequestAuth): Promise<unknown> {
    return enqueue(async () => {
      let response: Response
      try {
        response = await fetchImpl(`${DANBOORU_SITE}${path}`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': userAgent(auth.userId),
            ...(auth.username && auth.apiKey
              ? { Authorization: authHeader(auth.username, auth.apiKey) }
              : {})
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        })
      } catch {
        throw new DanbooruError('network')
      }

      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'))
        blockedUntil =
          Date.now() +
          (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_RETRY_AFTER_MS)
        throw new DanbooruError('rateLimited', 429)
      }
      if (isChallenge(response)) throw new DanbooruError('challenge', response.status)
      // 키가 틀렸는지 권한이 없는지는 응답 코드로 믿고 가릴 수 없다 — 단부루의 설명을 같이 넘긴다
      if (response.status === 401 || response.status === 403) {
        throw new DanbooruError('unauthorized', response.status, await errorDetail(response))
      }
      if (!response.ok) {
        throw new DanbooruError('http', response.status, await errorDetail(response))
      }
      try {
        return await response.json()
      } catch {
        throw new DanbooruError('challenge', response.status)
      }
    })
  }

  function remember(key: string, value: Promise<DanbooruWikiResult>, ttl: number): void {
    cache.delete(key)
    cache.set(key, { expires: Date.now() + ttl, value })
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
  }

  async function lookupTag(name: string, auth: DanbooruCredentials): Promise<TagRow | null> {
    const rows = await getJson(
      `/tags.json?search[name]=${encodeURIComponent(name)}&only=${encodeURIComponent(TAG_FIELDS)}&limit=1`,
      auth
    )
    if (!Array.isArray(rows) || rows.length === 0) return null
    return (rows as TagRow[]).find((row) => row?.name === name) ?? (rows[0] as TagRow)
  }

  async function lookupAlias(name: string, auth: DanbooruCredentials): Promise<string | null> {
    const rows = await getJson(
      `/tag_aliases.json?search[antecedent_name]=${encodeURIComponent(name)}&search[status]=active&only=consequent_name&limit=1`,
      auth
    )
    const target = Array.isArray(rows)
      ? (rows[0] as { consequent_name?: unknown })?.consequent_name
      : null
    return typeof target === 'string' && target ? target : null
  }

  async function translate(text: string, lang: string): Promise<string> {
    const key = `${lang}\n${text}`
    const cached = translations.get(key)
    if (cached) return cached

    // 비공식 Google 번역 (gtx). 막히면 원문으로 돌아간다
    const promise = (async () => {
      const response = await fetchImpl(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(lang)}&dt=t`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: `q=${encodeURIComponent(text)}`,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        }
      )
      if (!response.ok) throw new Error(`translate HTTP ${response.status}`)
      const translated = parseGoogleTranslate(await response.json())
      if (!translated) throw new Error('translate: empty result')
      return translated
    })()
    translations.set(key, promise)
    promise.catch(() => translations.delete(key))
    if (translations.size > CACHE_LIMIT)
      translations.delete(translations.keys().next().value as string)
    return promise
  }

  async function resolveWiki(
    query: string,
    local: { type: string; count: number },
    auth: DanbooruCredentials,
    lang: string | null
  ): Promise<DanbooruWikiInfo> {
    let row = await lookupTag(query, auth)
    let aliasedFrom: string | null = null

    const consequent = row?.antecedent_alias?.consequent_name
    if (typeof consequent === 'string' && consequent && consequent !== query) {
      aliasedFrom = query
      row = (await lookupTag(consequent, auth)) ?? row
    } else if (!row) {
      // 로컬 목록에는 있는데 단부루 태그로는 없다 = 별칭으로 흡수됐을 가능성
      const target = await lookupAlias(query, auth)
      if (target && target !== query) {
        aliasedFrom = query
        row = await lookupTag(target, auth)
      }
    }

    const wiki = row?.wiki_page && row.wiki_page.is_deleted !== true ? row.wiki_page : null
    const tag =
      (typeof wiki?.title === 'string' && wiki.title) ||
      (typeof row?.name === 'string' && row.name) ||
      query
    const summary = typeof wiki?.body === 'string' ? parseDTextWiki(wiki.body) : ''
    const otherNames = Array.isArray(wiki?.other_names)
      ? wiki.other_names.filter((name): name is string => typeof name === 'string' && !!name.trim())
      : []

    let translated: string | null = null
    let translationFailed = false
    if (summary && lang) {
      try {
        translated = await translate(summary, lang)
      } catch {
        translationFailed = true
      }
    }

    return {
      tag,
      aliasedFrom: aliasedFrom && aliasedFrom !== tag ? aliasedFrom : null,
      category: categoryName(row?.category) ?? (local.type || null),
      postCount: typeof row?.post_count === 'number' ? row.post_count : local.count,
      summary,
      translated,
      translationFailed,
      otherNames: otherNames.slice(0, 8),
      url: wikiPageUrl(tag)
    }
  }

  return {
    async verify(userIdInput, apiKey) {
      const userId = parseDanbooruUserId(userIdInput)
      const key = apiKey.trim()
      if (!userId) return { error: 'userNotFound' }
      if (!key) return { error: 'unauthorized' }
      try {
        // 1) 공개 사용자 정보에서 계정 이름을 받는다 — 인증 없이, User-Agent에는 처음부터 진짜 ID
        let user: { id?: unknown; name?: unknown }
        try {
          user = (await getJson(`/users/${userId}.json?only=id,name`, { userId })) as typeof user
        } catch (error) {
          if (error instanceof DanbooruError && error.code === 'http' && error.status === 404) {
            return { error: 'userNotFound', status: 404 }
          }
          throw error
        }
        if (user?.id !== userId || typeof user.name !== 'string' || !user.name) {
          return { error: 'userNotFound' }
        }

        // 2) 그 이름 + API 키가 맞는지 확인한다
        const profile = (await getJson('/profile.json?only=id,name', {
          userId,
          username: user.name,
          apiKey: key
        })) as { id?: unknown; name?: unknown }
        // 키가 다른 계정의 것이면 (이름은 맞아도) 받아들이지 않는다
        if (profile?.id !== userId) return { error: 'unauthorized' }
        cache.clear()
        return {
          credentials: {
            username: typeof profile.name === 'string' && profile.name ? profile.name : user.name,
            apiKey: key,
            userId
          }
        }
      } catch (error) {
        return toErrorResult(error)
      }
    },

    async wiki(rawTag, auth, lang, refresh = false) {
      const query = toDanbooruTagName(rawTag)
      if (!query) return { unknown: true }

      const local = await options.findTag(query.replace(/_/g, ' ')).catch(() => null)
      if (!local) return { unknown: true }
      if (!auth) return { error: 'noAccount' }

      const key = `${auth.userId}\n${lang ?? 'en'}\n${query}`
      const cached = cache.get(key)
      if (!refresh && cached && cached.expires > Date.now()) return cached.value

      const value = resolveWiki(query, local, auth, lang).then(
        (info): DanbooruWikiResult => ({ info }),
        (error: unknown): DanbooruWikiResult => toErrorResult(error)
      )
      remember(key, value, HIT_TTL_MS)
      const result = await value
      if ('error' in result) {
        // 일시적 실패는 캐시하지 않고, 나머지 실패는 짧게만 (같은 태그 위에서 마우스를 흔들어도 다시 쏘지 않도록)
        if (result.error === 'rateLimited' || result.error === 'network') cache.delete(key)
        else remember(key, value, ERROR_TTL_MS)
      }
      return result
    },

    clearCache() {
      cache.clear()
      translations.clear()
    }
  }
}
