import { ImageIcon, Loader2, Lock, LockOpen, Square } from 'lucide-react'
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import type { ImageMetadata } from '@shared/types'
import { imageUrl } from '../../lib/constants'
import { useT } from '../../lib/i18n'
import { useDockTransition } from '../../lib/use-dock-transition'
import { useElementSize, type ElementSize } from '../../lib/use-element-size'
import { useImageMetadata } from '../../lib/use-image-metadata'
import { useImageZoom, type ImageZoom } from '../../lib/use-image-zoom'
import { useMetadataDrop } from '../../lib/use-metadata-drop'
import { cn } from '../../lib/utils'
import {
  DOCK_BOTTOM,
  DOCK_RIGHT,
  DOCK_RIGHT_WIDE,
  STAGE_PADDING,
  skipIconDock,
  viewerDock,
  type ViewerDock
} from '../../lib/viewer-dock'
import { useGenerationStore } from '../../stores/generation-store'
import { useStudioStore } from '../../stores/studio-store'
import { DropOverlay } from '../drop-overlay'
import { Eta, Greeting } from '../preview-pane'
import { Button } from '../ui/button'
import { CompareStage } from './compare-stage'
import { handleImageShortcut, handlePanKey, handleZoomKey } from './image-shortcuts'
import { ImageToolbar, type ToolbarDensity } from './image-toolbar'
import { QueueListToggle } from './studio-queue'
import { useViewerWidths } from './use-viewer-widths'
import { ZoomableImage, ZoomControls } from './zoomable-image'

/** 동작 막대를 한 줄에 담을 수 있는 가장 넉넉한 모습. 두 줄이 되면 생성이 끝날 때마다 그림이 튄다 */
function toolbarDensity(size: ElementSize | null, dock: ViewerDock): ToolbarDensity {
  if (size === null) return 'icons'
  if (dock.edge === 'right') {
    if (size.height < 560) return 'compact'
    return dock.thickness === DOCK_RIGHT_WIDE ? 'full' : 'icons'
  }
  // 생성 중 고정 보기의 복귀 버튼과 되돌리기가 동시에 들어올 여유도 남긴다.
  if (size.width >= 960) return 'full'
  return size.width >= 660 ? 'icons' : 'compact'
}

