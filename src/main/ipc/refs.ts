import { readFileSync } from 'fs'
import { getMemoryImage, isMemoryPath, isUnderImagesRoot } from '../images/storage'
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
} from '../refs/repo'
import sharp from '../sharp'
import { handle } from './handle'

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

export function registerRefHandlers(): void {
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
}
