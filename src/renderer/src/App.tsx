import {
  animate,
  AnimatePresence,
  motion,
  MotionConfig,
  useIsPresent,
  useReducedMotion,
  type Transition
} from 'motion/react'
import {
  Activity,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType
} from 'react'
import { HistoryPanel } from './components/history-panel'
import { LoadingScreen } from './components/loading-screen'
import { Toaster } from './components/toaster'
import { CenterView } from './components/center-view'
import { CompactWorkspace } from './components/compact-workspace'
import { InpaintHost } from './components/inpaint-host'
import { ArtistTagsDialog } from './components/artist-tags-dialog'
import { MetadataDialog } from './components/metadata-dialog'
import { PanelResizeHandle } from './components/panel-resize-handle'
import { SidePageHost } from './components/side-page-host'
import { PromptPanel } from './components/prompt-panel'
import { RecoveryNotice } from './components/recovery-notice'
import { StudioHistory } from './components/studio/studio-history'
import { StudioPromptPanel } from './components/studio/studio-prompt-panel'
import { Titlebar } from './components/titlebar'
import { SettingsDialog } from './components/token-dialog'
import { TextPromptHost } from './components/text-prompt-host'
import { FragmentEditorDialog } from './components/fragment-editor-dialog'
import { TooltipProvider } from './components/ui/tooltip'
import { useCharactersStore } from './stores/characters-store'
import { useDirectorStore } from './stores/director-store'
import { useFragmentsStore } from './stores/fragments-store'
import { useCharRefsStore, useVibesStore } from './stores/refs-store'
import { bindGenerationEvents, useGenerationStore } from './stores/generation-store'
import { bindSceneEvents } from './stores/scenes-store'
import { bindShortcuts, useShortcutsStore } from './stores/shortcuts-store'
import { bindUpdateEvents } from './stores/update-store'
import { bindNavMouse } from './lib/nav-history'
import { useLanguageStore, useT } from './lib/i18n'
import {
  behind,
  edgeShadow,
  FRONT,
  PAGE_SWAP,
  PAGE_TURN,
  RECEDE_SHIFT,
  RECEDE_STYLE
} from './lib/page-turn'
import { isAndroid, useCompactLayout } from './lib/platform'
import { cn } from './lib/utils'
import {
  HISTORY_CLASSIC_WIDTH,
  HISTORY_DEFAULT,
  HISTORY_MAX,
  HISTORY_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  useLayoutStore
} from './stores/layout-store'
import { useThemeStore } from './stores/theme-store'

// 좌우 패널 접기/펴기 — 페이지 넘김(SidePageHost)과 같은 연출 (lib/page-turn).
// 메인 영역이 가장자리 그림자를 달고 넓어지며 패널을 덮고, 패널은 바깥쪽으로 조금 밀리며 작아지고 흐려진다.
// 바깥 칸은 차지하는 폭만 줄이고, 안의 패널은 바깥쪽 벽에 붙은 채 원래 폭 그대로 메인 아래로 들어간다.
// SidePageHost의 gap-3과 같은 단위로 접는다. 12px 고정이면 루트 글꼴이 18px일 때 1.5px 남는다.
const FOLDED_MARGIN = '-0.75rem'
const PANEL_GAP = 12
// 물러나는 패널은 칸의 바깥쪽 벽 너머 창 가장자리 여백(px-3)까지 밀려나는데, 메인은 그 여백을 덮지 않아
// 접히는 동안 흐린 패널 조각이 창 끝에 비친다. 바깥쪽 벽에서만 잘라 내고 나머지 방향은 그대로 둔다
const CLIP_OUTER_LEFT = { clipPath: 'inset(-100vh -100vw -100vh 0)' } as const
const CLIP_OUTER_RIGHT = { clipPath: 'inset(-100vh 0 -100vh -100vw)' } as const

// 새 설치 첫 실행에만 뜨므로 평소 실행에선 읽지 않는다. React.lazy는 쓰지 않는다 — 미리 불러 둔
// 모듈이어도 첫 렌더에서 한 번 멈추고, Suspense가 다시 그리기를 300ms가량 미뤄 첫 등장이 늦어진다
const loadOnboarding = (): Promise<ComponentType> =>
  import('./components/onboarding').then((m) => m.Onboarding)

