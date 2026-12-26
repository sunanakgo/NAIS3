import type { NaisApi } from '../../../preload/index'
import { preprocessRequest } from '../../../main/fragments/request'
import { processWildcards, resetSequentialCounters } from '../../../main/fragments/processor'
import { removeComments } from '@shared/nai-presets'
import { modelCapabilities } from '@shared/nai-models'
import { metadataFromPayloadJson } from '@shared/image-metadata'
import { compileSearchFilter } from '@shared/search-query'
import { applyRandomCharacterPrompt } from '@shared/random-character'
import { UPSCALE_MODEL, UPSCALE_SCALE } from '../../../main/nai/upscale-request'
import {
  normalizeDelayMs,
  normalizeDelayRandomization,
  randomizedGenerationDelayMs
} from '@shared/generation-delay'
import { freeBgRemovalFailureMessage } from '@shared/free-bg-removal'
import { FinishedQueueLog, queueItemSnapshot, reorderPending } from '@shared/queue-status'
import { emptyWorkspaceCounts } from '@shared/workspace-counts'
import { isLang, translate, type Lang } from '@shared/i18n'
import {
  browserFragmentSource,
  exportBrowserWorkspace,
  importBrowserWorkspace,
  findBrowserImage
} from './browser-workspace'
import type {
  CharacterOrderEntry,
  CharacterPromptInput,
  FreeBgRemovalAttempt,
  GenerationDelayRandomization,
  GenerationRequest,
  ImageSearchFilter,
  IpcEventMap,
  IpcInvokeMap,
  ListFolder,
  MetadataVibe,
  QueueItem,
  QueueStatus
} from '@shared/types'
import {
  mutateBrowserState,
  nextBrowserId,
  readBrowserState,
  type AndroidImageFile,
  type BrowserAccount,
  type BrowserImage,
  type BrowserLibraryImage,
  type BrowserScene,
  type BrowserState
} from './browser-db'
import type * as AndroidStorage from './android/storage'
import { browserSearchFacets, filterBrowserImages, filterBrowserLibrary } from './browser-search'
import {
  DANBOORU_WIKI_LANGUAGE_KEY,
  resolveWikiLanguage,
  type DanbooruFailure,
  type DanbooruWikiResult
} from '@shared/danbooru-wiki'

const listeners = new Map<keyof IpcEventMap, Set<(payload: unknown) => void>>()
const queue: QueueStatus = { items: [], running: false, paused: false, delayMs: 600 }
let delayRandomization: GenerationDelayRandomization = {
  enabled: false,
  minusMs: 0,
  plusMs: 0
}
const queueControllers = new Map<string, AbortController>()
const finishedQueue = new FinishedQueueLog()
let queueRunning = false
let queueReadyAt = 0
const queueDelayWakers = new Set<() => void>()

function wakeQueueDelay(): void {
  for (const wake of [...queueDelayWakers]) wake()
}

function sleepQueueDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (queue.paused || !queue.items.some((item) => item.state === 'pending')) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      queueDelayWakers.delete(done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    queueDelayWakers.add(done)
  })
}

/** Copy for broadcasts/queries — like the desktop queue, the source image is left out */
function queueSnapshot(): QueueStatus {
  // Like the desktop queue, a pause ends once nothing is pending or generating
  if (queue.paused && !queue.items.some(isActiveQueueItem)) queue.paused = false
  return structuredClone({ ...queue, items: queue.items.map(queueItemSnapshot) })
}

function isActiveQueueItem(item: QueueItem): boolean {
  return item.state === 'pending' || item.state === 'generating'
}

/** The next item to start; none while paused (the generating item still finishes) */
function nextQueueItem(): QueueItem | undefined {
  return queue.paused ? undefined : queue.items.find((candidate) => candidate.state === 'pending')
}

/** Records a finished item and drops old finished items past the limit */
function markQueueItemFinished(id: string): void {
  const stale = new Set(finishedQueue.record(id))
  if (stale.size > 0) queue.items = queue.items.filter((item) => !stale.has(item.id))
}

function emit<C extends keyof IpcEventMap>(channel: C, payload: IpcEventMap[C]): void {
  listeners.get(channel)?.forEach((listener) => listener(payload))
}

