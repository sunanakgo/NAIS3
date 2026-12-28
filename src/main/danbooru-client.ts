/**
 * 단부루 태그 위키 클라이언트 (Electron 없이 동작 — 데스크톱 메인과 브라우저 개발 게이트웨이가 같이 쓴다).
 *
 * 레이트 리밋·봇 차단 대비:
 * - 사용자의 단부루 계정(숫자 ID + API 키)이 있어야만 요청한다. 단부루의 Cloudflare 규칙은
 *   User-Agent에 `user #<숫자 ID>`가 없는 API 요청을 막으므로, 연결 확인을 포함한 모든 요청에
 *   `User-Agent: NAIS3/x (user #id)`를 붙인다. 계정 이름(Basic 인증에 필요)은 ID로 받아 온다.
 * - 요청은 하나씩, 최소 1초 간격 (danbooru-uploader와 같은 간격).
 * - 계정 확인(verify)은 대기 중인 호버 위키 요청보다 우선 처리한다.
 * - 새 호버 위키 요청이 들어오면 아직 시작되지 않은 이전 호버 대기열을 취소해 1초 슬롯을 낭비하지 않는다.
 * - 로컬 태그 목록에 없는 이름은 묻지 않는다. 결과·실패는 메모리에 캐시하고 같은
 *   태그의 동시 요청은 하나로 합친다.
 * - 429면 Retry-After(최대 5분) 동안 모든 요청을 멈춘다.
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
const MAX_RETRY_AFTER_MS = 5 * 60 * 1000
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
    apiKey: string,
    signal?: AbortSignal
  ): Promise<{ credentials: DanbooruCredentials } | DanbooruFailure>
  /** 태그 하나의 위키 요약. lang이 있으면 번역, refresh면 캐시를 건너뛴다 */
  wiki(
    rawTag: string,
    auth: DanbooruCredentials | null,
    lang: string | null,
    refresh?: boolean,
    signal?: AbortSignal
  ): Promise<DanbooruWikiResult>
  /** 대기 중이거나 진행 중인 위키 조회를 취소한다 (rawTag 생략 시 전체) */
  cancelPendingWiki(rawTag?: string): void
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

