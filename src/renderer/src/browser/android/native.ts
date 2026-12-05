import { registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { goBack } from '../../lib/nav-history'
import { isCompact } from '../../lib/platform'
import { useLayoutStore } from '../../stores/layout-store'

/**
 * Native pieces of the Android app (mobile/android/.../NaisNativePlugin.java).
 */
interface NaisNativePlugin {
  /** Saves to Pictures/NAIS3 (images) or Download/NAIS3 (other files) */
  saveFile(options: { data: string; name: string; mime: string }): Promise<{ uri: string }>
  /** Sends the app to the background, as the back button does on a home screen */
  moveToBack(): Promise<void>
}

const NaisNative = registerPlugin<NaisNativePlugin>('NaisNative')

export async function saveFile(base64: string, name: string, mime: string): Promise<void> {
  await NaisNative.saveFile({ data: base64, name, mime })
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
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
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