async function gateway<T>(route: string, body: unknown, signal?: AbortSignal): Promise<T> {
  // The Android app has no development server: run the same routes inside the WebView
  if (import.meta.env.MODE === 'android') {
    const { inAppGateway } = await import('./android/in-app-gateway')
    return inAppGateway<T>(route, body, signal)
  }
  const response = await fetch(`/__nais/api/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  const result = (await response.json()) as T & { error?: string }
  // Only a failed request throws: an `error` field in a 200 answer is the route's result,
  // as the desktop IPC handlers return it
  if (!response.ok) throw new Error(result.error ?? `Gateway error ${response.status}`)
  return result
}

const DANBOORU_CREDENTIALS_KEY = 'danbooru_credentials'
const browserWikiControllers = new Map<string, AbortController>()

interface BrowserDanbooruCredentials {
  username: string
  apiKey: string
  userId: number
}

function browserDanbooruCredentials(state: BrowserState): BrowserDanbooruCredentials | null {
  const raw = state.settings[DANBOORU_CREDENTIALS_KEY]
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<BrowserDanbooruCredentials>
    if (typeof value.username !== 'string' || !value.username) return null
    if (typeof value.apiKey !== 'string' || !value.apiKey) return null
    if (
      typeof value.userId !== 'number' ||
      !Number.isSafeInteger(value.userId) ||
      value.userId <= 0
    )
      return null
    return { username: value.username, apiKey: value.apiKey, userId: value.userId }
  } catch {
    return null
  }
}

function accountInfo(account: BrowserAccount): BrowserAccount {
  return { ...account, token: account.token }
}

function reorderByIds<T extends { id: number }>(items: T[], ids: number[]): T[] {
  const rank = new Map(ids.map((id, index) => [id, index]))
  return [...items].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
}

function applyFolderOrder<T extends { id: number; folderId: number | null }>(
  folders: ListFolder[],
  items: T[],
  order: CharacterOrderEntry[]
): { folders: ListFolder[]; items: T[] } {
  const folderRank = new Map<number, number>()
  const itemRank = new Map<number, number>()
  let currentFolder: number | null = null
  order.forEach((entry, index) => {
    if (entry.type === 'folder') {
      currentFolder = entry.id
      folderRank.set(entry.id, index)
    } else {
      itemRank.set(entry.id, index)
      const item = items.find((candidate) => candidate.id === entry.id)
      if (item) item.folderId = currentFolder
    }
  })
  return {
    folders: [...folders].sort(
      (a, b) => (folderRank.get(a.id) ?? order.length) - (folderRank.get(b.id) ?? order.length)
    ),
    items: [...items].sort(
      (a, b) => (itemRank.get(a.id) ?? order.length) - (itemRank.get(b.id) ?? order.length)
    )
  }
}

function activeAccount(state: BrowserState): BrowserAccount | null {
  return state.accounts.find((account) => account.id === state.activeAccountId) ?? null
}

async function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.onchange = () => resolve([...Array.from(input.files ?? [])])
    input.oncancel = () => resolve([])
    input.click()
  })
}

async function fileBase64(file: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'))
    reader.readAsDataURL(file)
  })
  return url.slice(url.indexOf(',') + 1)
}

/**
 * Saves a file for the person: the browser's download, or a new file in the Android app.
 * Returns where the Android app saved it, as a file manager shows it; undefined for a browser
 * download, whose place the browser decides.
 */
async function download(
  base64: string,
  name: string,
  mime = 'image/png'
): Promise<string | undefined> {
  // An Android WebView ignores download links; the app saves through MediaStore instead
  if (import.meta.env.MODE === 'android') {
    const { saveFile } = await import('./android/native')
    return saveFile(base64, name, mime)
  }
  const anchor = document.createElement('a')
  anchor.href = `data:${mime};base64,${base64}`
  anchor.download = name
  anchor.click()
  return undefined
}

/** YYYY-MM-DD in local time, as the desktop app stamps its backups */
function localDateStamp(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function webPath(base64: string): string {
  return `data:${IMAGE_MIME[imageKind(base64) ?? 'png']};base64,${base64}`
}

/** The Android app's image files (android/storage.ts); null in the web workspace */
async function androidStorage(): Promise<typeof AndroidStorage | null> {
  return import.meta.env.MODE === 'android' ? import('./android/storage') : null
}

type ImageKind = 'png' | 'jpg' | 'webp'
const IMAGE_MIME: Record<ImageKind, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp'
}

/** PNG, JPEG or WebP, judged by the leading signature bytes; null for anything else */
function imageKind(base64: string): ImageKind | null {
  let head: string
  try {
    head = atob(base64.slice(0, 16))
  } catch {
    return null
  }
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
  if (head.startsWith('\xff\xd8\xff')) return 'jpg'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp'
  return null
}

/** Whether base64 content is PNG, JPEG or WebP, judged by its leading signature bytes */
function isRefImageBase64(base64: string): boolean {
  return imageKind(base64) !== null
}

/** Downloads image bytes under a name whose extension matches their format */
async function downloadImage(base64: string, stem: string): Promise<void> {
  const kind = imageKind(base64) ?? 'png'
  await download(base64, `${stem}.${kind}`, IMAGE_MIME[kind])
}

/** An image's bytes as base64: kept in the record, or read from the file the Android app serves */
async function imageBase64(image: { base64: string; filePath: string }): Promise<string> {
  if (image.base64) return image.base64
  const response = await fetch(image.filePath)
  if (!response.ok) throw new Error(`Image could not be read (${response.status})`)
  return fileBase64(await response.blob())
}

/** Stored base64 thumbnail → the URL field carried by the shared list types */
function thumbnailDataUrl(base64: string | undefined): string {
  return base64 ? `data:image/webp;base64,${base64}` : ''
}

/** A record's thumbnail URL: the Android app's thumbnail file, or the stored base64 */
function thumbnailUrlOf(image: { thumbnail: string; thumbUrl?: string } | undefined): string {
  return image?.thumbUrl || thumbnailDataUrl(image?.thumbnail)
}

function withThumbnailUrl<T extends { thumbnail: string; thumbUrl?: string }>({
  thumbnail,
  ...rest
}: T): Omit<T, 'thumbnail'> & { thumbnailUrl: string } {
  return { ...rest, thumbnailUrl: thumbnailUrlOf({ thumbnail, thumbUrl: rest.thumbUrl }) }
}

async function pngBlob(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Image could not be copied'))),
      'image/png'
    )
  )
}

async function imageDimensions(base64: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => reject(new Error('Image dimensions could not be read'))
    image.src = webPath(base64)
  })
}

type ImageFiles = Pick<BrowserImage, 'filePath' | 'thumbnail' | 'base64' | 'ephemeral'> &
  AndroidImageFile

/**
 * Where a new history image's bytes go. The web workspace keeps them in the record. The Android
 * app writes a file first, as the desktop app does: scene images to the scene's folder, other
 * images to the output folder, and main generations made with auto-save off to the app's
 * files, where only the newest few are kept (trimEphemeral).
 */
async function newImageFiles(
  state: BrowserState,
  base64: string,
  target: { seed: number; sceneId?: number | null; mainJob?: boolean }
): Promise<ImageFiles> {
  const storage = await androidStorage()
  if (!storage) return { filePath: webPath(base64), thumbnail: base64, base64 }
  const now = new Date()
  const scene = state.scenes.find((candidate) => candidate.id === target.sceneId)
  const ephemeral = !scene && target.mainJob === true && state.settings.auto_save === '0'
  const stem = storage.mainStem(target.seed, now)
  const stored = await storage.storeImage(
    base64,
    scene
      ? {
          place: 'gallery',
          folder: storage.sceneFolder(
            state.scenePresets.find((preset) => preset.id === scene.presetId)?.name ?? null,
            scene.name,
            scene.id
          ),
          stem: storage.sceneStem(scene.name, scene.id),
          numbered: true
        }
      : ephemeral
        ? { place: 'app', folder: storage.EPHEMERAL_FOLDER, stem }
        : {
            place: 'gallery',
            folder: storage.mainFolder(state.settings.date_folders !== '0', now),
            stem
          }
  )
  return {
    filePath: stored.filePath,
    thumbnail: '',
    base64: '',
    uri: stored.uri,
    thumbUri: stored.thumbUri,
    thumbUrl: stored.thumbUrl,
    ...(ephemeral ? { ephemeral: true } : {})
  }
}

/** Main generations made with auto-save off that stay, as the desktop app keeps 20 in memory */
const EPHEMERAL_KEEP = 20

/** Drops unsaved images past the newest EPHEMERAL_KEEP; returns the dropped records */
function trimEphemeral(state: BrowserState): BrowserImage[] {
  let kept = 0
  return removeImages(state, (image) => image.ephemeral === true && ++kept > EPHEMERAL_KEEP)
}

/** Scene card count, favorite mark and cover: the newest favorite, else the newest image */
function refreshSceneCover(state: BrowserState, scene: BrowserScene): void {
  const images = state.images.filter((image) => image.sceneId === scene.id)
  const cover = images.find((image) => image.favorite) ?? images[0]
  scene.imageCount = images.length
  scene.hasFavorite = cover?.favorite ?? false
  scene.thumbnail = cover?.thumbnail ?? ''
  scene.thumbnailPath = cover?.filePath ?? ''
  if (cover?.thumbUrl) scene.thumbUrl = cover.thumbUrl
  else delete scene.thumbUrl
}

/** Refreshes the cards of the scenes these images belong to */
function refreshScenesOf(state: BrowserState, images: BrowserImage[]): void {
  const ids = new Set(images.map((image) => image.sceneId))
  for (const scene of state.scenes) if (ids.has(scene.id)) refreshSceneCover(state, scene)
}

/** Drops history records and refreshes their scenes' cards; returns the dropped records */
function removeImages(state: BrowserState, drop: (image: BrowserImage) => boolean): BrowserImage[] {
  const removed: BrowserImage[] = []
  state.images = state.images.filter((image) => {
    if (!drop(image)) return true
    removed.push(image)
    return false
  })
  refreshScenesOf(state, removed)
  return removed
}

/**
 * Deletes the Android app's own files behind dropped records: thumbnails, unsaved images, and
 * with `copies` the images themselves (library copies). Gallery images are never deleted here.
 */
async function releaseAppFiles(
  images: (AndroidImageFile & { ephemeral?: boolean })[],
  copies = false
): Promise<void> {
  const storage = await androidStorage()
  await storage?.deleteAppFiles(
    images.flatMap((image) => [image.thumbUri, copies || image.ephemeral ? image.uri : null])
  )
}

/** Thrown when the person cancels the trash dialog: the image stays, and callers say nothing */
function trashCancelled(): Error {
  const error = new Error('Moving the image to the trash was cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Deletes history records. Gallery files stay, as on desktop, unless the setting to delete
 * files is on: the Android app then asks to move them to the trash (Android 11+), and records
 * whose trash the person declines are kept. It never deletes a gallery file outright.
 */
async function deleteImages(
  drop: (image: BrowserImage) => boolean
): Promise<{ deleted: number; declined: number }> {
  const storage = await androidStorage()
  const state = await readBrowserState()
  const targets = state.images.filter(drop)
  if (targets.length === 0) return { deleted: 0, declined: 0 }
  const declined =
    storage && state.settings.history_delete_file === '1'
      ? await storage.trashImages(targets.flatMap((image) => (image.uri ? [image.uri] : [])))
      : new Set<string>()
  const ids = new Set(
    targets.filter((image) => !image.uri || !declined.has(image.uri)).map((image) => image.id)
  )
  const removed = await mutateBrowserState((next) =>
    removeImages(next, (image) => ids.has(image.id))
  )
  await releaseAppFiles(removed)
  return { deleted: removed.length, declined: targets.length - ids.size }
}

async function saveBrowserImage(
  base64: string,
  kind: string,
  payloadJson: string | null = null
): Promise<string> {
  return mutateBrowserState(async (state) => {
    const files = await newImageFiles(state, base64, { seed: 0 })
    state.images.unshift({
      id: nextBrowserId(state),
      ...files,
      kind,
      seed: null,
      createdAt: new Date().toISOString(),
      payloadJson,
      sceneId: null,
      favorite: false
    })
    return files.filePath
  })
}

async function recordAnlasSpend(
  token: string,
  operation: () => Promise<{ base64: string }>
): Promise<{ base64: string }> {
  const before = await gateway<IpcInvokeMap['nai:balance']['res']>('balance', { token })
  const result = await operation()
  const after = await gateway<IpcInvokeMap['nai:balance']['res']>('balance', { token })
  if (before.anlas != null && after.anlas != null && before.anlas > after.anlas) {
    await mutateBrowserState((state) => {
      state.anlasLog.push({ at: new Date().toISOString(), spent: before.anlas! - after.anlas! })
    })
  }
  return result
}

function browserLang(state: { settings: Record<string, string> }): Lang {
  const lang = state.settings.ui_language
  return isLang(lang) ? lang : 'en'
}

/**
 * The Android app's notification for a finished queue, worded as on desktop (src/main/ipc.ts).
 * It appears only while the app is not in front. The page's chime does not play there, so the
 * completion sound setting decides whether the notification makes a sound.
 */
async function notifyDoneOnAndroid({
  done,
  failed,
  stopped
}: IpcInvokeMap['notify:done']['req']): Promise<void> {
  const state = await readBrowserState()
  const lang = browserLang(state)
  const counts =
    failed > 0
      ? translate(lang, 'ui.valueImagesDoneValueFailed', [done, failed])
      : translate(lang, 'ui.valueImagesDone', [done])
  const { NaisNative } = await import('./android/native')
  await NaisNative.notifyDone({
    title: translate(
      lang,
      stopped ? 'ui.nais3GenerationStopped' : 'ui.nais3GenerationComplete',
      []
    ),
    text: stopped ? `${counts}\n${stopped}` : counts,
    silent: state.settings.alert_sound !== '1',
    channel: translate(lang, 'ui.androidDoneChannel', [])
  }).catch(() => {})
}

/** 브라우저 바이브 인코딩 캐시(`id:model:ie`)에서 한 바이브의 "모델 (IE n)" 목록 */
function browserVibeEncodingLabels(encodings: Record<string, string>, id: number): string[] {
  const labels = Object.keys(encodings).flatMap((key) => {
    const parts = key.split(':')
    if (parts.length < 3 || Number(parts[0]) !== id) return []
    return [`${parts.slice(1, -1).join(':')} (IE ${parts.at(-1)})`]
  })
  return [...new Set(labels)].sort()
}

async function runQueue(): Promise<void> {
  if (queueRunning || queue.paused) return
  queueRunning = true
  queue.running = true
  emit('queue:changed', queueSnapshot())
  try {
    let item = nextQueueItem()
    while (item) {
      const wait = queueReadyAt - Date.now()
      if (wait > 0) {
        await sleepQueueDelay(wait)
        item = nextQueueItem()
        continue
      }
      item.state = 'generating'
      emit('queue:changed', queueSnapshot())
      const controller = new AbortController()
      queueControllers.set(item.id, controller)
      try {
        // Read before generating: deleting the scene meanwhile clears the request's sceneId,
        // and a scene job still saves its paid image instead of keeping it unsaved
        const mainJob = item.request.sceneId === undefined
        const state = await readBrowserState()
        const account = activeAccount(state)
        if (!account) throw new Error('NAI token is not configured')
        const before = await gateway<IpcInvokeMap['nai:balance']['res']>(
          'balance',
          {
            token: account.token
          },
          controller.signal
        )
        const capabilities = modelCapabilities(item.request.model)
        const selectedVibes = !capabilities.vibes
          ? []
          : item.request.vibeIds !== undefined
            ? state.vibes.filter((vibe) => item!.request.vibeIds!.includes(vibe.id))
            : state.vibes.filter((vibe) => vibe.enabled)
        const selectedCharRefs = !capabilities.characterReferences
          ? []
          : item.request.charRefIds !== undefined
            ? state.charRefs.filter((reference) => item!.request.charRefIds!.includes(reference.id))
            : state.charRefs.filter((reference) => reference.enabled)
        // 메타데이터에서 복원한 바이브는 원본 이미지가 없다 — 이 모델·IE의 인코딩이 없으면
        // 썸네일(메타데이터를 읽은 이미지)을 encode-vibe로 보내지 말고 앱과 같은 오류로 멈춘다
        const vibeEncodingFor = (vibe: (typeof selectedVibes)[number]): string | undefined =>
          state.vibeEncodings[`${vibe.id}:${item!.request.model}:${vibe.infoExtracted}`]
        for (const vibe of selectedVibes) {
          if (!vibe.encodedOnly || vibeEncodingFor(vibe)) continue
          throw new Error(
            translate(browserLang(state), 'ui.metadataVibeEncodingUnavailableValueValueValue', [
              item.request.model,
              vibe.infoExtracted,
              browserVibeEncodingLabels(state.vibeEncodings, vibe.id).join(', ') || '-'
            ])
          )
        }
        const result = await gateway<{
          base64: string
          payloadJson: string
          vibeEncodings: { id: number; encodedBase64: string }[]
        }>(
          'generate',
          {
            token: account.token,
            request: preprocessRequest(item.request, browserFragmentSource(state)),
            imageFormat: state.settings.image_format === 'webp' ? 'webp' : 'png',
            vibes: selectedVibes.map((vibe) => ({
              id: vibe.id,
              imageBase64: vibe.thumbnail,
              strength: vibe.strength,
              informationExtracted: vibe.infoExtracted,
              encodedBase64: vibeEncodingFor(vibe),
              ...(vibe.encodedOnly ? { encodedOnly: true } : {})
            })),
            characterReferences: selectedCharRefs.map((reference) => ({
              imageBase64: reference.thumbnail,
              referenceType: reference.refType,
              strength: reference.strength,
              fidelity: reference.fidelity
            }))
          },
          controller.signal
        )
        const { image, released } = await mutateBrowserState(async (next) => {
          const sceneId = item!.request.sceneId ?? null
          const files = await newImageFiles(next, result.base64, {
            seed: item!.request.seed,
            sceneId,
            mainJob
          })
          const created: BrowserImage = {
            id: nextBrowserId(next),
            ...files,
            kind: 'generated',
            seed: item!.request.seed,
            createdAt: new Date().toISOString(),
            payloadJson: result.payloadJson,
            sceneId,
            favorite: false
          }
          next.images.unshift(created)
          for (const encoding of result.vibeEncodings) {
            const vibe = next.vibes.find((candidate) => candidate.id === encoding.id)
            if (!vibe) continue
            next.vibeEncodings[`${vibe.id}:${item!.request.model}:${vibe.infoExtracted}`] =
              encoding.encodedBase64
            vibe.encodedModels = [...new Set([...(vibe.encodedModels ?? []), item!.request.model])]
            vibe.encodedReady = true
          }
          refreshScenesOf(next, [created])
          return { image: created, released: created.ephemeral ? trimEphemeral(next) : [] }
        })
        void releaseAppFiles(released)
        const after = await gateway<IpcInvokeMap['nai:balance']['res']>(
          'balance',
          {
            token: account.token
          },
          controller.signal
        )
        if (before.anlas != null && after.anlas != null && before.anlas > after.anlas) {
          await mutateBrowserState((next) => {
            next.anlasLog.push({
              at: new Date().toISOString(),
              spent: before.anlas! - after.anlas!
            })
          })
        }
        item.filePath = image.filePath
        item.state = 'done'
        if (image.sceneId != null) {
          emit('scenes:changed', { sceneId: image.sceneId, filePath: image.filePath })
        }
      } catch (error) {
        if (controller.signal.aborted) item.state = 'cancelled'
        else {
          item.state = 'failed'
          item.error = error instanceof Error ? error.message : String(error)
        }
      } finally {
        queueControllers.delete(item.id)
        markQueueItemFinished(item.id)
      }
      if (queue.items.some((candidate) => candidate.state === 'pending')) {
        queueReadyAt = Date.now() + randomizedGenerationDelayMs(queue.delayMs, delayRandomization)
      }
      emit('queue:changed', queueSnapshot())
      item = nextQueueItem()
    }
  } finally {
    queue.running = false
    queueRunning = false
    if (!queue.items.some(isActiveQueueItem)) queueReadyAt = 0
    emit('queue:changed', queueSnapshot())
  }
}

async function dispatch(channel: string, rawRequest: unknown): Promise<unknown> {
  const request = (rawRequest ?? {}) as Record<string, unknown>

  if (channel === 'db:status') return { version: 1, path: 'IndexedDB/nais3-web' }
  if (channel === 'app:version')
    return { version: import.meta.env.MODE === 'android' ? __NAIS_ANDROID_VERSION__ : 'web-dev' }
  if (channel === 'settings:get') {
    const state = await readBrowserState()
    return { value: state.settings[String(request.key)] ?? null }
  }
  if (channel === 'settings:set') {
    await mutateBrowserState((state) => {
      state.settings[String(request.key)] = String(request.value)
    })
    return undefined
  }

  if (channel === 'nai:verifyToken') return gateway('verify-token', request)
  if (channel === 'nai:setToken') {
    const result = await gateway<IpcInvokeMap['nai:setToken']['res']>('verify-token', request)
    if (result.valid) {
      await mutateBrowserState((state) => {
        const token = String(request.token).trim()
        const existing = activeAccount(state)
        if (existing) {
          existing.token = token
          existing.prefix = token.slice(0, 4)
          existing.suffix = token.slice(-4)
          existing.length = token.length
        } else {
          const id = crypto.randomUUID()
          state.accounts.push({
            id,
            label: 'Account 1',
            token,
            prefix: token.slice(0, 4),
            suffix: token.slice(-4),
            length: token.length,
            active: true
          })
          state.activeAccountId = id
        }
      })
    }
    return result
  }
  if (channel === 'nai:tokenStatus') {
    const account = activeAccount(await readBrowserState())
    return {
      hasToken: !!account,
      prefix: account?.prefix ?? '',
      length: account?.length ?? 0,
      // 브라우저 저장소는 OS 키체인을 쓰지 않아 잠기지 않는다
      locked: false,
      lockReason: null,
      // 브라우저 작업 공간의 저장 방식은 계정 설정에 따로 안내한다 (ui.browserAccountStorage)
      plaintextStorage: false
    }
  }
  if (channel === 'nai:revealToken')
    return { token: activeAccount(await readBrowserState())?.token ?? null }
  if (channel === 'nai:deleteToken') {
    await mutateBrowserState((state) => {
      state.accounts = []
      state.activeAccountId = null
    })
    return undefined
  }
  if (channel === 'nai:listAccounts') {
    const state = await readBrowserState()
    const balances = await Promise.all(
      state.accounts.map(async (account) => {
        const balance = await gateway<IpcInvokeMap['nai:balance']['res']>('balance', {
          token: account.token
        })
        return { ...accountInfo(account), ...balance, active: account.id === state.activeAccountId }
      })
    )
    return {
      accounts: balances.map(({ token, ...account }) => {
        void token
        return account
      }),
      activeId: state.activeAccountId,
      locked: false,
      lockReason: null,
      // 브라우저 작업 공간의 저장 방식은 계정 설정에 따로 안내한다 (ui.browserAccountStorage)
      plaintextStorage: false
    }
  }
  if (channel === 'nai:addAccount') {
    const verification = await gateway<IpcInvokeMap['nai:verifyToken']['res']>(
      'verify-token',
      request
    )
    if (!verification.valid) return verification
    const { id: accountId, label } = await mutateBrowserState((state) => {
      const token = String(request.token).trim()
      const duplicate = state.accounts.find((account) => account.token === token)
      if (duplicate) {
        state.activeAccountId = duplicate.id
        return duplicate
      }
      const account = {
        id: crypto.randomUUID(),
        label: String(request.label ?? '').trim() || `Account ${state.accounts.length + 1}`,
        token,
        prefix: token.slice(0, 4),
        suffix: token.slice(-4),
        length: token.length,
        active: true
      }
      state.accounts.push(account)
      state.activeAccountId = account.id
      return account
    })
    emit('nai:accountChanged', { accountId, reason: 'added' })
    return { ...verification, accountId, label }
  }
  if (channel === 'nai:setActiveAccount') {
    const account = await mutateBrowserState((state) => {
      const selected = state.accounts.find((candidate) => candidate.id === request.id) ?? null
      if (selected) state.activeAccountId = selected.id
      return selected
    })
    if (!account) return { active: false, anlas: null, tier: null }
    const balance = await gateway<IpcInvokeMap['nai:balance']['res']>('balance', {
      token: account.token
    })
    emit('nai:accountChanged', { accountId: account.id, reason: 'selected', label: account.label })
    return { active: true, ...balance }
  }
  if (channel === 'nai:revealAccountToken') {
    const state = await readBrowserState()
    return { token: state.accounts.find((account) => account.id === request.id)?.token ?? null }
  }
  if (channel === 'nai:deleteAccount') {
    const activeId = await mutateBrowserState((state) => {
      state.accounts = state.accounts.filter((account) => account.id !== request.id)
      if (state.activeAccountId === request.id)
        state.activeAccountId = state.accounts[0]?.id ?? null
      return state.activeAccountId
    })
    emit('nai:accountChanged', { accountId: activeId, reason: 'deleted' })
    return { activeId, locked: false, lockReason: null }
  }
  if (channel === 'nai:balance') {
    const account = activeAccount(await readBrowserState())
    return account ? gateway('balance', { token: account.token }) : { anlas: null, tier: null }
  }
  if (channel === 'nai:anlasUsage') {
    const state = await readBrowserState()
    const now = Date.now()
    const dayAgo = now - 24 * 60 * 60 * 1000
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000
    return {
      today: state.anlasLog
        .filter((entry) => Date.parse(entry.at) >= dayAgo)
        .reduce((sum, entry) => sum + entry.spent, 0),
      week: state.anlasLog
        .filter((entry) => Date.parse(entry.at) >= weekAgo)
        .reduce((sum, entry) => sum + entry.spent, 0)
    }
  }

  if (channel === 'queue:status') return queueSnapshot()
  if (channel === 'queue:enqueue') {
    const state = await readBrowserState()
    const savedDelay = Number(state.settings.gen_delay_ms)
    queue.delayMs = Number.isFinite(savedDelay) ? normalizeDelayMs(savedDelay) : 600
    delayRandomization = normalizeDelayRandomization({
      enabled: state.settings.gen_delay_random_enabled === '1',
      minusMs: Number(state.settings.gen_delay_minus_ms),
      plusMs: Number(state.settings.gen_delay_plus_ms)
    })
    const generation = request.request as GenerationRequest
    const count = Math.max(1, Number(request.count) || 1)
    const ids = Array.from({ length: count }, (_, index) => {
      const id = crypto.randomUUID()
      const seededRequest =
        index === 0 ? generation : { ...generation, seed: generation.seed + index }
      queue.items.push({
        id,
        state: 'pending',
        request: applyRandomCharacterPrompt(
          seededRequest,
          (request.randomCharacterPrompts as CharacterPromptInput[] | undefined) ?? []
        )
      })
      return id
    })
    emit('queue:changed', queueSnapshot())
    void runQueue()
    return { ids }
  }
  if (channel === 'queue:setPaused') {
    const paused = request.paused === true
    if (paused === queue.paused) return undefined
    if (paused && !queue.items.some(isActiveQueueItem)) return undefined
    queue.paused = paused
    if (paused) wakeQueueDelay()
    emit('queue:changed', queueSnapshot())
    if (!paused) void runQueue()
    return undefined
  }
  if (channel === 'queue:cancel') {
    const ids = new Set(request.ids as string[])
    queue.items.forEach((item) => {
      if (ids.has(item.id) && item.state === 'pending') {
        item.state = 'cancelled'
        markQueueItemFinished(item.id)
      }
      if (ids.has(item.id) && item.state === 'generating') queueControllers.get(item.id)?.abort()
    })
    if (!queue.items.some(isActiveQueueItem)) queueReadyAt = 0
    if (!queue.items.some((item) => item.state === 'pending')) wakeQueueDelay()
    emit('queue:changed', queueSnapshot())
    return undefined
  }
  if (channel === 'queue:reorder') {
    queue.items = reorderPending(queue.items, request.ids as string[])
    emit('queue:changed', queueSnapshot())
    return undefined
  }
  if (channel === 'gen:setDelay') {
    queue.delayMs = normalizeDelayMs(Number(request.ms))
    if (request.randomization) {
      delayRandomization = normalizeDelayRandomization(
        request.randomization as unknown as GenerationDelayRandomization
      )
    }
    await mutateBrowserState((state) => {
      state.settings.gen_delay_ms = String(queue.delayMs)
      if (request.randomization) {
        state.settings.gen_delay_random_enabled = delayRandomization.enabled ? '1' : '0'
        state.settings.gen_delay_minus_ms = String(delayRandomization.minusMs)
        state.settings.gen_delay_plus_ms = String(delayRandomization.plusMs)
      }
    })
    return undefined
  }

  if (channel === 'chars:list') {
    const state = await readBrowserState()
    return { folders: state.characterFolders, items: state.characters }
  }
  if (channel === 'chars:create') {
    const id = await mutateBrowserState((state) => {
      const id = nextBrowserId(state)
      state.characters.push({
        id,
        name: String(request.name ?? ''),
        prompt: '',
        negativePrompt: '',
        thumbnail: '',
        enabled: false,
        center: { x: 0.5, y: 0.5 },
        folderId: (request.folderId as number | null) ?? null
      })
      return id
    })
    return { id }
  }
  if (channel === 'chars:update') {
    await mutateBrowserState((state) => {
      const item = state.characters.find((candidate) => candidate.id === request.id)
      if (item) Object.assign(item, request.patch)
    })
    return undefined
  }
  if (channel === 'chars:delete') {
    await mutateBrowserState((state) => {
      state.characters = state.characters.filter((item) => item.id !== request.id)
    })
    return undefined
  }
  if (channel === 'chars:duplicate') {
    const id = await mutateBrowserState((state) => {
      const source = state.characters.find((item) => item.id === request.id)
      if (!source) return 0
      const id = nextBrowserId(state)
      state.characters.push({ ...structuredClone(source), id, name: `${source.name} copy` })
      return id
    })
    return { id }
  }
  if (channel === 'chars:pickThumbnail') {
    const file = (await pickFiles('image/*'))[0]
    if (!file) return { thumbnail: null }
    const thumbnail = await fileBase64(file)
    await mutateBrowserState((state) => {
      const item = state.characters.find((candidate) => candidate.id === request.id)
      if (item) item.thumbnail = thumbnail
    })
    return { thumbnail }
  }
  if (channel === 'chars:clearThumbnail') {
    await mutateBrowserState((state) => {
      const item = state.characters.find((candidate) => candidate.id === request.id)
      if (item) item.thumbnail = ''
    })
    return undefined
  }
  if (channel === 'chars:reorder') {
    await mutateBrowserState((state) => {
      const ordered = applyFolderOrder(
        state.characterFolders,
        state.characters,
        request.order as CharacterOrderEntry[]
      )
      state.characterFolders = ordered.folders
      state.characters = ordered.items
    })
    return undefined
  }
  if (channel.startsWith('chars:folder')) return folderDispatch(channel, request, 'character')

  if (channel === 'frags:list') {
    const state = await readBrowserState()
    return { folders: state.fragmentFolders, items: state.fragments }
  }
  if (channel === 'frags:create') {
    const id = await mutateBrowserState((state) => {
      const id = nextBrowserId(state)
      state.fragments.push({
        id,
        name: String(request.name),
        content: '',
        folderId: (request.folderId as number | null) ?? null
      })
      return id
    })
    return { id }
  }
  if (channel === 'frags:update') {
    await mutateBrowserState((state) => {
      const item = state.fragments.find((candidate) => candidate.id === request.id)
      if (item) Object.assign(item, request.patch)
    })
    return undefined
  }
  if (channel === 'frags:delete') {
    await mutateBrowserState((state) => {
      state.fragments = state.fragments.filter((item) => item.id !== request.id)
    })
    return undefined
  }
  if (channel === 'frags:duplicate') {
    const id = await mutateBrowserState((state) => {
      const source = state.fragments.find((item) => item.id === request.id)
      if (!source) return null
      const id = nextBrowserId(state)
      state.fragments.push({ ...source, id, name: `${source.name} copy` })
      return id
    })
    return { id }
  }
  if (channel === 'frags:reorder') {
    await mutateBrowserState((state) => {
      const ordered = applyFolderOrder(
        state.fragmentFolders,
        state.fragments,
        request.order as CharacterOrderEntry[]
      )
      state.fragmentFolders = ordered.folders
      state.fragments = ordered.items
    })
    return undefined
  }
  if (channel === 'frags:importTxt') {
    const files = await pickFiles('.txt,text/plain', true)
    await mutateBrowserState(async (state) => {
      for (const file of files)
        state.fragments.push({
          id: nextBrowserId(state),
          name: file.name.replace(/\.txt$/i, ''),
          content: await file.text(),
          folderId: null
        })
    })
    return { count: files.length }
  }
  if (channel === 'frags:exportTxt') {
    const fragment = (await readBrowserState()).fragments.find((item) => item.id === request.id)
    if (!fragment) return { saved: false }
    await download(
      btoa(unescape(encodeURIComponent(fragment.content))),
      `${fragment.name}.txt`,
      'text/plain;charset=utf-8'
    )
    return { saved: true }
  }
  if (channel === 'frags:exportAll') {
    throw new Error('Fragment ZIP export is not available in the browser runtime yet')
  }
  if (channel === 'frags:resetSequential') {
    resetSequentialCounters()
    return undefined
  }
  if (channel.startsWith('frags:folder')) return folderDispatch(channel, request, 'fragment')

  if (channel.startsWith('vibes:') || channel.startsWith('crefs:'))
    return refsDispatch(channel, request)
  if (channel === 'tags:search') return gateway('tags', request)
  if (channel === 'tokens:count') {
    const source = browserFragmentSource(await readBrowserState())
    return gateway('tokens', {
      ...request,
      texts: (request.texts as string[]).map((text) =>
        processWildcards(removeComments(text), source, () => 0, true)
      )
    })
  }

  if (channel === 'images:list') {
    const state = await readBrowserState()
    const offset = Number(request.offset) || 0
    const limit = Number(request.limit) || 60
    const search = compileSearchFilter(request.filter as ImageSearchFilter | undefined)
    const images = search ? filterBrowserImages(state.images, search) : state.images
    return {
      items: images.slice(offset, offset + limit).map(withThumbnailUrl),
      total: images.length,
      unfilteredTotal: state.images.length
    }
  }
  if (channel === 'search:facets') {
    return browserSearchFacets(await readBrowserState(), request.scope as 'history' | 'library')
  }
  if (channel === 'search:indexStatus') {
    // 브라우저 작업 공간은 색인 없이 매번 찾는다 — 늘 다 된 상태
    const state = await readBrowserState()
    const total = state.images.length + state.libraryImages.length
    return { indexing: false, indexed: total, total }
  }
  if (channel === 'images:payload') {
    const item = (await readBrowserState()).images.find((candidate) => candidate.id === request.id)
    return { payloadJson: item?.payloadJson ?? null }
  }
  if (channel === 'images:readForSource') {
    const item = findBrowserImage(await readBrowserState(), request.filePath)
    if (!item) return { error: 'Image not found' }
    try {
      const base64 = await imageBase64(item)
      return { base64, ...(await imageDimensions(base64)) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (channel === 'images:readMetadata') {
    const state = await readBrowserState()
    const item = findBrowserImage(state, request.filePath)
    if (!item) return { error: 'Metadata is unavailable for this image' }
    // 데스크톱의 DB payload 폴백과 같은 매핑 — 네거티브·프리셋·파라미터·캐릭터까지 복원한다
    const meta =
      'payloadJson' in item && item.payloadJson ? metadataFromPayloadJson(item.payloadJson) : null
    if (!meta) return { error: 'Metadata is unavailable for this image' }
    const seed = 'seed' in item ? (item.seed ?? undefined) : undefined
    return { meta: meta.seed == null && seed != null ? { ...meta, seed } : meta }
  }
  if (channel === 'images:analyzeArtists') {
    const state = await readBrowserState()
    const stored = findBrowserImage(state, request.filePath)
    const base64 =
      typeof request.base64 === 'string'
        ? request.base64
        : stored
          ? await imageBase64(stored).catch(() => '')
          : ''
    if (!base64) return { error: 'Image not found' }
    return gateway('analyze-artists', { imageBase64: base64 })
  }
  if (channel === 'images:removeBackgroundFree') {
    try {
      const result = await gateway<
        { base64: string; space: string } | { attempts: FreeBgRemovalAttempt[] }
      >('remove-background-free', { imageBase64: request.imageBase64 })
      if ('attempts' in result) {
        const lang = (await readBrowserState()).settings.ui_language
        const locale = isLang(lang) ? lang : 'en'
        return {
          error: freeBgRemovalFailureMessage(result.attempts, (id, ...args) =>
            translate(locale, id, args)
          )
        }
      }
      const filePath = await saveBrowserImage(
        result.base64,
        'bg-removal',
        JSON.stringify({ backgroundRemoval: 'huggingface', space: result.space })
      )
      return { filePath, base64: result.base64 }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (channel === 'images:upscale') {
    const account = activeAccount(await readBrowserState())
    if (!account) return { error: 'NAI token is not configured' }
    try {
      const result = await recordAnlasSpend(account.token, () =>
        gateway('upscale', {
          token: account.token,
          imageBase64: request.imageBase64
        })
      )
      const filePath = await saveBrowserImage(
        result.base64,
        'upscale',
        JSON.stringify({ upscale: UPSCALE_SCALE, model: UPSCALE_MODEL })
      )
      return { filePath, base64: result.base64 }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (channel === 'director:run') {
    const account = activeAccount(await readBrowserState())
    if (!account) return { error: 'NAI token is not configured' }
    try {
      const result = await recordAnlasSpend(account.token, () =>
        gateway('director', {
          token: account.token,
          method: request.method,
          imageBase64: request.imageBase64,
          prompt: request.prompt,
          defry: request.defry
        })
      )
      const filePath = await saveBrowserImage(
        result.base64,
        String(request.method),
        JSON.stringify({ director: request.method, prompt: request.prompt, defry: request.defry })
      )
      return { filePath, base64: result.base64 }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (channel === 'images:saveAs') {
    const item = findBrowserImage(await readBrowserState(), request.filePath)
    if (!item) return { saved: false }
    await downloadImage(await imageBase64(item), `nais3-${item.id}`)
    return { saved: true }
  }
  if (channel === 'images:saveBase64As') {
    await download(String(request.base64), String(request.defaultName ?? 'nais3.png'))
    return { saved: true }
  }
  if (channel === 'images:copy') {
    const item = findBrowserImage(await readBrowserState(), request.filePath)
    if (!item || !navigator.clipboard || typeof ClipboardItem === 'undefined')
      return { copied: false }
    const blob = await (await fetch(webPath(await imageBase64(item)))).blob()
    // The clipboard takes PNG: WebP or JPEG images are redrawn as one
    const png = blob.type === 'image/png' ? blob : await pngBlob(blob)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return { copied: true }
  }
  if (channel === 'images:delete') {
    // deleteFile is not honored: only the setting moves files to the trash, for every delete
    const { declined } = await deleteImages((item) => item.id === request.id)
    if (declined > 0) throw trashCancelled()
    return undefined
  }
  if (channel === 'images:clearAll') {
    // Records only: saved files stay, as the confirmation says
    const removed = await mutateBrowserState((state) => removeImages(state, () => true))
    await releaseAppFiles(removed)
    return { count: removed.length }
  }
  if (channel === 'images:setFavorite') {
    await mutateBrowserState((state) => {
      const item = state.images.find((candidate) => candidate.id === request.id)
      if (!item) return
      item.favorite = Boolean(request.favorite)
      refreshScenesOf(state, [item])
    })
    return undefined
  }
  if (channel === 'images:showInFolder') return undefined
  if (channel === 'images:saveLocal') {
    const base64 = String(request.base64)
    const filePath = await saveBrowserImage(
      base64,
      request.kind === 'pixelate' ? 'pixelate' : 'mosaic'
    )
    return { filePath }
  }

  if (channel.startsWith('scenePresets:') || channel.startsWith('scenes:'))
    return scenesDispatch(channel, request)
  if (channel.startsWith('promptPresets:')) return promptPresetsDispatch(channel, request)
  if (channel.startsWith('library:')) return libraryDispatch(channel, request)

  if (channel === 'settings:getSaveDir') {
    const storage = await androidStorage()
    if (!storage) return { dir: 'Browser downloads', isDefault: true }
    const folder = request.target === 'scene' ? storage.SCENE_FOLDER : storage.MAIN_FOLDER
    // Pictures is where Android 10+ saves; the page previewed outside the app has no native side
    const root = await storage.saveRoot().catch(() => 'Pictures')
    return { dir: `${root}/${folder}`, isDefault: true }
  }
  if (channel === 'settings:pickSaveDir') return { dir: null }
  if (channel === 'settings:resetSaveDir') return { dir: 'Browser downloads' }
  // 브라우저 모드는 브라우저 자체 확대·축소를 쓴다 — 설정의 화면 배율 항목도 숨긴다
  if (channel === 'window:getZoom' || channel === 'window:zoom') return { factor: 1 }
  if (channel === 'notify:done' && import.meta.env.MODE === 'android') {
    await notifyDoneOnAndroid(request as IpcInvokeMap['notify:done']['req'])
    return undefined
  }
  if (channel === 'notify:permission' || channel === 'notify:requestPermission') {
    if (import.meta.env.MODE === 'android') {
      const { NaisNative } = await import('./android/native')
      return channel === 'notify:permission'
        ? NaisNative.notificationPermission()
        : NaisNative.requestNotificationPermission()
    }
    // The web workspace never shows the completion notification
    return { state: 'denied' }
  }
  if (channel === 'notify:openSettings') {
    if (import.meta.env.MODE === 'android') {
      const { NaisNative } = await import('./android/native')
      await NaisNative.openNotificationSettings()
    }
    return undefined
  }
  if (
    channel === 'window:control' ||
    channel === 'window:setBackground' ||
    channel === 'notify:done' ||
    channel === 'update:start' ||
    channel === 'update:setChannel'
  )
    return undefined
  // 브라우저 모드에는 앱 업데이트가 없다 — 설정의 채널 항목도 숨긴다
  if (channel === 'update:getChannel') return { channel: 'stable' }
  if (channel === 'backup:export') {
    const state = await readBrowserState()
    const exported = exportBrowserWorkspace(state, {
      excludeImages: import.meta.env.MODE === 'android'
    })
    const path = await download(
      btoa(unescape(encodeURIComponent(JSON.stringify(exported, null, 2)))),
      // The Android app keeps every backup in one folder: date them as the desktop app does
      import.meta.env.MODE === 'android'
        ? `NAIS3-backup-${localDateStamp()}.json`
        : 'nais3-web-backup.json',
      'application/json'
    )
    return path ? { saved: true, path } : { saved: true }
  }
  if (channel === 'backup:import') {
    const file = (await pickFiles('.json,application/json'))[0]
    if (!file) return { canceled: true }
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const replaced = await mutateBrowserState((state) => {
        const prevImages = state.images
        const prevLibrary = state.libraryImages
        importBrowserWorkspace(state, parsed)
        const keptUris = new Set(
          [...state.images, ...state.libraryImages].flatMap((image) =>
            [image.uri, image.thumbUri].filter((uri): uri is string => !!uri)
          )
        )
        const orphaned = <T extends AndroidImageFile & { ephemeral?: boolean }>(
          list: T[]
        ): (AndroidImageFile & { ephemeral?: boolean })[] =>
          list.map((image) => ({
            ...image,
            uri: image.uri && !keptUris.has(image.uri) ? image.uri : undefined,
            thumbUri: image.thumbUri && !keptUris.has(image.thumbUri) ? image.thumbUri : null
          }))
        return {
          images: orphaned(prevImages),
          library: orphaned(prevLibrary)
        }
      })
      await releaseAppFiles(replaced.images)
      await releaseAppFiles(replaced.library, true)
      resetSequentialCounters()
      return { summary: 'Browser backup imported', needsPromptReload: true }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  // 브라우저 작업 공간에는 앱이 남기는 DB 백업이 없다 (IndexedDB)
  if (channel === 'backup:listRecoverable') return { items: [], current: emptyWorkspaceCounts() }
  if (channel === 'backup:recoveryNotice') return { backup: null }
  if (channel === 'backup:dismissRecoveryNotice') return undefined
  if (channel === 'backup:restore') return { error: 'Browser runtime has no database backups' }
  if (channel === 'update:status') return undefined
  // 단부루 계정은 NAI 토큰처럼 이 개발용 브라우저 프로필에 둔다 (작업 공간 백업에는 들어가지 않는다)
  if (channel === 'danbooru:getAccount') {
    const credentials = browserDanbooruCredentials(await readBrowserState())
    return {
      account: credentials ? { username: credentials.username, userId: credentials.userId } : null
    }
  }
  if (channel === 'danbooru:setAccount') {
    const { result } = await gateway<{
      result: { credentials: BrowserDanbooruCredentials } | DanbooruFailure
    }>('danbooru-verify', { userId: request.userId, apiKey: request.apiKey })
    if ('error' in result) return result
    await mutateBrowserState((state) => {
      state.settings[DANBOORU_CREDENTIALS_KEY] = JSON.stringify(result.credentials)
    })
    return {
      account: { username: result.credentials.username, userId: result.credentials.userId }
    }
  }
  if (channel === 'danbooru:clearAccount') {
    for (const controller of browserWikiControllers.values()) controller.abort()
    browserWikiControllers.clear()
    await mutateBrowserState((state) => {
      delete state.settings[DANBOORU_CREDENTIALS_KEY]
    })
    await gateway('danbooru-clear-cache', {}).catch(() => undefined)
    return undefined
  }
  if (channel === 'danbooru:cancelWiki') {
    const tag = typeof request?.tag === 'string' ? request.tag : undefined
    if (tag !== undefined) {
      browserWikiControllers.get(tag)?.abort()
      browserWikiControllers.delete(tag)
    } else {
      for (const controller of browserWikiControllers.values()) controller.abort()
      browserWikiControllers.clear()
    }
    await gateway('danbooru-cancel-wiki', tag !== undefined ? { tag } : {}).catch(() => undefined)
    return undefined
  }
  if (channel === 'danbooru:wiki') {
    const state = await readBrowserState()
    const tag = String(request.tag ?? '')
    browserWikiControllers.get(tag)?.abort()
    const controller = new AbortController()
    browserWikiControllers.set(tag, controller)
    try {
      const { result } = await gateway<{ result: DanbooruWikiResult }>(
        'danbooru-wiki',
        {
          tag,
          refresh: request.refresh === true,
          credentials: browserDanbooruCredentials(state),
          lang: resolveWikiLanguage(
            state.settings[DANBOORU_WIKI_LANGUAGE_KEY],
            state.settings.ui_language
          )
        },
        controller.signal
      )
      return result
    } finally {
      if (browserWikiControllers.get(tag) === controller) browserWikiControllers.delete(tag)
    }
  }

  throw new Error(`Browser runtime does not support ${channel}`)
}

async function folderDispatch(
  channel: string,
  request: Record<string, unknown>,
  kind: 'character' | 'fragment'
): Promise<unknown> {
  return mutateBrowserState((state) => {
    const folders = kind === 'character' ? state.characterFolders : state.fragmentFolders
    const items = kind === 'character' ? state.characters : state.fragments
    if (channel.endsWith('folderCreate')) {
      const id = nextBrowserId(state)
      folders.push({ id, name: String(request.name), collapsed: false, color: null })
      return { id }
    }
    const folder = folders.find((candidate) => candidate.id === request.id)
    if (channel.endsWith('folderRename') && folder) folder.name = String(request.name)
    if (channel.endsWith('folderCollapse') && folder) folder.collapsed = Boolean(request.collapsed)
    if (channel.endsWith('folderColor') && folder) folder.color = request.color as string | null
    if (channel.endsWith('folderDelete')) {
      const index = folders.findIndex((candidate) => candidate.id === request.id)
      if (index >= 0) folders.splice(index, 1)
      items.forEach((item) => {
        if (item.folderId === request.id) item.folderId = null
      })
    }
    return undefined
  })
}

function pushBrowserRef(
  state: BrowserState,
  vibe: boolean,
  name: string,
  thumbnail: string,
  folderId: number | null
): void {
  const id = nextBrowserId(state)
  if (vibe)
    state.vibes.push({
      id,
      name,
      thumbnail,
      enabled: true,
      strength: 0.6,
      infoExtracted: 1,
      encodedReady: false,
      folderId
    })
  else
    state.charRefs.push({
      id,
      name,
      thumbnail,
      enabled: true,
      refType: 'character&style',
      strength: 1,
      fidelity: 1,
      folderId
    })
}

async function refsDispatch(channel: string, request: Record<string, unknown>): Promise<unknown> {
  const vibe = channel.startsWith('vibes:')
  const action = channel.slice(channel.indexOf(':') + 1)
  if (action === 'add') {
    // Keep the file picker and file reads outside mutateBrowserState so IndexedDB never deadlocks
    const files = await pickFiles('image/*', true)
    if (files.length === 0) return { count: 0 }
    const picked = await Promise.all(
      files.map(async (file) => ({ name: file.name, thumbnail: await fileBase64(file) }))
    )
    const folderId = (request.folderId as number | null) ?? null
    return mutateBrowserState((state) => {
      for (const item of picked) pushBrowserRef(state, vibe, item.name, item.thumbnail, folderId)
      return { count: picked.length }
    })
  }
  return mutateBrowserState(async (state) => {
    const items = vibe ? state.vibes : state.charRefs
    const folders = vibe ? state.vibeFolders : state.charRefFolders
    if (action === 'list') return { folders, items }
    const pushRef = (name: string, thumbnail: string): void =>
      pushBrowserRef(state, vibe, name, thumbnail, (request.folderId as number | null) ?? null)
    if (action === 'importFromMetadata' && vibe) {
      // Same rules as the app: turn every vibe off, reuse items holding the same encoding,
      // and add the rest as encoding-only vibes fixed to the encoded IE
      const model = String(request.model ?? '')
      const usable = ((request.vibes as MetadataVibe[] | undefined) ?? []).filter(
        (candidate) => typeof candidate?.encoded === 'string' && candidate.encoded.length > 0
      )
      if (usable.length === 0 || !model) return { ids: [], created: 0, reused: 0 }
      const source = (request.source ?? {}) as { filePath?: string; base64?: string }
      const sourceImage = findBrowserImage(state, source.filePath)
      const thumbnail =
        source.base64?.replace(/^data:[^,]+,/, '') ??
        (sourceImage ? await imageBase64(sourceImage).catch(() => '') : '')
      const clamp = (value: unknown, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value)
          ? Math.min(1, Math.max(0, value))
          : fallback
      state.vibes.forEach((candidate) => (candidate.enabled = false))
      const ids: number[] = []
      let created = 0
      let reused = 0
      usable.forEach((meta, index) => {
        const strength = clamp(meta.strength, 0.6)
        const match = Object.entries(state.vibeEncodings).find(
          ([key, data]) => data === meta.encoded && !ids.includes(Number(key.split(':')[0]))
        )
        const existing =
          match && state.vibes.find((candidate) => candidate.id === Number(match[0].split(':')[0]))
        if (match && existing) {
          existing.enabled = true
          existing.strength = strength
          existing.infoExtracted = Number(match[0].split(':').at(-1))
          ids.push(existing.id)
          reused++
          return
        }
        const ie = clamp(meta.informationExtracted, 1)
        const id = nextBrowserId(state)
        state.vibeEncodings[`${id}:${model}:${ie}`] = meta.encoded!
        state.vibes.push({
          id,
          name: translate(browserLang(state), 'ui.metadataVibeValue', [index + 1]),
          thumbnail,
          enabled: true,
          strength,
          infoExtracted: ie,
          encodedReady: true,
          encodedModels: [model],
          encodedOnly: true,
          folderId: null
        })
        ids.push(id)
        created++
      })
      return { ids, created, reused }
    }
    if (action === 'addFrom') {
      const filePaths = (request.filePaths as string[] | undefined) ?? []
      const images = (request.images as { name: string; base64: string }[] | undefined) ?? []
      let count = 0
      for (const filePath of filePaths) {
        const image = findBrowserImage(state, filePath)
        const base64 = image ? await imageBase64(image).catch(() => '') : ''
        if (!isRefImageBase64(base64)) continue
        pushRef('', base64)
        count++
      }
      for (const image of images) {
        const base64 = String(image.base64 ?? '').replace(/^data:[^,]+,/, '')
        // Like the app, accept only PNG/JPEG/WebP, judged by content rather than the name
        if (!isRefImageBase64(base64)) continue
        pushRef(String(image.name ?? '').replace(/\.[^.]+$/, ''), base64)
        count++
      }
      return { count, failed: filePaths.length + images.length - count }
    }
    if (action === 'update') {
      const item = items.find((candidate) => candidate.id === request.id)
      if (item) {
        // 인코딩만 있는 바이브는 저장된 IE로 고정 — 앱과 같이 원본이 없어 다시 인코딩할 수 없다
        const patch = { ...((request.patch ?? {}) as Record<string, unknown>) }
        if (vibe && 'encodedOnly' in item && item.encodedOnly) delete patch.infoExtracted
        Object.assign(item, patch)
      }
      return undefined
    }
    if (action === 'delete') {
      if (vibe) state.vibes = state.vibes.filter((item) => item.id !== request.id)
      else state.charRefs = state.charRefs.filter((item) => item.id !== request.id)
      return undefined
    }
    if (action === 'duplicate') {
      const source = items.find((candidate) => candidate.id === request.id)
      if (!source) return { id: 0 }
      const id = nextBrowserId(state)
      if (vibe) state.vibes.push({ ...structuredClone(source), id } as (typeof state.vibes)[number])
      else
        state.charRefs.push({ ...structuredClone(source), id } as (typeof state.charRefs)[number])
      return { id }
    }
    if (action === 'reorder') {
      if (vibe) {
        const ordered = applyFolderOrder(
          state.vibeFolders,
          state.vibes,
          request.order as CharacterOrderEntry[]
        )
        state.vibeFolders = ordered.folders
        state.vibes = ordered.items
      } else {
        const ordered = applyFolderOrder(
          state.charRefFolders,
          state.charRefs,
          request.order as CharacterOrderEntry[]
        )
        state.charRefFolders = ordered.folders
        state.charRefs = ordered.items
      }
      return undefined
    }
    if (action === 'folderCreate') {
      const id = nextBrowserId(state)
      folders.push({ id, name: String(request.name), collapsed: false, color: null })
      return { id }
    }
    const folder = folders.find((candidate) => candidate.id === request.id)
    if (action === 'folderRename' && folder) folder.name = String(request.name)
    if (action === 'folderCollapse' && folder) folder.collapsed = Boolean(request.collapsed)
    if (action === 'folderColor' && folder) folder.color = request.color as string | null
    if (action === 'folderDelete') {
      const index = folders.findIndex((candidate) => candidate.id === request.id)
      if (index >= 0) folders.splice(index, 1)
      items.forEach((item) => {
        if (item.folderId === request.id) item.folderId = null
      })
    }
    return undefined
  })
}

async function promptPresetsDispatch(
  channel: string,
  request: Record<string, unknown>
): Promise<unknown> {
  return mutateBrowserState((state) => {
    const action = channel.slice(channel.indexOf(':') + 1)
    if (action === 'list') return { items: state.promptPresets }
    if (action === 'create') {
      const id = nextBrowserId(state)
      state.promptPresets.push({
        id,
        name: String(request.name),
        prompt: String(request.prompt),
        negativePrompt: String(request.negativePrompt),
        params: (request.params as never) ?? null,
        promptParts: null
      })
      return { id }
    }
    if (action === 'update') {
      const item = state.promptPresets.find((candidate) => candidate.id === request.id)
      if (item) Object.assign(item, request.patch)
    }
    if (action === 'duplicate') {
      // 데스크톱과 같이 내용 전체 복사 + 현재 언어의 복제 이름, 목록 끝에 추가
      const source = state.promptPresets.find((item) => item.id === request.id)
      if (!source) return { id: 0 }
      const id = nextBrowserId(state)
      const lang = state.settings.ui_language
      state.promptPresets.push({
        ...structuredClone(source),
        id,
        name: translate(isLang(lang) ? lang : 'en', 'ui.valueCopy', [source.name])
      })
      return { id }
    }
    if (action === 'delete')
      state.promptPresets = state.promptPresets.filter((item) => item.id !== request.id)
    if (action === 'reorder')
      state.promptPresets = reorderByIds(state.promptPresets, request.ids as number[])
    return undefined
  })
}

/**
 * Like the desktop queue: jobs for deleted scenes must not keep running. Pending ones are
 * cancelled; a running one keeps its paid image but no longer attaches it to the scene.
 */
function detachBrowserQueueScenes(sceneIds: readonly number[]): void {
  if (sceneIds.length === 0) return
  const deleted = new Set(sceneIds)
  let changed = false
  for (const item of queue.items) {
    const sceneId = item.request.sceneId
    if (sceneId === undefined || !deleted.has(sceneId)) continue
    if (item.state === 'pending') {
      item.state = 'cancelled'
      markQueueItemFinished(item.id)
      changed = true
    } else if (item.state === 'generating') {
      item.request = { ...item.request, sceneId: undefined }
      changed = true
    }
  }
  if (changed) emit('queue:changed', queueSnapshot())
}

const SCENE_DELETING_CHANNELS = new Set([
  'scenes:delete',
  'scenes:bulkDelete',
  'scenePresets:delete'
])

async function scenesDispatch(channel: string, request: Record<string, unknown>): Promise<unknown> {
  if (channel === 'scenes:deleteNonFavorites') {
    const { deleted } = await deleteImages(
      (image) => image.sceneId === request.sceneId && !image.favorite
    )
    return { deleted }
  }
  if (channel === 'scenes:bulkClearImages') {
    const ids = new Set(request.ids as number[])
    const { deleted } = await deleteImages(
      (image) => image.sceneId != null && ids.has(image.sceneId)
    )
    return { deleted }
  }
  if (!SCENE_DELETING_CHANNELS.has(channel)) return mutateScenes(channel, request)
  const sceneIds = async (): Promise<number[]> =>
    (await readBrowserState()).scenes.map((scene) => scene.id)
  const before = await sceneIds()
  const result = await mutateScenes(channel, request)
  const after = new Set(await sceneIds())
  detachBrowserQueueScenes(before.filter((id) => !after.has(id)))
  return result
}

async function mutateScenes(channel: string, request: Record<string, unknown>): Promise<unknown> {
  return mutateBrowserState((state) => {
    if (channel === 'scenePresets:list') return { items: state.scenePresets }
    if (channel === 'scenePresets:create') {
      const id = nextBrowserId(state)
      state.scenePresets.push({
        id,
        name: String(request.name),
        defaultWidth: null,
        defaultHeight: null,
        characterIds: null
      })
      return { id }
    }
    if (channel === 'scenePresets:rename') {
      const item = state.scenePresets.find((candidate) => candidate.id === request.id)
      if (item) item.name = String(request.name)
      return undefined
    }
    if (channel === 'scenePresets:delete') {
      state.scenePresets = state.scenePresets.filter((item) => item.id !== request.id)
      state.scenes = state.scenes.filter((item) => item.presetId !== request.id)
      return undefined
    }
    if (channel === 'scenePresets:reorder') {
      state.scenePresets = reorderByIds(state.scenePresets, request.ids as number[])
      return undefined
    }
    if (
      channel === 'scenePresets:setDefaultResolution' ||
      channel === 'scenePresets:setCharacters'
    ) {
      const item = state.scenePresets.find((candidate) => candidate.id === request.id)
      if (item && channel.endsWith('setDefaultResolution')) {
        item.defaultWidth = Number(request.width)
        item.defaultHeight = Number(request.height)
      }
      if (item && channel.endsWith('setCharacters'))
        item.characterIds = request.characterIds as number[] | null
      return undefined
    }
    if (channel === 'scenes:list')
      return {
        items: state.scenes
          .filter((scene) => scene.presetId === request.presetId)
          .map(withThumbnailUrl)
      }
    if (channel === 'scenes:get') {
      const scene = state.scenes.find((item) => item.id === request.id)
      return { scene: scene ? withThumbnailUrl(scene) : null }
    }
    if (channel === 'scenes:create') {
      const preset = state.scenePresets.find((item) => item.id === request.presetId)
      const id = nextBrowserId(state)
      state.scenes.push({
        id,
        presetId: Number(request.presetId),
        name: String(request.name),
        prompt: '',
        negativePrompt: '',
        width: preset?.defaultWidth ?? 832,
        height: preset?.defaultHeight ?? 1216,
        reserveCount: 0,
        reserves: {},
        thumbnail: '',
        thumbnailPath: '',
        imageCount: 0,
        hasFavorite: false
      })
      return { id }
    }
    if (channel === 'scenes:update') {
      const scene = state.scenes.find((item) => item.id === request.id)
      if (scene) Object.assign(scene, request.patch)
      return undefined
    }
    if (channel === 'scenes:duplicate') {
      const source = state.scenes.find((item) => item.id === request.id)
      if (!source) return { id: 0 }
      const id = nextBrowserId(state)
      state.scenes.push({ ...structuredClone(source), id, name: `${source.name} copy` })
      return { id }
    }
    if (channel === 'scenes:delete')
      state.scenes = state.scenes.filter((item) => item.id !== request.id)
    if (channel === 'scenes:reorder')
      state.scenes = reorderByIds(state.scenes, request.ids as number[])
    if (channel === 'scenes:setReserveAll')
      state.scenes
        .filter((item) => item.presetId === request.presetId)
        .forEach((item) => {
          item.reserves = Number(request.count) > 0 ? { '': Number(request.count) } : {}
          item.reserveCount = Number(request.count)
        })
    if (channel === 'scenes:adjustReserveAll') {
      state.scenes
        .filter((item) => item.presetId === request.presetId)
        .forEach((item) => {
          const castId = String(request.castId)
          item.reserves[castId] = Math.max(0, (item.reserves[castId] ?? 0) + Number(request.delta))
          item.reserveCount = Object.values(item.reserves).reduce((sum, value) => sum + value, 0)
        })
    }
    if (channel === 'scenes:setReserves') {
      const scene = state.scenes.find((item) => item.id === request.id)
      if (scene) {
        scene.reserves = request.reserves as Record<string, number>
        scene.reserveCount = Object.values(scene.reserves).reduce((sum, value) => sum + value, 0)
      }
    }
    if (channel === 'scenes:reservedTotal')
      return { total: state.scenes.reduce((sum, scene) => sum + scene.reserveCount, 0) }
    if (channel === 'scenes:images') {
      const all = state.images.filter(
        (image) => image.sceneId === request.sceneId && (!request.favoritesOnly || image.favorite)
      )
      const offset = Number(request.offset) || 0
      const limit = Number(request.limit) || 60
      return {
        items: all.slice(offset, offset + limit).map((image) => ({
          id: image.id,
          filePath: image.filePath,
          thumbnailUrl: thumbnailUrlOf(image),
          seed: image.seed,
          favorite: image.favorite
        })),
        total: all.length
      }
    }
    if (channel === 'scenes:bulkMove')
      state.scenes
        .filter((item) => (request.ids as number[]).includes(item.id))
        .forEach((item) => {
          item.presetId = Number(request.presetId)
        })
    if (channel === 'scenes:bulkDelete')
      state.scenes = state.scenes.filter((item) => !(request.ids as number[]).includes(item.id))
    if (channel === 'scenes:bulkSetResolution')
      state.scenes
        .filter((item) => (request.ids as number[]).includes(item.id))
        .forEach((item) => {
          item.width = Number(request.width)
          item.height = Number(request.height)
        })
    if (channel === 'scenes:bulkAdjustReserve') {
      state.scenes
        .filter((item) => (request.ids as number[]).includes(item.id))
        .forEach((item) => {
          const castId = String(request.castId)
          item.reserves[castId] = Math.max(0, (item.reserves[castId] ?? 0) + Number(request.delta))
          item.reserveCount = Object.values(item.reserves).reduce((sum, value) => sum + value, 0)
        })
    }
    if (channel === 'scenes:bulkClearFavorites') {
      const images = state.images.filter((image) =>
        (request.ids as number[]).includes(image.sceneId ?? -1)
      )
      images.forEach((image) => {
        image.favorite = false
      })
      refreshScenesOf(state, images)
    }
    if (
      channel.endsWith('exportJson') ||
      channel.endsWith('exportZip') ||
      channel.endsWith('bulkExportZip') ||
      channel === 'scenes:importJson'
    ) {
      throw new Error(`${channel} is not available in the browser runtime yet`)
    }
    if (channel === 'scenes:openFolder') return { ok: false }
    return undefined
  })
}

/** A new library record; the Android app keeps the bytes in a copy among its own files */
async function newLibraryImage(
  state: BrowserState,
  name: string,
  base64: string,
  stackId: number | null
): Promise<BrowserLibraryImage> {
  const storage = await androidStorage()
  const stored = storage
    ? await storage.storeImage(base64, {
        place: 'app',
        folder: storage.LIBRARY_FOLDER,
        stem: name.replace(/\.[^.]+$/, '') || 'image'
      })
    : null
  return {
    id: nextBrowserId(state),
    name,
    filePath: stored?.filePath ?? webPath(base64),
    thumbnail: stored ? '' : base64,
    width: null,
    height: null,
    stackId,
    base64: stored ? '' : base64,
    ...(stored ? { uri: stored.uri, thumbUri: stored.thumbUri, thumbUrl: stored.thumbUrl } : {})
  }
}

async function libraryDispatch(
  channel: string,
  request: Record<string, unknown>
): Promise<unknown> {
  if (channel === 'library:delete') {
    const ids = new Set(request.ids as number[])
    const removed = await mutateBrowserState((state) => {
      const removed = state.libraryImages.filter((item) => ids.has(item.id))
      state.libraryImages = state.libraryImages.filter((item) => !ids.has(item.id))
      return removed
    })
    // Library images are copies kept by the app, like the desktop app's library folder
    await releaseAppFiles(removed, true)
    return undefined
  }
  const action = channel.slice(channel.indexOf(':') + 1)
  if (action === 'import') {
    // Keep the file picker and file reads outside mutateBrowserState so IndexedDB never deadlocks
    const files = await pickFiles('image/*', true)
    if (files.length === 0) return { count: 0 }
    const picked = await Promise.all(
      files.map(async (file) => ({ name: file.name, base64: await fileBase64(file) }))
    )
    const stackId = (request.stackId as number | null) ?? null
    return mutateBrowserState(async (state) => {
      for (const item of picked)
        state.libraryImages.push(await newLibraryImage(state, item.name, item.base64, stackId))
      return { count: picked.length }
    })
  }
  return mutateBrowserState(async (state) => {
    if (action === 'list') {
      const stackId = request.stackId as number | null | undefined
      const scoped = state.libraryImages.filter((item) =>
        stackId === undefined || stackId === null ? item.stackId == null : item.stackId === stackId
      )
      const search = compileSearchFilter(request.filter as ImageSearchFilter | undefined)
      const allStacks = search !== null && request.searchAllStacks === true
      const all = search
        ? filterBrowserLibrary(state, allStacks ? state.libraryImages : scoped, search)
        : scoped
      const stackNames = new Map(state.libraryStacks.map((stack) => [stack.id, stack.name]))
      const offset = Number(request.offset) || 0
      const limit = Number(request.limit) || 60
      const stacks = state.libraryStacks.map((stack) => {
        const images = state.libraryImages.filter((item) => item.stackId === stack.id)
        return {
          id: stack.id,
          name: stack.name,
          count: images.length,
          coverUrl: thumbnailUrlOf(images.at(-1))
        }
      })
      return {
        items: all.slice(offset, offset + limit).map((item) => ({
          ...withThumbnailUrl(item),
          ...(allStacks
            ? { stackName: item.stackId != null ? (stackNames.get(item.stackId) ?? null) : null }
            : {})
        })),
        stacks: stackId === undefined || stackId === null || allStacks ? stacks : [],
        total: all.length,
        unfilteredTotal: allStacks ? state.libraryImages.length : scoped.length
      }
    }
    if (action === 'importImages') {
      const images = request.images as { name: string; base64: string }[]
      const stackId = (request.stackId as number | null) ?? null
      for (const image of images)
        state.libraryImages.push(await newLibraryImage(state, image.name, image.base64, stackId))
      return { count: images.length }
    }
    if (action === 'importPaths') {
      const source = state.images.filter((image) =>
        (request.filePaths as string[]).includes(image.filePath)
      )
      const stackId = (request.stackId as number | null) ?? null
      for (const image of source) {
        // A copy: the history record and its file can go without taking the library image along
        const base64 = await imageBase64(image)
        const kind = imageKind(base64) ?? 'png'
        state.libraryImages.push(
          await newLibraryImage(state, `image-${state.nextId}.${kind}`, base64, stackId)
        )
      }
      return { count: source.length }
    }
    if (action === 'reorder')
      state.libraryImages = reorderByIds(state.libraryImages, request.ids as number[])
    if (action === 'stackCreate') {
      const id = nextBrowserId(state)
      state.libraryStacks.push({ id, name: String(request.name), count: 0, coverThumbnail: '' })
      state.libraryImages
        .filter((item) => (request.imageIds as number[]).includes(item.id))
        .forEach((item) => {
          item.stackId = id
        })
      return { id }
    }
    if (action === 'stackRename') {
      const stack = state.libraryStacks.find((item) => item.id === request.id)
      if (stack) stack.name = String(request.name)
    }
    if (action === 'stackDelete') {
      state.libraryStacks = state.libraryStacks.filter((item) => item.id !== request.id)
      state.libraryImages
        .filter((item) => item.stackId === request.id)
        .forEach((item) => {
          item.stackId = null
        })
    }
    if (action === 'stackSet')
      state.libraryImages
        .filter((item) => (request.imageIds as number[]).includes(item.id))
        .forEach((item) => {
          item.stackId = request.stackId as number | null
        })
    if (action === 'export') {
      const images = state.libraryImages.filter((item) =>
        (request.ids as number[]).includes(item.id)
      )
      for (const [index, image] of images.entries())
        await downloadImage(
          await imageBase64(image),
          `${String(request.prefix ?? 'nais3')}_${String(index + 1).padStart(3, '0')}`
        )
      return { count: images.length }
    }
    if (action === 'exportStack') {
      const images = state.libraryImages.filter((item) => item.stackId === request.id)
      for (const [index, image] of images.entries())
        await downloadImage(await imageBase64(image), `nais3_${String(index + 1).padStart(3, '0')}`)
      return { count: images.length }
    }
    return undefined
  })
}

function install(): void {
  if (window.nais) return
  const api: NaisApi = {
    runtime: 'browser',
    invoke<C extends keyof IpcInvokeMap>(channel: C, request: IpcInvokeMap[C]['req']) {
      return dispatch(channel, request) as Promise<IpcInvokeMap[C]['res']>
    },
    on<C extends keyof IpcEventMap>(channel: C, listener: (payload: IpcEventMap[C]) => void) {
      const set = listeners.get(channel) ?? new Set<(payload: unknown) => void>()
      listeners.set(channel, set)
      const wrapped = (payload: unknown): void => listener(payload as IpcEventMap[C])
      set.add(wrapped)
      return () => set.delete(wrapped)
    }
  }
  window.nais = api
  if (import.meta.env.MODE === 'android') {
    void import('./android/native').then(({ installAndroidShell }) => installAndroidShell())
    void import('./android/background').then(({ installBackgroundGeneration }) =>
      installBackgroundGeneration()
    )
  }
}

install()