class CancelledError extends Error {
  constructor() {
    super('cancelled')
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

interface QueuedTask<T> {
  priority: 'high' | 'normal'
  signal?: AbortSignal
  run: () => Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
  detach?: () => void
}

interface ActiveWiki {
  id: number
  tag: string
  controller: AbortController
  started: boolean
}

function authHeader(username: string, apiKey: string): string {
  return `Basic ${Buffer.from(`${username}:${apiKey}`, 'utf-8').toString('base64')}`
}

function isChallenge(response: Response): boolean {
  if (response.headers.get('cf-mitigated')) return true
  // 502/503/504 등 5xx 게이트웨이 HTML 오류 페이지는 Cloudflare 챌린지가 아니라 서버 오류다
  if (response.status >= 500) return false
  const type = response.headers.get('content-type') ?? ''
  return !type.includes('json')
}

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

function combinedTimeoutSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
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
  const pendingTasks: QueuedTask<unknown>[] = []
  let draining = false
  let waitTimer: ReturnType<typeof setTimeout> | null = null
  let waitResolve: (() => void) | null = null
  let lastRequestAt = 0
  let blockedUntil = 0
  let cacheGeneration = 0
  const cache = new Map<string, CacheEntry>()
  const translations = new Map<string, Promise<string>>()
  const activeWikis = new Map<number, ActiveWiki>()
  let nextWikiId = 1

  function userAgent(userId: number): string {
    let version = '0'
    try {
      version = options.version()
    } catch {
      // 테스트 환경
    }
    return `NAIS3/${version} (user #${userId})`
  }

  function wakeWaiter(): void {
    if (waitTimer) {
      clearTimeout(waitTimer)
      waitTimer = null
    }
    if (waitResolve) {
      const resolve = waitResolve
      waitResolve = null
      resolve()
    }
  }

  function sleepInterruptible(ms: number): Promise<void> {
    return new Promise((resolve) => {
      waitResolve = resolve
      waitTimer = setTimeout(() => {
        waitTimer = null
        waitResolve = null
        resolve()
      }, ms)
    })
  }

  function popNextTask(): QueuedTask<unknown> | undefined {
    const highIndex = pendingTasks.findIndex((task) => task.priority === 'high')
    const index = highIndex !== -1 ? highIndex : 0
    const [task] = pendingTasks.splice(index, 1)
    task?.detach?.()
    return task
  }

  async function drain(): Promise<void> {
    if (draining) return
    draining = true
    try {
      while (pendingTasks.length > 0) {
        const now = Date.now()
        if (now < blockedUntil) {
          const task = popNextTask()
          if (!task) break
          task.reject(new DanbooruError('rateLimited', 429))
          continue
        }
        const wait = lastRequestAt + REQUEST_INTERVAL_MS - now
        if (wait > 0) {
          await sleepInterruptible(wait)
          continue
        }
        const task = popNextTask()
        if (!task) break
        if (task.signal?.aborted) {
          task.reject(new CancelledError())
          continue
        }
        if (Date.now() < blockedUntil) {
          task.reject(new DanbooruError('rateLimited', 429))
          continue
        }
        try {
          const value = await task.run()
          task.resolve(value)
        } catch (error) {
          task.reject(error)
        } finally {
          lastRequestAt = Date.now()
        }
      }
    } finally {
      draining = false
      if (pendingTasks.length > 0) void drain()
    }
  }

  /** 우선순위 큐에 넣어 한 번에 하나씩, 1초 간격으로 보낸다 (high = verify 우선) */
  function enqueue<T>(
    run: () => Promise<T>,
    opts: { priority: 'high' | 'normal'; signal?: AbortSignal }
  ): Promise<T> {
    if (opts.signal?.aborted) return Promise.reject(new CancelledError())
    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = {
        priority: opts.priority,
        signal: opts.signal,
        run,
        resolve,
        reject
      }
      if (opts.signal) {
        const onAbort = (): void => {
          const idx = pendingTasks.indexOf(task as QueuedTask<unknown>)
          if (idx !== -1) {
            pendingTasks.splice(idx, 1)
            if (pendingTasks.length === 0) wakeWaiter()
            reject(new CancelledError())
          }
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
        task.detach = () => opts.signal?.removeEventListener('abort', onAbort)
      }
      pendingTasks.push(task as QueuedTask<unknown>)
      void drain()
    })
  }

  async function getJson(
    path: string,
    auth: RequestAuth,
    opts: { priority: 'high' | 'normal'; signal?: AbortSignal; onStart?: () => void }
  ): Promise<unknown> {
    return enqueue(
      async () => {
        if (opts.signal?.aborted) throw new CancelledError()
        opts.onStart?.()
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
            signal: combinedTimeoutSignal(opts.signal)
          })
        } catch {
          if (opts.signal?.aborted) throw new CancelledError()
          throw new DanbooruError('network')
        }

