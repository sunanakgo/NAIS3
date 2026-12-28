import { useEffect, useRef, useState } from 'react'
import { useT } from '../lib/i18n'
import { useDialogStore } from '../stores/dialog-store'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'

type DialogStateSnapshot = ReturnType<typeof useDialogStore.getState>

/** askText/askConfirm 요청을 실제로 렌더하는 호스트 — App에 1회 배치 */
export function TextPromptHost(): React.JSX.Element {
  return (
    <>
      <TextPrompt />
      <ConfirmPrompt />
    </>
  )
}

function TextPrompt(): React.JSX.Element {
  const req = useDialogStore((s) => s.textPrompt)
  const resolve = useDialogStore((s) => s._resolve)

  return (
    <Dialog open={!!req} onOpenChange={(o) => !o && resolve(null)}>
      {/* Keyed per request: a queued prompt mounts fresh, so its value and focus are its own */}
      {req && <TextPromptContent key={req.id} req={req} resolve={resolve} />}
    </Dialog>
  )
}

function TextPromptContent({
  req,
  resolve
}: {
  req: NonNullable<DialogStateSnapshot['textPrompt']>
  resolve: (value: string | null) => void
}): React.JSX.Element {
  const t = useT()
  const [value, setValue] = useState(req.value)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (req.value) inputRef.current?.select()
  }, [req])

  return (
    <DialogContent aria-describedby={undefined} className="max-w-[380px] p-5">
      <DialogTitle className="mb-3 pr-8">{req.title}</DialogTitle>
      <input
        ref={inputRef}
        autoFocus
        aria-label={req.title}
        className="w-full rounded-md border border-line bg-paper px-3 py-2 text-[14px] outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/40"
        value={value}
        placeholder={req.placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          // Escape is left to the dialog: it already resolves with null through onOpenChange,
          // and resolving here as well would cancel the next queued prompt too.
          if (e.key === 'Enter' && value.trim()) resolve(value.trim())
        }}
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => resolve(null)}>
          {t('ui.cancel')}
        </Button>
        <Button variant="accent" disabled={!value.trim()} onClick={() => resolve(value.trim())}>
          {t('ui.ok')}
        </Button>
      </div>
    </DialogContent>
  )
}

function ConfirmPrompt(): React.JSX.Element {
  const t = useT()
  const req = useDialogStore((s) => s.confirm)
  const resolve = useDialogStore((s) => s._resolveConfirm)

  return (
    <Dialog open={!!req} onOpenChange={(o) => !o && resolve(false)}>
      {/* Keyed per request so a queued confirm remounts and its autoFocus applies again */}
      <DialogContent
        key={req?.id}
        {...(req?.message ? {} : { 'aria-describedby': undefined })}
        className="max-w-[400px] p-5"
      >
        <DialogTitle className="mb-2 pr-8">{req?.title}</DialogTitle>
        {req?.message && (
          <DialogDescription className="whitespace-pre-line text-[13px] leading-relaxed text-muted">
            {req.message}
          </DialogDescription>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" autoFocus={!!req?.danger} onClick={() => resolve(false)}>
            {t('ui.no')}
          </Button>
          <Button
            variant={req?.danger ? 'danger' : 'accent'}
            autoFocus={!req?.danger}
            onClick={() => resolve(true)}
          >
            {req?.confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
