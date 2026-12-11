import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  ipcMain,
  nativeImage,
  Notification,
  shell
} from 'electron'
import type { IpcMainInvokeEvent, NativeImage } from 'electron'
import { showOpenDialog, showSaveDialog } from './dialogs'
import { applyZoom } from './zoom'
import type {
  IpcEventMap,
  IpcInvokeMap,
  NaiAccountInfo,
  NaiTokenStoreLockReason,
  QueueHalt
} from '../shared/types'
import {
  createCharacter,
  createFolder,
  deleteCharacter,
  duplicateCharacter,
  deleteFolder,
  listCharacters,
  pickCharacterThumbnail,
  clearCharacterThumbnail,
  renameFolder,
  reorderCharacters,
  setFolderCollapsed,
  setFolderColor,
  updateCharacter
} from './characters/repo'
import { getDbPath, getDb, snapshotBeforeImportAsync } from './db'
import { analyzeArtists } from './images/artists'
import {
  FreeBgRemovalError,
  freeBgImageCodec,
  removeBackgroundFree
} from './images/background-removal'
import { metadataFromPng } from './images/metadata'
import { metadataFromPayloadJson } from '../shared/image-metadata'
import { withPayloadVibes } from '../shared/metadata-vibes'
import {
  createFragment,
  createFragmentFolder,
  deleteFragment,
  duplicateFragment,
  deleteFragmentFolder,
  exportTxtFragment,
  exportAllFragmentsZip,
  fragmentSource,
  importTxtFragments,
  listFragments,
  renameFragmentFolder,
  reorderFragments,
  setFragmentFolderCollapsed,
  setFragmentFolderColor,
  updateFragment
} from './fragments/repo'
import { processWildcards, resetSequentialCounters } from './fragments/processor'
import { freeBgRemovalFailureMessage } from '../shared/free-bg-removal'
import { removeComments } from '../shared/nai-presets'
import {
  addNaiAccount,
  deleteNaiAccount,
  deleteNaiToken,
  getActiveNaiAccount,
  getNaiAccounts,
  getNaiAccountToken,
  getNaiToken,
  getNaiTokenInfo,
  getNaiTokenStoreLock,
  isNaiTokenEncryptionAvailable,
  getSetting,
  setActiveNaiAccount,
  setNaiToken,
  setSetting
} from './db/settings'
import { anlasUsage, logBalance } from './nai/anlas-log'
import { anlasGuardBlockForDirect, anlasGuardBlockForQueue } from './nai/anlas-guard'
import { directorCharge, UPSCALE_CHARGE } from '../shared/anlas-guard'
import {
  augmentImage,
  fetchAnlasBalance,
  UPSCALE_MODEL,
  UPSCALE_SCALE,
  upscaleImage
} from './nai/client'
import { listImages, getImagePayload, saveGeneratedImage } from './images/storage'
import {
  getSearchIndexStatus,
  isSearchAvailable,
  setSearchProgressListener,
  startSearchBackfill
} from './search/indexer'
import { searchFacets } from './search/query'
import {
  enqueueReservedScenes,
  planReservedScenes,
  bindSceneReservationRecovery,
  listPresets,
  createPreset,
  renamePreset,
  deletePreset,
  reorderPresets,
  setPresetCharacters,
  setPresetDefaultResolution,
  listScenes,
  createScene,
  getScene,
  getPresetName,
  updateScene,
  duplicateScene,
  deleteScene,
  reorderScenes,
  setReserveAll,
  adjustReserveAll,
  reservedTotal,
  setSceneReserves,
  bulkMove,
  bulkDelete,
  bulkSetResolution,
  bulkAdjustReserve,
  bulkClearFavorites,
  bulkClearImages,
  bulkExportZip,
  sceneImages,
  deleteNonFavorites,
  setImageFavorite,
  deleteImage,
  clearAllImages,
  exportScenesJson,
  importScenesJson,
  exportZip
} from './scenes/repo'
import {
  listPromptPresets,
  createPromptPreset,
  updatePromptPreset,
  deletePromptPreset,
  duplicatePromptPreset,
  reorderPromptPresets
} from './prompts/repo'
import {
  createStack,
  deleteImages as deleteLibraryImages,
  deleteStack,
  exportImages as exportLibraryImages,
  exportStack as exportLibraryStack,
  importBase64 as importLibraryBase64,
  importPaths as importLibraryPaths,
  importViaDialog,
  listLibrary,
  renameStack,
  reorderImages as reorderLibraryImages,
  setStack
} from './library/repo'
import { exportLegacyJson, exportNais, importLegacyJsonAsync, importNaisFile } from './backup/repo'
import { hasZipFileSignature } from './backup/archive'
import { importNais2 } from './backup/nais2'
import {
  dismissRecoveryNotice,
  findRecoveryNotice,
  listRecoverableBackups,
  restoreRecoverableBackup
} from './backup/recovery'
import { startUpdateDownload } from './updater'
import { countPromptTokens } from './nai/token-counter'
import {
  addRefImages,
  addRefImagesFrom,
  collapseRefFolder,
  colorRefFolder,
  createRefFolder,
  deleteRefFolder,
  deleteRefImage,
  duplicateRefImage,
  importMetadataVibes,
  listCharRefs,
  listVibes,
  renameRefFolder,
  reorderRefs,
  updateRefImage
} from './refs/repo'
import { searchTags } from './tags'
import {
  getMemoryImage,
  imagesRoot,
  isMemoryPath,
  isUnderImagesRoot,
  sceneDir,
  scenesRoot
} from './images/storage'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { basename } from 'path'
import sharp from './sharp'
import { verifyToken } from './nai/client'
import { t } from './i18n'
import {
  catchTokenStoreLock,
  lockedTokenStoreResult,
  tokenStoreLockedResult
} from './nai/token-store-lock'
import type { GenerationQueue } from './queue/generation-queue'

