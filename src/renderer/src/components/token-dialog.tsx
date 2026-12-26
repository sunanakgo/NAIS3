import {
  BatteryCharging,
  BookOpen,
  Coins,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  Keyboard,
  KeyRound,
  Image as ImageIcon,
  Loader2,
  Minus,
  Palette,
  Plus,
  RotateCcw,
  Trash2,
  Upload
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import {
  displayOpusUsagePercent,
  formatOpusUsageRefill,
  isOpusUsageDepleted,
  opusUsagePercentSegments,
  opusUsagePurchasedPercent
} from '@shared/anlas'
import { normalizeDailyAnlasCap } from '@shared/anlas-guard'
import { isPrereleaseVersion, type UpdateChannel } from '@shared/app-version'
import { isLang, LANGUAGES, SUPPORTED_LANGUAGES, type MessageId } from '@shared/i18n'
import type { BackupImportProgress, NaiAccountInfo, NaiTokenStoreLockReason } from '@shared/types'
import { ZOOM_FACTORS } from '@shared/zoom'
import discordSvg from '../assets/discord.svg'
import nais3Logo from '../assets/nais3-logo.svg'
import { formatImportProgress, importBackup } from '../lib/backup-import'
import { useBoolSetting, useSaveDir, useSetting } from '../lib/setting-hooks'
import { playChime } from '../lib/completion-alert'
import { useLanguageStore, useT } from '../lib/i18n'
import { useNotifyPermission } from '../lib/notify-permission'
import { cn } from '../lib/utils'
import { isAndroid, useCompactLayout } from '../lib/platform'
import { THEME_PRESETS } from '../lib/theme-presets'
import { useDirectorStore } from '../stores/director-store'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore, type CenterMode } from '../stores/layout-store'
import { useThemeStore } from '../stores/theme-store'
import { useUpdateStore } from '../stores/update-store'
import { askConfirm } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import {
  SHORTCUT_LABELS,
  comboFromEvent,
  formatCombo,
  useShortcutsStore,
  type ShortcutAction
} from '../stores/shortcuts-store'
import { DanbooruSection } from './danbooru-settings'
import { NaiTokenStoreLockNotice } from './nai-token-store-lock-notice'
import { RecoverableBackups } from './recoverable-backups'
import { ThemeToggle } from './theme-toggle'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Slider } from './ui/slider'
import { Switch } from './ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

type SectionId =
  'appearance' | 'generation' | 'storage' | 'shortcuts' | 'account' | 'danbooru' | 'about'

const NAV: { id: SectionId; label: MessageId; icon: typeof Info }[] = [
  { id: 'appearance', label: 'ui.appearance', icon: Palette },
  { id: 'generation', label: 'ui.generate', icon: ImageIcon },
  { id: 'storage', label: 'ui.storage', icon: FolderOpen },
  { id: 'shortcuts', label: 'ui.shortcuts', icon: Keyboard },
  { id: 'account', label: 'ui.naiAccount', icon: KeyRound },
  { id: 'danbooru', label: 'ui.danbooruSection', icon: BookOpen },
  { id: 'about', label: 'ui.about', icon: Info }
]

function Row({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1 basis-32">
        <p className="text-[13px] text-ink">{label}</p>
        {hint && (
          <p className="mt-0.5 break-keep wrap-break-word text-[11.5px] text-faint">{hint}</p>
        )}
      </div>
      <div className="ml-auto max-w-full shrink-0 [&>*]:max-w-full">{children}</div>
    </div>
  )
}

