import { zoomCommandForKey } from '@shared/zoom'
import type { ImageZoom } from '../../lib/use-image-zoom'
import { regenerateFromImage } from '../../stores/regenerate'
import { useStudioStore } from '../../stores/studio-store'

/** 뷰어·히스토리에 포커스가 있을 때만 듣는 한 글자 단축키 */
export const IMAGE_KEYS = { regenerate: 'R', prompt: 'P', settings: 'A', seed: 'S', compare: 'C' }

/** 확대한 이미지를 화살표 키 한 번에 옮기는 거리(px) */
const PAN_STEP = 80
/** 글자를 치거나 메뉴를 고르는 중에는 한 글자 단축키를 듣지 않는다 */
const TYPING_TARGET = 'input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]'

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
  if (target.closest(TYPING_TARGET)) return false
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

/** 뷰어 안에서만 듣는 확대 단축키: + − 0(맞춤) 1(실제 크기) */
export function handleZoomKey(e: React.KeyboardEvent, zoom: ImageZoom): boolean {
  if (zoom.percent === null || e.ctrlKey || e.metaKey || e.altKey) return false
  if ((e.target as HTMLElement).closest(TYPING_TARGET)) return false
  const command = zoomCommandForKey(e)
  if (command === 'in') zoom.zoomIn()
  else if (command === 'out') zoom.zoomOut()
  else if (command === 'reset') zoom.reset()
  else if (e.key === '1') zoom.showDetail()
  else return false
  e.preventDefault()
  return true
}

/** 확대한 그림을 화살표로 옮긴다 — 그림 칸 자체에 포커스가 있을 때만 */
export function handlePanKey(e: React.KeyboardEvent, zoom: ImageZoom): void {
  if (!zoom.zoomed || e.target !== e.currentTarget) return
  const delta = {
    ArrowLeft: [PAN_STEP, 0],
    ArrowRight: [-PAN_STEP, 0],
    ArrowUp: [0, PAN_STEP],
    ArrowDown: [0, -PAN_STEP]
  }[e.key]
  if (!delta) return
  e.preventDefault()
  zoom.pan(delta[0], delta[1])
}