/** IpcInvokeMap 계약을 강제하는 handle 등록 헬퍼 */
function handle<C extends keyof IpcInvokeMap>(
  channel: C,
  handler: (
    req: IpcInvokeMap[C]['req'],
    event: IpcMainInvokeEvent
  ) => Promise<IpcInvokeMap[C]['res']> | IpcInvokeMap[C]['res']
): void {
  ipcMain.handle(channel, (event, req) => handler(req, event))
}

export function broadcast<C extends keyof IpcEventMap>(channel: C, payload: IpcEventMap[C]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, payload)
  }
}

async function naiAccountInfos(): Promise<{
  accounts: NaiAccountInfo[]
  activeId: string | null
  locked: boolean
  lockReason: NaiTokenStoreLockReason | null
  plaintextStorage: boolean
}> {
  const lockReason = getNaiTokenStoreLock()
  const accounts = getNaiAccounts()
  const activeId = getActiveNaiAccount()?.id ?? null
  const infos = await Promise.all(
    accounts.map(async (account): Promise<NaiAccountInfo> => {
      const balance = await fetchAnlasBalance(account.token)
      return {
        id: account.id,
        label: account.label,
        prefix: account.token.slice(0, 4),
        suffix: account.token.slice(-4),
        length: account.token.length,
        active: account.id === activeId,
        tier: balance.tier,
        anlas: balance.anlas,
        ...(balance.usage ? { usage: balance.usage } : {})
      }
    })
  )
  return {
    accounts: infos,
    activeId,
    locked: lockReason !== null,
    lockReason,
    plaintextStorage: !isNaiTokenEncryptionAvailable()
  }
}

