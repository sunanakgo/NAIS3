import {
  registerPlugin,
  SystemBars,
  SystemBarsStyle,
  type PluginListenerHandle
} from '@capacitor/core'
import { goBack } from '../../lib/nav-history'
import { isCompact } from '../../lib/platform'
import { useLayoutStore } from '../../stores/layout-store'

/**
 * Native pieces of the Android app (mobile/android/.../NaisNativePlugin.java).
 */
interface NaisNativePlugin {
  /**
   * Saves to Pictures/NAIS3 (images) or Download/NAIS3 (other files); path is where the file
   * ended up, as a file manager shows it
   */
  saveFile(options: {
    data: string
    name: string
    mime: string
  }): Promise<{ uri: string; path: string }>
  /**
   * Saves an image under Pictures/(folder) ("gallery") or the app's own files ("app"), named
   * as the desktop app names it, with a 640px WebP thumbnail in the app's files
   */
  saveImage(options: {
    data: string
    place: 'gallery' | 'app'
    folder: string
    stem: string
    numbered?: boolean
  }): Promise<{ uri: string; thumb: string | null }>
  /** The folder gallery images go under, as a file manager shows it */
  saveRoot(): Promise<{ root: string }>
  /** Asks to move gallery images to the trash (Android 11+); declined when the person cancels */
  trash(options: { uris: string[] }): Promise<{ declined: boolean }>
  /** Deletes the app's own files (thumbnails, unsaved images, library copies) */
  deleteFiles(options: { uris: string[] }): Promise<{ deleted: number }>
  /** Sends the app to the background, as the back button does on a home screen */
  moveToBack(): Promise<void>
  /** denied: only the system settings can turn notifications on */
  notificationPermission(): Promise<{ state: NotificationState }>
  /** Asks for the notification permission where Android can still ask (Android 13+) */
  requestNotificationPermission(): Promise<{ state: NotificationState }>
  /** Opens the app's notification settings */
  openNotificationSettings(): Promise<void>
  /**
   * Keeps the app running while the queue generates, with a progress notification that has a
   * Stop action; called again, it updates the notification. running is false when Android did
   * not let it start (the app was not in front)
   */
  showGeneration(options: {
    title: string
    text: string
    stop: string
    channel: string
    done: number
    total: number
  }): Promise<{ running: boolean }>
  /** Removes the progress notification and lets the app sleep again */
  hideGeneration(): Promise<void>
  /** Says the queue finished, unless the app is in front or notifications are off */
  notifyDone(options: {
    title: string
    text: string
    silent: boolean
    channel: string
  }): Promise<{ shown: boolean }>
  /** The progress notification's Stop was tapped */
  addListener(event: 'generationStop', listener: () => void): Promise<PluginListenerHandle>
}

export type NotificationState = 'granted' | 'prompt' | 'denied'

export const NaisNative = registerPlugin<NaisNativePlugin>('NaisNative')

/** Saves a new file and returns where it ended up, as a file manager shows it */
export async function saveFile(base64: string, name: string, mime: string): Promise<string> {
  const { path } = await NaisNative.saveFile({ data: base64, name, mime })
  return path
}

/** Status and navigation bar icons follow the app's theme, not the system's */
function syncSystemBars(): void {
  const dark = document.documentElement.dataset.theme === 'dark'
  void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(
    () => {}
  )
}

/**
 * What back does when nothing on the page took the Escape: on a phone, show the image pane
 * first, then step back through the pages. With nowhere left to go, the app goes to the
 * background as it would from a home screen.
 */
function stepBack(): void {
  const layout = useLayoutStore.getState()
  if (isCompact() && !layout.onboardingOpen && layout.compactPane !== 'view') {
    layout.setCompactPane('view')
    return
  }
  if (!layout.onboardingOpen && goBack()) return
  void NaisNative.moveToBack().catch(() => {})
}

/** How long the back button waits for Escape to change the page before leaving */
const BACK_SETTLE_MS = 250

/**
 * The back button sends Escape, which closes the dialog, menu or view on top as it does
 * on desktop. When nothing on the page reacts, it steps back (stepBack).
 * MainActivity calls this and moves the task back itself if it is missing.
 */
function handleBack(): boolean {
  const target =
    document.activeElement instanceof HTMLElement ? document.activeElement : document.body
  let changed = false
  const observer = new MutationObserver(() => {
    changed = true
  })
  // Overlays close by unmounting or by flipping one of these; ignore other attribute churn
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['data-state', 'open', 'hidden', 'aria-expanded']
  })
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  )
  window.setTimeout(() => {
    observer.disconnect()
    if (!changed) stepBack()
  }, BACK_SETTLE_MS)
  return true
}

declare global {
  interface Window {
    naisAndroidBack?: () => boolean
  }
}

export function installAndroidShell(): void {
  syncSystemBars()
  new MutationObserver(syncSystemBars).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  })
  window.naisAndroidBack = handleBack
}