function AppearanceSection(): React.JSX.Element {
  const t = useT()
  const lang = useLanguageStore((s) => s.lang)
  const setLang = useLanguageStore((s) => s.setLang)
  const presetId = useThemeStore((s) => s.presetId)
  const setPreset = useThemeStore((s) => s.setPreset)
  const uiFont = useThemeStore((s) => s.uiFont)
  const setUiFont = useThemeStore((s) => s.setUiFont)
  const uiSize = useThemeStore((s) => s.uiSize)
  const setUiSize = useThemeStore((s) => s.setUiSize)
  const promptSize = useThemeStore((s) => s.promptSize)
  const setPromptSize = useThemeStore((s) => s.setPromptSize)
  const studioLayout = useLayoutStore((s) => s.uiLayout === 'studio')
  const setUiLayout = useLayoutStore((s) => s.setUiLayout)

  return (
    <div className="divide-y divide-line">
      <Row label={t('ui.language')}>
        <Select
          value={lang}
          onValueChange={(v) => {
            if (isLang(v)) setLang(v)
          }}
        >
          <SelectTrigger className="w-44" aria-label={t('ui.language')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SUPPORTED_LANGUAGES.map((code) => (
              <SelectItem key={code} value={code}>
                {LANGUAGES[code].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label={t('ui.colorMode')}>
        <ThemeToggle />
      </Row>
      <Row label={t('ui.themePreset')}>
        <Select value={presetId} onValueChange={setPreset}>
          <SelectTrigger className="w-44" aria-label={t('ui.themePreset')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEME_PRESETS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label={t('ui.uiFont')} hint={t('ui.leaveEmptyForDefaultFont')}>
        <Input
          className="w-44"
          aria-label={t('ui.uiFont')}
          value={uiFont}
          placeholder="Pretendard"
          onChange={(e) => setUiFont(e.target.value)}
        />
      </Row>
      {window.nais.runtime !== 'browser' && <AppZoomRow />}
      <Row label={t('ui.uiSizeValuePx', uiSize)}>
        <Slider
          className="w-44"
          aria-label={t('ui.uiSizeValuePx', uiSize)}
          min={11}
          max={18}
          step={0.5}
          value={[uiSize]}
          onValueChange={([v]) => setUiSize(v)}
        />
      </Row>
      <Row
        label={t('ui.promptFontSizeValuePx', promptSize)}
        hint={t('ui.baseCharacterPromptInputBoxes')}
      >
        <Slider
          className="w-44"
          aria-label={t('ui.promptFontSizeValuePx', promptSize)}
          min={12}
          max={22}
          step={0.5}
          value={[promptSize]}
          onValueChange={([v]) => setPromptSize(v)}
        />
      </Row>
      {!isAndroid && (
        <Row label={t('ui.studioLayout')} hint={t('ui.studioLayoutHint')}>
          <Switch
            aria-label={t('ui.studioLayout')}
            checked={studioLayout}
            onCheckedChange={(on) => setUiLayout(on ? 'studio' : 'classic')}
          />
        </Row>
      )}
      <Row label={t('ui.visibleTabs')} hint={t('ui.tabsTurnedOffAreHiddenFromTheTopBar')}>
        <PageToggles />
      </Row>
    </div>
  )
}

/** 앱 화면 배율 — 단축키(Cmd/Ctrl + = · - · 0)를 몰라도 되돌릴 수 있게 */
function AppZoomRow(): React.JSX.Element {
  const t = useT()
  const [factor, setFactor] = useState(1)

  useEffect(() => {
    let active = true
    void window.nais.invoke('window:getZoom', undefined).then((res) => {
      if (active) setFactor(res.factor)
    })
    const off = window.nais.on('window:zoomChanged', (res) => setFactor(res.factor))
    return () => {
      active = false
      off()
    }
  }, [])

  const zoom = (command: 'in' | 'out' | 'reset'): void => {
    void window.nais.invoke('window:zoom', { command }).then((res) => setFactor(res.factor))
  }
  const percent = Math.round(factor * 100)
  const minPercent = Math.round(ZOOM_FACTORS[0] * 100)
  const maxPercent = Math.round(ZOOM_FACTORS[ZOOM_FACTORS.length - 1] * 100)
  const shortcut = formatCombo('Mod')

  return (
    <Row label={t('ui.appZoomValuePercent', percent)} hint={t('ui.appZoomShortcutsHint', shortcut)}>
      <div className="flex items-center gap-1">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('ui.zoomOut')}
          title={t('ui.zoomOut')}
          disabled={percent <= minPercent}
          onClick={() => zoom('out')}
        >
          <Minus size={14} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('ui.zoomIn')}
          title={t('ui.zoomIn')}
          disabled={percent >= maxPercent}
          onClick={() => zoom('in')}
        >
          <Plus size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="gap-1"
          disabled={percent === 100}
          onClick={() => zoom('reset')}
        >
          <RotateCcw size={12} /> {t('ui.resetTo100')}
        </Button>
      </div>
    </Row>
  )
}

const TOGGLABLE_PAGES: { id: CenterMode; label: MessageId }[] = [
  { id: 'scene', label: 'ui.scene' },
  { id: 'director', label: 'ui.director' },
  { id: 'library', label: 'ui.library' },
  // 안드로이드 앱엔 웹 탭이 없다 (page-nav PAGES)
  ...(isAndroid ? [] : [{ id: 'websearch' as const, label: 'ui.web' as const }])
]

function PageToggles(): React.JSX.Element {
  const t = useT()
  const hiddenPages = useLayoutStore((s) => s.hiddenPages)
  const setPageHidden = useLayoutStore((s) => s.setPageHidden)
  return (
    <div className="flex flex-wrap gap-1">
      {TOGGLABLE_PAGES.map((p) => {
        const on = !hiddenPages.includes(p.id)
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => setPageHidden(p.id, on)}
            aria-pressed={on}
            className={cn(
              'rounded-full border px-2.5 py-1 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
              on
                ? 'border-accent bg-accent/10 text-accent-ink'
                : 'border-line text-faint hover:text-ink'
            )}
          >
            {t(p.label)}
          </button>
        )
      })}
    </div>
  )
}

function GenerationSection(): React.JSX.Element {
  const t = useT()
  const [streaming, setStreaming] = useState(true)
  const [delay, setDelay] = useState(600)
  const [randomizeDelay, setRandomizeDelay] = useState(false)
  const [delayMinus, setDelayMinus] = useState(0)
  const [delayPlus, setDelayPlus] = useState(0)
  const [alertSound, setAlertSound] = useState(false)
  const [alertNative, setAlertNative] = useState(false)
  const saveAlertNative = (on: boolean): void => {
    setAlertNative(on)
    void window.nais.invoke('settings:set', { key: 'alert_native', value: on ? '1' : '0' })
  }
  const promptSplitEnabled = useGenerationStore((s) => s.promptSplitEnabled)
  const setPromptSplitEnabled = useGenerationStore((s) => s.setPromptSplitEnabled)
  const quickGenerationControlsEnabled = useLayoutStore((s) => s.quickGenerationControlsEnabled)
  const setQuickGenerationControlsEnabled = useLayoutStore(
    (s) => s.setQuickGenerationControlsEnabled
  )
  const directorInstantRun = useDirectorStore((s) => s.instantRun)
  const setDirectorInstantRun = useDirectorStore((s) => s.setInstantRun)

  useEffect(() => {
    void window.nais.invoke('settings:get', { key: 'gen_streaming' }).then(({ value }) => {
      setStreaming(value !== '0')
    })
    void window.nais.invoke('settings:get', { key: 'gen_delay_ms' }).then(({ value }) => {
      if (value != null && value !== '') setDelay(Number(value))
    })
    void window.nais
      .invoke('settings:get', { key: 'gen_delay_random_enabled' })
      .then(({ value }) => setRandomizeDelay(value === '1'))
    void window.nais.invoke('settings:get', { key: 'gen_delay_minus_ms' }).then(({ value }) => {
      if (value != null && value !== '') setDelayMinus(Number(value))
    })
    void window.nais.invoke('settings:get', { key: 'gen_delay_plus_ms' }).then(({ value }) => {
      if (value != null && value !== '') setDelayPlus(Number(value))
    })
    void window.nais.invoke('settings:get', { key: 'alert_sound' }).then(({ value }) => {
      setAlertSound(value === '1')
    })
    void window.nais.invoke('settings:get', { key: 'alert_native' }).then(({ value }) => {
      setAlertNative(value === '1')
    })
  }, [])

  return (
    <div className="divide-y divide-line">
      <Row label={t('ui.streamingGeneration')} hint={t('ui.livePreviewWhileGenerating')}>
        <Switch
          aria-label={t('ui.streamingGeneration')}
          checked={streaming}
          onCheckedChange={(v) => {
            setStreaming(v)
            void window.nais.invoke('settings:set', { key: 'gen_streaming', value: v ? '1' : '0' })
          }}
        />
      </Row>
      <Row label={t('ui.value3PartPromptSplit')} hint={t('ui.splitIntoFixedVariableDetailBoxes')}>
        <Switch
          aria-label={t('ui.value3PartPromptSplit')}
          checked={promptSplitEnabled}
          onCheckedChange={setPromptSplitEnabled}
        />
      </Row>
      <Row
        label={t('ui.quickGenerationControls')}
        hint={t('ui.showResolutionAndStepsAboveTheGenerateButton')}
      >
        <Switch
          aria-label={t('ui.quickGenerationControls')}
          checked={quickGenerationControlsEnabled}
          onCheckedChange={setQuickGenerationControlsEnabled}
        />
      </Row>
      <Row label={t('ui.directorInstantRun')} hint={t('ui.directorInstantRunHint')}>
        <Switch
          aria-label={t('ui.directorInstantRun')}
          checked={directorInstantRun}
          onCheckedChange={setDirectorInstantRun}
        />
      </Row>
      {window.nais.runtime !== 'browser' && <AnlasGuardRows />}
      <Row
        label={t('ui.generationDelayValueS', (delay / 1000).toFixed(1))}
        hint={t('ui.intervalBetweenConsecutiveGenerations')}
      >
        <Slider
          className="w-44"
          aria-label={t('ui.generationDelayValueS', (delay / 1000).toFixed(1))}
          min={0}
          max={5000}
          step={100}
          value={[delay]}
          onValueChange={([v]) => setDelay(v)}
          onValueCommit={([v]) =>
            void window.nais.invoke('gen:setDelay', {
              ms: v,
              randomization: {
                enabled: randomizeDelay,
                minusMs: delayMinus,
                plusMs: delayPlus
              }
            })
          }
        />
      </Row>
      <Row
        label={t('ui.randomizeGenerationInterval')}
        hint={t('ui.randomizeGenerationIntervalHint')}
      >
        <Switch
          aria-label={t('ui.randomizeGenerationInterval')}
          checked={randomizeDelay}
          onCheckedChange={(enabled) => {
            setRandomizeDelay(enabled)
            void window.nais.invoke('gen:setDelay', {
              ms: delay,
              randomization: { enabled, minusMs: delayMinus, plusMs: delayPlus }
            })
          }}
        />
      </Row>
      {randomizeDelay && (
        <div className="min-w-0 space-y-3 py-3">
          <DelayRangeControl
            label={t('ui.generationDelayMinusValueS', (delayMinus / 1000).toFixed(1))}
            value={delayMinus}
            onChange={setDelayMinus}
            onCommit={(minusMs) =>
              void window.nais.invoke('gen:setDelay', {
                ms: delay,
                randomization: { enabled: true, minusMs, plusMs: delayPlus }
              })
            }
          />
          <DelayRangeControl
            label={t('ui.generationDelayPlusValueS', (delayPlus / 1000).toFixed(1))}
            value={delayPlus}
            onChange={setDelayPlus}
            onCommit={(plusMs) =>
              void window.nais.invoke('gen:setDelay', {
                ms: delay,
                randomization: { enabled: true, minusMs: delayMinus, plusMs }
              })
            }
          />
        </div>
      )}
      <Row label={t('ui.completionSound')} hint={t('ui.playAChimeWhenTheQueueFinishes')}>
        <Switch
          aria-label={t('ui.completionSound')}
          checked={alertSound}
          onCheckedChange={(v) => {
            setAlertSound(v)
            void window.nais.invoke('settings:set', { key: 'alert_sound', value: v ? '1' : '0' })
            if (v) playChime() // 미리 듣기
          }}
        />
      </Row>
      <Row
        label={t('ui.completionNotificationSystem')}
        hint={t(
          isAndroid
            ? 'ui.androidCompletionNotificationHint'
            : 'ui.showAMacosWindowsNotificationWhenAnotherWindowIsFocused'
        )}
      >
        {isAndroid ? (
          <AndroidNotificationSwitch on={alertNative} onChange={saveAlertNative} />
        ) : (
          <Switch
            aria-label={t('ui.completionNotificationSystem')}
            checked={alertNative}
            onCheckedChange={saveAlertNative}
          />
        )}
      </Row>
    </div>
  )
}

/**
 * The Android app needs the notification permission first: turning the switch on asks for it, and
 * the switch shows off while it is missing. Once Android stops asking, only its settings can allow it
 */
function AndroidNotificationSwitch({
  on,
  onChange
}: {
  on: boolean
  onChange: (on: boolean) => void
}): React.JSX.Element {
  const t = useT()
  const { state, request } = useNotifyPermission()
  return (
    <Switch
      aria-label={t('ui.completionNotificationSystem')}
      checked={on && state === 'granted'}
      onCheckedChange={async (v) => {
        if (v && state === 'denied') {
          // Shows on as soon as the user allows it there and comes back
          onChange(true)
          toast(t('ui.androidNotificationsBlocked'), 'info')
          void window.nais.invoke('notify:openSettings', undefined).catch(() => {})
          return
        }
        if (v && state !== 'granted' && (await request().catch(() => state)) !== 'granted') return
        onChange(v)
      }}
    />
  )
}

/** 무료 범위 지킴이 — 메인 프로세스 큐에서만 지켜지므로 브라우저 버전에선 숨긴다 */
function AnlasGuardRows(): React.JSX.Element {
  const t = useT()
  const guard = useGenerationStore((s) => s.anlasGuard)
  const setGuard = useGenerationStore((s) => s.setAnlasGuard)
  const [capText, setCapText] = useState(String(guard.dailyCap))
  const [shownCap, setShownCap] = useState(guard.dailyCap)
  const [spentToday, setSpentToday] = useState<number | null>(null)

  // 저장된 상한이 바뀌면 입력란도 맞춘다 (렌더 중 동기화 — effect에서 setState하지 않게)
  const effectiveCapText = shownCap !== guard.dailyCap ? String(guard.dailyCap) : capText
  if (shownCap !== guard.dailyCap) {
    setShownCap(guard.dailyCap)
    setCapText(String(guard.dailyCap))
  }
  const capTextRef = useRef(effectiveCapText)
  capTextRef.current = effectiveCapText
  const dailyCapRef = useRef(guard.dailyCap)
  dailyCapRef.current = guard.dailyCap
  // 입력 직후 Escape·탭 전환으로 언마운트돼도 변경한 상한을 버리지 않는다
  useEffect(
    () => () => {
      const next = normalizeDailyAnlasCap(capTextRef.current)
      if (next !== dailyCapRef.current) {
        useGenerationStore.getState().setAnlasGuard({ dailyCap: next })
      }
    },
    []
  )
  // 생성 후 잔액이 갱신되면(메인이 로그를 먼저 남김) 오늘 사용량도 다시 읽는다
  useEffect(() => {
    const refresh = (): void => {
      void window.nais.invoke('nai:anlasUsage', undefined).then(({ today }) => setSpentToday(today))
    }
    refresh()
    return window.nais.on('anlas:balance', refresh)
  }, [])

  const commitCap = (): void => {
    const dailyCap = normalizeDailyAnlasCap(capText)
    setCapText(String(dailyCap))
    if (dailyCap !== guard.dailyCap) setGuard({ dailyCap })
  }
  const overCap = guard.dailyCapEnabled && spentToday !== null && spentToday >= guard.dailyCap
  const capInactive = !guard.dailyCapEnabled || guard.blockPaid

  return (
    <>
      <Row label={t('ui.anlasGuardBlockPaid')} hint={t('ui.anlasGuardBlockPaidHint')}>
        <Switch
          aria-label={t('ui.anlasGuardBlockPaid')}
          checked={guard.blockPaid}
          onCheckedChange={(blockPaid) => setGuard({ blockPaid })}
        />
      </Row>
      <Row label={t('ui.anlasGuardDailyCap')} hint={t('ui.anlasGuardDailyCapHint')}>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'text-[11.5px] tabular-nums transition-opacity',
              overCap ? 'text-danger-ink' : 'text-muted',
              capInactive && 'opacity-50'
            )}
          >
            {t('ui.anlasGuardTodayValueOfValue', spentToday ?? '-', guard.dailyCap)}
          </span>
          <Input
            className={cn(
              'h-8 w-20 text-right font-mono transition-opacity',
              capInactive && 'opacity-50'
            )}
            aria-label={t('ui.anlasGuardDailyCapAmount')}
            type="number"
            min={0}
            step={10}
            inputMode="numeric"
            value={capText}
            onChange={(e) => setCapText(e.target.value)}
            onBlur={commitCap}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
          <Switch
            aria-label={t('ui.anlasGuardDailyCap')}
            checked={guard.dailyCapEnabled}
            onCheckedChange={(dailyCapEnabled) => setGuard({ dailyCapEnabled })}
          />
        </div>
      </Row>
    </>
  )
}

