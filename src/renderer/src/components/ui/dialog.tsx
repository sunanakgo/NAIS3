import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useCallback, useRef, type ComponentProps } from 'react'
import { useT } from '../../lib/i18n'
import { cn } from '../../lib/utils'
import { hasActiveSelectPopup } from './select'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

function hasOpenInteractivePopper(): boolean {
  for (const el of document.querySelectorAll('[data-radix-popper-content-wrapper]')) {
    if (!el.querySelector('[role="tooltip"]')) return true
  }
  return false
}

function hasOpenNestedPopup(): boolean {
  return Boolean(
    hasActiveSelectPopup() ||
    hasOpenInteractivePopper() ||
    document.querySelector('[data-radix-select-content]') ||
    document.querySelector('[role="listbox"][data-state="open"]')
  )
}

function isNestedPopupInteraction(target: HTMLElement | null): boolean {
  const popper = target?.closest('[data-radix-popper-content-wrapper]')
  return Boolean(
    hasOpenNestedPopup() ||
    (popper && !popper.querySelector('[role="tooltip"]')) ||
    target?.closest('[data-radix-select-content]') ||
    target?.closest('[role="listbox"][data-state="open"]') ||
    target?.closest('[data-prompt-suggestions]')
  )
}

export function DialogContent({
  className,
  hideClose,
  children,
  ref,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & { hideClose?: boolean }) {
  const t = useT()
  // Radix passes the document-level keydown to onEscapeKeyDown, so its currentTarget is the
  // document. Keep our own handle on the content to scope the find-bar check to this dialog.
  const contentRef = useRef<HTMLDivElement | null>(null)
  const setContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
      <DialogPrimitive.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-[460px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line bg-surface text-ink shadow-2xl outline-none',
          className
        )}
        // Marks an app modal for keyboard guards (see lib/modal-guard). Callers may name it.
        data-app-modal=""
        {...props}
        ref={setContentRef}
        // Let nested popups such as Select, Popover, and portaled prompt completions close
        // themselves before the dialog sees the same outside interaction as a dismiss request.
        onPointerDownOutside={(e) => {
          const target = e.target as HTMLElement | null
          if (isNestedPopupInteraction(target)) {
            e.preventDefault()
            return
          }
          props.onPointerDownOutside?.(e)
        }}
        onFocusOutside={(e) => {
          const target = e.target as HTMLElement | null
          if (isNestedPopupInteraction(target)) {
            e.preventDefault()
            return
          }
          props.onFocusOutside?.(e)
        }}
        onInteractOutside={(e) => {
          const target = e.target as HTMLElement | null
          if (isNestedPopupInteraction(target)) {
            e.preventDefault()
            return
          }
          props.onInteractOutside?.(e)
        }}
        onEscapeKeyDown={(e) => {
          if (
            document.querySelector('[data-prompt-suggestions="active"]') ||
            contentRef.current?.querySelector('[data-prompt-find]')
          ) {
            e.preventDefault()
            return
          }
          props.onEscapeKeyDown?.(e)
        }}
      >
        {children}
        {!hideClose && (
          <DialogPrimitive.Close
            aria-label={t('ui.close')}
            className="tap-area absolute right-2.5 top-2.5 z-10 grid size-7 place-items-center rounded-md bg-surface/90 text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X size={16} />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-[15px] font-semibold text-ink', className)}
      {...props}
    />
  )
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description className={cn('text-[12px] text-muted', className)} {...props} />
  )
}