function localDateStamp(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * 메타데이터 바이브 카드의 썸네일 — 원본 바이브 이미지가 없으므로 메타데이터를 읽은 이미지로.
 * images:readMetadata와 같은 경로 제한. 읽지 못하면 null (썸네일 없이 만든다)
 */
async function metadataSourceThumbnail(source: {
  filePath?: string
  base64?: string
}): Promise<Buffer | null> {
  try {
    let buf: Buffer | null = null
    if (source?.base64) {
      buf = Buffer.from(source.base64.replace(/^data:[^,]+,/, ''), 'base64')
    } else if (source?.filePath) {
      if (isMemoryPath(source.filePath)) buf = getMemoryImage(source.filePath)
      else if (isUnderImagesRoot(source.filePath)) buf = readFileSync(source.filePath)
    }
    if (!buf) return null
    return await sharp(buf).resize(192, 192, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()
  } catch {
    return null
  }
}

export function registerIpcHandlers(ctx: { dbVersion: number; queue: GenerationQueue }): void {
  handle('db:status', () => ({ version: ctx.dbVersion, path: getDbPath() }))
  handle('app:version', () => ({ version: app.getVersion() }))

  handle('nai:verifyToken', ({ token }) => verifyToken(token))

  // 검증 성공 시에만 저장 — 잘못된 토큰이 조용히 저장되는 것 방지
  handle('nai:setToken', async ({ token }) => {
    const locked = lockedTokenStoreResult()
    if (locked) return locked
    const result = await verifyToken(token)
    if (!result.valid) return result
    return catchTokenStoreLock(() => {
      setNaiToken(token)
      return result
    }, tokenStoreLockedResult)
  })

  handle('nai:tokenStatus', () => ({
    ...getNaiTokenInfo(),
    plaintextStorage: !isNaiTokenEncryptionAvailable()
  }))
  handle('nai:revealToken', () => ({ token: getNaiToken() }))
  handle('nai:deleteToken', () => {
    deleteNaiToken()
  })
  handle('nai:listAccounts', () => naiAccountInfos())
  handle('nai:addAccount', async ({ token, label }) => {
    const locked = lockedTokenStoreResult()
    if (locked) return locked
    const result = await verifyToken(token)
    if (!result.valid) return result
    const account = catchTokenStoreLock(() => addNaiAccount(token, label), tokenStoreLockedResult)
    if (!('id' in account)) return account
    broadcast('nai:accountChanged', {
      accountId: account.id,
      reason: 'added',
      label: account.label
    })
    return { ...result, accountId: account.id, label: account.label }
  })
  handle('nai:setActiveAccount', async ({ id }) => {
    const active = catchTokenStoreLock(
      () => setActiveNaiAccount(id),
      () => false
    )
    const token = active ? getNaiAccountToken(id) : null
    if (!token) return { active: false, anlas: null, tier: null }
    const balance = await fetchAnlasBalance(token)
    const account = getNaiAccounts().find((item) => item.id === id)
    broadcast('nai:accountChanged', { accountId: id, reason: 'selected', label: account?.label })
    if (balance.anlas !== null) {
      logBalance(balance.anlas, id)
      broadcast('anlas:balance', {
        anlas: balance.anlas,
        tier: balance.tier,
        ...(balance.usage ? { usage: balance.usage } : {})
      })
    }
    return { active: true, ...balance }
  })
  handle('nai:revealAccountToken', ({ id }) => ({ token: getNaiAccountToken(id) }))
  handle('nai:deleteAccount', ({ id }) =>
    // 잠긴 동안은 계정 목록이 비어 있어 지울 대상도 없다 — 잠긴 값은 nai:deleteToken으로만 지운다.
    // "활성 계정 없음"과 구분되도록 locked로 알린다
    catchTokenStoreLock(
      () => {
        const activeId = deleteNaiAccount(id)
        broadcast('nai:accountChanged', { accountId: activeId, reason: 'deleted' })
        return { activeId, locked: false, lockReason: null }
      },
      (lockReason) => ({ activeId: null, locked: true, lockReason })
    )
  )
  handle('nai:balance', async () => {
    const token = getNaiToken()
    if (!token) return { anlas: null, tier: null }
    const { anlas, tier, usage } = await fetchAnlasBalance(token)
    if (anlas !== null) logBalance(anlas, getActiveNaiAccount()?.id)
    return { anlas, tier, ...(usage ? { usage } : {}) }
  })
  handle('nai:anlasUsage', () => anlasUsage())

  // 무료 범위 지킴이: 묶음 전체를 예약 전에 확인해 N건 실패 대신 한 번에 알린다
  // (항목별 최종 확인은 생성 직전에 다시 한다)
  handle('scenes:enqueueReserved', async (request) => {
    const blocked = await anlasGuardBlockForQueue(planReservedScenes(request).requests)
    if (blocked) return { ids: [], blocked }
    // 확인하는 사이 예약이 바뀌었을 수 있어 다시 계획해 넣는다
    return { ids: enqueueReservedScenes(ctx.queue, request) }
  })
  handle('queue:enqueue', async ({ request, count, randomCharacterPrompts }) => {
    const blocked = await anlasGuardBlockForQueue(Array.from({ length: count }, () => request))
    if (blocked) return { ids: [], blocked }
    return { ids: ctx.queue.enqueue(request, count, randomCharacterPrompts) }
  })
  handle('queue:cancel', ({ ids }) => {
    ctx.queue.cancel(ids)
  })
  handle('queue:status', () => ctx.queue.status())

  handle('images:list', ({ limit, offset, filter }) => listImages(limit, offset, filter))
  handle('search:facets', ({ scope }) =>
    isSearchAvailable() ? searchFacets(getDb(), scope) : { models: [], kinds: [], topArtists: [] }
  )
  handle('search:indexStatus', () => getSearchIndexStatus())
  setSearchProgressListener((status) => broadcast('search:indexProgress', status))
  handle('images:payload', ({ id }) => ({ payloadJson: getImagePayload(id) }))

  handle('scenePresets:list', () => ({ items: listPresets() }))
  handle('scenePresets:create', ({ name }) => ({ id: createPreset(name) }))
  handle('scenePresets:rename', ({ id, name }) => {
    renamePreset(id, name)
  })
  handle('scenePresets:delete', ({ id }) => {
    deletePreset(id)
  })
  handle('scenePresets:reorder', ({ ids }) => {
    reorderPresets(ids)
  })
  handle('scenePresets:setCharacters', ({ id, characterIds }) => {
    setPresetCharacters(id, characterIds)
  })
  handle('scenePresets:setDefaultResolution', ({ id, width, height }) => {
    setPresetDefaultResolution(id, width, height)
  })
  handle('scenes:openFolder', ({ sceneId }) => {
    const scene = getScene(sceneId)
    if (!scene) return { ok: false }
    const dir = sceneDir(getPresetName(scene.presetId), scene.name, scene.id)
    if (!existsSync(dir)) return { ok: false }
    void shell.openPath(dir)
    return { ok: true }
  })
  handle('chars:duplicate', ({ id }) => ({ id: duplicateCharacter(id) }))
  handle('frags:duplicate', ({ id }) => ({ id: duplicateFragment(id) }))

  handle('promptPresets:list', () => ({ items: listPromptPresets() }))
  handle('promptPresets:create', ({ name, prompt, negativePrompt, params }) => ({
    id: createPromptPreset(name, prompt, negativePrompt, params)
  }))
  handle('promptPresets:update', ({ id, patch }) => {
    updatePromptPreset(id, patch)
  })
  handle('promptPresets:delete', ({ id }) => {
    deletePromptPreset(id)
  })
  handle('promptPresets:duplicate', ({ id }) => ({ id: duplicatePromptPreset(id) }))
  handle('promptPresets:reorder', ({ ids }) => {
    reorderPromptPresets(ids)
  })

  handle('update:start', () => {
    startUpdateDownload()
  })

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
      const filePath = result.filePaths[0]
      // 가져오기는 대상 테이블을 비우고 다시 채운다 — 직전 상태를 남기지 못하면 아무것도 바꾸지 않는다
      const takeSnapshot = async (): Promise<void> => {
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
        broadcast('backup:importProgress', { phase: 'reading' })
        if (await hasZipFileSignature(filePath)) {
          const { imported } = await importNaisFile(filePath, options)
          return { summary: t('ui.naisArchiveRestored', imported), needsPromptReload: true }
        }

        const data = JSON.parse(await readFile(filePath, 'utf-8')) as Record<string, unknown>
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
    // 생성 결과를 쓰거나 백업을 불러오는 도중에 DB를 닫지 않는다
    if (ctx.queue.status().running) return { error: t('ui.recoveryQueueRunning') }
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
  handle('scenes:list', ({ presetId }) => ({ items: listScenes(presetId) }))
  handle('scenes:create', ({ presetId, name }) => ({ id: createScene(presetId, name) }))
  handle('scenes:get', ({ id }) => ({ scene: getScene(id) }))
  handle('scenes:update', ({ id, patch }) => {
    updateScene(id, patch)
  })
  handle('scenes:duplicate', ({ id }) => ({ id: duplicateScene(id) }))
  handle('scenes:delete', ({ id }) => {
    deleteScene(id)
  })
  handle('scenes:reorder', ({ ids }) => {
    reorderScenes(ids)
  })
  handle('scenes:setReserveAll', ({ presetId, count }) => {
    setReserveAll(presetId, count)
  })
  handle('scenes:adjustReserveAll', ({ presetId, castId, delta }) => {
    adjustReserveAll(presetId, castId, delta)
  })
  handle('scenes:setReserves', ({ id, reserves }) => {
    setSceneReserves(id, reserves)
  })
  handle('scenes:reservedTotal', () => ({ total: reservedTotal() }))
  handle('scenes:bulkMove', ({ ids, presetId }) => {
    bulkMove(ids, presetId)
  })
  handle('scenes:bulkDelete', ({ ids }) => {
    bulkDelete(ids)
  })
  handle('scenes:bulkSetResolution', ({ ids, width, height }) => {
    bulkSetResolution(ids, width, height)
  })
  handle('scenes:bulkAdjustReserve', ({ ids, castId, delta }) => {
    bulkAdjustReserve(ids, castId, delta)
  })
  handle('scenes:bulkClearFavorites', ({ ids }) => {
    bulkClearFavorites(ids)
  })
  handle('scenes:bulkClearImages', ({ ids }) => ({ deleted: bulkClearImages(ids) }))
  handle('scenes:bulkExportZip', async ({ ids }) => ({ count: await bulkExportZip(ids) }))
  handle('scenes:images', ({ sceneId, limit, offset, favoritesOnly }) =>
    sceneImages(sceneId, limit, offset, favoritesOnly)
  )
  handle('scenes:deleteNonFavorites', ({ sceneId }) => ({
    deleted: deleteNonFavorites(sceneId)
  }))
  handle('images:setFavorite', ({ id, favorite }) => {
    setImageFavorite(id, favorite)
  })
  handle('images:delete', ({ id, deleteFile }) => {
    // deleteFile 미지정(히스토리 삭제) — "히스토리 삭제 시 파일도 삭제" 설정을 따른다
    deleteImage(id, deleteFile ?? getSetting('history_delete_file') === '1')
  })
  handle('images:clearAll', () => ({ count: clearAllImages() }))

  // 라이브러리 — 큐레이션 컬렉션
  handle('library:list', ({ stackId, limit, offset, filter, searchAllStacks }) =>
    listLibrary(stackId, limit, offset, filter, searchAllStacks)
  )
  handle('library:import', async ({ stackId }) => ({
    count: await importViaDialog(stackId ?? null)
  }))
  handle('library:importPaths', async ({ filePaths, stackId }) => ({
    count: await importLibraryPaths(filePaths, stackId ?? null)
  }))
  handle('library:importImages', async ({ images, stackId }) => ({
    count: await importLibraryBase64(images, stackId ?? null)
  }))
  handle('library:delete', ({ ids }) => {
    deleteLibraryImages(ids)
  })
  handle('library:reorder', ({ ids }) => {
    reorderLibraryImages(ids)
  })
  handle('library:stackCreate', ({ name, imageIds }) => ({ id: createStack(name, imageIds) }))
  handle('library:stackRename', ({ id, name }) => {
    renameStack(id, name)
  })
  handle('library:stackDelete', ({ id }) => {
    deleteStack(id)
  })
  handle('library:stackSet', ({ imageIds, stackId }) => {
    setStack(imageIds, stackId)
  })
  handle('library:export', async ({ ids, prefix }) => ({
    count: await exportLibraryImages(ids, prefix)
  }))
  handle('library:exportStack', async ({ id }) => ({ count: await exportLibraryStack(id) }))

  handle('scenes:exportJson', async ({ presetId }) => ({ saved: await exportScenesJson(presetId) }))
  handle('scenes:importJson', ({ presetId }) => importScenesJson(presetId))
  handle('scenes:exportZip', async ({ presetId }) => ({ count: await exportZip(presetId) }))

  handle('settings:get', ({ key }) => ({ value: getSetting(key) }))
  handle('settings:set', ({ key, value }) => {
    setSetting(key, value)
  })

  handle('chars:list', () => listCharacters())
  handle('chars:create', ({ name, folderId }) => ({ id: createCharacter(name, folderId) }))
  handle('chars:update', ({ id, patch }) => {
    updateCharacter(id, patch)
  })
  handle('chars:delete', ({ id }) => {
    deleteCharacter(id)
  })
  handle('chars:pickThumbnail', async ({ id }) => ({
    thumbnail: await pickCharacterThumbnail(id)
  }))
  handle('chars:clearThumbnail', ({ id }) => {
    clearCharacterThumbnail(id)
  })
  handle('chars:reorder', ({ order }) => {
    reorderCharacters(order)
  })
  handle('chars:folderCreate', ({ name }) => ({ id: createFolder(name) }))
  handle('chars:folderRename', ({ id, name }) => {
    renameFolder(id, name)
  })
  handle('chars:folderCollapse', ({ id, collapsed }) => {
    setFolderCollapsed(id, collapsed)
  })
  handle('chars:folderColor', ({ id, color }) => {
    setFolderColor(id, color)
  })
  handle('chars:folderDelete', ({ id }) => {
    deleteFolder(id)
  })

  handle('frags:list', () => listFragments())
  handle('frags:create', ({ name, folderId }) => ({ id: createFragment(name, folderId) }))
  handle('frags:update', ({ id, patch }) => {
    updateFragment(id, patch)
  })
  handle('frags:delete', ({ id }) => {
    deleteFragment(id)
  })
  handle('frags:importTxt', async () => ({ count: await importTxtFragments() }))
  handle('frags:exportTxt', async ({ id }) => ({ saved: await exportTxtFragment(id) }))
  handle('frags:exportAll', async () => ({ count: await exportAllFragmentsZip() }))
  handle('frags:resetSequential', () => {
    resetSequentialCounters()
  })
  handle('frags:reorder', ({ order }) => {
    reorderFragments(order)
  })
  handle('frags:folderCreate', ({ name }) => ({ id: createFragmentFolder(name) }))
  handle('frags:folderRename', ({ id, name }) => {
    renameFragmentFolder(id, name)
  })
  handle('frags:folderCollapse', ({ id, collapsed }) => {
    setFragmentFolderCollapsed(id, collapsed)
  })
  handle('frags:folderColor', ({ id, color }) => {
    setFragmentFolderColor(id, color)
  })
  handle('frags:folderDelete', ({ id }) => {
    deleteFragmentFolder(id)
  })

  handle('tags:search', async ({ query, limit }) => ({ items: await searchTags(query, limit) }))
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

  handle('images:showInFolder', ({ filePath }) => {
    if (isUnderImagesRoot(filePath)) shell.showItemInFolder(filePath)
  })

  handle('images:saveAs', async ({ filePath }) => {
    const memory = isMemoryPath(filePath)
    if (!memory && !isUnderImagesRoot(filePath)) return { saved: false }
    const memBuf = memory ? getMemoryImage(filePath) : null
    if (memory && !memBuf) return { saved: false } // 원본 만료 (자동저장 꺼짐 생성분)
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await showSaveDialog(win, {
      title: t('ui.saveAs'),
      defaultPath: memory ? `NAIS3_${Date.now()}.png` : basename(filePath),
      filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    if (memBuf) writeFileSync(result.filePath, memBuf)
    else copyFileSync(filePath, result.filePath)
    return { saved: true }
  })

  handle('images:saveBase64As', async ({ base64, defaultName }) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await showSaveDialog(win, {
      title: t('ui.saveImage'),
      defaultPath: defaultName ?? `NAIS3_${Date.now()}.png`,
      filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    writeFileSync(result.filePath, Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64'))
    return { saved: true }
  })

  // Electron 44+ clipboard follows the W3C API: write() takes ClipboardItems and is async
  const copyImage = async (img: NativeImage): Promise<{ copied: boolean }> => {
    if (img.isEmpty()) return { copied: false }
    const png = new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': png })])
    return { copied: true }
  }

  handle('images:copy', async ({ filePath }) => {
    if (isMemoryPath(filePath)) {
      const buf = getMemoryImage(filePath)
      if (!buf) return { copied: false }
      return copyImage(nativeImage.createFromBuffer(buf))
    }
    if (!isUnderImagesRoot(filePath)) return { copied: false }
    return copyImage(nativeImage.createFromPath(filePath))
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
  handle('gen:setDelay', ({ ms, randomization }) => {
    ctx.queue.setDelayMs(ms, randomization)
    setSetting('gen_delay_ms', String(ms))
    if (randomization) {
      setSetting('gen_delay_random_enabled', randomization.enabled ? '1' : '0')
      setSetting('gen_delay_minus_ms', String(randomization.minusMs))
      setSetting('gen_delay_plus_ms', String(randomization.plusMs))
    }
  })

  handle('notify:done', ({ done, failed, stopped }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win || win.isFocused()) return // 보고 있는 중엔 토스트 불필요
    if (!Notification.isSupported()) return
    const counts =
      failed > 0 ? t('ui.valueImagesDoneValueFailed', done, failed) : t('ui.valueImagesDone', done)
    // Anlas 가드로 멈췄으면 제목을 바꾸고 이유를 붙인다
    const body = stopped ? `${counts}\n${stopped}` : counts
    const title = stopped ? t('ui.nais3GenerationStopped') : t('ui.nais3GenerationComplete')
    // silent — 소리는 앱의 알림음 설정이 따로 담당 (이중 재생 방지)
    const n = new Notification({ title, body, silent: true })
    n.on('click', () => {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    n.show()
  })

  handle('images:readMetadata', async ({ filePath, base64 }) => {
    try {
      if (base64) {
        const buf = Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64')
        const meta = await metadataFromPng(buf)
        return meta ? { meta } : { error: t('ui.noNaiMetadataFoundInThisImage') }
      }
      if (filePath) {
        if (!isMemoryPath(filePath) && !isUnderImagesRoot(filePath))
          return { error: t('ui.pathNotAllowed') }
        const row = getDb()
          .prepare('SELECT payload_json FROM images WHERE file_path = ?')
          .get(filePath) as { payload_json: string } | undefined
        const fromDb = row?.payload_json ? metadataFromPayloadJson(row.payload_json) : null
        // 1) PNG tEXt 우선. 단, 예전 저장본/포맷 변환본처럼 nais3-params 청크가 빠진 경우
        // DB payload_json의 NAIS3 로컬 메타데이터(promptParts)를 합쳐서 3분할을 복원한다.
        // 자동저장 꺼짐 생성분(memory://)은 메모리 원본에서 읽고, 만료됐으면 DB payload로 폴백.
        const buf = isMemoryPath(filePath) ? getMemoryImage(filePath) : readFileSync(filePath)
        if (!buf) {
          if (fromDb) return { meta: fromDb }
          return { error: t('ui.originalExpiredImageGeneratedWithAutoSaveOff') }
        }
        const fromPng = await metadataFromPng(buf)
        if (fromPng) {
          const merged =
            !fromPng.promptParts && fromDb?.promptParts
              ? { ...fromPng, promptParts: fromDb.promptParts }
              : fromPng
          // PNG의 Source는 표시용 이름이라 재생성에 쓸 API 모델 id·action·투명 배경은 DB 요청에서 가져온다
          // 바이브도 같은 방식 — PNG에 인코딩이 없으면 우리가 보낸 요청(payload_json)에서 복원
          return {
            meta: withPayloadVibes(
              {
                ...merged,
                ...(fromDb?.modelId ? { modelId: fromDb.modelId } : {}),
                ...(fromDb?.generationAction ? { generationAction: fromDb.generationAction } : {}),
                ...(fromDb?.transparentBackground != null
                  ? { transparentBackground: fromDb.transparentBackground }
                  : {})
              },
              fromDb
            )
          }
        }
        // 2) 폴백: DB payload_json (우리 스트리밍 이미지는 tEXt가 없을 수 있음)
        if (fromDb) return { meta: fromDb }
        return { error: t('ui.metadataNotFound') }
      }
      return { error: t('ui.noInputProvided') }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  handle('images:analyzeArtists', async ({ filePath, base64 }) => {
    try {
      let buf: Buffer | null = null
      if (base64) {
        buf = Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64')
      } else if (filePath) {
        if (!isMemoryPath(filePath) && !isUnderImagesRoot(filePath))
          return { error: t('ui.pathNotAllowed') }
        buf = isMemoryPath(filePath) ? getMemoryImage(filePath) : readFileSync(filePath)
        if (!buf) return { error: t('ui.originalExpiredImageGeneratedWithAutoSaveOff') }
      }
      if (!buf) return { error: t('ui.noInputProvided') }
      const tags = await analyzeArtists(buf)
      if (tags.length === 0) return { error: t('ui.noArtistTagsFound') }
      return { tags }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  // 무료 배경 제거 — HF Space 호출과 결과 내려받기는 메인에서. Anlas·토큰 불필요
  handle('images:removeBackgroundFree', async ({ imageBase64 }, event) => {
    try {
      const input = Buffer.from(imageBase64.replace(/^data:[^,]+,/, ''), 'base64')
      if (input.length === 0) return { error: t('ui.noInputProvided') }
      // 업로드 전 메타데이터 제거·결과 PNG 변환은 개발 게이트웨이와 같은 코덱으로
      const { image: png, spaceId } = await removeBackgroundFree(input, {
        ...freeBgImageCodec(sharp),
        // 진행 상태는 요청한 창에만 — 다른 창의 디렉터에 남의 진행이 뜨지 않게
        onProgress: (progress) => {
          if (!event.sender.isDestroyed())
            event.sender.send('images:removeBackgroundFreeProgress', progress)
        }
      })
      const saved = await saveGeneratedImage({
        png,
        sentPayload: JSON.stringify({ backgroundRemoval: 'huggingface', space: spaceId }),
        seed: 0,
        kind: 'bg-removal'
      })
      return { filePath: saved.filePath, base64: png.toString('base64') }
    } catch (e) {
      if (e instanceof FreeBgRemovalError)
        return { error: freeBgRemovalFailureMessage(e.attempts, t) }
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  handle('images:upscale', async ({ imageBase64 }) => {
    const account = getActiveNaiAccount()
    const token = getNaiToken()
    if (!account || !token) return { error: t('ui.naiTokenIsNotConfigured') }
    try {
      // 업스케일은 항상 1 Anlas — 무료 범위 지킴이가 켜져 있으면 보내기 전에 확인
      const blocked = await anlasGuardBlockForDirect(
        { id: account.id, token },
        () => UPSCALE_CHARGE
      )
      if (blocked) return { error: blocked }
      const input = Buffer.from(imageBase64.replace(/^data:[^,]+,/, ''), 'base64')
      const png = await upscaleImage(token, input.toString('base64'))
      const saved = await saveGeneratedImage({
        png,
        sentPayload: JSON.stringify({ upscale: UPSCALE_SCALE, model: UPSCALE_MODEL }),
        seed: 0,
        kind: 'upscale'
      })
      void fetchAnlasBalance(token).then(({ anlas, tier, usage }) => {
        if (anlas !== null) {
          logBalance(anlas, account.id)
          broadcast('anlas:balance', { anlas, tier, ...(usage ? { usage } : {}) })
        }
      })
      return { filePath: saved.filePath, base64: png.toString('base64') }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  handle('images:saveLocal', async ({ base64, kind }) => {
    try {
      const png = Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64')
      const saved = await saveGeneratedImage({
        png,
        sentPayload: JSON.stringify({ local: kind }),
        seed: 0,
        kind
      })
      return { filePath: saved.filePath }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  handle('director:run', async ({ method, imageBase64, prompt, defry }) => {
    const account = getActiveNaiAccount()
    const token = getNaiToken()
    if (!account || !token) return { error: t('ui.naiTokenIsNotConfigured') }
    try {
      const input = Buffer.from(imageBase64.replace(/^data:[^,]+,/, ''), 'base64')
      const meta = await sharp(input).metadata()
      const blocked = await anlasGuardBlockForDirect({ id: account.id, token }, (balance) =>
        directorCharge(
          method,
          meta.width ?? 0,
          meta.height ?? 0,
          balance.tier === 'opus',
          balance.tier !== null
        )
      )
      if (blocked) return { error: blocked }
      const png = await augmentImage(token, {
        method,
        imageBase64: input.toString('base64'),
        width: meta.width ?? 0,
        height: meta.height ?? 0,
        prompt,
        defry
      })
      const saved = await saveGeneratedImage({
        png,
        sentPayload: JSON.stringify({ director: method, prompt, defry }),
        seed: 0,
        kind: method // 툴별 kind (bg-removal 등) → 히스토리 뱃지 구분
      })
      // 잔액 갱신 (디렉터 툴도 Anlas 소모, Opus는 소형 무료)
      void fetchAnlasBalance(token).then(({ anlas, tier, usage }) => {
        if (anlas !== null) {
          logBalance(anlas, account.id)
          broadcast('anlas:balance', { anlas, tier, ...(usage ? { usage } : {}) })
        }
      })
      return { filePath: saved.filePath, base64: png.toString('base64') }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  handle('images:readForSource', async ({ filePath }) => {
    if (!isMemoryPath(filePath) && !isUnderImagesRoot(filePath))
      return { error: t('ui.pathNotAllowed') }
    try {
      const buf = isMemoryPath(filePath) ? getMemoryImage(filePath) : readFileSync(filePath)
      if (!buf) return { error: t('ui.originalExpiredImageGeneratedWithAutoSaveOff') }
      const meta = await sharp(buf).metadata()
      return { base64: buf.toString('base64'), width: meta.width ?? 0, height: meta.height ?? 0 }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })

  // 바이브 / 캐릭터 레퍼런스 라이브러리 (공용 저장소, kind로 분기)
  handle('vibes:list', () => listVibes())
  handle('vibes:add', async ({ folderId }) => ({ count: await addRefImages('vibe', folderId) }))
  handle('vibes:addFrom', ({ folderId, filePaths, images }) =>
    addRefImagesFrom('vibe', folderId, filePaths ?? [], images ?? [])
  )
  handle('vibes:update', ({ id, patch }) => {
    updateRefImage('vibe', id, patch)
  })
  handle('vibes:delete', ({ id }) => {
    deleteRefImage('vibe', id)
  })
  handle('vibes:duplicate', ({ id }) => ({ id: duplicateRefImage('vibe', id) }))
  handle('vibes:reorder', ({ order }) => {
    reorderRefs('vibe', order)
  })
  handle('vibes:folderCreate', ({ name }) => ({ id: createRefFolder('vibe', name) }))
  handle('vibes:folderRename', ({ id, name }) => {
    renameRefFolder('vibe', id, name)
  })
  handle('vibes:folderCollapse', ({ id, collapsed }) => {
    collapseRefFolder('vibe', id, collapsed)
  })
  handle('vibes:folderColor', ({ id, color }) => {
    colorRefFolder('vibe', id, color)
  })
  handle('vibes:folderDelete', ({ id }) => {
    deleteRefFolder('vibe', id)
  })
  handle('vibes:importFromMetadata', async ({ vibes, model, source }) =>
    importMetadataVibes(vibes, model, await metadataSourceThumbnail(source))
  )

  handle('crefs:list', () => listCharRefs())
  handle('crefs:add', async ({ folderId }) => ({ count: await addRefImages('charref', folderId) }))
  handle('crefs:addFrom', ({ folderId, filePaths, images }) =>
    addRefImagesFrom('charref', folderId, filePaths ?? [], images ?? [])
  )
  handle('crefs:update', ({ id, patch }) => {
    updateRefImage('charref', id, patch)
  })
  handle('crefs:delete', ({ id }) => {
    deleteRefImage('charref', id)
  })
  handle('crefs:duplicate', ({ id }) => ({ id: duplicateRefImage('charref', id) }))
  handle('crefs:reorder', ({ order }) => {
    reorderRefs('charref', order)
  })
  handle('crefs:folderCreate', ({ name }) => ({ id: createRefFolder('charref', name) }))
  handle('crefs:folderRename', ({ id, name }) => {
    renameRefFolder('charref', id, name)
  })
  handle('crefs:folderCollapse', ({ id, collapsed }) => {
    collapseRefFolder('charref', id, collapsed)
  })
  handle('crefs:folderColor', ({ id, color }) => {
    colorRefFolder('charref', id, color)
  })
  handle('crefs:folderDelete', ({ id }) => {
    deleteRefFolder('charref', id)
  })

  handle('window:control', ({ action }) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win) return
    if (action === 'minimize') win.minimize()
    else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
    else win.close()
  })

  handle('window:setBackground', ({ color }) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(color)
  })

  handle('window:getZoom', () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    return { factor: win ? win.webContents.getZoomFactor() : 1 }
  })

  handle('window:zoom', ({ command }) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win || !['in', 'out', 'reset'].includes(command)) return { factor: 1 }
    return { factor: applyZoom(win.webContents, command) }
  })

  bindSceneReservationRecovery(ctx.queue, () => broadcast('scenes:reservationsChanged', {}))
  ctx.queue.on('changed', (status) => broadcast('queue:changed', status))
  ctx.queue.on('halted', (halt: QueueHalt) => broadcast('queue:halted', halt))
}
