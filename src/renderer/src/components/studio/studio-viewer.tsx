import { ImageIcon, Loader2, Lock, LockOpen, Square } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ImageMetadata } from '@shared/types'
import { imageUrl } from '../../lib/constants'
import { useT } from '../../lib/i18n'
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
import { ZoomableImage, ZoomControls } from './zoomable-image'

/** 동작 막대를 한 줄에 담을 수 있는 가장 넉넉한 모습. 두 줄이 되면 생성이 끝날 때마다 그림이 튄다 */
function toolbarDensity(size: ElementSize | null, dock: ViewerDock): ToolbarDensity {
  if (size === null) return 'icons'
  if (dock.edge === 'right') {
    if (size.height < 560) return 'compact'
    return dock.thickness === DOCK_RIGHT_WIDE ? 'full' : 'icons'
  }
  if (size.width >= 900) return 'full'
  return size.width >= 640 ? 'icons' : 'compact'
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
  // 재생성은 설정판이 아니라 그 그림의 크기로 나오므로 큐에 든 요청을 먼저 본다
  const requestRatio = useGenerationStore((s) => {
    const { width, height } =
      s.queue?.items.find((i) => i.state === 'generating')?.request ?? s.request
    return width / height
  })
  const [loadedRatio, setLoadedRatio] = useState<number | null>(null)

  // 생성 중에는 스트리밍이 우선, 다른 이미지를 골라 보는 중(고정 보기)이면 그 파일이 우선 — 기존 배치와 같다
  const live = generating && !viewPinned
  const streamShown = live && previewPng != null
  const src = streamShown
    ? `data:image/png;base64,${previewPng}`
    : viewingFilePath
      ? imageUrl(viewingFilePath)
      : previewPng
        ? `data:image/png;base64,${previewPng}`
        : null
  const shownFile = streamShown ? null : viewingFilePath
  const comparing = comparePath !== null && !live
  // 다른 이미지로 넘어가면 전체부터 보여 준다. 비교 중에는 기준이 그대로인 동안 보던 곳을 지킨다
  const zoom = useImageZoom(comparing ? `compare:${comparePath}` : `file:${shownFile ?? ''}`)

  // 첫 스트리밍 전에는 나올 그림의 크기로 자리를 잡아 둔다. 비교 중에는 보던 그림의 자리를 지켜 막대가 옮겨 다니지 않는다
  const ratio = (src && loadedRatio) || requestRatio
  const seat: ViewerDock =
    size && ratio > 0
      ? viewerDock(size, ratio)
      : { edge: 'bottom', thickness: DOCK_BOTTOM, balance: 0 }
  // 두 그림을 나란히 놓으면 좌우가 차므로 서 있는 막대는 아이콘 폭으로 줄인다
  const dock: ViewerDock =
    comparing && seat.edge === 'right' ? { ...seat, thickness: DOCK_RIGHT, balance: 0 } : seat
  const docked = live || shownFile !== null
  const density = toolbarDensity(size, dock)
  const standing = dock.edge === 'right'
  const onImageLoad = ({ width, height }: ElementSize): void => {
    if (width > 0 && height > 0) setLoadedRatio(width / height)
  }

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
        tabIndex={zoom.zoomed ? 0 : -1}
        role={zoom.zoomed ? 'group' : undefined}
        aria-label={zoom.zoomed ? t('ui.studioZoomedArea') : undefined}
        onKeyDown={(e) => handlePanKey(e, zoom)}
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-accent"
        style={
          docked && !comparing
            ? { [standing ? 'paddingLeft' : 'paddingTop']: STAGE_PADDING + dock.balance }
            : undefined
        }
      >
        {comparing ? (
          <CompareStage basePath={comparePath} currentPath={viewingFilePath} zoom={zoom} />
        ) : src && shownFile ? (
          <ZoomableImage
            src={src}
            alt=""
            zoom={zoom}
            menuPath={shownFile}
            className="h-full w-full"
            onLoad={onImageLoad}
            onError={() => view(null)}
          />
        ) : src ? (
          <img
            src={src}
            className="h-full w-full rounded-md object-contain"
            draggable={false}
            onLoad={(e) =>
              onImageLoad({
                width: e.currentTarget.naturalWidth,
                height: e.currentTarget.naturalHeight
              })
            }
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
          className={cn(
            'flex shrink-0 px-1.5',
            // 위쪽은 창 드래그 영역을 비켜 간다
            standing
              ? 'flex-col gap-2 overflow-hidden pb-2 pt-7'
              : 'flex-wrap items-center gap-x-3 gap-y-1 py-1.5'
          )}
          style={{ [standing ? 'width' : 'minHeight']: dock.thickness }}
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
        className={cn('shrink-0 text-[12px]', standing && 'mt-auto', labeled ? 'px-2' : 'px-0')}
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
          !standing && 'min-w-24 flex-1'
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

function ImageBar({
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
  const labeled = !standing || density === 'full'

  return (
    <>
      {!standing && (
        <div className="flex min-w-0 items-center gap-2.5">
          <ImageInfo meta={meta} showSize={density !== 'compact'} />
          <ZoomControls zoom={zoom} compact={density !== 'full'} />
        </div>
      )}
      {generating && (
        <Button
          size="sm"
          className={cn('text-[12px]', standing ? 'px-0' : 'px-2')}
          aria-label={standing ? t('ui.returnToLivePreview') : undefined}
          title={standing ? t('ui.returnToLivePreview') : undefined}
          onClick={() => useGenerationStore.setState({ viewPinned: false })}
        >
          <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          {!standing && t('ui.returnToLivePreview')}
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
        {standing && labeled && <ImageInfo meta={meta} showSize stacked />}
        <ImageToolbar
          filePath={filePath}
          meta={meta}
          density={density}
          vertical={standing}
          info={labeled ? null : <ImageInfo meta={meta} showSize />}
        />
      </div>
    </>
  )
}

/** 크기와 시드. 막대가 아이콘 폭으로 서 있으면 숫자가 들어갈 자리가 없어 ⋯ 안에서 보여 준다 */
function ImageInfo({
  meta,
  showSize,
  stacked
}: {
  meta: ImageMetadata | null | undefined
  showSize: boolean
  stacked?: boolean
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
        stacked ? 'flex-col items-start gap-0.5 px-1' : 'items-center gap-2.5'
      )}
    >
      {showSize && width && height && (
        <span className="px-1">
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
            'flex h-6 items-center gap-1 rounded px-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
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
