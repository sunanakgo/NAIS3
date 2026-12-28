import { create } from 'zustand'
import type { IpcEventMap } from '@shared/types'
import { t } from '../lib/i18n'
import { toast, useToastStore } from './toast-store'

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
    dismissErrorToast()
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
      // 놓치지 않도록 닫거나 다시 시도할 때까지 남겨 둔다
      dismissErrorToast()
      errorToastId = toast(updateErrorMessage(s), 'error', { sticky: true })
      return
    }
    if (s.state === 'none' || s.state === 'downloading' || s.state === 'downloaded') {
      dismissErrorToast()
    }
    useUpdateStore.setState({
      status: s.state,
      version: s.state === 'none' ? undefined : (s.version ?? useUpdateStore.getState().version),
      percent: s.state === 'none' ? 0 : (s.percent ?? useUpdateStore.getState().percent)
    })
  })
}

/** 화면에 남아 있는 업데이트 오류 토스트 (한 번에 하나만) */
let errorToastId: number | null = null

function dismissErrorToast(): void {
  if (errorToastId === null) return
  useToastStore.getState().dismiss(errorToastId)
  errorToastId = null
}

function updateErrorMessage(s: UpdateStatus): string {
  const detail = s.message ?? ''
  if (s.reason === 'network') return t('ui.updateNetworkDisconnectedTryAgain')
  if (s.reason === 'backup') return t('ui.nightlyUpdateBackupFailedValue', detail)
  if (s.releasePageOpened) return t('ui.automaticInstallFailedOpeningTheReleasePageValue', detail)
  return t('ui.updateInstallFailedDownloadFromTheReleasePageValue', detail)
}
