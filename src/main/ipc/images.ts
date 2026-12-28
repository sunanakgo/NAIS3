import { BrowserWindow, clipboard, ClipboardItem, nativeImage, shell } from 'electron'
import type { NativeImage } from 'electron'
import { copyFileSync, readFileSync, writeFileSync } from 'fs'
import { basename } from 'path'
import { directorCharge, UPSCALE_CHARGE } from '../../shared/anlas-guard'
import { freeBgRemovalFailureMessage } from '../../shared/free-bg-removal'
import { metadataFromPayloadJson } from '../../shared/image-metadata'
import { withPayloadVibes } from '../../shared/metadata-vibes'
import { getDb } from '../db'
import { getActiveNaiAccount, getNaiToken, getSetting } from '../db/settings'
import { showSaveDialog } from '../dialogs'
import { t } from '../i18n'
import { analyzeArtists } from '../images/artists'
import {
  FreeBgRemovalError,
  freeBgImageCodec,
  removeBackgroundFree
} from '../images/background-removal'
import { metadataFromPng } from '../images/metadata'
import {
  getImagePayload,
  getMemoryImage,
  isMemoryPath,
  isUnderImagesRoot,
  listImages,
  saveGeneratedImage
} from '../images/storage'
import { logBalance } from '../nai/anlas-log'
import { anlasGuardBlockForDirect } from '../nai/anlas-guard'
import {
  augmentImage,
  fetchAnlasBalance,
  UPSCALE_MODEL,
  UPSCALE_SCALE,
  upscaleImage
} from '../nai/client'
import { clearAllImages, deleteImage, setImageFavorite } from '../scenes/repo'
import sharp from '../sharp'
import { broadcast } from './broadcast'
import { handle } from './handle'

export function registerImageHandlers(): void {
  handle('images:list', ({ limit, offset, filter }) => listImages(limit, offset, filter))
  handle('images:payload', ({ id }) => ({ payloadJson: getImagePayload(id) }))

  handle('images:setFavorite', ({ id, favorite }) => {
    setImageFavorite(id, favorite)
  })
  handle('images:delete', ({ id, deleteFile }) => {
    // deleteFile 미지정(히스토리 삭제) — "히스토리 삭제 시 파일도 삭제" 설정을 따른다
    deleteImage(id, deleteFile ?? getSetting('history_delete_file') === '1')
  })
  handle('images:clearAll', () => ({ count: clearAllImages() }))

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
}
