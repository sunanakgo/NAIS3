import { Bell, Settings } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useT } from '../../lib/i18n'
import { useNotifyPermission } from '../../lib/notify-permission'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { ResultBox, type StepProps } from './parts'
import { FOOT_NOTE, PANEL } from './styles'

/**
 * Android only: asks for the notification permission. Generation goes on in the background
 * either way; the permission lets the app show its progress and say when the queue finishes
 */
export function NotificationsStep({
  done,
  onDone,
  busy,
  onBusyChange
}: StepProps): React.JSX.Element {
  const t = useT()
  const { state, request } = useNotifyPermission()
  // Once the user has asked, the result box takes focus in place of the button that went away
  const [asked, setAsked] = useState(false)

  // Allowed here, earlier, or in the system settings just now: turn on the done notification too
  useEffect(() => {
    if (state !== 'granted' || done) return
    void window.nais.invoke('settings:set', { key: 'alert_native', value: '1' })
    onDone()
  }, [state, done, onDone])

  return (
    <div className="w-full max-w-[560px]">
      <p className="mb-6 text-balance text-center text-[15px] leading-relaxed text-muted">
        {t('ui.onboardingNotificationsBody')}
      </p>
      {done ? (
        <ResultBox focusOnMount={asked} title={t('ui.onboardingNotificationsOn')} />
      ) : state === 'denied' ? (
        <div className={cn(PANEL, 'p-4')}>
          <p className="text-[14px] leading-snug text-ink">
            {t('ui.onboardingNotificationsBlocked')}
          </p>
          <Button
            size="lg"
            className="mt-3.5 w-full gap-2 rounded-xl"
            disabled={busy}
            onClick={() => {
              setAsked(true)
              void window.nais.invoke('notify:openSettings', undefined).catch(() => {})
            }}
          >
            <Settings size={16} /> {t('ui.openSettings')}
          </Button>
        </div>
      ) : (
        <Button
          size="lg"
          className="h-14 w-full gap-2.5 rounded-xl text-[15px]"
          disabled={busy || state === null}
          onClick={async () => {
            setAsked(true)
            onBusyChange(true)
            try {
              await request()
            } catch {
              // The system dialog could not be shown; the step can still be skipped
            } finally {
              onBusyChange(false)
            }
          }}
        >
          <Bell size={18} /> {t('ui.onboardingNotificationsAllow')}
        </Button>
      )}
      <p className={FOOT_NOTE}>{t('ui.onboardingNotificationsOptional')}</p>
    </div>
  )
}
