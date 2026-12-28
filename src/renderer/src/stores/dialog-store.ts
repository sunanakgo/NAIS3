import { create } from 'zustand'
import { t } from '../lib/i18n'

/**
 * 텍스트 입력 다이얼로그 (Electron은 window.prompt를 지원하지 않음).
 * askText(...)가 Promise를 반환하고, <TextPromptHost/>가 실제 UI를 렌더한다.
 */
interface TextPromptReq {
  /** Unique per request so the host can remount its content for each queued prompt */
  id: number
  title: string
  value: string
  placeholder?: string
  resolve: (value: string | null) => void
}

interface ConfirmReq {
  id: number
  title: string
  message?: string
  confirmLabel: string
  danger: boolean
  resolve: (ok: boolean) => void
}

interface DialogState {
  textPrompt: TextPromptReq | null
  confirm: ConfirmReq | null
  _textQueue: TextPromptReq[]
  _confirmQueue: ConfirmReq[]
  askText: (title: string, defaultValue?: string, placeholder?: string) => Promise<string | null>
  askConfirm: (
    title: string,
    opts?: { message?: string; confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>
  _resolve: (value: string | null) => void
  _resolveConfirm: (ok: boolean) => void
}

let nextRequestId = 1

export const useDialogStore = create<DialogState>((set, get) => ({
  textPrompt: null,
  confirm: null,
  _textQueue: [],
  _confirmQueue: [],
  askText: (title, defaultValue = '', placeholder) =>
    new Promise((resolve) => {
      const req: TextPromptReq = {
        id: nextRequestId++,
        title,
        value: defaultValue,
        placeholder,
        resolve
      }
      if (get().textPrompt) {
        set((s) => ({ _textQueue: [...s._textQueue, req] }))
      } else {
        set({ textPrompt: req })
      }
    }),
  askConfirm: (title, opts) =>
    new Promise((resolve) => {
      const req: ConfirmReq = {
        id: nextRequestId++,
        title,
        message: opts?.message,
        confirmLabel: opts?.confirmLabel ?? t('ui.ok'),
        danger: opts?.danger ?? false,
        resolve
      }
      if (get().confirm) {
        set((s) => ({ _confirmQueue: [...s._confirmQueue, req] }))
      } else {
        set({ confirm: req })
      }
    }),
  _resolve: (value) => {
    const { textPrompt, _textQueue } = get()
    const [next = null, ...rest] = _textQueue
    set({ textPrompt: next, _textQueue: rest })
    textPrompt?.resolve(value)
  },
  _resolveConfirm: (ok) => {
    const { confirm, _confirmQueue } = get()
    const [next = null, ...rest] = _confirmQueue
    set({ confirm: next, _confirmQueue: rest })
    confirm?.resolve(ok)
  }
}))

/** 어디서든 호출 가능한 텍스트 프롬프트 헬퍼 */
export function askText(
  title: string,
  defaultValue?: string,
  placeholder?: string
): Promise<string | null> {
  return useDialogStore.getState().askText(title, defaultValue, placeholder)
}

/** 어디서든 호출 가능한 확인(예/아니오) 헬퍼 — 네이티브 confirm 대체 */
export function askConfirm(
  title: string,
  opts?: { message?: string; confirmLabel?: string; danger?: boolean }
): Promise<boolean> {
  return useDialogStore.getState().askConfirm(title, opts)
}
