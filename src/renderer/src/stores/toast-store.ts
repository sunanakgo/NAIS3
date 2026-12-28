import { create } from 'zustand'

export type ToastType = 'error' | 'info' | 'success'

export interface Toast {
  id: number
  message: string
  type: ToastType
}

/** 자동 사라짐을 멈추는 이유 — 마우스와 키보드 포커스는 따로 풀리므로 각각 기억한다 */
export type ToastHold = 'hover' | 'focus'

export interface ToastOptions {
  /** 자동으로 사라지지 않고 사용자가 닫거나 dismiss할 때까지 남는다 */
  sticky?: boolean
  /** how long it stays; by default 3 s, errors 5 s */
  durationMs?: number
}

interface ToastState {
  toasts: Toast[]
  push: (message: string, type?: ToastType, options?: ToastOptions | number) => number
  dismiss: (id: number) => void
  pause: (id: number, reason: ToastHold) => void
  resume: (id: number, reason: ToastHold) => void
}

interface ToastTimer {
  timer?: ReturnType<typeof setTimeout>
  remaining: number
  startedAt: number
  holds: Set<ToastHold>
}

const MAX_TOASTS = 5
let seq = 0
const timers = new Map<number, ToastTimer>()

function clearToastTimer(id: number): void {
  const entry = timers.get(id)
  if (entry?.timer) clearTimeout(entry.timer)
  timers.delete(id)
}

export const useToastStore = create<ToastState>((set, get) => {
  const schedule = (id: number, delay: number): void => {
    const existing = timers.get(id)
    if (existing?.timer) clearTimeout(existing.timer)
    const timer = setTimeout(() => get().dismiss(id), delay)
    timers.set(id, { timer, remaining: delay, startedAt: Date.now(), holds: new Set() })
  }

  return {
    toasts: [],
    push: (message, type = 'info', options) => {
      const id = ++seq
      const prev = get().toasts
      const overflow = prev.length >= MAX_TOASTS ? prev.slice(0, prev.length - MAX_TOASTS + 1) : []
      for (const old of overflow) clearToastTimer(old.id)
      const kept = overflow.length > 0 ? prev.slice(overflow.length) : prev
      set({ toasts: [...kept, { id, message, type }] })
      const opts = typeof options === 'number' ? { durationMs: options } : options
      // 자동 사라짐 (에러는 조금 더 오래). sticky는 타이머가 없어 hover/focus 멈춤도 해당 없음
      if (!opts?.sticky) schedule(id, opts?.durationMs ?? (type === 'error' ? 5000 : 3000))
      return id
    },
    dismiss: (id) => {
      clearToastTimer(id)
      set({ toasts: get().toasts.filter((t) => t.id !== id) })
    },
    pause: (id, reason) => {
      const entry = timers.get(id)
      if (!entry) return
      entry.holds.add(reason)
      if (!entry.timer) return
      clearTimeout(entry.timer)
      entry.remaining = Math.max(800, entry.remaining - (Date.now() - entry.startedAt))
      entry.timer = undefined
    },
    // 마우스가 떠나도 포커스가 남아 있으면(또는 그 반대) 계속 멈춰 둔다
    resume: (id, reason) => {
      const entry = timers.get(id)
      if (!entry) return
      entry.holds.delete(reason)
      if (entry.holds.size > 0 || entry.timer) return
      schedule(id, entry.remaining)
    }
  }
})

/** 어디서든 호출 가능한 단축 헬퍼 */
export function toast(
  message: string,
  type?: ToastType,
  options?: ToastOptions | number
): number {
  return useToastStore.getState().push(message, type, options)
}
