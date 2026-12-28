import type {
  CharRefItem,
  CharacterCard,
  Fragment,
  HistoryItem,
  LibraryImage,
  LibraryStack,
  ListFolder,
  NaiAccountInfo,
  PromptPreset,
  Scene,
  ScenePreset,
  VibeItem
} from '@shared/types'

const DB_NAME = 'nais3-web'
const STORE_NAME = 'runtime'
const STATE_KEY = 'state'

export interface BrowserAccount extends Omit<NaiAccountInfo, 'tier' | 'anlas' | 'usage'> {
  token: string
}

// Persisted records keep the base64 `thumbnail` / `coverThumbnail` fields so existing IndexedDB
// state stays readable; responses map them to the URL fields of the shared types.
// The Android app keeps image bytes in files instead (android/storage.ts): its records leave
// `thumbnail` and `base64` empty, and `filePath` / `thumbUrl` are URLs the app serves.
export interface AndroidImageFile {
  /** content:// (gallery) or file:// (app files) uri of the image */
  uri?: string
  /** file:// uri of the thumbnail in the app's files */
  thumbUri?: string | null
  /** Served URL of the thumbnail */
  thumbUrl?: string
}

export interface BrowserImage extends Omit<HistoryItem, 'thumbnailUrl'>, AndroidImageFile {
  thumbnail: string
  base64: string
  payloadJson: string | null
  sceneId: number | null
  favorite: boolean
  /** Generated while auto-save was off: kept in the app's files, newest few only */
  ephemeral?: boolean
}

export interface BrowserLibraryImage extends Omit<LibraryImage, 'thumbnailUrl'>, AndroidImageFile {
  thumbnail: string
  base64: string
}

export interface BrowserScene extends Omit<Scene, 'thumbnailUrl'> {
  thumbnail: string
  /** Served URL of the cover image's thumbnail (Android) */
  thumbUrl?: string
}

export interface BrowserLibraryStack extends Omit<LibraryStack, 'coverUrl'> {
  coverThumbnail: string
}

export interface BrowserState {
  nextId: number
  settings: Record<string, string>
  accounts: BrowserAccount[]
  activeAccountId: string | null
  anlasLog: { at: string; spent: number }[]
  characterFolders: ListFolder[]
  characters: CharacterCard[]
  fragmentFolders: ListFolder[]
  fragments: Fragment[]
  vibeFolders: ListFolder[]
  vibes: VibeItem[]
  vibeEncodings: Record<string, string>
  charRefFolders: ListFolder[]
  charRefs: CharRefItem[]
  promptPresets: PromptPreset[]
  scenePresets: ScenePreset[]
  scenes: BrowserScene[]
  images: BrowserImage[]
  libraryImages: BrowserLibraryImage[]
  libraryStacks: BrowserLibraryStack[]
}

export function emptyState(): BrowserState {
  return {
    nextId: 1,
    // 새 브라우저 작업 공간에서만 온보딩 표시 (저장된 상태가 있으면 그 settings가 덮어쓴다)
    settings: { onboarding_pending: '1' },
    accounts: [],
    activeAccountId: null,
    anlasLog: [],
    characterFolders: [],
    characters: [],
    fragmentFolders: [],
    fragments: [],
    vibeFolders: [],
    vibes: [],
    vibeEncodings: {},
    charRefFolders: [],
    charRefs: [],
    promptPresets: [],
    scenePresets: [],
    scenes: [],
    images: [],
    libraryImages: [],
    libraryStacks: []
  }
}

let databasePromise: Promise<IDBDatabase> | null = null
let mutationQueue: Promise<unknown> = Promise.resolve()

function database(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'))
  })
  return databasePromise
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode)
    const request = run(tx.objectStore(STORE_NAME))
    tx.oncomplete = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

export async function readBrowserState(): Promise<BrowserState> {
  const stored = await transaction<BrowserState | undefined>('readonly', (store) =>
    store.get(STATE_KEY)
  )
  return stored ? { ...emptyState(), ...stored } : emptyState()
}

export function mutateBrowserState<T>(
  mutator: (state: BrowserState) => T | Promise<T>
): Promise<T> {
  const operation = mutationQueue.then(async () => {
    const state = await readBrowserState()
    const result = await mutator(state)
    await transaction<IDBValidKey>('readwrite', (store) => store.put(state, STATE_KEY))
    return result
  })
  mutationQueue = operation.catch(() => undefined)
  return operation
}

export function nextBrowserId(state: BrowserState): number {
  const id = state.nextId
  state.nextId += 1
  return id
}