export default function App(): React.JSX.Element {
  const settingsOpen = useLayoutStore((s) => s.settingsOpen)
  const setSettingsOpen = useLayoutStore((s) => s.setSettingsOpen)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const onboardingOpen = useLayoutStore((s) => s.onboardingOpen)
  const compact = useCompactLayout()
  const [ready, setReady] = useState(false)
  const [OnboardingView, setOnboardingView] = useState<ComponentType | null>(null)

  // 시작 뒤에 온보딩을 여는 경우(개발용 다시 보기)에는 그때 불러온다
  useEffect(() => {
    if (!onboardingOpen || OnboardingView) return
    let alive = true
    void loadOnboarding().then((View) => alive && setOnboardingView(() => View))
    return () => {
      alive = false
    }
  }, [onboardingOpen, OnboardingView])

  useEffect(() => {
    // 초기 하이드레이션 — 완료되면 로딩 스플래시 해제
    void (async () => {
      await Promise.allSettled([
        useLanguageStore.getState().hydrate(),
        useThemeStore.getState().hydrate(),
        // 온보딩 화면은 스플래시 뒤에서 미리 불러 둔다 — 스플래시가 걷힌 뒤에야 읽기 시작하면
        // (새 설치는 코드 캐시도 없다) 빈 화면이 잠깐 비치고 카드의 첫 등장 애니메이션이 끊긴다
        useLayoutStore
          .getState()
          .hydrate()
          .then(async () => {
            if (!useLayoutStore.getState().onboardingOpen) return
            const View = await loadOnboarding()
            setOnboardingView(() => View)
          }),
        useGenerationStore.getState().hydrate(),
        useCharactersStore.getState().load(),
        useFragmentsStore.getState().load(),
        useVibesStore.getState().load(),
        useCharRefsStore.getState().load(),
        useShortcutsStore.getState().hydrate(),
        useDirectorStore.getState().hydrate()
      ])
      // 스플래시가 너무 순식간에 사라지지 않게 최소 표시 시간 확보
      setTimeout(() => setReady(true), 350)
    })()
    const unbindGen = bindGenerationEvents()
    const unbindScene = bindSceneEvents()
    const unbindKeys = bindShortcuts()
    const unbindUpdate = bindUpdateEvents()
    const unbindNav = bindNavMouse() // 마우스 4/5번 버튼 뒤로/앞으로
    // F5 새로고침 (프로덕션에서도)
    const onF5 = (e: KeyboardEvent): void => {
      if (e.key === 'F5' && !e.defaultPrevented) {
        e.preventDefault()
        window.location.reload()
      }
    }
    window.addEventListener('keydown', onF5)
    return () => {
      unbindGen()
      unbindScene()
      unbindKeys()
      unbindUpdate()
      unbindNav()
      window.removeEventListener('keydown', onF5)
    }
  }, [])

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        {/* 안드로이드 앱은 상태 바·내비게이션 바 뒤까지 그린다 — 그 자리만큼 안쪽으로 */}
        <div className={cn('flex h-screen flex-col bg-paper', isAndroid && 'safe-area')}>
          <Titlebar />
          {/* 새 설치 첫 실행 — 작업 영역 자리에 표시 (타이틀바의 창 컨트롤은 그대로).
              스플래시가 걷힐 때 마운트해야 첫 등장 애니메이션이 가려지지 않는다 */}
          {onboardingOpen && ready && OnboardingView && <OnboardingView />}
          {/* 온보딩을 마치면 카드가 빠진 뒤 작업 화면이 페이드인 (평소 시작에는 애니메이션 없음) */}
          <motion.div
            className={cn('flex min-h-0 flex-1 flex-col', onboardingOpen && 'hidden')}
            initial={false}
            animate={{ opacity: onboardingOpen ? 0 : 1 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
          >
            <SidePageHost>
              {compact ? (
                // 휴대폰 — 패널을 나란히 둘 폭이 없어 한 칸씩 아래 탭으로 오간다
                <CompactWorkspace />
              ) : (
                <>
                  <LeftPanel />
                  {/* 접히는 패널이 이 아래로 들어간다 — 바탕을 칠하고 위에 쌓아 패널을 가린다 */}
                  <main
                    className={cn(
                      'relative z-10 flex min-h-0 min-w-0 flex-1 bg-paper',
                      studio && '@container'
                    )}
                  >
                    <CoverShadow side="left" />
                    <CoverShadow side="right" />
                    <CenterView />
                  </main>
                  <RightPanel />
                </>
              )}
            </SidePageHost>
          </motion.div>
          <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
          {/* 작업 공간이 비었는데 앱 내부 백업에 데이터가 남았으면 한 번 알린다 */}
          <RecoveryNotice ready={ready} />
          <TextPromptHost />
          <FragmentEditorDialog />
          <InpaintHost />
          <MetadataDialog />
          <ArtistTagsDialog />
          <Toaster />
          <AnimatePresence>{!ready && <LoadingScreen key="loading" />}</AnimatePresence>
        </div>
      </TooltipProvider>
    </MotionConfig>
  )
}

// 창 양옆 여백(px-3 두 번)과, 패널이 넓어져도 메인 영역에 남겨 둘 최소 폭
const WINDOW_PADDING = 24
const MAIN_MIN = 320

// 히스토리는 그림을 고르는 곳이라, 좁은 창에서는 그림을 보는 메인 영역에 먼저 자리를 내준다
const STUDIO_MAIN_MIN = 420

/** 스튜디오 히스토리의 최대 폭 — 지금 프롬프트 패널 폭과 메인 최소 폭을 남긴다 */
function historyMax(): number {
  const { leftOpen, sidebarWidth } = useLayoutStore.getState()
  return Math.max(
    HISTORY_MIN,
    Math.min(
      HISTORY_MAX,
      window.innerWidth -
        (leftOpen ? sidebarWidth + PANEL_GAP : 0) -
        PANEL_GAP -
        WINDOW_PADDING -
        STUDIO_MAIN_MIN
    )
  )
}

/** 화면에 그릴 히스토리 폭 — 기존 배치는 고정 폭 */
function renderedHistoryWidth(): number {
  const { uiLayout, historyWidth } = useLayoutStore.getState()
  return uiLayout === 'studio' ? Math.min(historyWidth, historyMax()) : HISTORY_CLASSIC_WIDTH
}

/** 창 폭과 히스토리 패널 열림에 따른 프롬프트 패널 최대 폭 */
function sidebarMax(): number {
  const rightOpen = useLayoutStore.getState().rightOpen
  return Math.max(
    SIDEBAR_MIN,
    Math.min(
      SIDEBAR_MAX,
      window.innerWidth -
        (rightOpen ? renderedHistoryWidth() + PANEL_GAP : 0) -
        PANEL_GAP -
        WINDOW_PADDING -
        MAIN_MIN
    )
  )
}

/** 창 크기와 레이아웃 스토어를 함께 구독 — 계산한 폭이 실제로 바뀔 때만 다시 그린다 */
function subscribePanelWidths(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  const unsubscribe = useLayoutStore.subscribe(onChange)
  return () => {
    window.removeEventListener('resize', onChange)
    unsubscribe()
  }
}

/**
 * 프롬프트 패널 칸. 열림·폭 구독을 App이 아니라 여기서 해야 접고 펼 때(폭 드래그 중엔 매 이동마다)
 * 메인 영역과 히스토리까지 다시 그려지지 않는다 — 접기 첫 프레임이 그 렌더 때문에 끊겼다
 */
function LeftPanel(): React.JSX.Element {
  const t = useT()
  const leftOpen = useLayoutStore((s) => s.leftOpen)
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth)
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth)
  const availableMax = useSyncExternalStore(subscribePanelWidths, sidebarMax)
  const [resizing, setResizing] = useState(false)
  // 패널 내용은 폭과 무관하다 — 드래그·창 크기 변경으로 이 칸이 다시 그려져도 따라 그리지 않게 고정
  const uiLayout = useLayoutStore((s) => s.uiLayout)
  const promptPanel = useMemo(
    () => (uiLayout === 'studio' ? <StudioPromptPanel /> : <PromptPanel />),
    [uiLayout]
  )
  const renderedWidth = Math.min(sidebarWidth, availableMax)
  const transition = usePanelTransition()

  return (
    <AnimatePresence initial={false}>
      {leftOpen && (
        <motion.div
          key="left"
          className="relative h-full shrink-0"
          style={CLIP_OUTER_LEFT}
          initial={{ width: 0, marginRight: FOLDED_MARGIN }}
          animate={{ width: renderedWidth, marginRight: '0rem' }}
          exit={{ width: 0, marginRight: FOLDED_MARGIN }}
          // 드래그 중엔 즉시 반영 (애니메이션이 따라오면 답답함)
          transition={resizing ? PAGE_SWAP : transition}
        >
          <PanelBody
            shift={-RECEDE_SHIFT}
            transition={transition}
            style={{ width: renderedWidth }}
            className="absolute inset-y-0 left-0"
          >
            {promptPanel}
            <PanelResizeHandle
              side="left"
              label={t('ui.resizeSidebar')}
              width={renderedWidth}
              min={SIDEBAR_MIN}
              max={availableMax}
              onResize={setSidebarWidth}
              onReset={() => setSidebarWidth(SIDEBAR_DEFAULT)}
              onResizingChange={setResizing}
            />
          </PanelBody>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** 히스토리 패널 칸 — LeftPanel과 같은 이유로 열림 구독을 따로 둔다 */
function RightPanel(): React.JSX.Element {
  const t = useT()
  const rightOpen = useLayoutStore((s) => s.rightOpen)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const setHistoryWidth = useLayoutStore((s) => s.setHistoryWidth)
  const width = useSyncExternalStore(subscribePanelWidths, renderedHistoryWidth)
  const availableMax = useSyncExternalStore(subscribePanelWidths, historyMax)
  const [resizing, setResizing] = useState(false)
  const historyPanel = useMemo(() => (studio ? <StudioHistory /> : <HistoryPanel />), [studio])
  const transition = usePanelTransition()
  // 최초로 열기 전에는 목록을 만들지 않는다. 접힌 뒤에는 DOM을 보존하고 구독과 관찰만 멈춘다.
  const [phase, setPhase] = useState<'initial' | 'visible' | 'hidden'>(
    rightOpen ? 'visible' : 'initial'
  )
  if (rightOpen && phase !== 'visible') setPhase('visible')

  return (
    <motion.div
      className="relative h-full shrink-0"
      style={CLIP_OUTER_RIGHT}
      initial={false}
      animate={rightOpen ? { width, marginLeft: '0rem' } : { width: 0, marginLeft: FOLDED_MARGIN }}
      transition={resizing ? PAGE_SWAP : transition}
      inert={!rightOpen}
      onAnimationComplete={() => {
        if (phase === 'visible' && !useLayoutStore.getState().rightOpen) setPhase('hidden')
      }}
    >
      <motion.div
        className="absolute inset-y-0 right-0 bg-paper"
        style={{ ...RECEDE_STYLE, width }}
        initial={false}
        animate={rightOpen ? FRONT : behind(RECEDE_SHIFT)}
        transition={transition}
      >
        {phase !== 'initial' && <Activity mode={phase}>{historyPanel}</Activity>}
        {studio && rightOpen && (
          <PanelResizeHandle
            side="right"
            label={t('ui.studioResizeHistory')}
            width={width}
            min={HISTORY_MIN}
            max={availableMax}
            onResize={setHistoryWidth}
            onReset={() => setHistoryWidth(HISTORY_DEFAULT)}
            onResizingChange={setResizing}
          />
        )}
      </motion.div>
    </motion.div>
  )
}

function usePanelTransition(): Transition {
  return useReducedMotion() ? PAGE_SWAP : PAGE_TURN
}

/**
 * 패널 본체 — 접히면 덮이며 바깥쪽으로 물러나고, 펴지면 앞으로 나온다.
 * 칸의 variants를 물려받게 하면 빠르게 접었다 펴기를 반복할 때 칸은 펴졌는데 본체만 물러난 채
 * 멈추곤 했다. 그래서 본체는 칸이 남아 있는지(useIsPresent)를 보고 제 목표를 직접 정한다
 */
function PanelBody({
  shift,
  transition,
  className,
  style,
  children
}: {
  shift: number
  transition: Transition
  className: string
  style?: React.CSSProperties
  children: React.ReactNode
}): React.JSX.Element {
  const present = useIsPresent()
  return (
    <motion.div
      className={cn('bg-paper', className)}
      style={{ ...RECEDE_STYLE, ...style }}
      initial={behind(shift)}
      animate={present ? FRONT : behind(shift)}
      transition={transition}
    >
      {children}
    </motion.div>
  )
}

/**
 * 메인 영역이 패널을 덮을 때 패널 쪽 가장자리에 드리우는 그림자 — 넘기는 페이지의 그림자와 같다.
 * 투명한 판의 바깥 그림자만 보이게 해서 메인 안쪽은 어두워지지 않는다. 다 펴지거나 접힌 뒤엔
 * 패널·여백에 그림자가 남지 않도록 움직이는 동안만 짙어졌다가 사라진다
 */
function CoverShadow({ side }: { side: 'left' | 'right' }): React.JSX.Element {
  const open = useLayoutStore((s) => (side === 'left' ? s.leftOpen : s.rightOpen))
  const reduced = useReducedMotion()
  const ref = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    if (reduced || !ref.current) return
    const shade = animate(
      ref.current,
      { opacity: [0, 1, 1, 0] },
      { duration: PAGE_TURN.duration, ease: 'linear', times: [0, 0.08, 0.5, 1] }
    )
    return () => shade.stop()
  }, [open, reduced])

  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-y-0 w-[64px] rounded-xl opacity-0"
      style={{
        [side]: 0,
        boxShadow: edgeShadow(side),
        // 폭이 변하는 메인 전체를 매 프레임 다시 그리지 않고 가장자리 64px만 드러낸다.
        clipPath: side === 'left' ? 'inset(0 100% 0 -64px)' : 'inset(0 -64px 0 100%)'
      }}
    />
  )
}
