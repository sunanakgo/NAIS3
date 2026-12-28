import { shell } from 'electron'
import { existsSync } from 'fs'
import { sceneDir } from '../images/storage'
import {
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
  exportScenesJson,
  importScenesJson,
  exportZip
} from '../scenes/repo'
import { handle } from './handle'

export function registerSceneHandlers(): void {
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

  handle('scenes:exportJson', async ({ presetId }) => ({ saved: await exportScenesJson(presetId) }))
  handle('scenes:importJson', ({ presetId }) => importScenesJson(presetId))
  handle('scenes:exportZip', async ({ presetId }) => ({ count: await exportZip(presetId) }))
}
