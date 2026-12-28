import { registerBackupHandlers } from './backup'
import { registerCharacterHandlers } from './characters'
import { registerDanbooruHandlers } from './danbooru'
import { registerFragmentHandlers } from './fragments'
import { registerImageHandlers } from './images'
import { registerLibraryHandlers } from './library'
import { registerNaiHandlers } from './nai'
import { registerPromptPresetHandlers } from './prompt-presets'
import { registerQueueHandlers } from './queue'
import { registerRefHandlers } from './refs'
import { registerSceneHandlers } from './scenes'
import { registerSettingsHandlers } from './settings'
import { registerSystemHandlers } from './system'
import type { IpcContext } from './types'
import { registerWindowHandlers } from './window'

export { broadcast } from './broadcast'

export function registerIpcHandlers(ctx: IpcContext): void {
  registerSystemHandlers(ctx)
  registerDanbooruHandlers()
  registerNaiHandlers()
  registerSceneHandlers()
  registerImageHandlers()
  registerLibraryHandlers()
  registerSettingsHandlers()
  registerCharacterHandlers()
  registerFragmentHandlers()
  registerRefHandlers()
  registerPromptPresetHandlers()
  registerBackupHandlers(ctx)
  registerWindowHandlers()
  // 큐 이벤트 리스너를 묶으므로 마지막에 — 검색 진행 리스너(system) 다음, 원래 등록 순서 유지
  registerQueueHandlers(ctx)
}
