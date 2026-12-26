import { ImageIcon, Loader2, Lock, LockOpen, Square } from 'lucide-react'
import { useRef } from 'react'
import { imageUrl } from '../../lib/constants'
import { useT } from '../../lib/i18n'
import { useElementWidth } from '../../lib/use-element-width'
import { useImageMetadata } from '../../lib/use-image-metadata'
import { useMetadataDrop } from '../../lib/use-metadata-drop'
import { cn } from '../../lib/utils'
import { useGenerationStore } from '../../stores/generation-store'
import { useStudioStore } from '../../stores/studio-store'
import { DropOverlay } from '../drop-overlay'
import { ImageContextMenu } from '../image-context-menu'
import { Eta, Greeting } from '../preview-pane'
import { Button } from '../ui/button'
import { CompareStage } from './compare-stage'
import { handleImageShortcut } from './image-shortcuts'
import { ImageToolbar, type ToolbarDensity } from './image-toolbar'

/** 동작 막대를 한 줄에 담을 수 있는 가장 넉넉한 모습. 두 줄이 되면 생성이 끝날 때마다 그림이 튄다 */
function toolbarDensity(width: number | null, undoShown: boolean): ToolbarDensity {
  if (width === null) return 'icons'
  if (width >= (undoShown ? 900 : 780)) return 'full'
  return width >= 640 ? 'icons' : 'compact'
}

/** 스튜디오 배치의 미리보기 — 그림 아래에 정보와 동작 막대를 도킹해 그림을 가리지 않는다 */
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
  const width = useElementWidth(sectionRef)
  const undoShown = useStudioStore((s) => s.undoSnapshot !== null)
  const density = toolbarDensity(width, undoShown)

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

  return (
    <section
      ref={sectionRef}
      aria-label={t('ui.studioViewer')}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-surface transition-colors',
        dragOver ? 'border-accent' : 'border-line'
      )}
      onKeyDown={(e) => handleImageShortcut(e, shownFile)}
      {...dropProps}
    >
      {/* 상단 스트립을 창 드래그 영역으로 (이미지 위쪽) */}
      <div className="drag absolute inset-x-0 top-0 z-20 h-6" />
      {/* 클릭으로 포커스를 받아 한 글자 단축키가 통하게 한다 (탭 순서에는 넣지 않는다) */}
      <div
        tabIndex={-1}
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2 outline-none"
      >
        {comparing ? (
          <CompareStage basePath={comparePath} currentPath={viewingFilePath} />
        ) : src && shownFile ? (
          <ImageContextMenu filePath={shownFile}>
            <img
              src={src}
              className="h-full w-full rounded-md object-contain"
              draggable={false}
              onError={() => view(null)}
              alt=""
            />
          </ImageContextMenu>
        ) : src ? (
          <img
            src={src}
            className="h-full w-full rounded-md object-contain"
            draggable={false}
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

      {(live || shownFile) && (
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-2.5 py-1.5">
          {live ? (
            <LiveProgress />
          ) : (
            shownFile && <ImageBar filePath={shownFile} generating={generating} density={density} />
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

function LiveProgress(): React.JSX.Element {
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
  return (
    <>
      <div
        role="progressbar"
        aria-label={t('ui.generating')}
        aria-valuenow={progress ? pct : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-surface-2"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="flex items-center gap-2.5 font-mono text-[11.5px] text-muted">
        {progress ? `${progress.stepIx}/${progress.totalSteps}` : t('ui.preparing')}
        <Eta startAt={genStartAt} avgMs={avgDurationMs} />
        {pending > 0 && <span>{t('ui.studioPendingValue', pending)}</span>}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0 px-2 text-[12px]"
        aria-label={t('ui.studioCancelGeneration')}
        onClick={() => void cancelAll()}
      >
        <Square size={12} aria-hidden /> {t('ui.cancel')}
      </Button>
    </>
  )
}

function ImageBar({
  filePath,
  generating,
  density
}: {
  filePath: string
  generating: boolean
  density: ToolbarDensity
}): React.JSX.Element {
  const t = useT()
  const meta = useImageMetadata(filePath)
  const seedLocked = useGenerationStore((s) => s.seedLocked)
  const requestSeed = useGenerationStore((s) => s.request.seed)
  const setSeedLocked = useGenerationStore((s) => s.setSeedLocked)
  const patchRequest = useGenerationStore((s) => s.patchRequest)
  const seed = meta?.seed
  const locked = seedLocked && seed !== undefined && requestSeed === seed

  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5 font-mono text-[11.5px] text-muted">
        {density !== 'compact' && meta?.width && meta.height && (
          <span>
            {meta.width}×{meta.height}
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
      {generating && (
        <Button
          size="sm"
          className="px-2 text-[12px]"
          onClick={() => useGenerationStore.setState({ viewPinned: false })}
        >
          <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          {t('ui.returnToLivePreview')}
        </Button>
      )}
      <div className="ml-auto">
        <ImageToolbar filePath={filePath} meta={meta} density={density} />
      </div>
    </>
  )
}