function DelayRangeControl({
  label,
  value,
  onChange,
  onCommit
}: {
  label: string
  value: number
  onChange: (value: number) => void
  onCommit: (value: number) => void
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className="mb-2 truncate text-[12px] text-muted" title={label}>
        {label}
      </p>
      <Slider
        className="w-full min-w-0"
        aria-label={label}
        min={0}
        max={5000}
        step={100}
        value={[value]}
        onValueChange={([next]) => onChange(next)}
        onValueCommit={([next]) => onCommit(next)}
      />
    </div>
  )
}

/**
 * 저장 폴더 한 줄 (메인/씬 공용) — 경로 표시 + 변경 + 기본값 복귀. The Android app saves to fixed
 * gallery folders, so it only shows the path
 */
function SaveDirRow({
  target,
  label,
  hint
}: {
  target: 'main' | 'scene'
  label: string
  hint: string
}): React.JSX.Element {
  const t = useT()
  const { dir, isDefault, refresh } = useSaveDir(target)
  return (
    <div className="flex flex-col gap-1.5">
      <div>
        <p className="text-[13px] text-ink">{label}</p>
        <p className="text-[11.5px] text-faint">{hint}</p>
      </div>
      <div className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden">
        {/* Fixed height: the path loads after the row appears, and Android has no buttons to hold it */}
        <div
          className="h-9 w-0 min-w-0 flex-1 truncate rounded-md border border-line bg-surface-2/60 px-3 py-2 font-mono text-[12px] leading-[18px] text-muted"
          title={dir}
        >
          {dir}
        </div>
        {!isAndroid && (
          <Button
            variant="default"
            className="gap-1"
            onClick={async () => {
              const r = await window.nais.invoke('settings:pickSaveDir', { target })
              if (r.dir) refresh()
            }}
          >
            <FolderOpen size={14} /> {t('ui.change')}
          </Button>
        )}
        {!isDefault && !isAndroid && (
          <Button
            variant="ghost"
            title={t('ui.resetToDefaultFolder')}
            onClick={async () => {
              await window.nais.invoke('settings:resetSaveDir', { target })
              refresh()
            }}
          >
            <RotateCcw size={14} />
          </Button>
        )}
      </div>
    </div>
  )
}

