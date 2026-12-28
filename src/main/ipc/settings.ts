import { BrowserWindow } from 'electron'
import { getSetting, setSetting } from '../db/settings'
import { showOpenDialog } from '../dialogs'
import { imagesRoot, scenesRoot } from '../images/storage'
import { t } from '../i18n'
import { handle } from './handle'

export function registerSettingsHandlers(): void {
  handle('settings:get', ({ key }) => ({ value: getSetting(key) }))
  handle('settings:set', ({ key, value }) => {
    setSetting(key, value)
  })

  const saveDirKey = (target?: 'main' | 'scene'): string =>
    target === 'scene' ? 'scene_save_dir' : 'save_dir'
  const saveDirOf = (target?: 'main' | 'scene'): string =>
    target === 'scene' ? scenesRoot() : imagesRoot()

  handle('settings:getSaveDir', (req) => {
    const target = req?.target
    return {
      dir: saveDirOf(target),
      isDefault: !getSetting(saveDirKey(target))?.trim()
    }
  })
  handle('settings:pickSaveDir', async (req) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await showOpenDialog(win, {
      title: req?.target === 'scene' ? t('ui.chooseSceneSaveFolder') : t('ui.chooseSaveFolder'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return { dir: null }
    setSetting(saveDirKey(req?.target), result.filePaths[0])
    return { dir: result.filePaths[0] }
  })
  handle('settings:resetSaveDir', (req) => {
    setSetting(saveDirKey(req?.target), '')
    return { dir: saveDirOf(req?.target) }
  })
}
