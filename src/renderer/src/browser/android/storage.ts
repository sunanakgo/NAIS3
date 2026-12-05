import { Capacitor } from '@capacitor/core'
import { NaisNative } from './native'

/**
 * Where the Android app keeps images. Saved images go to the gallery (Pictures/NAIS3) under the
 * folders and names the desktop app uses (src/main/images/storage.ts). Images kept while
 * auto-save is off, library copies and thumbnails go to the app's own files. The page shows and
 * reads all of them through the URLs Capacitor serves from https://localhost.
 */

export const MAIN_FOLDER = 'NAIS3/NAIS3_output'
export const SCENE_FOLDER = 'NAIS3/NAIS3_scene'
/** App-file folder for main images generated while auto-save is off */
export const EPHEMERAL_FOLDER = 'ephemeral'
/** App-file folder for images imported into the library */
export const LIBRARY_FOLDER = 'library'
/** MediaStore takes at most this many images in one trash request */
const TRASH_BATCH = 2000

/** The characters the desktop app replaces in folder and file names */
function safe(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '_').trim()
}

/** NAIS3_output, or NAIS3_output/YYYY-MM in local time when date folders are on */
export function mainFolder(dateFolders: boolean, now: Date): string {
  if (!dateFolders) return MAIN_FOLDER
  return `${MAIN_FOLDER}/${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

/** NAIS3_scene/(preset)/(scene), with the desktop app's fallbacks for empty names */
export function sceneFolder(presetName: string | null, sceneName: string, sceneId: number): string {
  return `${SCENE_FOLDER}/${safe(presetName ?? '') || '기본'}/${sceneStem(sceneName, sceneId)}`
}

/** NAIS3_(UTC time to the second)_(seed); the native side adds _2, _3 for the same second */
export function mainStem(seed: number, now: Date): string {
  return `NAIS3_${now.toISOString().replace(/[:.]/g, '-').slice(0, 19)}_${seed}`
}

/** Scene images are named after the scene, then numbered after the highest one in the folder */
export function sceneStem(sceneName: string, sceneId: number): string {
  return safe(sceneName) || `씬-${sceneId}`
}

export interface StoredImage {
  /** content:// (gallery) or file:// (app files) uri the native side wrote */
  uri: string
  /** URL the page shows and reads the image from */
  filePath: string
  /** file:// uri of the 640px thumbnail in the app's files, when one could be made */
  thumbUri: string | null
  /** URL of the thumbnail, or of the image itself when there is none */
  thumbUrl: string
}

export async function storeImage(
  base64: string,
  target: { place: 'gallery' | 'app'; folder: string; stem: string; numbered?: boolean }
): Promise<StoredImage> {
  const { uri, thumb } = await NaisNative.saveImage({ data: base64, ...target })
  const filePath = Capacitor.convertFileSrc(uri)
  return {
    uri,
    filePath,
    thumbUri: thumb,
    thumbUrl: thumb ? Capacitor.convertFileSrc(thumb) : filePath
  }
}

/**
 * Asks to move gallery images to the trash (Android 11+, one system dialog per 2000 images).
 * Returns the uris the person declined to trash; older Android versions trash nothing and
 * decline nothing.
 */
export async function trashImages(uris: string[]): Promise<Set<string>> {
  const declined = new Set<string>()
  const gallery = [...new Set(uris.filter((uri) => uri.startsWith('content://')))]
  for (let start = 0; start < gallery.length; start += TRASH_BATCH) {
    const batch = gallery.slice(start, start + TRASH_BATCH)
    const result = await NaisNative.trash({ uris: batch })
    if (result.declined) batch.forEach((uri) => declined.add(uri))
  }
  return declined
}

/** Deletes the app's own files (thumbnails, unsaved images, library copies); best effort */
export async function deleteAppFiles(uris: (string | null | undefined)[]): Promise<void> {
  const files = [...new Set(uris.filter((uri): uri is string => !!uri?.startsWith('file://')))]
  if (files.length === 0) return
  await NaisNative.deleteFiles({ uris: files }).catch(() => undefined)
}

let rootPromise: Promise<string> | null = null

/** The folder gallery images go under, as a file manager shows it (Pictures on Android 10+) */
export function saveRoot(): Promise<string> {
  rootPromise ??= NaisNative.saveRoot()
    .then(({ root }) => root)
    .catch((error: unknown) => {
      rootPromise = null
      throw error
    })
  return rootPromise
}