        if (response.status === 429) {
          const seconds = Number(response.headers.get('retry-after'))
          const retryMs =
            Number.isFinite(seconds) && seconds > 0
              ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
              : DEFAULT_RETRY_AFTER_MS
          blockedUntil = Date.now() + retryMs
          cancelBody(response)
          throw new DanbooruError('rateLimited', 429)
        }
        if (isChallenge(response)) {
          cancelBody(response)
          throw new DanbooruError('challenge', response.status)
        }
        // 키가 틀렸는지 권한이 없는지는 응답 코드로 믿고 가릴 수 없다 — 단부루의 설명을 같이 넘긴다
        if (response.status === 401 || response.status === 403) {
          const detail = await errorDetail(response)
          if (opts.signal?.aborted) throw new CancelledError()
          throw new DanbooruError('unauthorized', response.status, detail)
        }
        if (!response.ok) {
          const detail = await errorDetail(response)
          if (opts.signal?.aborted) throw new CancelledError()
          throw new DanbooruError('http', response.status, detail)
        }
        try {
          return await response.json()
        } catch {
          if (opts.signal?.aborted) throw new CancelledError()
          throw new DanbooruError('challenge', response.status)
        }
      },
      { priority: opts.priority, signal: opts.signal }
    )
  }

  function remember(
    key: string,
    value: Promise<DanbooruWikiResult>,
    ttl: number,
    gen: number
  ): void {
    if (gen !== cacheGeneration) return
    cache.delete(key)
    cache.set(key, { expires: Date.now() + ttl, value })
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
  }

  function supersedeQueuedWikis(): void {
    for (const active of activeWikis.values()) {
      if (!active.started) active.controller.abort()
    }
  }

  function cancelPendingWiki(rawTag?: string): void {
    if (rawTag !== undefined) {
      const query = toDanbooruTagName(rawTag)
      if (!query) return
      for (const active of activeWikis.values()) {
        if (active.tag === query) active.controller.abort()
      }
      return
    }
    for (const active of activeWikis.values()) {
      active.controller.abort()
    }
  }

  function clearCache(): void {
    cacheGeneration++
    cache.clear()
    translations.clear()
    cancelPendingWiki()
  }

  async function lookupTag(
    name: string,
    auth: DanbooruCredentials,
    signal: AbortSignal,
    onStart: () => void
  ): Promise<TagRow | null> {
    const rows = await getJson(
      `/tags.json?search[name]=${encodeURIComponent(name)}&only=${encodeURIComponent(TAG_FIELDS)}&limit=1`,
      auth,
      { priority: 'normal', signal, onStart }
    )
    if (!Array.isArray(rows) || rows.length === 0) return null
    return (rows as TagRow[]).find((row) => row?.name === name) ?? (rows[0] as TagRow)
  }

  async function lookupAlias(
    name: string,
    auth: DanbooruCredentials,
    signal: AbortSignal,
    onStart: () => void
  ): Promise<string | null> {
    const rows = await getJson(
      `/tag_aliases.json?search[antecedent_name]=${encodeURIComponent(name)}&search[status]=active&only=consequent_name&limit=1`,
      auth,
      { priority: 'normal', signal, onStart }
    )
    const target = Array.isArray(rows)
      ? (rows[0] as { consequent_name?: unknown })?.consequent_name
      : null
    return typeof target === 'string' && target ? target : null
  }

  async function translate(
    text: string,
    lang: string,
    refresh: boolean,
    signal?: AbortSignal
  ): Promise<string> {
    if (signal?.aborted) throw new CancelledError()
    const key = `${lang}\n${text}`
    if (!refresh) {
      const cached = translations.get(key)
      if (cached) return cached
    }

    const gen = cacheGeneration
    // 비공식 Google 번역 (gtx). 막히면 원문으로 돌아간다
    const promise = (async () => {
      const response = await fetchImpl(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(lang)}&dt=t`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: `q=${encodeURIComponent(text)}`,
          signal: combinedTimeoutSignal(signal)
        }
      )
      if (!response.ok) {
        cancelBody(response)
        throw new Error(`translate HTTP ${response.status}`)
      }
      const translated = parseGoogleTranslate(await response.json())
      if (!translated) throw new Error('translate: empty result')
      return translated
    })()

    if (gen === cacheGeneration) {
      translations.delete(key)
      translations.set(key, promise)
      while (translations.size > CACHE_LIMIT) {
        translations.delete(translations.keys().next().value as string)
      }
    }
    promise.catch(() => {
      if (gen === cacheGeneration && translations.get(key) === promise) {
        translations.delete(key)
      }
    })
    return promise
  }

  async function resolveWiki(
    query: string,
    local: { type: string; count: number },
    auth: DanbooruCredentials,
    lang: string | null,
    refresh: boolean,
    signal: AbortSignal,
    onStart: () => void
  ): Promise<DanbooruWikiInfo> {
    let row = await lookupTag(query, auth, signal, onStart)
    let aliasedFrom: string | null = null

    const consequent = row?.antecedent_alias?.consequent_name
    if (typeof consequent === 'string' && consequent && consequent !== query) {
      aliasedFrom = query
      row = (await lookupTag(consequent, auth, signal, onStart)) ?? row
    } else if (!row) {
      // 로컬 목록에는 있는데 단부루 태그로는 없다 = 별칭으로 흡수됐을 가능성
      const target = await lookupAlias(query, auth, signal, onStart)
      if (target && target !== query) {
        aliasedFrom = query
        row = await lookupTag(target, auth, signal, onStart)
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
        translated = await translate(summary, lang, refresh, signal)
      } catch (error) {
        if (signal.aborted || error instanceof CancelledError) throw new CancelledError()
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
    async verify(userIdInput, apiKey, signal) {
      const userId = parseDanbooruUserId(userIdInput)
      const key = apiKey.trim()
      if (!userId) return { error: 'userNotFound' }
      if (!key) return { error: 'unauthorized' }
      if (signal?.aborted) return { error: 'network' }
      try {
        // 1) 공개 사용자 정보에서 계정 이름을 받는다 — 인증 없이, User-Agent에는 처음부터 진짜 ID
        let user: { id?: unknown; name?: unknown }
        try {
          user = (await getJson(
            `/users/${userId}.json?only=id,name`,
            { userId },
            { priority: 'high', signal }
          )) as typeof user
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
        const profile = (await getJson(
          '/profile.json?only=id,name',
          {
            userId,
            username: user.name,
            apiKey: key
          },
          { priority: 'high', signal }
        )) as { id?: unknown; name?: unknown }
        // 키가 다른 계정의 것이면 (이름은 맞아도) 받아들이지 않는다
        if (profile?.id !== userId) return { error: 'unauthorized' }
        clearCache()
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

    async wiki(rawTag, auth, lang, refresh = false, signal) {
      const query = toDanbooruTagName(rawTag)
      if (!query) return { unknown: true }
      if (signal?.aborted) return { error: 'network' }

      const local = await options.findTag(query.replace(/_/g, ' ')).catch(() => null)
      if (!local) return { unknown: true }
      if (!auth) return { error: 'noAccount' }
      if (signal?.aborted) return { error: 'network' }

      const key = `${auth.userId}\n${lang ?? 'en'}\n${query}`
      const cached = cache.get(key)
      if (!refresh && cached && cached.expires > Date.now()) return cached.value

      // 새 위키 조회가 왔으면 아직 시작되지 않은 이전 호버 대기열을 버린다
      supersedeQueuedWikis()

      const gen = cacheGeneration
      const controller = new AbortController()
      const wikiId = nextWikiId++
      const active: ActiveWiki = { id: wikiId, tag: query, controller, started: false }
      activeWikis.set(wikiId, active)

      const onExternalAbort = (): void => controller.abort()
      signal?.addEventListener('abort', onExternalAbort, { once: true })

      const value = resolveWiki(query, local, auth, lang, refresh, controller.signal, () => {
        active.started = true
      })
        .then(
          (info): DanbooruWikiResult => ({ info }),
          (error: unknown): DanbooruWikiResult => toErrorResult(error)
        )
        .finally(() => {
          activeWikis.delete(wikiId)
          signal?.removeEventListener('abort', onExternalAbort)
        })

      remember(key, value, HIT_TTL_MS, gen)
      const result = await value
      const stillCurrent = gen === cacheGeneration && cache.get(key)?.value === value
      if (stillCurrent) {
        if (controller.signal.aborted) {
          cache.delete(key)
        } else if ('error' in result) {
          // 일시적 실패는 캐시하지 않고, 나머지 실패는 짧게만 (같은 태그 위에서 마우스를 흔들어도 다시 쏘지 않도록)
          if (result.error === 'rateLimited' || result.error === 'network') cache.delete(key)
          else remember(key, value, ERROR_TTL_MS, gen)
        } else if ('info' in result && result.info.translationFailed) {
          // 번역만 실패한 응답은 6시간 캐시하지 않고 짧게만 캐시해 재시도가 가능하게 한다
          remember(key, value, ERROR_TTL_MS, gen)
        }
      }
      return result
    },

    cancelPendingWiki,
    clearCache
  }
}
