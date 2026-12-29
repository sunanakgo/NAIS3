import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Home,
  Loader2,
  Minus,
  Plus,
  RotateCw,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLanguageStore, useT } from '../lib/i18n'
import { hasOpenModal } from '../lib/modal-guard'
import { PAGE_NAV_ANIMATION_MS } from './page-nav'
import { cn } from '../lib/utils'
import { askText } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import { HOME_URL, localizeQuickLink, toUrl } from '../lib/websearch-url'
import { useLayoutStore } from '../stores/layout-store'
import { useWebSearchStore } from '../stores/websearch-store'
import { StudioWebToolbar } from './studio/web-toolbar'
import { Button } from './ui/button'
import { Input } from './ui/input'

/**
 * 웹 검색 — 인앱 태그 검색 브라우저 (NAIS2의 Tauri 자식 웹뷰 이식).
 * Electron이므로 <webview> 태그 하나로 끝 — 좌표 동기화/모달 z-index 트릭 전부 불필요.
 * 세션은 persist:websearch 파티션으로 앱과 격리 (로그인 유지, 쿠키 분리).
 */

interface WebviewFailEvent extends Event {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}

// <webview> JSX 타입은 React에 내장 — 메서드(Electron WebviewTag)만 최소로 선언
interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  canGoBack(): boolean
  canGoForward(): boolean
  setZoomFactor(factor: number): void
  getURL(): string
  setAudioMuted(muted: boolean): void
}

/** 오류 배너 — `url`은 실패한 주소(다시 시도할 곳). 렌더러가 죽은 경우처럼 모르면 null */
interface LoadError {
  /** 엔진이 알려 준 상세 사유 — 없으면(렌더러 크래시 등) 제목만 보인다 */
  message: string | null
  url: string | null
}

/** 다시 시도로 열어도 되는 주소인지 — 게스트가 알려 준 URL은 http(s)만 믿는다 */
function retryableUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

function safeCall(fn: () => void): void {
  try {
    fn()
  } catch {
    /* dom-ready 전 webview 호출 예외 무시 */
  }
}

/**
 * 떠난 뒤에도 잠시 숨겨 둔 채 남아 있으므로 `active`로 보이는지 알려 준다.
 * 숨겨진 동안엔 소리를 끄고 포커스를 빼서, 다른 탭에서 영상 소리나 키 입력이 새지 않게 한다.
 */
