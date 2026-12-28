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
} from '../characters/repo'
import { handle } from './handle'

export function registerCharacterHandlers(): void {
  handle('chars:duplicate', ({ id }) => ({ id: duplicateCharacter(id) }))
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
}
