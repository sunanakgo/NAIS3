import { AnimatePresence, motion } from 'motion/react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { useT } from '../lib/i18n'
import { useLayoutStore } from '../stores/layout-store'
import { useToastStore, type Toast, type ToastType } from '../stores/toast-store'
import { cn } from '../lib/utils'

const ICON: Record<ToastType, typeof Info> = {
  error: AlertCircle,
  info: Info,
  success: CheckCircle2
}
const TONE: Record<ToastType, string> = {
  error: 'border-danger/40 text-danger-ink',
  info: 'border-line text-ink',
  success: 'border-success/40 text-success-ink'
}

/**
 * 하단 중앙 토스트 스택 — 모든 알림을 한 곳에서 처리.
 * 읽어 주기는 토스트마다가 아니라 늘 마운트된 두 영역이 맡는다(일반은 polite, 에러는 assertive).
 * 미리 있던 aria-live 영역이어야 새로 붙는 토스트를 확실히 읽고, Radix 모달이 열릴 때의
 * aria-hidden(hideOthers)도 그 순간 존재하는 [aria-live] 요소와 그 조상은 건너뛰어 대화 상자
 * 위에서도 계속 들린다. 두 영역은 display:contents라 토스트는 id 순서(order)로 생긴 차례대로
 * 한 줄에 쌓인다
 */
export function Toaster(): React.JSX.Element {
  const toasts = useToastStore((s) => s.toasts)
  const errors = toasts.filter((t) => t.type === 'error')
  const others = toasts.filter((t) => t.type !== 'error')
  // 스튜디오 메인 화면은 바닥에 이미지 도구 막대가 있다 — 되돌리기를 가리지 않게 그 위에 띄운다
  const aboveToolbar = useLayoutStore((s) => s.uiLayout === 'studio' && s.centerMode === 'main')

  return (
    <div
      className={cn(
        'pointer-events-none fixed inset-x-0 z-[200] flex flex-col items-center gap-2',
        aboveToolbar ? 'bottom-[72px]' : 'bottom-5'
      )}
    >
      <div role="status" aria-live="polite" aria-atomic="false" className="contents">
        <ToastGroup toasts={others} />
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="false" className="contents">
        <ToastGroup toasts={errors} />
      </div>
    </div>
  )
}

function ToastGroup({ toasts }: { toasts: Toast[] }): React.JSX.Element {
  const tr = useT()
  const dismiss = useToastStore((s) => s.dismiss)
  const pause = useToastStore((s) => s.pause)
  const resume = useToastStore((s) => s.resume)

  return (
    <AnimatePresence initial={true}>
      {toasts.map((t) => {
        const Icon = ICON[t.type]
        return (
          <motion.div
            key={t.id}
            layout
            // id는 늘어나기만 하므로 두 영역에 나뉘어도 생긴 순서대로 놓인다 (사라지는 중에도 그대로)
            style={{ order: t.id }}
            onMouseEnter={() => pause(t.id, 'hover')}
            onMouseLeave={() => resume(t.id, 'hover')}
            onFocus={() => pause(t.id, 'focus')}
            onBlur={(e) => {
              // 토스트 안에서 포커스가 옮겨 갈 때는 계속 멈춰 둔다
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
              resume(t.id, 'focus')
            }}
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              'pointer-events-auto flex max-w-[420px] items-center gap-2.5 rounded-lg border bg-surface/95 py-2 pl-3 pr-2 text-[12.5px] shadow-xl backdrop-blur',
              TONE[t.type]
            )}
          >
            <Icon size={15} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 select-text break-words text-ink">{t.message}</span>
            <button
              type="button"
              aria-label={tr('ui.close')}
              className="shrink-0 rounded p-1 text-faint outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
              onClick={() => dismiss(t.id)}
            >
              <X size={13} />
            </button>
          </motion.div>
        )
      })}
    </AnimatePresence>
  )
}
