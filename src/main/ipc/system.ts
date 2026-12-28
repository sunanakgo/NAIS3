import { app } from 'electron'
import { removeComments } from '../../shared/nai-presets'
import { getDb, getDbPath } from '../db'
import { processWildcards } from '../fragments/processor'
import { fragmentSource } from '../fragments/repo'
import { countPromptTokens } from '../nai/token-counter'
import {
  getSearchIndexStatus,
  isSearchAvailable,
  setSearchProgressListener
} from '../search/indexer'
import { searchFacets } from '../search/query'
import { findTag, searchTags } from '../tags'
import { getUpdateChannel, setUpdateChannel, startUpdateDownload } from '../updater'
import { broadcast } from './broadcast'
import { handle } from './handle'
import type { IpcContext } from './types'

export function registerSystemHandlers(ctx: IpcContext): void {
  handle('db:status', () => ({ version: ctx.dbVersion, path: getDbPath() }))
  handle('app:version', () => ({ version: app.getVersion() }))

  handle('search:facets', ({ scope }) =>
    isSearchAvailable() ? searchFacets(getDb(), scope) : { models: [], kinds: [], topArtists: [] }
  )
  handle('search:indexStatus', () => getSearchIndexStatus())
  setSearchProgressListener((status) => broadcast('search:indexProgress', status))

  handle('update:start', () => {
    startUpdateDownload()
  })
  handle('update:getChannel', () => ({ channel: getUpdateChannel() }))
  handle('update:setChannel', ({ channel }) => {
    // 렌더러 값은 그대로 믿지 않는다 — 알 수 없는 값은 정식
    setUpdateChannel(channel === 'nightly' ? 'nightly' : 'stable')
  })

  handle('tags:search', async ({ query, limit, exact }) => {
    if (exact) {
      const hit = await findTag(query)
      return { items: hit ? [hit] : [] }
    }
    return { items: await searchTags(query, limit) }
  })
  handle('tokens:count', async ({ texts, model }) => {
    // 토큰 수는 실제 전송본 기준 — 조각(<이름>)·주석을 치환/제거한 결과로 센다.
    // rng 고정(항상 첫 줄)이라 결정적이고, peek이라 <*이름> 순차 카운터를 소모하지 않는다.
    const src = fragmentSource()
    const processed = texts.map((text) =>
      processWildcards(removeComments(text), src, () => 0, true)
    )
    return {
      counts: await countPromptTokens(processed, model)
    }
  })
}
