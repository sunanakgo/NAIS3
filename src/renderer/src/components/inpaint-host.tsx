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
  if (!target) return null
  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="h-[min(860px,92dvh)] w-[min(1200px,94vw)] max-w-none p-0"
        // Escape와 바깥 클릭은 MaskWorkspace 내부(팝오버·사각형 드래그 취소·미저장 확인)에서 처리
        onEscapeKeyDown={(e) => e.preventDefault()}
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
        />
      </DialogContent>
    </Dialog>
  )
}
