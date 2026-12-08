import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { imageUrl } from '../lib/constants'
import { useT } from '../lib/i18n'
import { LIGHTBOX_MODAL, hasOpenModal } from '../lib/modal-guard'
import { addToLibrary } from '../stores/library-store'
import { ImageContextMenu } from './image-context-menu'

/** 이미지 전체 화면 뷰어 (씬 상세/히스토리 공용). filePaths 배열 + 현재 인덱스로 좌우 이동 */
export function Lightbox({
  filePaths,
  index,
  onIndex,
  onClose,
  allowLibraryAdd = true
}: {
  filePaths: string[]
  index: number
  onIndex: (i: number) => void
  onClose: () => void
  /** L 단축키로 라이브러리 저장 — 라이브러리 자신의 뷰어에서는 끔 (중복 추가 방지) */
  allowLibraryAdd?: boolean
}): React.JSX.Element | null {
  const t = useT()
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const wheelState = useRef({ accum: 0, lockUntil: 0 })
  const valid = index >= 0 && index < filePaths.length

  // 열릴 때 포커스 이동, 닫힐 때 직전 트리거로 복원
  useEffect(() => {
    if (!valid) return
    const prev = document.activeElement as HTMLElement | null
    closeBtnRef.current?.focus()
    return () => {
      if (prev?.isConnected) prev.focus()
    }
  }, [valid])

  useEffect(() => {
    if (!valid) return
    function onKey(e: KeyboardEvent): void {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      // 우클릭 메뉴나 메타데이터·인페인트 같은 상위 다이얼로그가 열려 있으면 양보
      if (document.querySelector('[role="menu"][data-state="open"]')) return
      if (hasOpenModal([LIGHTBOX_MODAL])) return
      const target = e.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable)
        return

      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onIndex(Math.max(0, index - 1))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onIndex(Math.min(filePaths.length - 1, index + 1))
      } else if (e.key === 'Home') {
        e.preventDefault()
        onIndex(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        onIndex(filePaths.length - 1)
      } else if (e.code === 'KeyL' && allowLibraryAdd && filePaths[index]) {
        e.preventDefault()
        void addToLibrary([filePaths[index]])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [valid, index, filePaths, onIndex, onClose, allowLibraryAdd])

  // 휠로 이전/다음 — 배경 스크롤 차단을 위해 non-passive 네이티브 리스너.
  // 트랙패드 관성으로 여러 장 튀지 않게 누적 임계값 + 쿨다운 (상태는 ref로 재등록 간 유지).
  useEffect(() => {
    const el = overlayRef.current
    if (!el || !valid) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const now = performance.now()
      const s = wheelState.current
      if (now < s.lockUntil) return
      s.accum += e.deltaY
      if (Math.abs(s.accum) < 50) return
      const dir = s.accum > 0 ? 1 : -1
      s.accum = 0
      s.lockUntil = now + 160
      onIndex(Math.min(filePaths.length - 1, Math.max(0, index + dir)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [valid, index, filePaths.length, onIndex])

  if (!valid) return null
  const hasPrev = index > 0
  const hasNext = index < filePaths.length - 1

  return createPortal(
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      data-app-modal={LIGHTBOX_MODAL}
      aria-label={t('ui.imageViewer')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm"
      onClick={onClose}
    >
      <button
        ref={closeBtnRef}
        type="button"
        aria-label={t('ui.close')}
        title={t('ui.close')}
        className="absolute right-4 top-4 grid size-10 place-items-center rounded-full bg-white/10 text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70"
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <X size={20} />
      </button>
      {hasPrev && (
        <button
          type="button"
          aria-label={t('ui.previousImage')}
          title={t('ui.previousImage')}
          className="absolute left-4 grid size-11 place-items-center rounded-full bg-white/10 text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70"
          onClick={(e) => {
            e.stopPropagation()
            onIndex(index - 1)
          }}
        >
          <ChevronLeft size={24} />
        </button>
      )}
      {/* 우클릭 메뉴 (저장/복사/메타데이터 등) — 확대 상태에서도 사용 가능 */}
      <ImageContextMenu filePath={filePaths[index]} hideLibraryAdd={!allowLibraryAdd}>
        <img
          src={imageUrl(filePaths[index])}
          className="max-h-[92vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
          onClick={(e) => e.stopPropagation()}
          draggable={false}
          alt=""
        />
      </ImageContextMenu>
      {hasNext && (
        <button
          type="button"
          aria-label={t('ui.nextImage')}
          title={t('ui.nextImage')}
          className="absolute right-4 grid size-11 place-items-center rounded-full bg-white/10 text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70"
          onClick={(e) => {
            e.stopPropagation()
            onIndex(index + 1)
          }}
        >
          <ChevronRight size={24} />
        </button>
      )}
      <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/10 px-3 py-1 font-mono text-[12px] text-white">
        {index + 1} / {filePaths.length}
        {allowLibraryAdd && filePaths.length > 0 && (
          <span className="ml-2 opacity-60">{t('ui.scrollWheelToBrowseLToSaveToLibrary')}</span>
        )}
      </span>
    </div>,
    document.body
  )
}
