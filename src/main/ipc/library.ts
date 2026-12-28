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
} from '../library/repo'
import { handle } from './handle'

export function registerLibraryHandlers(): void {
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
}
