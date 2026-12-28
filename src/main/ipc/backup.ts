import { app, BrowserWindow } from 'electron'
import { writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import type { IpcEventMap } from '../../shared/types'
import { exportLegacyJson, exportNais, importLegacyJsonAsync, importNaisFile } from '../backup/repo'
import { hasZipFileSignature } from '../backup/archive'
import { importNais2 } from '../backup/nais2'
import {
  dismissRecoveryNotice,
  findRecoveryNotice,
  listRecoverableBackups,
  restoreRecoverableBackup
} from '../backup/recovery'
import { snapshotBeforeImportAsync } from '../db'
import { showOpenDialog, showSaveDialog } from '../dialogs'
import { t } from '../i18n'
import { startSearchBackfill } from '../search/indexer'
import { broadcast } from './broadcast'
import { handle } from './handle'
import type { IpcContext } from './types'

function localDateStamp(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function queueBusy(ctx: IpcContext): boolean {
  const status = ctx.queue.status()
  return (
    status.running ||
    status.items.some((item) => item.state === 'pending' || item.state === 'generating')
  )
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

  let backupImportInFlight = false

  handle('backup:import', async () => {
    if (queueBusy(ctx)) return { error: t('ui.importQueueRunning') }
    if (backupImportInFlight) return { canceled: true as const }
    backupImportInFlight = true
    try {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await showOpenDialog(win, {
        title: t('ui.importArchiveOrLegacyBackup'),
        filters: [{ name: t('ui.naisBackup'), extensions: ['nais', 'json'] }],
        properties: ['openFile']
      })
      if (result.canceled || !result.filePaths[0]) return { canceled: true as const }
      if (queueBusy(ctx)) return { error: t('ui.importQueueRunning') }
      const filePath = result.filePaths[0]
      // 가져오기는 대상 테이블을 비우고 다시 채운다 — 직전 상태를 남기지 못하면 아무것도 바꾸지 않는다
      const takeSnapshot = async (): Promise<void> => {
        if (queueBusy(ctx)) throw new Error(t('ui.importQueueRunning'))
        try {
          await snapshotBeforeImportAsync()
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(t('ui.importSnapshotFailed', reason))
        }
      }
      const options = {
        beforeReplace: takeSnapshot,
        onProgress: (progress: IpcEventMap['backup:importProgress']): void => {
          broadcast('backup:importProgress', progress)
        }
      }
      try {
        if (await hasZipFileSignature(filePath)) {
          const { imported } = await importNaisFile(filePath, options)
          return { summary: t('ui.naisArchiveRestored', imported), needsPromptReload: true }
        }

        broadcast('backup:importProgress', { phase: 'reading' })
        const parsed: unknown = JSON.parse(await readFile(filePath, 'utf-8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { error: t('ui.unknownBackupFormat') }
        }
        const data = parsed as Record<string, unknown>
        // 포맷 감지: NAIS3는 _app='NAIS3', NAIS2는 nais2-* 키
        if (data._app === 'NAIS3') {
          const { imported, skippedFiles } = await importLegacyJsonAsync(data, options)
          const skipped = skippedFiles ? t('ui.backupMissingImagesSkipped', skippedFiles) : ''
          return {
            summary: t('ui.nais3JsonRestored', imported, skipped),
            needsPromptReload: true
          }
        }
        if (Object.keys(data).some((k) => k.startsWith('nais2-'))) {
          broadcast('backup:importProgress', { phase: 'snapshotting' })
          await takeSnapshot()
          broadcast('backup:importProgress', { phase: 'applying' })
          const r = importNais2(data)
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
    } finally {
      backupImportInFlight = false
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
    // 생성 결과를 쓰거나 백업을 불러오는 도중에 DB를 닫지 않는다. 일시정지 중엔 running이 false여도 대기 항목이
    // 씬 예약을 들고 있다 — 복원 재시작(app.exit)은 before-quit를 건너뛰어 그 예약이 사라진다
    if (queueBusy(ctx)) return { error: t('ui.recoveryQueueRunning') }
    if (backupImportInFlight) return { error: t('ui.recoveryImportRunning') }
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
