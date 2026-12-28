import { useSyncExternalStore } from 'react'

/** The Android app. The build mode is known when bundling, so other builds drop Android-only code */
export const isAndroid = import.meta.env.MODE === 'android'

/** macOS draws its own window buttons (traffic lights) */
export const isMac =
  !isAndroid && typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac')

/** Windows and Linux windows have no frame, so the title bar draws ─ □ ✕. A phone has no window */
export const hasWindowControls = !isMac && !isAndroid

/**
 * Narrower than the three panels need (prompt 340px + history 240px + a usable preview), or too
 * short for them. Only the Android app switches: the desktop window never gets this small
 */
const COMPACT_QUERY = '(max-width: 899px), (max-height: 539px)'

let compactQuery: MediaQueryList | null = null
function compactMedia(): MediaQueryList {
  compactQuery ??= window.matchMedia(COMPACT_QUERY)
  return compactQuery
}

/** One panel at a time with tabs at the bottom, instead of the prompt, preview and history side by side */
export function isCompact(): boolean {
  return isAndroid && compactMedia().matches
}

function subscribeCompact(onChange: () => void): () => void {
  if (!isAndroid) return () => {}
  const media = compactMedia()
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribeCompact, isCompact)
}
