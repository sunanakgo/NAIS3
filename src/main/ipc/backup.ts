import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import { exportLegacyJson, exportNais, importLegacyJson, importNais } from '../backup/repo'
import { hasZipSignature } from '../backup/archive'
import { importNais2 } from '../backup/nais2'
import {
  dismissRecoveryNotice,
  findRecoveryNotice,
  listRecoverableBackups,
  restoreRecoverableBackup
} from '../backup/recovery'
import { snapshotBeforeImport } from '../db'
import { showOpenDialog, showSaveDialog } from '../dialogs'
import { t } from '../i18n'
import { startSearchBackfill } from '../search/indexer'
import { handle } from './handle'
import type { IpcContext } from './types'

function localDateStamp(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function registerBackupHandlers(ctx: IpcContext): void {
  handle('backup:export', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const stamp = localDateStamp()
    const result = await showSaveDialog(win, {
      title: t('ui.exportData'),
      defaultPath: `NAIS3-backup-${stamp}.nais`,
      filters: [{ name: t('ui.naisBackup'), extensions: ['nais'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    try {
      const { skippedFiles } = await exportNais(result.filePath, app.getVersion())
      return { saved: true, skippedFiles }
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  handle('backup:exportLegacy', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await showSaveDialog(win, {
      title: t('ui.exportLegacyJson'),
      defaultPath: `NAIS3-backup-${localDateStamp()}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    try {
      writeFileSync(result.filePath, JSON.stringify(exportLegacyJson()))
      return { saved: true }
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  handle('backup:import', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await showOpenDialog(win, {
      title: t('ui.importArchiveOrLegacyBackup'),
      filters: [{ name: t('ui.naisBackup'), extensions: ['nais', 'json'] }],
      properties: ['openFile']
    })
    if (result.canceled || !result.filePaths[0]) return { canceled: true as const }
    // 가져오기는 대상 테이블을 비우고 다시 채운다 — 직전 상태를 남기지 못하면 아무것도 바꾸지 않는다
    const options = {
      beforeReplace: (): void => {
        try {
          snapshotBeforeImport()
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(t('ui.importSnapshotFailed', reason))
        }
      }
    }
    try {
      const input = readFileSync(result.filePaths[0])
      if (hasZipSignature(input)) {
        const { imported } = await importNais(input, options)
        return { summary: t('ui.naisArchiveRestored', imported), needsPromptReload: true }
      }

      const data = JSON.parse(input.toString('utf-8')) as Record<string, unknown>
      // 포맷 감지: NAIS3는 _app='NAIS3', NAIS2는 nais2-* 키
      if (data._app === 'NAIS3') {
        const { imported, skippedFiles } = importLegacyJson(data, options)
        const skipped = skippedFiles ? t('ui.backupMissingImagesSkipped', skippedFiles) : ''
        return {
          summary: t('ui.nais3JsonRestored', imported, skipped),
          needsPromptReload: true
        }
      }
      if (Object.keys(data).some((k) => k.startsWith('nais2-'))) {
        const r = importNais2(data, options)
        const parts = [
          r.characters ? t('ui.characterValue', r.characters) : '',
          r.presets ? t('ui.valuePresets', r.presets) : '',
          r.fragments ? t('ui.valueFragments', r.fragments) : '',
          r.scenes ? t('ui.valueScenes', r.scenes) : '',
          r.prompt ? t('ui.prompt') : ''
        ].filter(Boolean)
        return {
          summary: parts.length
            ? t('ui.importedValueFromNais2', parts.join(' · '))
            : t('ui.nothingToImport'),
          needsPromptReload: r.prompt
        }
      }
      return { error: t('ui.unknownBackupFormat') }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    } finally {
      // 복원된 기록·라이브러리 행은 색인이 없다 (복원 전 행의 색인은 삭제 트리거가 지웠다)
      startSearchBackfill()
    }
  })
  handle('backup:listRecoverable', () => {
    try {
      return listRecoverableBackups()
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })
  // 부가 안내라 실패해도 시작을 방해하지 않는다 — 설정의 백업 목록에서 다시 볼 수 있다
  handle('backup:recoveryNotice', () => {
    try {
      return { backup: findRecoveryNotice() }
    } catch (e) {
      console.error('Recovery notice check failed:', e)
      return { backup: null }
    }
  })
  handle('backup:dismissRecoveryNotice', ({ id }) => {
    dismissRecoveryNotice(id)
  })
  handle('backup:restore', ({ id }) => {
    // 생성 결과를 쓰는 도중에 DB를 닫지 않는다
    if (ctx.queue.status().running) return { error: t('ui.recoveryQueueRunning') }
    try {
      restoreRecoverableBackup(id)
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
    // DB는 이미 닫혔다 — 응답이 렌더러에 닿은 뒤 바뀐 DB로 다시 시작한다
    setTimeout(() => {
      app.relaunch()
      app.exit(0)
    }, 600)
    return { restarting: true as const }
  })
}