/** 스튜디오 배치의 미리보기 — 그림이 남긴 빈자리에 동작 막대를 도킹해 그림을 가리지 않고 거의 줄이지도 않는다 */
export function StudioViewer(): React.JSX.Element {
  const t = useT()
  const previewPng = useGenerationStore((s) => s.previewPng)
  const viewingFilePath = useGenerationStore((s) => s.viewingFilePath)
  const viewPinned = useGenerationStore((s) => s.viewPinned)
  const view = useGenerationStore((s) => s.view)
  const generating = useGenerationStore(
    (s) => s.queue?.items.some((i) => i.state === 'generating') ?? false
  )
  const latest = useGenerationStore((s) => s.history[0]?.filePath)
  const comparePath = useStudioStore((s) => s.comparePath)
  const { dragOver, dropProps } = useMetadataDrop()
  const sectionRef = useRef<HTMLElement>(null)
  const size = useElementSize(sectionRef)
  const widths = useViewerWidths(sectionRef, size?.width)
  // 재생성은 설정판이 아니라 그 그림의 크기로 나오므로 큐에 든 요청을 먼저 본다
  const requestRatio = useGenerationStore((s) => {
    const { width, height } =
      s.queue?.items.find((i) => i.state === 'generating')?.request ?? s.request
    return width / height
  })

  // 생성 중에는 스트리밍이 우선, 다른 이미지를 골라 보는 중(고정 보기)이면 그 파일이 우선 — 기존 배치와 같다
  const live = generating && !viewPinned
  const streamShown = live && previewPng != null
  const comparing = comparePath !== null && !live
  const file = streamShown ? null : viewingFilePath
  const [loaded, setLoaded] = useState<{ path: string | null; ratio: number } | null>(null)
  // 비교나 실시간 보기에서 돌아올 때 이전 파일이 다시 나타나지 않게 한다.
  if ((!file || comparing) && loaded?.path) setLoaded({ ...loaded, path: null })

  // 다음 원본을 다 읽을 때까지 현재 그림과 도구를 함께 유지한다.
  // 보이는 img의 load를 기다리면 새 그림이 이전 도킹 크기로 먼저 그려질 수 있다.
  useLayoutEffect(() => {
    if (!file || !loaded?.path || file === loaded.path) return
    const image = new Image()
    image.src = imageUrl(file)
    let active = true
    void image.decode().then(
      () => {
        if (active) setLoaded({ path: file, ratio: image.naturalWidth / image.naturalHeight })
      },
      () => {
        if (active) view(null)
      }
    )
    return () => {
      active = false
      image.removeAttribute('src')
    }
  }, [file, loaded?.path, view])

  const shownFile = loaded?.path ?? file
  const onImageLoad = useCallback(
    ({ width, height }: ElementSize) => {
      if (!loaded?.path) setLoaded({ path: shownFile, ratio: width / height })
    },
    [loaded?.path, shownFile]
  )
  const onImageError = useCallback(() => {
    if (shownFile === file) view(null)
  }, [shownFile, file, view])
  // 다른 이미지로 넘어가면 전체부터 보여 준다. 비교 중에는 기준이 그대로인 동안 보던 곳을 지킨다
  const zoomKey = useMemo(
    () => (comparing ? `compare:${comparePath}` : `file:${shownFile ?? ''}`),
    [comparing, comparePath, shownFile]
  )
  const zoom = useImageZoom(zoomKey)

  // 첫 스트리밍 전에는 나올 그림의 크기로 자리를 잡아 둔다. 비교 중에는 보던 그림의 자리를 지켜 막대가 옮겨 다니지 않는다
  const ratio = (shownFile || previewPng) && loaded ? loaded.ratio : requestRatio
  // 패널 이동 중에는 양 끝의 배치만 사용한다. 넓어질 때는 글자까지 들어갈 때 우측으로 옮긴다.
  const height = size?.height
  const skipIcons = useMemo(
    () => !!widths && !!height && !comparing && skipIconDock(widths, height, ratio),
    [widths, height, comparing, ratio]
  )
  const seat: ViewerDock =
    size && ratio > 0
      ? viewerDock(size, ratio, skipIcons)
      : { edge: 'bottom', thickness: DOCK_BOTTOM, balance: 0 }
  // 두 그림을 나란히 놓으면 좌우가 차므로 서 있는 막대는 아이콘 폭으로 줄인다
  const dock: ViewerDock =
    comparing && seat.edge === 'right' ? { ...seat, thickness: DOCK_RIGHT, balance: 0 } : seat
  const docked = live || shownFile !== null
  const density = toolbarDensity(
    widths && size && dock.edge === 'bottom'
      ? { ...size, width: Math.min(widths.from, widths.to, size.width) }
      : size,
    dock
  )
  const standing = dock.edge === 'right'
  const balance = docked && !comparing ? dock.balance : 0
  const { stageRef, barRef } = useDockTransition(
    size && docked ? dock.edge : null,
    shownFile,
    ratio,
    skipIcons
  )

  return (
    <section
      ref={sectionRef}
      aria-label={t('ui.studioViewer')}
      className={cn(
        'relative flex min-w-0 flex-1 overflow-hidden rounded-xl border bg-surface transition-colors',
        !standing && 'flex-col',
        dragOver ? 'border-accent' : 'border-line'
      )}
      onKeyDown={(e) => {
        if (!handleImageShortcut(e, shownFile)) handleZoomKey(e, zoom)
      }}
      {...dropProps}
    >
      {/* 상단 스트립을 창 드래그 영역으로 (이미지 위쪽) */}
      <div className="drag absolute inset-x-0 top-0 z-20 h-6" />
      {/* 클릭으로 포커스를 받아 한 글자 단축키가 통하게 한다. 확대해서 옮길 것이 있을 때만 탭 순서에 넣는다 */}
      <div
        ref={stageRef}
        tabIndex={zoom.zoomed ? 0 : -1}
        role={zoom.zoomed ? 'group' : undefined}
        aria-label={zoom.zoomed ? t('ui.studioZoomedArea') : undefined}
        onKeyDown={(e) => handlePanKey(e, zoom)}
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-accent"
        style={
          {
            // 전환 중에도 맞은편 여백은 계속 바뀐다. 남은 치우침만큼만 보정한다.
            '--dock-shift': `${(dock.thickness - balance) / 2}px`,
            paddingTop: STAGE_PADDING + (standing ? 0 : balance),
            paddingLeft: STAGE_PADDING + (standing ? balance : 0),
            paddingRight: STAGE_PADDING,
            paddingBottom: STAGE_PADDING
          } as CSSProperties
        }
      >
        {comparing ? (
          <CompareStage basePath={comparePath} currentPath={viewingFilePath} zoom={zoom} />
        ) : shownFile ? (
          <ZoomableImage
            src={imageUrl(shownFile)}
            alt=""
            zoom={zoom}
            menuPath={shownFile}
            className={cn('h-full w-full', !loaded?.path && 'invisible')}
            onLoad={onImageLoad}
            onError={onImageError}
          />
        ) : previewPng ? (
          <img
            src={`data:image/png;base64,${previewPng}`}
            className="h-full w-full rounded-md object-contain"
            draggable={false}
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget
              if (naturalWidth <= 0 || naturalHeight <= 0) return
              const ratio = naturalWidth / naturalHeight
              if (ratio !== loaded?.ratio) setLoaded({ path: null, ratio })
            }}
            alt=""
          />
        ) : generating ? (
          <div className="flex flex-col items-center gap-3 text-muted">
            <Loader2
              size={38}
              className="animate-spin text-accent-ink motion-reduce:animate-none"
              strokeWidth={2}
            />
            <span className="text-[13px]">{t('ui.preparingToGenerate')}</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-5">
            <Greeting />
            {latest && (
              <Button onClick={() => view(latest)}>
                <ImageIcon size={14} aria-hidden /> {t('ui.studioOpenLatest')}
              </Button>
            )}
          </div>
        )}
      </div>

      {docked && (
        <div
          ref={barRef}
          className={cn(
            'flex shrink-0',
            // 위쪽은 창 드래그 영역을 비켜 간다
            standing
              ? 'flex-col gap-2 overflow-hidden pt-7'
              : '@container flex-wrap items-center gap-x-[12px] gap-y-1'
          )}
          style={{
            [standing ? 'width' : 'minHeight']: dock.thickness,
            paddingInline: STAGE_PADDING,
            paddingBottom: STAGE_PADDING,
            paddingTop: standing ? undefined : STAGE_PADDING
          }}
        >
          {live ? (
            <LiveProgress standing={standing} density={density} />
          ) : (
            shownFile && (
              <ImageBar
                filePath={shownFile}
                generating={generating}
                standing={standing}
                density={density}
                zoom={zoom}
              />
            )
          )}
        </div>
      )}

      <DropOverlay
        show={dragOver}
        icon={ImageIcon}
        label={t('ui.dropHereToLoadMetadata')}
        sub={t('ui.reviewPromptSettingsAndApplySelectively')}
      />
    </section>
  )
}

