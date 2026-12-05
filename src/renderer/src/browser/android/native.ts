import { registerPlugin } from '@capacitor/core'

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

/** The desktop window's minimum width; narrower screens get this layout scaled to fit */
const MIN_LAYOUT_WIDTH = 1080

function fitViewport(): void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'viewport'
    document.head.append(meta)
  }
  meta.content =
    window.screen.width >= MIN_LAYOUT_WIDTH
      ? 'width=device-width, initial-scale=1'
      : `width=${MIN_LAYOUT_WIDTH}`
}

/** How long the back button waits for Escape to change the page before leaving */
const BACK_SETTLE_MS = 250

/**
 * The back button sends Escape, which closes the dialog, menu or view on top as it does
 * on desktop. When nothing on the page reacts, the app goes to the background.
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
    if (!changed) void NaisNative.moveToBack().catch(() => {})
  }, BACK_SETTLE_MS)
  return true
}

declare global {
  interface Window {
    naisAndroidBack?: () => boolean
  }
}

export function installAndroidShell(): void {
  fitViewport()
  window.screen.orientation.addEventListener('change', fitViewport)
  window.naisAndroidBack = handleBack
}
