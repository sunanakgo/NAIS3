import { useRef } from 'react'
import { useT } from '../lib/i18n'
import { useGenerationStore } from '../stores/generation-store'
import { MaskWorkspace } from './mask-workspace'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'

/** 전역 인페인트 마스크 에디터 — App에 1회 배치. 어느 이미지 우클릭이든 풀 기능 MaskWorkspace로 연다 */
export function InpaintHost(): React.JSX.Element | null {
  const t = useT()
  const target = useGenerationStore((s) => s.inpaintTarget)
  const confirm = useGenerationStore((s) => s.confirmInpaint)
  const cancel = useGenerationStore((s) => s.cancelInpaint)
  const escapeHandlerRef = useRef<(() => void) | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  if (!target) return null
  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent
        ref={contentRef}
        hideClose
        aria-describedby={undefined}
        className="h-[min(860px,92dvh)] w-[min(1200px,94vw)] max-w-none p-0"
        // Radix가 캡처 단계에서 Esc를 소비해 MaskWorkspace의 window 리스너에는 defaultPrevented로 도착한다.
        // 대화상자가 맨 위 레이어일 때만 여기로 오므로(팝오버·확인창이 먼저 닫힘) 작업대에 직접 넘긴다:
        // 그리던 사각형 취소 → 없으면 미저장 확인 후 닫기
        onEscapeKeyDown={(e) => {
          e.preventDefault()
          escapeHandlerRef.current?.()
        }}
        // 기본 자동 포커스는 첫 버튼(줌 100%)으로 간다. 그 상태로 Space를 눌러 화면을 끌면
        // 손을 뗄 때 버튼이 눌려 보기가 초기화되므로, 버튼이 아닌 대화상자 자체에 포커스를 둔다
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          contentRef.current?.focus()
        }}
        // 바깥 클릭으로는 닫지 않음 — 마스크 작업 유실 방지
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">{t('ui.inpaint')}</DialogTitle>
        <MaskWorkspace
          className="h-full w-full"
          imageBase64={target.base64}
          width={target.width}
          height={target.height}
          initialMaskBase64={target.initialMask}
          onCancel={cancel}
          onConfirm={confirm}
          escapeHandlerRef={escapeHandlerRef}
        />
      </DialogContent>
    </Dialog>
  )
}
