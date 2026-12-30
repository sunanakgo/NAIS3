import { useGenerationStore } from '../stores/generation-store'
import { toast } from '../stores/toast-store'
import { t } from './i18n'

/** 이미지 우클릭 메뉴와 스튜디오 동작 막대가 함께 쓰는 파일 동작 */

export async function copyImage(filePath: string): Promise<void> {
  try {
    const { copied } = await window.nais.invoke('images:copy', { filePath })
    toast(copied ? t('ui.copiedToClipboard') : t('ui.copyFailed'), copied ? 'success' : 'error')
  } catch {
    toast(t('ui.copyFailed'), 'error')
  }
}

export async function saveImageAs(filePath: string): Promise<void> {
  try {
    const { saved } = await window.nais.invoke('images:saveAs', { filePath })
    if (saved) toast(t('ui.saved'), 'success')
  } catch {
    toast(t('ui.saveFailed'), 'error')
  }
}

export async function showImageInFolder(filePath: string): Promise<void> {
  try {
    await window.nais.invoke('images:showInFolder', { filePath })
  } catch {
    toast(t('ui.noGeneratedImageFolderYet'), 'info')
  }
}

/** 히스토리에서 기록만 지운다 (파일 보존). 보고 있던 이미지면 미리보기도 비운다 */
export async function removeFromHistory(id: number, filePath: string): Promise<void> {
  await window.nais.invoke('images:delete', { id })
  const { viewingFilePath, view, refreshHistory } = useGenerationStore.getState()
  if (viewingFilePath === filePath) view(null)
  void refreshHistory()
}
