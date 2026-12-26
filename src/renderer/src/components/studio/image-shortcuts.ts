import { regenerateFromImage } from '../../stores/regenerate'
import { useStudioStore } from '../../stores/studio-store'

/** 뷰어·히스토리에 포커스가 있을 때만 듣는 한 글자 단축키 */
export const IMAGE_KEYS = { regenerate: 'R', prompt: 'P', settings: 'A', seed: 'S', compare: 'C' }

export function toggleCompare(filePath: string): void {
  const { comparePath, setComparePath } = useStudioStore.getState()
  setComparePath(comparePath ? null : filePath)
}

/**
 * 한 글자 단축키 처리. 전역이 아니라 이미지 영역의 onKeyDown에서만 부른다 —
 * 음성 입력이나 오타가 엉뚱한 동작을 부르지 않게 (WCAG 2.1.4).
 */
export function handleImageShortcut(e: React.KeyboardEvent, filePath: string | null): boolean {
  if (!filePath || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) {
    return false
  }
  const target = e.target as HTMLElement
  if (target.closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]')) {
    return false
  }
  const { applyFromImage } = useStudioStore.getState()
  // 한글 자판에서도 통하도록 글자가 아니라 키 위치로 판정한다
  switch (e.code) {
    case 'KeyR':
      void regenerateFromImage(filePath)
      break
    case 'KeyP':
      void applyFromImage(filePath, ['prompt'])
      break
    case 'KeyA':
      void applyFromImage(filePath, ['settings'])
      break
    case 'KeyS':
      void applyFromImage(filePath, ['seed'])
      break
    case 'KeyC':
      toggleCompare(filePath)
      break
    default:
      return false
  }
  e.preventDefault()
  return true
}