export function WebSearchMode({ active }: { active: boolean }): React.JSX.Element {
  const t = useT()
  const lang = useLanguageStore((s) => s.lang)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const isBrowser = window.nais.runtime === 'browser'
  const url = useWebSearchStore((s) => s.url)
  const zoom = useWebSearchStore((s) => s.zoom)
  const quickLinks = useWebSearchStore((s) => s.quickLinks)
  const loaded = useWebSearchStore((s) => s.loaded)
  const setUrl = useWebSearchStore((s) => s.setUrl)
  const setZoom = useWebSearchStore((s) => s.setZoom)
  const addQuickLink = useWebSearchStore((s) => s.addQuickLink)
  const removeQuickLink = useWebSearchStore((s) => s.removeQuickLink)

  const webviewRef = useRef<WebviewElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const activeRef = useRef(active)
  // dom-ready 전에는 loadURL이 예외를 던지므로 그때 요청한 이동을 기억해 두었다가 연다
  const pendingTargetRef = useRef<string | null>(null)
  // Follow the restored URL until the user starts editing or requests navigation.
  const [draft, setDraft] = useState<string | null>(null)
  const inputUrl = draft ?? url
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<LoadError | null>(null)
  const [editLinks, setEditLinks] = useState(false)
  // <webview>는 상단 탭 pill 애니메이션이 끝나고 store 하이드레이션이 완료된 뒤에 붙인다
  const [settled, setSettled] = useState(false)
  const ready = settled && loaded && !isBrowser

  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), PAGE_NAV_ANIMATION_MS)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!loaded) void useWebSearchStore.getState().hydrate()
  }, [loaded])

  // Mod+L 주소창 포커스 + 전체 선택
  useEffect(() => {
    if (!active || isBrowser) return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyL') {
        if (hasOpenModal()) return
        e.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    // 페이지 안에 포커스가 있으면 키 입력이 게스트로 가므로 메인 프로세스가 대신 알려 준다
    const offGuest = window.nais.on('websearch:focusAddress', () => {
      if (hasOpenModal()) return
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      offGuest()
    }
  }, [active, isBrowser])

  // webview 이벤트 — 주소창/뒤로·앞으로/로딩/오류 동기화 + 마지막 URL persist
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv || !ready) return
    const onNavigate = (): void => {
      safeCall(() => {
        const current = wv.getURL()
        setDraft(null)
        setCanBack(wv.canGoBack())
        setCanForward(wv.canGoForward())
        setLoadError(null)
        setUrl(current)
      })
    }
    const onStart = (): void => {
      setLoading(true)
      setLoadError(null)
    }
    const onStop = (): void => setLoading(false)
    const onDomReady = (): void => {
      safeCall(() => {
        wv.setZoomFactor(useWebSearchStore.getState().zoom)
        wv.setAudioMuted(!activeRef.current)
      })
      const pending = pendingTargetRef.current
      if (pending) {
        pendingTargetRef.current = null
        safeCall(() => {
          void wv.loadURL(pending).catch(() => {
            /* did-fail-load에서 안내 */
          })
        })
      }
    }
    const onFailLoad = (event: Event): void => {
      const e = event as WebviewFailEvent
      // -3 (ERR_ABORTED)은 사용자의 중지·리다이렉트이므로 오류 배너를 띄우지 않는다
      if (e.errorCode === -3 || e.isMainFrame === false) return
      setLoading(false)
      // 페이지 안 링크가 실패하면 저장된 url은 아직 이전 페이지다 — 실패한 주소를 기억해 둔다
      setLoadError({
        message: e.errorDescription || null,
        url: retryableUrl(e.validatedURL)
      })
    }
    const onGone = (): void => {
      setLoading(false)
      setLoadError({ message: null, url: null })
    }
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigate)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('dom-ready', onDomReady)
    wv.addEventListener('did-fail-load', onFailLoad)
    wv.addEventListener('render-process-gone', onGone)
    return () => {
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigate)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('dom-ready', onDomReady)
      wv.removeEventListener('did-fail-load', onFailLoad)
      wv.removeEventListener('render-process-gone', onGone)
    }
  }, [setUrl, ready])

  useEffect(() => {
    activeRef.current = active
    const wv = webviewRef.current
    if (!wv || !ready) return
    if (!active) wv.blur()
    safeCall(() => wv.setAudioMuted(!active))
  }, [active, ready])

  function navigate(to: string): void {
    loadTarget(toUrl(to))
  }
  /** 이미 완성된 URL을 그대로 연다 (주소창 해석 없이) */
  function loadTarget(target: string): void {
    setLoadError(null)
    const wv = webviewRef.current
    // 아직 webview가 없으면 마운트할 때 src로 쓰이게 저장해 둔다.
    // 붙은 뒤에는 did-navigate에서만 저장해, 실패한 주소가 다음 실행의 시작 페이지가 되지 않게 한다
    if (!wv) {
      setDraft(null)
      setUrl(target)
      return
    }
    setDraft(target)
    try {
      void wv.loadURL(target).catch(() => {
        /* did-fail-load에서 안내 */
      })
    } catch {
      pendingTargetRef.current = target
    }
  }
  function changeZoom(next: number): void {
    const clamped = Math.min(3, Math.max(0.25, Math.round(next * 100) / 100))
    setZoom(clamped)
    safeCall(() => webviewRef.current?.setZoomFactor(clamped))
  }

  async function addLink(current?: string): Promise<void> {
    const input = current ?? (await askText(t('ui.addQuickLink'), '', t('ui.httpsOrADomain')))
    if (!input?.trim()) return
    const linkUrl = toUrl(input)
    let hostname: string
    try {
      hostname = new URL(linkUrl).hostname
    } catch {
      toast(t('ui.invalidUrl'), 'error')
      return
    }
    const name = await askText(t('ui.quickLinkName'), hostname)
    if (name) addQuickLink({ name, url: linkUrl })
  }

  const navigation = (
    <>
      <NavBtn
        tip={t('ui.back')}
        disabled={isBrowser || !canBack}
        onClick={() => safeCall(() => webviewRef.current?.goBack())}
      >
        <ArrowLeft size={15} />
      </NavBtn>
      <NavBtn
        tip={t('ui.forward')}
        disabled={isBrowser || !canForward}
        onClick={() => safeCall(() => webviewRef.current?.goForward())}
      >
        <ArrowRight size={15} />
      </NavBtn>
      <NavBtn
        tip={loading ? t('ui.stopLoading') : t('ui.reload')}
        disabled={isBrowser}
        onClick={() =>
          safeCall(() => (loading ? webviewRef.current?.stop() : webviewRef.current?.reload()))
        }
      >
        {loading ? (
          <Loader2 size={15} className="animate-spin motion-reduce:animate-none" />
        ) : (
          <RotateCw size={15} />
        )}
      </NavBtn>
    </>
  )
  const address = (
    <Input
      ref={inputRef}
      aria-label={t('ui.urlOrTagSearchNonDomainsSearchDanbooruTags')}
      className={
        studio
          ? 'peer min-w-0 h-full border-0 bg-transparent px-0 text-[13px] font-normal'
          : 'h-8 flex-1 font-mono text-[12px]'
      }
      value={inputUrl}
      disabled={isBrowser}
      placeholder={t('ui.urlOrTagSearchNonDomainsSearchDanbooruTags')}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) navigate(inputUrl)
        else if (e.key === 'Escape') {
          setDraft(null)
          e.currentTarget.blur()
        }
      }}
    />
  )
  const zoomControls = (
    <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-surface-2 p-0.5">
      <NavBtn
        tip={t('ui.zoomOut')}
        disabled={isBrowser || zoom <= 0.25}
        onClick={() => changeZoom(zoom - 0.1)}
      >
        <Minus size={13} />
      </NavBtn>
      <button
        type="button"
        disabled={isBrowser}
        aria-label={`${t('ui.resetTo100')} (${Math.round(zoom * 100)}%)`}
        className="min-w-11 rounded text-center font-mono text-[11px] tabular-nums text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-35"
        title={t('ui.resetTo100')}
        onClick={() => changeZoom(1)}
      >
        {Math.round(zoom * 100)}%
      </button>
      <NavBtn
        tip={t('ui.zoomIn')}
        disabled={isBrowser || zoom >= 3}
        onClick={() => changeZoom(zoom + 0.1)}
      >
        <Plus size={13} />
      </NavBtn>
    </div>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface">
      {studio ? (
        active && (
          <StudioWebToolbar
            navigation={navigation}
            address={address}
            zoomControls={zoomControls}
            displayUrl={inputUrl === url ? url : ''}
            loading={loading}
            onNavigate={navigate}
            onAdd={addLink}
          />
        )
      ) : (
        <>
          <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
            {navigation}
            <NavBtn
              tip={t('ui.homeDanbooru')}
              disabled={isBrowser}
              onClick={() => navigate(HOME_URL)}
            >
              <Home size={15} />
            </NavBtn>
            {address}
            {zoomControls}
          </div>
          {/* 퀵링크 바 — 링크가 많아져도 + Add / Edit 버튼이 잘리지 않도록 좌측만 가로 스크롤 */}
          <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-0.5 py-1.5 no-scrollbar">
              {quickLinks.map((stored, i) => {
                // 기본 번역 링크는 저장 당시가 아니라 지금 언어로 표시
                const link = localizeQuickLink(stored, lang)
                return (
                  <span key={`${link.url}-${i}`} className="group relative shrink-0">
                    <button
                      type="button"
                      className="whitespace-nowrap rounded-full border border-line bg-surface-2/60 px-2.5 py-1 text-[12px] text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40"
                      onClick={() => navigate(link.url)}
                    >
                      {link.name}
                    </button>
                    {editLinks && (
                      <button
                        type="button"
                        aria-label={`${t('ui.delete')} ${link.name}`}
                        className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-danger text-on-danger outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                        title={`${t('ui.delete')} ${link.name}`}
                        onClick={() => removeQuickLink(i)}
                      >
                        <X size={10} />
                      </button>
                    )}
                  </span>
                )
              })}
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 gap-1 px-2 text-[12px]"
              onClick={() => void addLink()}
            >
              <Plus size={13} /> {t('ui.add')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={cn('h-7 shrink-0 px-2 text-[12px]', editLinks && 'text-accent-ink')}
              onClick={() => setEditLinks(!editLinks)}
            >
              {editLinks ? t('ui.done') : t('ui.edit')}
            </Button>
          </div>
        </>
      )}
      {/* 브라우저 — 다크 테마 백색 번쩍임을 막기 위해 bg-paper 사용 */}
      <div className="relative min-h-0 flex-1 bg-paper">
        {isBrowser ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-[13px] text-muted">
            {t('ui.browserWebSearchUnavailable')}
          </div>
        ) : ready ? (
          <Webview webviewRef={webviewRef} />
        ) : (
          <div className="flex h-full items-center justify-center text-muted">
            <Loader2 size={22} className="animate-spin motion-reduce:animate-none" />
          </div>
        )}
        {loadError && !isBrowser && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-paper/95 px-6 text-center"
          >
            <AlertCircle size={28} className="text-danger-ink" />
            <p className="text-[13px] font-medium text-ink">{t('ui.pageLoadFailed')}</p>
            {loadError.message && (
              <p className="max-w-md break-all font-mono text-[11.5px] text-muted">
                {loadError.message}
              </p>
            )}
            <Button size="sm" variant="default" onClick={() => loadTarget(loadError.url ?? url)}>
              <RotateCw size={13} /> {t('ui.retry')}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

/** src는 마운트 시 한 번만 — 이후 이동은 loadURL (src 갱신은 리로드를 유발) */
function Webview({
  webviewRef
}: {
  webviewRef: React.RefObject<WebviewElement | null>
}): React.JSX.Element {
  const [initialSrc] = useState(() => useWebSearchStore.getState().url)
  return (
    <webview
      ref={(el) => {
        webviewRef.current = el as WebviewElement | null
      }}
      src={initialSrc}
      // eslint-disable-next-line react/no-unknown-property -- Electron webview 전용 속성
      partition="persist:websearch"
      className="h-full w-full"
    />
  )
}

function NavBtn({
  tip,
  disabled,
  onClick,
  children
}: {
  tip: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={tip}
      title={tip}
      disabled={disabled}
      onClick={onClick}
      className="grid size-8 shrink-0 place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-35"
    >
      {children}
    </button>
  )
}
