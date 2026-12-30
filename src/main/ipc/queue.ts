import { BrowserWindow, Notification } from 'electron'
import type { QueueHalt } from '../../shared/types'
import { setSetting } from '../db/settings'
import { t } from '../i18n'
import { anlasGuardBlockForQueue } from '../nai/anlas-guard'
import {
  bindSceneReservationRecovery,
  enqueueReservedScenes,
  planReservedScenes
} from '../scenes/repo'
import { broadcast } from './broadcast'
import { handle } from './handle'
import type { IpcContext } from './types'

export function registerQueueHandlers(ctx: IpcContext): void {
  // 무료 범위 지킴이: 묶음 전체를 예약 전에 확인해 N건 실패 대신 한 번에 알린다
  // (항목별 최종 확인은 생성 직전에 다시 한다)
  handle('scenes:enqueueReserved', async (request) => {
    const blocked = await anlasGuardBlockForQueue(planReservedScenes(request).requests)
    if (blocked) return { ids: [], blocked }
    // 확인하는 사이 예약이 바뀌었을 수 있어 다시 계획해 넣는다
    return { ids: enqueueReservedScenes(ctx.queue, request) }
  })
  handle('queue:enqueue', async ({ request, count, randomCharacterPrompts }) => {
    const blocked = await anlasGuardBlockForQueue(Array.from({ length: count }, () => request))
    if (blocked) return { ids: [], blocked }
    return { ids: ctx.queue.enqueue(request, count, randomCharacterPrompts) }
  })
  handle('queue:cancel', ({ ids }) => {
    ctx.queue.cancel(ids)
  })
  handle('queue:setPaused', ({ paused }) => {
    ctx.queue.setPaused(paused)
  })
  handle('queue:reorder', ({ ids }) => {
    ctx.queue.reorder(ids)
  })
  handle('queue:status', () => ctx.queue.status())

  handle('gen:setDelay', ({ ms, randomization }) => {
    ctx.queue.setDelayMs(ms, randomization)
    setSetting('gen_delay_ms', String(ms))
    if (randomization) {
      setSetting('gen_delay_random_enabled', randomization.enabled ? '1' : '0')
      setSetting('gen_delay_minus_ms', String(randomization.minusMs))
      setSetting('gen_delay_plus_ms', String(randomization.plusMs))
    }
  })

  handle('notify:done', ({ done, failed, stopped }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win || win.isFocused()) return // 보고 있는 중엔 토스트 불필요
    if (!Notification.isSupported()) return
    const counts =
      failed > 0 ? t('ui.valueImagesDoneValueFailed', done, failed) : t('ui.valueImagesDone', done)
    // Anlas 가드로 멈췄으면 제목을 바꾸고 이유를 붙인다
    const body = stopped ? `${counts}\n${stopped}` : counts
    const title = stopped ? t('ui.nais3GenerationStopped') : t('ui.nais3GenerationComplete')
    // silent — 소리는 앱의 알림음 설정이 따로 담당 (이중 재생 방지)
    const n = new Notification({ title, body, silent: true })
    n.on('click', () => {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    n.show()
  })
  // The desktop asks nothing: the OS shows or hides the app's notifications by its own settings
  handle('notify:permission', () => ({
    state: Notification.isSupported() ? 'granted' : 'denied'
  }))
  handle('notify:requestPermission', () => ({
    state: Notification.isSupported() ? 'granted' : 'denied'
  }))
  handle('notify:openSettings', () => undefined)

  bindSceneReservationRecovery(ctx.queue, () => broadcast('scenes:reservationsChanged', {}))
  ctx.queue.on('changed', (status) => broadcast('queue:changed', status))
  ctx.queue.on('halted', (halt: QueueHalt) => broadcast('queue:halted', halt))
}