/** 취소는 모서리에서 떼어 둔다 — 재생성이 있던 자리에 나타나면 두 번 누를 때 방금 시킨 생성이 취소된다 */
function LiveProgress({
  standing,
  density
}: {
  standing: boolean
  density: ToolbarDensity
}): React.JSX.Element {
  const t = useT()
  const progress = useGenerationStore((s) => s.progress)
  const genStartAt = useGenerationStore((s) => s.genStartAt)
  const avgDurationMs = useGenerationStore((s) => s.avgDurationMs)
  const cancelAll = useGenerationStore((s) => s.cancelAll)
  const pending = useGenerationStore(
    (s) => s.queue?.items.filter((i) => i.state === 'pending').length ?? 0
  )
  const pct =
    progress && progress.totalSteps > 0
      ? Math.min(100, Math.round((progress.stepIx / progress.totalSteps) * 100))
      : 0
  const labeled = !standing || density === 'full'
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className={cn(
          'h-[32px] shrink-0 text-[12px]',
          standing && 'mt-auto',
          labeled ? 'px-2' : 'px-0'
        )}
        aria-label={t('ui.studioCancelGeneration')}
        title={labeled ? undefined : t('ui.studioCancelGeneration')}
        onClick={() => void cancelAll()}
      >
        <Square size={12} aria-hidden /> {labeled && t('ui.cancel')}
      </Button>
      <div
        role="progressbar"
        aria-label={t('ui.generating')}
        aria-valuenow={progress ? pct : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        className={cn(
          'h-1.5 shrink-0 overflow-hidden rounded-full bg-surface-2',
          !standing && 'min-w-[48px] flex-1'
        )}
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span
        className={cn(
          'flex items-center text-muted tabular-nums',
          !standing && 'gap-2.5 text-[11.5px]',
          standing && labeled && 'min-h-6 flex-wrap justify-center gap-x-2 text-[11.5px]',
          standing && !labeled && 'min-h-12 flex-col text-center text-[11px]'
        )}
      >
        {progress ? `${progress.stepIx}/${progress.totalSteps}` : labeled && t('ui.preparing')}
        <Eta
          startAt={genStartAt}
          avgMs={avgDurationMs}
          className={standing ? 'border-l-0 pl-0' : undefined}
        />
        {pending > 0 && (
          <QueueListToggle
            count={pending}
            compact={!labeled}
            className={labeled ? 'text-[11.5px]' : 'text-[11px]'}
          />
        )}
      </span>
    </>
  )
}

