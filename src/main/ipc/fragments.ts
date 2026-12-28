import {
  createFragment,
  createFragmentFolder,
  deleteFragment,
  duplicateFragment,
  deleteFragmentFolder,
  exportTxtFragment,
  exportAllFragmentsZip,
  importTxtFragments,
  listFragments,
  renameFragmentFolder,
  reorderFragments,
  setFragmentFolderCollapsed,
  setFragmentFolderColor,
  updateFragment
} from '../fragments/repo'
import { resetSequentialCounters } from '../fragments/processor'
import { handle } from './handle'

export function registerFragmentHandlers(): void {
  handle('frags:duplicate', ({ id }) => ({ id: duplicateFragment(id) }))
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
}
