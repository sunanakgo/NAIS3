import type { QueueItemState, QueueStatus } from '@shared/types'
import { t } from '../../lib/i18n'
import { NaisNative } from './native'

/**
 * Keeps generation going with the app in the background or the screen off: from the first
 * queued image until the queue is empty, a foreground service (GenerationService.java) keeps
 * the app running. Its notification counts through the batch and has a Stop action; Android
 * shows it only once the queue has run for a few seconds.
 */

const isActive = (state: QueueItemState): boolean => state === 'pending' || state === 'generating'

/** Every image queued since the queue was last empty, so the count covers the whole batch */
const batch = new Set<string>()
let running = false
/** Android did not start the service (the app was not in front); try again next batch */
let refused = false
/** What the notification says now; a queue change that leaves it alone sends nothing */
let shown = ''

function follow(queue: QueueStatus): void {
  const active = queue.items.filter((item) => isActive(item.state))
  if (active.length === 0) {
    batch.clear()
    refused = false
    shown = ''
    if (running) {
      running = false
      void NaisNative.hideGeneration().catch(() => {})
    }
    return
  }
  // A cancelled image leaves the count; a finished or failed one counts as done
  for (const item of queue.items) if (item.state === 'cancelled') batch.delete(item.id)
  for (const item of active) batch.add(item.id)
  if (refused) return
  const total = batch.size
  const done = total - active.length
  const title = t('ui.androidGeneratingImages')
  const text = t('ui.androidGenerationProgress', done + 1, total)
  if (`${title}\n${text}` === shown) return
  shown = `${title}\n${text}`
  running = true
  void NaisNative.showGeneration({
    title,
    text,
    stop: t('ui.androidStopGeneration'),
    channel: t('ui.androidProgressChannel'),
    done,
    total
  })
    .then(({ running: started }) => {
      if (!started) refused = true
    })
    .catch(() => {})
}

/** The notification's Stop cancels everything still queued, as the queue panel's stop does */
async function stopQueue(): Promise<void> {
  const queue = await window.nais.invoke('queue:status', undefined)
  const ids = queue.items.filter((item) => isActive(item.state)).map((item) => item.id)
  if (ids.length > 0) await window.nais.invoke('queue:cancel', { ids })
  // Nothing left to cancel: the notification outlived its queue
  else await NaisNative.hideGeneration()
}

export function installBackgroundGeneration(): void {
  window.nais.on('queue:changed', follow)
  void NaisNative.addListener('generationStop', () => {
    void stopQueue().catch(() => {})
  }).catch(() => {})
}
