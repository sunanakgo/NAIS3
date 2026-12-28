/**
 * App modals carry this attribute (DialogContent and the lightbox set it).
 * Popovers also render role="dialog", so keyboard guards look for this marker instead
 * of the role. The value names the modal so a guard can let its own dialog through.
 */
export const MODAL_ATTR = 'data-app-modal'

/** Value of MODAL_ATTR on the generation parameters dialog. */
export const PARAMS_MODAL = 'params'

/** Value of MODAL_ATTR on the image lightbox. */
export const LIGHTBOX_MODAL = 'lightbox'

/** True when an app modal is open, ignoring modals whose MODAL_ATTR value is in `except`. */
export function hasOpenModal(except: readonly string[] = []): boolean {
  if (typeof document === 'undefined') return false
  for (const el of document.querySelectorAll(`[${MODAL_ATTR}]`)) {
    if (el.getAttribute('data-state') === 'closed') continue
    if (!except.includes(el.getAttribute(MODAL_ATTR) ?? '')) return true
  }
  return false
}