interface BackupOperationState {
  busy: 'archive' | 'legacy' | 'import' | null
  importProgress: BackupImportProgress | null
  importVersion: number
  setBusy: (busy: 'archive' | 'legacy' | 'import' | null) => void
  setImportProgress: (progress: BackupImportProgress | null) => void
  bumpImportVersion: () => void
}

const useBackupOperationStore = create<BackupOperationState>((set) => ({
  busy: null,
  importProgress: null,
  importVersion: 0,
  setBusy: (busy) => set({ busy }),
  setImportProgress: (importProgress) => set({ importProgress }),
  bumpImportVersion: () => set((s) => ({ importVersion: s.importVersion + 1 }))
}))

function StorageSection(): React.JSX.Element {
  const t = useT()
  const [autoSave, setAutoSave] = useBoolSetting('auto_save', true)
  const [format, setFormat] = useSetting('image_format', 'png')
  const [dateFolders, setDateFolders] = useBoolSetting('date_folders', true)
  const [historyDeleteFile, setHistoryDeleteFile] = useBoolSetting('history_delete_file', false)
  const backupRefreshKey = useBackupOperationStore((s) => s.importVersion)

  return (
    <div className="flex flex-col gap-3">
      <div className="-mb-1 divide-y divide-line">
        <Row
          label={t('ui.autoSave')}
          hint={t('ui.whenOffMainGenerationsAreNotSavedToFilesHistoryKeepsOnlyTheLast28457b8e')}
        >
          <Switch aria-label={t('ui.autoSave')} checked={autoSave} onCheckedChange={setAutoSave} />
        </Row>
        <Row
          label={t('ui.dateFolders')}
          hint={t('ui.organizeTheMainSaveFolderIntoYyyyMmSubfolders')}
        >
          <Switch
            aria-label={t('ui.dateFolders')}
            checked={dateFolders}
            onCheckedChange={setDateFolders}
          />
        </Row>
        <Row
          label={t('ui.alsoDeleteFilesWhenDeletingHistory')}
          hint={
            isAndroid
              ? t('ui.androidHistoryDeleteFileHint')
              : t('ui.whenOffOnlyTheHistoryEntryIsRemovedAndSavedFilesAreKept')
          }
        >
          <Switch
            aria-label={t('ui.alsoDeleteFilesWhenDeletingHistory')}
            checked={historyDeleteFile}
            onCheckedChange={setHistoryDeleteFile}
          />
        </Row>
        <Row label={t('ui.imageFormat')} hint={t('ui.webpFilesAreSmaller')}>
          <Select value={format} onValueChange={setFormat}>
            <SelectTrigger className="w-28" aria-label={t('ui.imageFormat')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="png">PNG</SelectItem>
              <SelectItem value="webp">WEBP</SelectItem>
            </SelectContent>
          </Select>
        </Row>
      </div>
      <SaveDirRow
        target="main"
        label={t('ui.mainSaveFolder')}
        hint={t('ui.regularGenerationsAreSavedDirectlyIntoThisFolder')}
      />
      <SaveDirRow
        target="scene"
        label={t('ui.sceneSaveFolder')}
        hint={t('ui.organizedUnderThisFolderByPresetSceneName')}
      />

      <div className="mt-1 border-t border-line pt-3">
        <p className="text-[13px] text-ink">{t('ui.dataBackup')}</p>
        <p className="mt-0.5 break-keep wrap-break-word text-[11.5px] text-faint">
          {isAndroid
            ? t('ui.androidWorkspaceBackup')
            : window.nais.runtime === 'browser'
              ? t('ui.browserWorkspaceBackup')
              : t('ui.naisWorkspaceBackup')}
        </p>
        <BackupButtons />
      </div>
      {/* 브라우저 작업 공간(IndexedDB)에는 앱이 남기는 DB 백업이 없다 */}
      {window.nais.runtime !== 'browser' && <RecoverableBackups key={backupRefreshKey} />}
    </div>
  )
}

function BackupButtons(): React.JSX.Element {
  const t = useT()
  const browser = window.nais.runtime === 'browser'
  const busy = useBackupOperationStore((s) => s.busy)
  const importProgress = useBackupOperationStore((s) => s.importProgress)
  const setBusy = useBackupOperationStore((s) => s.setBusy)
  const setImportProgress = useBackupOperationStore((s) => s.setImportProgress)
  const bumpImportVersion = useBackupOperationStore((s) => s.bumpImportVersion)

  async function exportArchive(): Promise<void> {
    if (useBackupOperationStore.getState().busy) return
    setBusy('archive')
    try {
      const result = await window.nais.invoke('backup:export', undefined)
      if (result.error) {
        toast(t('ui.backupExportError', result.error), 'error')
        return
      }
      if (!result.saved) return
      // The Android app picks the folder itself: say where the file went, long enough to read
      if (result.path) {
        toast(t('ui.backupSavedTo', result.path), 'success', 6000)
        return
      }
      const skipped = result.skippedFiles
        ? t('ui.backupMissingSourcesSkipped', result.skippedFiles)
        : ''
      toast(
        browser ? t('ui.exportComplete') : t('ui.naisArchiveExported', skipped),
        result.skippedFiles ? 'info' : 'success'
      )
    } catch (err) {
      toast(t('ui.backupExportError', err instanceof Error ? err.message : String(err)), 'error')
    } finally {
      setBusy(null)
    }
  }

  async function exportLegacy(): Promise<void> {
    if (useBackupOperationStore.getState().busy) return
    setBusy('legacy')
    try {
      const result = await window.nais.invoke('backup:exportLegacy', undefined)
      if (result.error) {
        toast(t('ui.backupExportError', result.error), 'error')
        return
      }
      if (result.saved) toast(t('ui.legacyJsonExported'), 'success')
    } catch (err) {
      toast(t('ui.backupExportError', err instanceof Error ? err.message : String(err)), 'error')
    } finally {
      setBusy(null)
    }
  }

  async function runImport(): Promise<void> {
    if (useBackupOperationStore.getState().busy) return
    setBusy('import')
    try {
      const ok = await askConfirm(t('ui.importData'), {
        message: t('ui.importingDataMayOverwriteExistingDataContinue'),
        confirmLabel: t('ui.import'),
        danger: true
      })
      if (!ok) return
      if (await importBackup(setImportProgress)) bumpImportVersion()
    } catch (err) {
      toast(t('ui.importErrorValue', err instanceof Error ? err.message : String(err)), 'error')
    } finally {
      setImportProgress(null)
      setBusy(null)
    }
  }

  return (
    <div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant="default"
          className="gap-1.5"
          disabled={busy !== null}
          onClick={() => void exportArchive()}
        >
          {busy === 'archive' ? (
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Upload size={14} />
          )}{' '}
          {browser ? t('ui.export') : t('ui.exportNaisArchive')}
        </Button>
        {!browser && (
          <Button
            variant="ghost"
            className="gap-1.5"
            disabled={busy !== null}
            onClick={() => void exportLegacy()}
          >
            {busy === 'legacy' ? (
              <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
            ) : (
              <Upload size={14} />
            )}{' '}
            {t('ui.legacyJson')}
          </Button>
        )}
        <Button
          variant="default"
          className="gap-1.5"
          disabled={busy !== null}
          onClick={() => void runImport()}
        >
          {busy === 'import' ? (
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Download size={14} />
          )}{' '}
          {t('ui.import')}
        </Button>
      </div>
      {/* Kept mounted so screen readers announce each progress update */}
      <p className={cn('text-[11.5px] text-muted', importProgress && 'mt-1.5')} aria-live="polite">
        {busy === 'import' && importProgress ? formatImportProgress(t, importProgress) : null}
      </p>
    </div>
  )
}

function ShortcutsSection(): React.JSX.Element {
  const t = useT()
  const bindings = useShortcutsStore((s) => s.bindings)
  const recording = useShortcutsStore((s) => s.recording)
  const setRecording = useShortcutsStore((s) => s.setRecording)
  const setBinding = useShortcutsStore((s) => s.setBinding)
  const resetDefaults = useShortcutsStore((s) => s.resetDefaults)

  // 탭 전환이나 설정창 닫힘으로 언마운트될 때 녹화 상태가 남아 전역 단축키가 막히지 않게 정리
  useEffect(() => () => setRecording(null), [setRecording])

  // 녹화 중 키 입력을 캡처
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      if (e.key === 'Escape') {
        setRecording(null)
        return
      }
      const combo = comboFromEvent(e)
      if (combo) setBinding(recording, combo)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, setBinding, setRecording])

  return (
    <div className="flex flex-col gap-1">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[11.5px] text-faint">{t('ui.clickAnItemThenPressANewKeyCombination')}</p>
        <Button size="sm" variant="ghost" className="gap-1" onClick={resetDefaults}>
          <RotateCcw size={12} /> {t('ui.defaults')}
        </Button>
      </div>
      <div className="divide-y divide-line">
        {(Object.keys(SHORTCUT_LABELS) as ShortcutAction[]).map((action) => (
          <div key={action} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-[13px] text-ink">{t(SHORTCUT_LABELS[action])}</span>
            <button
              type="button"
              aria-pressed={recording === action}
              aria-label={`${t(SHORTCUT_LABELS[action])}: ${recording === action ? t('ui.pressKeys') : formatCombo(bindings[action])}`}
              onClick={() => setRecording(recording === action ? null : action)}
              className={cn(
                'min-w-24 rounded-md border px-3 py-1 text-center font-mono text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
                recording === action
                  ? 'border-accent bg-accent/10 text-accent-ink'
                  : 'border-line bg-surface-2/60 text-muted hover:text-ink'
              )}
            >
              {recording === action ? t('ui.pressKeys') : formatCombo(bindings[action])}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function AccountSection(): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState('')
  const [showDraftToken, setShowDraftToken] = useState(false)
  const [label, setLabel] = useState('')
  const [status, setStatus] = useState<'idle' | 'checking' | 'ok' | 'fail'>('idle')
  const [message, setMessage] = useState('')
  const [accounts, setAccounts] = useState<NaiAccountInfo[]>([])
  // 저장된 토큰이 있지만 지금은 읽을 수 없는 이유 (키체인 잠김 / 값 손상)
  const [lockReason, setLockReason] = useState<NaiTokenStoreLockReason | null>(null)
  const locked = lockReason !== null
  // OS 키체인을 쓸 수 없어 새로 저장하는 토큰이 평문(base64)으로 저장되는 실행
  const [plaintextStorage, setPlaintextStorage] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [usage, setUsage] = useState<{ today: number; week: number } | null>(null)
  // 계정 자동 전환 (기본 켜짐) — 브라우저 버전은 전환하지 않는다
  const [autoSwitch, setAutoSwitch] = useState(true)
  const canAutoSwitch = window.nais.runtime !== 'browser' && accounts.length > 1
  const anlasBalance = useGenerationStore((s) => s.anlasBalance)
  const opusUsage = useGenerationStore((s) => s.opusUsage)
  const subscriptionTier = useGenerationStore((s) => s.subscriptionTier)
  const refreshAnlas = useGenerationStore((s) => s.refreshAnlas)

  const refresh = useCallback(
    (includeBalance = true): void => {
      void window.nais
        .invoke('nai:listAccounts', undefined)
        .then(({ accounts: next, lockReason: nextLockReason, plaintextStorage: plaintext }) => {
          setAccounts(next)
          setLockReason(nextLockReason)
          setPlaintextStorage(plaintext)
        })
      void window.nais.invoke('nai:anlasUsage', undefined).then(setUsage)
      if (includeBalance) void refreshAnlas().catch(() => undefined)
    },
    [refreshAnlas]
  )
  useEffect(() => {
    refresh()
    return window.nais.on('nai:accountChanged', () => refresh(false))
  }, [refresh])
  useEffect(() => {
    void window.nais
      .invoke('settings:get', { key: 'nai_auto_switch' })
      .then(({ value }) => setAutoSwitch(value !== '0'))
  }, [])

  async function toggleReveal(id: string): Promise<void> {
    if (revealed[id]) {
      setRevealed((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      return
    }
    try {
      const { token } = await window.nais.invoke('nai:revealAccountToken', { id })
      if (token) setRevealed((current) => ({ ...current, [id]: token }))
    } catch {
      refresh(false)
    }
  }

  async function copyToken(token: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(token)
      toast(t('ui.copiedToClipboard'), 'success')
    } catch {
      toast(t('ui.copyFailed'), 'error')
    }
  }

  async function addAccount(): Promise<void> {
    if (!draft.trim() || status === 'checking' || locked) return
    setStatus('checking')
    try {
      const result = await window.nais.invoke('nai:addAccount', {
        token: draft.trim(),
        ...(label.trim() ? { label: label.trim() } : {})
      })
      if (result.valid) {
        setStatus('ok')
        if (result.subscription) {
          useGenerationStore.getState().setSubscriptionTier(result.subscription.tier)
        }
        setMessage(t('ui.accountAddedValue', result.subscription?.tier ?? '?'))
        setDraft('')
        setLabel('')
        setShowDraftToken(false)
        refresh()
      } else {
        setStatus('fail')
        setMessage(result.error ?? t('ui.tokenValidationFailed'))
      }
    } catch {
      // 예외 원문은 IPC 내부 문구("Error invoking remote method ...")라 번역된 안내만 보여 준다
      setStatus('fail')
      setMessage(t('ui.tokenValidationFailed'))
    }
  }

  async function activateAccount(id: string): Promise<void> {
    setBusyId(id)
    try {
      const result = await window.nais.invoke('nai:setActiveAccount', { id })
      if (result.active) {
        useGenerationStore.setState({
          anlasBalance: result.anlas,
          opusUsage: result.usage ?? null,
          subscriptionTier: result.tier
        })
      }
      refresh(false)
    } finally {
      setBusyId(null)
    }
  }

  async function removeAccount(account: NaiAccountInfo): Promise<void> {
    const ok = await askConfirm(t('ui.deleteAccountValue', account.label), {
      message: t('ui.onlyTheSavedApiTokenIsDeletedYourNovelaiAccountItselfIsUnaffected'),
      confirmLabel: t('ui.delete'),
      danger: true
    })
    if (!ok) return
    setBusyId(account.id)
    try {
      const { activeId, locked: storeLocked } = await window.nais.invoke('nai:deleteAccount', {
        id: account.id
      })
      // 저장소를 읽을 수 없어 지우지 못했다 — 잔액을 비우지 말고 잠김 안내를 다시 읽어 보여 준다
      if (storeLocked) {
        refresh(false)
        return
      }
      setRevealed((current) => {
        const next = { ...current }
        delete next[account.id]
        return next
      })
      if (!activeId) {
        useGenerationStore.setState({
          anlasBalance: null,
          opusUsage: null,
          subscriptionTier: null
        })
      } else {
        void refreshAnlas().catch(() => undefined)
      }
      refresh(false)
    } finally {
      setBusyId(null)
    }
  }

  const activeAccount = accounts.find((account) => account.active)
  const opusDepleted = opusUsage ? isOpusUsageDepleted(opusUsage) : false
  const opusPercent = opusUsage ? displayOpusUsagePercent(opusUsage) : null
  const opusUsageSegments = opusUsage ? opusUsagePercentSegments(opusUsage) : [0]
  const opusPurchased = opusUsage ? opusUsagePurchasedPercent(opusUsage) : 0

  return (
    <div className="flex min-h-full min-w-0 flex-col gap-3 overflow-x-hidden">
      <div className="min-w-0">
        <p className="text-[13px] text-ink">{t('ui.naiAccount')}</p>
        <p className="mt-0.5 break-keep wrap-break-word text-[11.5px] text-faint">
          {isAndroid
            ? t('ui.androidAccountStorage')
            : window.nais.runtime === 'browser'
              ? t('ui.browserAccountStorage')
              : t('ui.tokensAreEncryptedWithTheOsKeychainWhenTheV5GaugeReaches0TheNextfc0344e')}
        </p>
      </div>

      {lockReason && (
        <NaiTokenStoreLockNotice
          reason={lockReason}
          plaintextStorage={plaintextStorage}
          onCleared={() => refresh(false)}
        />
      )}

      <div className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)_auto] gap-1.5">
        <Input
          className="w-28 shrink-0"
          aria-label={t('ui.nameOptional')}
          value={label}
          placeholder={t('ui.accountValue', accounts.length + 1)}
          maxLength={60}
          disabled={locked}
          onChange={(e) => setLabel(e.target.value)}
        />
        <div className="relative min-w-0">
          <Input
            type={showDraftToken ? 'text' : 'password'}
            className="min-w-0 pr-8 font-mono"
            aria-label={t('ui.onboardingTokenLabel')}
            value={draft}
            placeholder="pst-..."
            autoComplete="off"
            spellCheck={false}
            disabled={locked}
            onChange={(e) => {
              setDraft(e.target.value)
              setStatus('idle')
            }}
            onKeyDown={(e) => e.key === 'Enter' && void addAccount()}
          />
          <button
            type="button"
            disabled={locked}
            aria-label={showDraftToken ? t('ui.hideToken') : t('ui.showToken')}
            title={showDraftToken ? t('ui.hideToken') : t('ui.showToken')}
            onClick={() => setShowDraftToken((v) => !v)}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-faint outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none disabled:opacity-50"
          >
            {showDraftToken ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </div>
        <Button
          variant="accent"
          disabled={!draft.trim() || status === 'checking' || locked}
          onClick={() => void addAccount()}
        >
          {status === 'checking' ? t('ui.checking') : t('ui.add')}
        </Button>
      </div>
      {plaintextStorage && !locked && (
        <p className="text-[11.5px] text-danger-ink">{t('ui.naiTokenPlaintextStorageWarning')}</p>
      )}
      {status === 'ok' && (
        <span role="status" className="text-[12px] text-accent-ink">
          {message}
        </span>
      )}
      {status === 'fail' && (
        <span role="alert" className="text-[12px] text-danger-ink">
          {message}
        </span>
      )}

      <div className="min-w-0 space-y-1.5">
        {accounts.length === 0 && !locked ? (
          <div className="rounded-lg border border-dashed border-line p-4 text-center text-[11.5px] text-faint">
            {t('ui.noAccountsRegistered')}
          </div>
        ) : (
          accounts.map((account) => {
            const percent = account.usage ? displayOpusUsagePercent(account.usage) : null
            const accountDepleted = account.usage ? isOpusUsageDepleted(account.usage) : false
            const purchased = account.usage ? opusUsagePurchasedPercent(account.usage) : 0
            const masked = `${account.prefix}${'*'.repeat(Math.max(4, account.length - 8))}${account.suffix}`
            const revealedToken = revealed[account.id]
            return (
              <div
                key={account.id}
                className={cn(
                  'flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg border bg-surface-2/40 p-2.5',
                  account.active ? 'border-accent/70' : 'border-line'
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    className={cn(
                      'min-w-0 flex-1 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                      !account.active && busyId === null && 'cursor-pointer hover:opacity-90'
                    )}
                    disabled={busyId !== null || account.active}
                    onClick={() => void activateAccount(account.id)}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-[12.5px] font-medium text-ink">
                        {account.label}
                      </span>
                      {account.active && (
                        <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[9.5px] text-accent-ink">
                          {t('ui.active')}
                        </span>
                      )}
                      {account.tier && (
                        <span className="text-[10px] uppercase text-faint">{account.tier}</span>
                      )}
                      {busyId === account.id && (
                        <Loader2
                          size={12}
                          className="shrink-0 animate-spin text-muted motion-reduce:animate-none"
                        />
                      )}
                    </div>
                    {!revealedToken && (
                      <p className="mt-1 truncate font-mono text-[10.5px] text-faint">{masked}</p>
                    )}
                    <p className="mt-1 text-[10.5px] text-muted">
                      {account.tier === 'opus'
                        ? percent === null
                          ? t('ui.v5GaugeUnavailable')
                          : accountDepleted
                            ? t('ui.v5ValueDepleted', percent)
                            : purchased > 0
                              ? `V5 ${percent}% · ${t('ui.v5ExtraUsageValue', purchased)}`
                              : `V5 ${percent}%`
                        : account.tier
                          ? `Anlas ${account.anlas?.toLocaleString() ?? '—'}`
                          : t('ui.statusUnavailable')}
                    </p>
                  </button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`${revealedToken ? t('ui.hideToken') : t('ui.showToken')} (${account.label})`}
                    title={revealedToken ? t('ui.hideToken') : t('ui.showToken')}
                    onClick={() => void toggleReveal(account.id)}
                  >
                    {revealedToken ? <EyeOff size={14} /> : <Eye size={14} />}
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="hover:text-danger-ink"
                    disabled={busyId !== null}
                    aria-label={`${t('ui.deleteAccount')} (${account.label})`}
                    title={t('ui.deleteAccount')}
                    onClick={() => void removeAccount(account)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
                {revealedToken && (
                  <div className="flex min-w-0 items-center gap-1.5 rounded border border-line bg-paper px-2 py-1">
                    <code className="min-w-0 flex-1 select-text break-all font-mono text-[10.5px] text-ink">
                      {revealedToken}
                    </code>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-6 shrink-0"
                      aria-label={`${t('ui.copyToken')} (${account.label})`}
                      title={t('ui.copyToken')}
                      onClick={() => void copyToken(revealedToken)}
                    >
                      <Copy size={12} />
                    </Button>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {canAutoSwitch && (
        <Row label={t('ui.autoSwitchNaiAccounts')} hint={t('ui.autoSwitchNaiAccountsHint')}>
          <Switch
            aria-label={t('ui.autoSwitchNaiAccounts')}
            checked={autoSwitch}
            onCheckedChange={(v) => {
              setAutoSwitch(v)
              void window.nais.invoke('settings:set', {
                key: 'nai_auto_switch',
                value: v ? '1' : '0'
              })
            }}
          />
        </Row>
      )}

      {activeAccount && subscriptionTier === 'opus' && (
        <div className="min-w-0 rounded-lg border border-line bg-surface-2/50 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <BatteryCharging
                size={13}
                className={opusDepleted ? 'text-danger-ink' : 'text-accent-ink'}
              />
              {t('ui.v5Usage')}
            </p>
            <span className="font-mono text-[15px] text-ink">
              {opusPercent !== null ? `${opusPercent}%` : '—'}
            </span>
          </div>
          {/* 부스트로 100%를 넘으면 100 단위로 칸이 늘어난다(198% = 100+98).
              flex-1 대신 grid minmax(0,1fr) — 칸이 늘어도 폭을 벗어나지 않는다 (PR #6) */}
          <div
            role="progressbar"
            aria-label={t('ui.v5Usage')}
            aria-valuenow={opusPercent ?? undefined}
            aria-valuemin={0}
            aria-valuemax={Math.max(100, opusUsageSegments.length * 100)}
            className="grid h-2 w-full min-w-0 gap-1 overflow-hidden"
            style={{ gridTemplateColumns: `repeat(${opusUsageSegments.length}, minmax(0, 1fr))` }}
          >
            {opusUsageSegments.map((percent, index) => (
              <div
                key={index}
                className="h-full min-w-0 overflow-hidden rounded-full bg-paper inset-ring inset-ring-faint"
              >
                <div
                  className={cn(
                    'h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none',
                    opusDepleted ? 'bg-danger' : 'bg-accent'
                  )}
                  style={{ width: `${percent}%` }}
                />
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] text-muted">
            {/* 소진 상태에서도 충전 속도·중단 여부를 함께 보여 준다 */}
            {opusUsage
              ? opusDepleted
                ? `${
                    canAutoSwitch && autoSwitch
                      ? t('ui.depletedWillSwitchToAnAvailableAccountBeforeTheNextV5Generation')
                      : t('ui.depletedV5GenerationsWillUseAnlasUntilItRecharges')
                  } · ${formatOpusUsageRefill(opusUsage, t)}`
                : formatOpusUsageRefill(opusUsage, t)
              : t('ui.checkingUsage')}
            {opusPurchased > 0 && ` · ${t('ui.v5ExtraUsageValue', opusPurchased)}`}
          </p>
        </div>
      )}

      {/* Anlas 사용량 — 잔액 스냅샷 간 감소분 합산 */}
      <div className="min-w-0 rounded-lg border border-line bg-surface-2/50 p-3">
        <p className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
          <Coins size={13} className="text-anlas" /> Anlas
        </p>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="font-mono text-[15px] text-ink">
              {anlasBalance !== null ? anlasBalance.toLocaleString() : '—'}
            </p>
            <p className="text-[10.5px] text-muted">{t('ui.currentBalance')}</p>
          </div>
          <div>
            <p className="font-mono text-[15px] text-ink">
              {usage ? usage.today.toLocaleString() : '—'}
            </p>
            <p className="text-[10.5px] text-faint">{t('ui.usedToday')}</p>
          </div>
          <div>
            <p className="font-mono text-[15px] text-ink">
              {usage ? usage.week.toLocaleString() : '—'}
            </p>
            <p className="text-[10.5px] text-faint">{t('ui.last7Days')}</p>
          </div>
        </div>
      </div>
    </div>
  )
}

function AboutSection(): React.JSX.Element {
  const t = useT()
  const [version, setVersion] = useState('')
  const updateStatus = useUpdateStore((s) => s.status)
  const updateVersion = useUpdateStore((s) => s.version)
  const updatePercent = useUpdateStore((s) => s.percent)
  const startUpdate = useUpdateStore((s) => s.start)

  useEffect(() => {
    void window.nais.invoke('app:version', undefined).then((r) => setVersion(r.version))
  }, [])

  return (
    <div className="flex flex-col gap-1.5 text-[12.5px] text-muted">
      {/* 로고(흰색)라 라이트 모드에선 invert로 어둡게 */}
      <img src={nais3Logo} className="h-9 w-auto self-start dark:invert-0 invert" alt="NAIS3" />
      <p className="mt-1">NovelAI Image Studio 3</p>
      <p className="font-mono text-[11.5px] text-faint">{t('ui.versionValue', version || '…')}</p>

      {/* 업데이트 상태 */}
      <div className="mt-1">
        {updateStatus === 'available' ? (
          <Button variant="accent" className="gap-1.5" onClick={startUpdate}>
            <Download size={14} /> {t('ui.updateToVersionValue', updateVersion ?? '')}
          </Button>
        ) : updateStatus === 'downloading' ? (
          <span className="text-[12px] text-accent-ink">
            {t('ui.downloadingUpdateValue', updatePercent)}
          </span>
        ) : updateStatus === 'downloaded' ? (
          <span className="text-[12px] text-accent-ink">
            {t('ui.installingUpdateRestartingSoon')}
          </span>
        ) : isAndroid ? null : (
          // The Android app has no updater, so it cannot tell whether a newer version is out
          <span className="text-[12px] text-faint">{t('ui.youReOnTheLatestVersion')}</span>
        )}
      </div>

      {window.nais.runtime !== 'browser' && <UpdateChannelRow version={version} />}

      <div className="mt-3 flex gap-2">
        <button
          onClick={() => window.open('https://discord.gg/bFxP5Qvaz', '_blank')}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-surface-2/60 px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-surface-2"
        >
          <img src={discordSvg} className="size-4" alt="" /> Discord
        </button>
        <button
          onClick={() => window.open('https://www.patreon.com/c/sunakgo', '_blank')}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-surface-2/60 px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-surface-2"
        >
          <PatreonIcon /> Patreon
        </button>
      </div>
    </div>
  )
}

/**
 * 정식·나이틀리 업데이트 채널. 나이틀리로 바꿀 때, 그리고 나이틀리 빌드에서 정식으로 바꿀 때 확인한다 —
 * 나이틀리는 받기 전에 DB를 백업하고, 정식으로 돌아가도 더 낮은 버전은 받지 않아 지금 빌드보다 새 정식이
 * 나올 때까지 그대로 쓴다 (main/updater.ts, shared/app-version.ts channelOffers)
 */
function UpdateChannelRow({ version }: { version: string }): React.JSX.Element {
  const t = useT()
  const [channel, setChannel] = useState<UpdateChannel | null>(null)
  const updateStatus = useUpdateStore((s) => s.status)
  const disabled =
    !channel || !version || updateStatus === 'downloading' || updateStatus === 'downloaded'

  useEffect(() => {
    void window.nais.invoke('update:getChannel', undefined).then((r) => setChannel(r.channel))
  }, [])

  const change = async (value: string): Promise<void> => {
    if (disabled) return
    const next: UpdateChannel = value === 'nightly' ? 'nightly' : 'stable'
    if (next === channel) return
    if (next === 'nightly') {
      const ok = await askConfirm(t('ui.updateChannelNightlyConfirmTitle'), {
        message: t('ui.updateChannelNightlyConfirmMessage'),
        confirmLabel: t('ui.updateChannelNightly')
      })
      if (!ok) return
    } else if (isPrereleaseVersion(version)) {
      const ok = await askConfirm(t('ui.updateChannelStableConfirmTitle'), {
        message: t('ui.updateChannelStableConfirmMessage', version),
        confirmLabel: t('ui.updateChannelStable')
      })
      if (!ok) return
    }
    await window.nais.invoke('update:setChannel', { channel: next })
    setChannel(next)
  }

  return (
    <div className="mt-2">
      <Row label={t('ui.updateChannel')} hint={t('ui.updateChannelHint')}>
        <Select value={channel ?? undefined} onValueChange={(v) => void change(v)}>
          <SelectTrigger className="w-28" aria-label={t('ui.updateChannel')} disabled={disabled}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="stable">{t('ui.updateChannelStable')}</SelectItem>
            <SelectItem value="nightly">{t('ui.updateChannelNightly')}</SelectItem>
          </SelectContent>
        </Select>
      </Row>
    </div>
  )
}

/** Patreon 로고 (currentColor) */
function PatreonIcon(): React.JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M14.82 2.41c3.96 0 7.18 3.24 7.18 7.21 0 3.96-3.22 7.18-7.18 7.18-3.97 0-7.21-3.22-7.21-7.18 0-3.97 3.24-7.21 7.21-7.21M2 21.6h3.5V2.41H2V21.6z" />
    </svg>
  )
}

export function SettingsDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useT()
  const [section, setSection] = useState<SectionId>('appearance')
  // 휴대폰 — 왼쪽 목록 대신 엄지 자리(아래)에 가로 탭을 두고 창을 더 길게 쓴다
  const compact = useCompactLayout()
  // 휴대폰엔 키보드가 없다: 단축키 탭을 빼면 아래 탭 줄도 화면 폭에 들어간다
  const navItems = compact ? NAV.filter((n) => n.id !== 'shortcuts') : NAV
  const shown: SectionId = compact && section === 'shortcuts' ? 'appearance' : section

  const nav = (
    <nav
      aria-label={t('ui.settings')}
      className={cn(
        'flex shrink-0 bg-surface-2/50 p-2',
        compact
          ? 'overflow-x-auto border-t border-line no-scrollbar'
          : 'w-40 flex-col border-r border-line'
      )}
    >
      <TabsList
        className={cn(
          'flex gap-0.5 bg-transparent p-0',
          compact ? 'mx-auto' : 'flex-col items-stretch'
        )}
      >
        {navItems.map(({ id, label, icon: Icon }) => (
          <TabsTrigger
            key={id}
            value={id}
            className={cn(
              'flex items-center rounded-md text-muted transition-colors hover:text-ink',
              compact
                ? 'h-12 min-w-14 shrink-0 flex-col justify-center gap-1 px-2 text-[11.5px]'
                : 'justify-start gap-2 px-2.5 py-1.5 text-[12.5px]',
              'data-[state=active]:bg-surface data-[state=active]:text-ink data-[state=active]:shadow-none'
            )}
          >
            <Icon size={compact ? 16 : 14} />
            {t(label)}
          </TabsTrigger>
        ))}
      </TabsList>
    </nav>
  )

  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [shown])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          'grid max-w-[640px] grid-rows-[1fr] gap-0 overflow-hidden p-0',
          compact ? 'h-[85dvh]' : 'h-[min(680px,82vh)] min-h-[460px]'
        )}
      >
        <DialogTitle className="sr-only">{t('ui.settings')}</DialogTitle>
        <Tabs
          value={shown}
          onValueChange={(v) => setSection(v as SectionId)}
          className={cn(
            'flex h-full w-full min-h-0 min-w-0 overflow-hidden',
            compact && 'flex-col'
          )}
          orientation={compact ? 'horizontal' : 'vertical'}
        >
          {!compact && nav}
          <div
            className={cn(
              'flex min-w-0 flex-1 flex-col overflow-hidden',
              compact ? 'min-h-0 w-full' : 'w-0'
            )}
          >
            {/* 헤더 — 섹션명. 우측 상단 X가 이 영역 위에 놓여 본문과 겹치지 않는다 */}
            <div
              className={cn(
                'flex shrink-0 items-center border-b border-line py-3.5 pr-12',
                compact ? 'pl-4' : 'pl-6'
              )}
            >
              <h2 className="truncate text-[14px] font-semibold text-ink">
                {t(NAV.find((n) => n.id === shown)?.label ?? 'ui.settings')}
              </h2>
            </div>
            <div
              ref={scrollRef}
              className={cn(
                'min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto py-5 no-scrollbar',
                compact ? 'px-4' : 'px-6'
              )}
            >
              {/* 패딩 박스 안에서 w-full을 중첩하면 flex 폭 계산상 우측 패딩만큼 넘칠 수 있다.
                  단일 minmax 트랙에 탭을 stretch해 실제 content box 폭을 상한으로 삼는다. */}
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
                <TabsContent value="appearance" className="m-0 min-w-0">
                  <AppearanceSection />
                </TabsContent>
                <TabsContent value="generation" className="m-0 min-w-0">
                  <GenerationSection />
                </TabsContent>
                <TabsContent value="storage" className="m-0 min-w-0">
                  <StorageSection />
                </TabsContent>
                <TabsContent value="shortcuts" className="m-0 min-w-0">
                  <ShortcutsSection />
                </TabsContent>
                <TabsContent value="account" className="m-0 min-h-full min-w-0">
                  <AccountSection />
                </TabsContent>
                <TabsContent value="danbooru" className="m-0 min-w-0">
                  <DanbooruSection />
                </TabsContent>
                <TabsContent value="about" className="m-0 min-w-0">
                  <AboutSection />
                </TabsContent>
              </div>
            </div>
          </div>
          {compact && nav}
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
