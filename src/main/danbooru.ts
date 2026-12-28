/** 데스크톱 앱의 단부루 태그 위키: 암호화 저장한 계정과 앱 언어로 클라이언트를 부른다 */
import { app } from 'electron'
import { findTag } from './tags'
import {
  deleteDanbooruCredentials,
  getDanbooruCredentials,
  getSetting,
  setDanbooruCredentials
} from './db/settings'
import { createDanbooruClient, type DanbooruClient, type FetchLike } from './danbooru-client'
import {
  DANBOORU_WIKI_LANGUAGE_KEY,
  resolveWikiLanguage,
  type DanbooruAccountInfo,
  type DanbooruFailure,
  type DanbooruWikiResult
} from '../shared/danbooru-wiki'

function newClient(fetch?: FetchLike): DanbooruClient {
  return createDanbooruClient({ version: () => app.getVersion(), findTag, fetch })
}

let client = newClient()

export function getDanbooruAccount(): DanbooruAccountInfo | null {
  const credentials = getDanbooruCredentials()
  return credentials ? { username: credentials.username, userId: credentials.userId } : null
}

/** 숫자 ID·API 키로 계정을 확인하고 (계정 이름과 함께) 저장한다 */
export async function connectDanbooruAccount(
  userIdInput: string,
  apiKey: string
): Promise<{ account: DanbooruAccountInfo } | DanbooruFailure> {
  const result = await client.verify(userIdInput, apiKey)
  if ('error' in result) return result
  setDanbooruCredentials(result.credentials)
  const { username: name, userId } = result.credentials
  return { account: { username: name, userId } }
}

export function disconnectDanbooruAccount(): void {
  deleteDanbooruCredentials()
  client.clearCache()
}

export function cancelDanbooruWiki(rawTag?: string): void {
  client.cancelPendingWiki(rawTag)
}

/** 태그 하나의 위키 요약. refresh면 캐시를 건너뛴다 */
export function getDanbooruWiki(rawTag: string, refresh = false): Promise<DanbooruWikiResult> {
  return client.wiki(
    rawTag,
    getDanbooruCredentials(),
    resolveWikiLanguage(getSetting(DANBOORU_WIKI_LANGUAGE_KEY), getSetting('ui_language')),
    refresh
  )
}

/** 테스트 전용: fetch 교체와 상태 초기화 */
export function __resetDanbooruForTests(next?: FetchLike): void {
  client = newClient(next)
}