const ImageBar = memo(function ImageBar({
  filePath,
  generating,
  standing,
  density,
  zoom
}: {
  filePath: string
  generating: boolean
  standing: boolean
  density: ToolbarDensity
  zoom: ImageZoom
}): React.JSX.Element {
  const t = useT()
  const meta = useImageMetadata(filePath)
  const labeled = density === 'full'
  // 패널이 움직일 때 배율은 매 프레임 달라져도 동작 목록은 도킹 방향·밀도가 바뀔 때만 달라진다.
  const toolbar = useMemo(
    () => (
      <ImageToolbar
        filePath={filePath}
        meta={meta}
        density={density}
        vertical={standing}
        info={standing && labeled ? null : <ImageInfo meta={meta} />}
      />
    ),
    [filePath, meta, density, standing, labeled]
  )

  return (
    <>
      {!standing && (
        <div className="@container flex min-w-0 flex-1 items-center gap-[10px]">
          {/* 동작을 배치하고 남은 폭에 맞춘다. 숨긴 크기와 시드는 ⋯에서도 확인할 수 있다. */}
          <ImageInfo meta={meta} inline={density} />
          <ZoomControls zoom={zoom} compact={density !== 'full'} />
        </div>
      )}
      {generating && (
        <Button
          size="sm"
          className={cn(
            'h-[32px] px-0 text-[12px]',
            !standing && 'min-w-[32px] shrink-0 @min-[1150px]:px-2'
          )}
          aria-label={t('ui.returnToLivePreview')}
          title={t('ui.returnToLivePreview')}
          onClick={() => useGenerationStore.setState({ viewPinned: false })}
        >
          <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          {!standing && (
            <span className="hidden @min-[1150px]:inline">{t('ui.returnToLivePreview')}</span>
          )}
        </Button>
      )}
      <div className={standing ? 'mt-auto flex flex-col gap-2' : 'ml-auto'}>
        {standing && (
          <ZoomControls
            zoom={zoom}
            compact={!labeled}
            className={labeled ? 'justify-between' : 'justify-center'}
          />
        )}
        {standing && labeled && <ImageInfo meta={meta} stacked />}
        {toolbar}
      </div>
    </>
  )
})

/** 크기와 시드. 막대가 아이콘 폭으로 서 있으면 숫자가 들어갈 자리가 없어 ⋯ 안에서 보여 준다 */
function ImageInfo({
  meta,
  stacked,
  inline
}: {
  meta: ImageMetadata | null | undefined
  stacked?: boolean
  inline?: ToolbarDensity
}): React.JSX.Element | null {
  const t = useT()
  const seedLocked = useGenerationStore((s) => s.seedLocked)
  const requestSeed = useGenerationStore((s) => s.request.seed)
  const setSeedLocked = useGenerationStore((s) => s.setSeedLocked)
  const patchRequest = useGenerationStore((s) => s.patchRequest)
  if (!meta) return null
  const { width, height, seed } = meta
  const locked = seedLocked && seed !== undefined && requestSeed === seed

  return (
    <div
      className={cn(
        'flex min-w-0 font-mono text-[11.5px] text-muted',
        stacked ? 'flex-col items-start gap-0.5 px-1' : 'items-center gap-[10px]',
        inline && (inline === 'full' ? '@max-[235px]:hidden' : '@max-[170px]:hidden')
      )}
    >
      {width && height && (
        <span
          className={cn(
            'px-1',
            inline && (inline === 'full' ? '@max-[340px]:hidden' : '@max-[270px]:hidden')
          )}
        >
          {width}×{height}
        </span>
      )}
      {seed !== undefined && (
        <button
          type="button"
          aria-pressed={locked}
          aria-label={`${t('ui.seed')} ${seed} — ${t(locked ? 'ui.seedLockedClickToUnlock' : 'ui.clickToLockThisSeed')}`}
          title={t(locked ? 'ui.seedLockedClickToUnlock' : 'ui.clickToLockThisSeed')}
          onClick={() => {
            if (locked) setSeedLocked(false)
            else {
              patchRequest({ seed })
              setSeedLocked(true)
            }
          }}
          className={cn(
            'flex h-[28px] items-center gap-1 rounded px-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
            locked ? 'text-accent-ink' : 'hover:text-ink'
          )}
        >
          {locked ? <Lock size={11} aria-hidden /> : <LockOpen size={11} aria-hidden />}
          {seed}
        </button>
      )}
    </div>
  )
}
