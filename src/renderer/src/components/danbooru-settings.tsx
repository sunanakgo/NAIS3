import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  WIKI_TRANSLATION_TARGETS,
  parseDanbooruUserId,
  parseWikiLanguageChoice,
  type DanbooruErrorCode
} from '@shared/danbooru-wiki'
import { LANGUAGES, type MessageId } from '@shared/i18n'
import { useT } from '../lib/i18n'
import { useDanbooruStore } from '../stores/danbooru-store'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Switch } from './ui/switch'

/** 설정 > 단부루: 태그 위키 툴팁용 계정 (숫자 사용자 ID + API 키) */

const CONNECT_ERRORS: Record<DanbooruErrorCode, MessageId> = {
  noAccount: 'ui.danbooruConnectErrorUnauthorized',
  userNotFound: 'ui.danbooruConnectErrorUserNotFound',
  unauthorized: 'ui.danbooruConnectErrorUnauthorized',
  challenge: 'ui.danbooruWikiErrorChallenge',
  rateLimited: 'ui.danbooruWikiErrorRateLimited',
  network: 'ui.danbooruWikiErrorNetwork',
  http: 'ui.danbooruWikiErrorHttp'
}

export function DanbooruSection(): React.JSX.Element {
  const t = useT()
  const { loaded, account, enabled, language, load, setAccount, setEnabled, setLanguage } =
    useDanbooruStore()
  const [userId, setUserId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 단부루가 돌려준 원문 설명 ("Invalid API key" 등) — 번역 문구만으로 원인을 가릴 수 없을 때 같이 보인다
  const [errorDetail, setErrorDetail] = useState('')

  useEffect(() => {
    void load()
  }, [load])

  const userIdValid = parseDanbooruUserId(userId) !== null
  const canConnect = userIdValid && apiKey.trim() !== ''

  async function connect(): Promise<void> {
    if (!canConnect || busy) return
    setBusy(true)
    setError('')
    setErrorDetail('')
    try {
      const result = await window.nais.invoke('danbooru:setAccount', { userId, apiKey })
      if ('account' in result) {
        setAccount(result.account)
        setApiKey('')
        setShowKey(false)
      } else {
        setError(
          result.error === 'http'
            ? t('ui.danbooruWikiErrorHttp', result.status ?? '?')
            : t(CONNECT_ERRORS[result.error])
        )
        setErrorDetail(result.message ?? '')
      }
    } catch {
      setError(t('ui.danbooruWikiErrorNetwork'))
    } finally {
      setBusy(false)
    }
  }

  async function disconnect(): Promise<void> {
    setError('')
    setErrorDetail('')
    try {
      await window.nais.invoke('danbooru:clearAccount', undefined)
      setAccount(null)
    } catch {
      setError(t('ui.danbooruWikiErrorNetwork'))
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0">
        <p className="text-[13px] text-ink">{t('ui.danbooruAccount')}</p>
        <p className="mt-0.5 text-[11.5px] text-faint">{t('ui.danbooruAccountHint')}</p>
        <p className="mt-1 text-[11.5px] text-faint">
          <a
            className="text-accent-ink underline-offset-2 hover:underline"
            href="https://danbooru.donmai.us/api_keys"
            target="_blank"
            rel="noreferrer"
          >
            {t('ui.danbooruApiKeyLink')}
          </a>
          {' · '}
          {t('ui.danbooruApiKeyScopeHint')}
        </p>
      </div>

      {account ? (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border border-accent/70 bg-surface-2/40 p-2.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium text-ink">{account.username}</p>
            <p className="font-mono text-[11px] text-faint">
              {t('ui.danbooruUserId', account.userId ?? '?')}
            </p>
          </div>
          <Button variant="ghost" onClick={() => void disconnect()}>
            {t('ui.danbooruDisconnect')}
          </Button>
        </div>
      ) : (
        <div className="grid min-w-0 grid-cols-[9rem_minmax(0,1fr)_auto] gap-1.5">
          <Input
            aria-label={t('ui.danbooruUserIdInput')}
            aria-describedby="danbooru-user-id-hint"
            aria-invalid={userId.trim() !== '' && !userIdValid}
            placeholder={t('ui.danbooruUserIdInput')}
            value={userId}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            disabled={!loaded}
            className="font-mono"
            onChange={(e) => {
              setUserId(e.target.value)
              setError('')
              setErrorDetail('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void connect()
            }}
          />
          <div className="relative min-w-0">
            <Input
              type={showKey ? 'text' : 'password'}
              className="min-w-0 pr-8 font-mono"
              aria-label={t('ui.danbooruApiKey')}
              placeholder={t('ui.danbooruApiKey')}
              value={apiKey}
              autoComplete="off"
              spellCheck={false}
              disabled={!loaded}
              onChange={(e) => {
                setApiKey(e.target.value)
                setError('')
                setErrorDetail('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void connect()
              }}
            />
            <button
              type="button"
              aria-label={showKey ? t('ui.hideToken') : t('ui.showToken')}
              title={showKey ? t('ui.hideToken') : t('ui.showToken')}
              onClick={() => setShowKey((value) => !value)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-faint outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
          <Button variant="accent" disabled={!canConnect || busy} onClick={() => void connect()}>
            {busy ? t('ui.checking') : t('ui.danbooruConnect')}
          </Button>
        </div>
      )}
      {!account && (
        <p id="danbooru-user-id-hint" className="-mt-1.5 text-[11.5px] text-faint">
          {t('ui.danbooruUserIdInputHint')}
        </p>
      )}
      {error && (
        <div role="alert" className="min-w-0 text-[12px] text-danger-ink">
          <p>{error}</p>
          {errorDetail && (
            <p className="mt-0.5 break-words font-mono text-[11px] text-faint">{errorDetail}</p>
          )}
        </div>
      )}

      <div className="flex min-w-0 items-center justify-between gap-6 border-t border-line pt-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-ink">{t('ui.danbooruWikiTooltip')}</p>
          <p className="mt-0.5 text-[11.5px] text-faint">{t('ui.danbooruWikiTooltipHint')}</p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          aria-label={t('ui.danbooruWikiTooltip')}
        />
      </div>

      <div className="flex min-w-0 items-center justify-between gap-6 border-t border-line pt-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-ink">{t('ui.danbooruWikiLanguage')}</p>
          <p className="mt-0.5 text-[11.5px] text-faint">{t('ui.danbooruWikiLanguageHint')}</p>
        </div>
        <Select
          value={language}
          onValueChange={(value) => setLanguage(parseWikiLanguageChoice(value))}
        >
          <SelectTrigger className="w-44" aria-label={t('ui.danbooruWikiLanguage')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="app">{t('ui.danbooruWikiLanguageApp')}</SelectItem>
            <SelectItem value="off">{t('ui.danbooruWikiLanguageOff')}</SelectItem>
            {WIKI_TRANSLATION_TARGETS.map((code) => (
              <SelectItem key={code} value={code}>
                {LANGUAGES[code].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
