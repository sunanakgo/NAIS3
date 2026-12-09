import { create } from 'zustand'
import type { IpcEventMap } from '@shared/types'
import { t } from '../lib/i18n'
import { toast } from './toast-store'

type UpdateStatus = IpcEventMap['update:status']

interface UpdateState {
  status: UpdateStatus['state'] | 'idle'
  version?: string
  percent: number
  start: () => void
}

export const useUpdateStore = create<UpdateState>((set) => ({
  status: 'idle',
  percent: 0,
  start: () => {
    set({ status: 'downloading', percent: 0 })
    void window.nais.invoke('update:start', undefined)
  }
}))

/** update:status 이벤트 구독 — App 마운트 시 1회 */
export function bindUpdateEvents(): () => void {
  return window.nais.on('update:status', (s) => {
    if (s.state === 'error') {
      // 실패해도 다운로드 버튼은 그대로 두어 바로 다시 시도할 수 있게 한다
      useUpdateStore.setState({ status: 'available', percent: 0 })
      toast(updateErrorMessage(s), 'error')
      return
    }
    useUpdateStore.setState({
      status: s.state,
      version: s.version ?? useUpdateStore.getState().version,
      percent: s.percent ?? useUpdateStore.getState().percent
    })
  })
}

function updateErrorMessage(s: UpdateStatus): string {
  const detail = s.message ?? ''
  if (s.reason === 'network') return t('ui.updateNetworkDisconnectedTryAgain')
  if (s.releasePageOpened) return t('ui.automaticInstallFailedOpeningTheReleasePageValue', detail)
  return t('ui.updateInstallFailedDownloadFromTheReleasePageValue', detail)
}
