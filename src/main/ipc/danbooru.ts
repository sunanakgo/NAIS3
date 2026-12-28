import {
  cancelDanbooruWiki,
  connectDanbooruAccount,
  disconnectDanbooruAccount,
  getDanbooruAccount,
  getDanbooruWiki
} from '../danbooru'
import { handle } from './handle'

export function registerDanbooruHandlers(): void {
  handle('danbooru:getAccount', () => ({ account: getDanbooruAccount() }))
  handle('danbooru:setAccount', ({ userId, apiKey }) => connectDanbooruAccount(userId, apiKey))
  handle('danbooru:clearAccount', () => {
    disconnectDanbooruAccount()
  })
  handle('danbooru:wiki', ({ tag, refresh }) => getDanbooruWiki(tag, refresh))
  handle('danbooru:cancelWiki', (req) => {
    cancelDanbooruWiki(req?.tag)
  })
}
