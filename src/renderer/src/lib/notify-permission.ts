import { useCallback, useEffect, useState } from 'react'
import type { NotifyPermission } from '@shared/types'

/**
 * Whether the app may post notifications. Android asks for it at runtime; desktop always answers
 * from the OS. The state is read again whenever the app comes back to the front, since the user
 * may have changed it in the system settings meanwhile. null until the first answer
 */
export function useNotifyPermission(): {
  state: NotifyPermission | null
  request: () => Promise<NotifyPermission>
} {
  const [state, setState] = useState<NotifyPermission | null>(null)

  useEffect(() => {
    let alive = true
    const check = (): void => {
      void window.nais
        .invoke('notify:permission', undefined)
        .then((r) => alive && setState(r.state))
        .catch(() => {})
    }
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') check()
    }
    check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const request = useCallback(async () => {
    const r = await window.nais.invoke('notify:requestPermission', undefined)
    setState(r.state)
    return r.state
  }, [])

  return { state, request }
}
