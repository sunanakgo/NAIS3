import { create } from 'zustand'

export type ToastType = 'error' | 'info' | 'success'

export interface Toast {
  id: number
  message: string
  type: ToastType
}

interface ToastState {
  toasts: Toast[]
  push: (message: string, type?: ToastType) => void
  dismiss: (id: number) => void
  pause: (id: number) => void
  resume: (id: number) => void
}

const MAX_TOASTS = 5
let seq = 0
const timers = new Map<number, { timer?: ReturnType<typeof setTimeout>; remaining: number; startedAt: number }>()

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
    timers.set(id, { timer, remaining: delay, startedAt: Date.now() })
  }

  return {
    toasts: [],
    push: (message, type = 'info') => {
      const id = ++seq
      const prev = get().toasts
      const overflow = prev.length >= MAX_TOASTS ? prev.slice(0, prev.length - MAX_TOASTS + 1) : []
      for (const old of overflow) clearToastTimer(old.id)
      const kept = overflow.length > 0 ? prev.slice(overflow.length) : prev
      set({ toasts: [...kept, { id, message, type }] })
      // 자동 사라짐 (에러는 조금 더 오래)
      schedule(id, type === 'error' ? 5000 : 3000)
    },
    dismiss: (id) => {
      clearToastTimer(id)
      set({ toasts: get().toasts.filter((t) => t.id !== id) })
    },
    pause: (id) => {
      const entry = timers.get(id)
      if (!entry?.timer) return
      clearTimeout(entry.timer)
      const elapsed = Date.now() - entry.startedAt
      timers.set(id, {
        timer: undefined,
        remaining: Math.max(800, entry.remaining - elapsed),
        startedAt: entry.startedAt
      })
    },
    resume: (id) => {
      const entry = timers.get(id)
      if (!entry || entry.timer) return
      schedule(id, entry.remaining)
    }
  }
})

/** 어디서든 호출 가능한 단축 헬퍼 */
export function toast(message: string, type?: ToastType): void {
  useToastStore.getState().push(message, type)
}
