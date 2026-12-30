import { ArrowLeft, Loader2, Minus, Play, Plus, Star, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Scene } from '@shared/types'
import { isMediumEffortModel, promptTokenLimit } from '@shared/nai-models'
import { imageUrl, thumbnailFallback, thumbnailSrcSet } from '../lib/constants'
import { ResolutionPicker } from './resolution-picker'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore } from '../stores/layout-store'
import { useScenesStore, appendPrompt } from '../stores/scenes-store'
import { useCharactersStore } from '../stores/characters-store'
import { askConfirm } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import { cn } from '../lib/utils'
import { isAndroid, useCompactLayout } from '../lib/platform'
import { ImageContextMenu } from './image-context-menu'
import { Lightbox } from './lightbox'
import { PromptEditor } from './prompt-editor'
import { ReserveCount } from './reserve-count'
import { Button } from './ui/button'
import { Segmented } from './ui/segmented'
import { useT } from '../lib/i18n'
import { hasOpenModal } from '../lib/modal-guard'

export function SceneDetail({ scene }: { scene: Scene }): React.JSX.Element {
  const t = useT()
  const compact = useCompactLayout()
  const select = useScenesStore((s) => s.select)
  const update = useScenesStore((s) => s.update)
  const adjustReserve = useScenesStore((s) => s.adjustReserve)
  const setReserve = useScenesStore((s) => s.setReserve)
  const casts = useScenesStore((s) => s.casts)
  const activeCastId = useScenesStore((s) => s.activeCastId)
  const activeCast = casts.find((c) => c.id === activeCastId) ?? null
  const images = useScenesStore((s) => s.images)
  const imagesTotal = useScenesStore((s) => s.imagesTotal)
  const imagesLoading = useScenesStore((s) => s.imagesLoading)
  const loadImages = useScenesStore((s) => s.loadImages)
  const toggleFavorite = useScenesStore((s) => s.toggleFavorite)
  const deleteImage = useScenesStore((s) => s.deleteImage)
  const generateOne = useScenesStore((s) => s.generateOne)
  const favoritesOnly = useScenesStore((s) => s.favoritesOnly)
  const setFavoritesOnly = useScenesStore((s) => s.setFavoritesOnly)
  const deleteNonFavorites = useScenesStore((s) => s.deleteNonFavorites)

  const source = useGenerationStore((s) => s.source)
  const basePrompt = useGenerationStore((s) => s.request.prompt)
  const baseNegative = useGenerationStore((s) => s.request.negativePrompt)
  const model = useGenerationStore((s) => s.request.model)
  const tokenLimit = promptTokenLimit(model)
  const charItems = useCharactersStore((s) => s.items)
  // Only whether a frame exists — the frame itself is read by StreamingFrame so per-step
  // previews don't re-render the whole image grid
  const hasPreview = useGenerationStore((s) => s.previewPng != null)
  const generatingSceneId = useGenerationStore(
    (s) => s.queue?.items.find((i) => i.state === 'generating')?.request.sceneId ?? null
  )
  const streaming = generatingSceneId === scene.id
  const sentinelRef = useRef<HTMLDivElement>(null)
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const [cols, setColsState] = useState(() => {
    const saved = Number(localStorage.getItem('scene_detail_columns'))
    return saved >= 2 && saved <= 5 ? saved : 3
  })
  const setCols = (n: number): void => {
    setColsState(n)
    localStorage.setItem('scene_detail_columns', String(n))
  }
  // 카드 너비 → <img sizes>. 큰 카드(2열·고배율)는 srcset에서 원본을 골라 흐려지지 않게 한다.
  // 창 크기를 끄는 동안 매 프레임 그리드가 다시 그려지지 않도록 32px 단위로 올려 잡는다.
  // 안드로이드 고배율 화면에서는 srcset이 원본 PNG를 디코드해 메모리 부담이 크므로 썸네일만 쓴다.
  const [gridWidth, setGridWidth] = useState(0)
  const gridRef = useCallback((el: HTMLDivElement | null) => {
    if (isAndroid || !el) return
    const quantize = (width: number): number => (width > 0 ? Math.ceil(width / 32) * 32 : 0)
    setGridWidth(quantize(el.clientWidth))
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) =>
      setGridWidth(quantize(entry.contentRect.width))
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const GRID_GAP = 8
  const cardSizes =
    !isAndroid && gridWidth > 0
      ? `${Math.max(1, Math.ceil((gridWidth - GRID_GAP * (cols - 1)) / cols))}px`
      : undefined
  const cardSrcSet = (thumbnailUrl: string, filePath: string): string | undefined =>
    cardSizes ? thumbnailSrcSet(thumbnailUrl, filePath, scene.width, scene.height) : undefined
  // 인덱스가 아닌 경로로 추적해 실시간 생성 재로드 시 보고 있던 이미지가 밀리지 않게 한다
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)
  const lightboxIdx = lightboxPath ? images.findIndex((i) => i.filePath === lightboxPath) : -1
  // 보던 이미지가 목록에서 빠지면(삭제·새로고침) 닫힌 상태로 정리 — 나중에 다시 로드돼도 저절로 열리지 않게
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (lightboxPath && lightboxIdx < 0 && !imagesLoading) setLightboxPath(null)
  }, [lightboxPath, lightboxIdx, imagesLoading])
  useEffect(() => setLightboxPath(null), [scene.id])

  const confirmDeleteImage = async (id: number): Promise<void> => {
    if (
      await askConfirm(t('ui.deleteImages'), {
        confirmLabel: t('ui.delete'),
        danger: true
      })
    ) {
      await deleteImage(id)
    }
  }

  // F1 튐 방지: 스트리밍 마지막 프레임을 붙들었다가 완성본이 로드되면 교체.
  // 스트리밍 시작 시점의 최상단 이미지 id를 기록 → 그와 다른 새 이미지가 로드되면 프레임 해제.
  const [holding, setHolding] = useState(false)
  const baselineTopId = useRef<number | null>(null)
  useEffect(() => {
    if (streaming) baselineTopId.current = images[0]?.id ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming])
  useEffect(() => {
    if (streaming && hasPreview) setHolding(true)
  }, [streaming, hasPreview])
  // 안전장치: 씬이 바뀌면 프레임 리셋 / 스트리밍 끝난 뒤 새 이미지가 안 오면 6초 후 해제
  useEffect(() => setHolding(false), [scene.id])
  useEffect(() => {
    if (streaming || !holding) return
    const t = setTimeout(() => setHolding(false), 6000)
    return () => clearTimeout(t)
  }, [streaming, holding])
  // 스트리밍이 끝났는데 아직 새 이미지가 안 들어왔으면 프레임 유지, 들어와 로드되면 해제
  const newTop =
    !streaming && holding && images[0] && images[0].id !== baselineTopId.current ? images[0] : null
  const newTopSrcSet = newTop ? cardSrcSet(newTop.thumbnailUrl, newTop.filePath) : undefined
  const showTile = streaming || holding

  // F9: 씬 에디터 토큰 수를 base(메인)+씬 합산으로 표시 — 실제 전송은 base 뒤에 씬을 붙이므로
  const [sceneTokens, setSceneTokens] = useState<{ pos: number | null; neg: number | null }>({
    pos: null,
    neg: null
  })
  useEffect(() => {
    const enabled = charItems.filter((c) => c.enabled && c.prompt.trim())
    const posTexts = [
      appendPrompt(basePrompt, scene.prompt),
      ...enabled.map((c) => c.prompt)
    ].filter((t) => t.trim())
    const negText = appendPrompt(baseNegative, scene.negativePrompt)
    const negTexts = negText.trim() ? [negText] : []
    if (posTexts.length === 0 && negTexts.length === 0) {
      const timer = setTimeout(() => setSceneTokens({ pos: null, neg: null }))
      return () => clearTimeout(timer)
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts: [...posTexts, ...negTexts], model })
        .then(({ counts }) => {
          if (cancelled) return
          const sum = (a: number[]): number | null =>
            a.length === 0 ? null : a.reduce((x, y) => x + y, 0)
          setSceneTokens({
            pos: sum(counts.slice(0, posTexts.length)),
            neg: sum(counts.slice(posTexts.length))
          })
        })
        .catch(() => {
          if (!cancelled) setSceneTokens({ pos: null, neg: null })
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [basePrompt, baseNegative, scene.prompt, scene.negativePrompt, charItems, model])

  // ESC로 씬 목록으로 (입력칸 포커스 중엔 먼저 blur, 라이트박스·모달이 열려 있으면 양보)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (lightboxIdx >= 0) return
      if (hasOpenModal() || document.querySelector('[role="menu"][data-state="open"]')) return
      const target = e.target as HTMLElement | null
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable
      ) {
        target.blur()
        return
      }
      select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIdx, select])

  // 무한 스크롤 — 바닥 근처 도달 시 다음 페이지 (전부 로드하지 않음)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && images.length < imagesTotal && !imagesLoading) {
          void loadImages(scene.id, false)
        }
      },
      { rootMargin: '800px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [scene.id, images.length, imagesTotal, imagesLoading, loadImages])

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-surface',
        studio && 'min-w-0'
      )}
    >
      {/* 헤더 */}
      <div
        className={cn(
          'flex items-center gap-2 border-b border-line px-3',
          studio ? 'studio-panel-header flex-wrap' : 'py-2'
        )}
      >
        <Button size="sm" variant="ghost" className="gap-1" onClick={() => select(null)}>
          <ArrowLeft size={15} /> {t('ui.sceneList')}
        </Button>
        <input
          aria-label={t('ui.sceneName')}
          className={cn(
            'min-w-0 truncate rounded-md bg-transparent px-2 py-1 text-[15px] font-medium outline-none focus:bg-surface-2',
            studio ? 'flex-[1_1_6rem]' : 'flex-1'
          )}
          value={scene.name}
          onChange={(e) => void update(scene.id, { name: e.target.value })}
        />
        <ResolutionPicker
          className="w-48"
          disabled={!!source}
          width={scene.width}
          height={scene.height}
          onPick={(width, height) => void update(scene.id, { width, height })}
        />
        {/* 바로 생성 — 예약 없이 이 씬 1장 (NAIS2식) */}
        <Button
          size="sm"
          variant="accent"
          className="gap-1"
          title={t('ui.generate1ImageOfThisSceneNow')}
          onClick={() => void generateOne(scene.id)}
        >
          <Play size={13} /> {t('ui.generate')}
        </Button>
        {/* 예약 +/- — 현재 선택된 출연 기준 (씬 목록 카드와 동일) */}
        <div className="flex items-center gap-0.5 rounded-full bg-surface-2 p-0.5">
          <button
            className="grid size-6 place-items-center rounded-full text-muted hover:bg-paper disabled:opacity-30"
            disabled={(scene.reserves[activeCastId] ?? 0) === 0}
            onClick={() => void adjustReserve(scene.id, -1)}
          >
            <Minus size={14} />
          </button>
          <ReserveCount
            value={scene.reserves[activeCastId] ?? 0}
            className={cn(
              'min-w-6 rounded-full px-1 text-center text-[13px] font-semibold',
              !activeCast && (scene.reserves[''] ?? 0) > 0 && 'bg-danger text-on-danger'
            )}
            style={
              activeCast && (scene.reserves[activeCastId] ?? 0) > 0
                ? { backgroundColor: activeCast.color, color: '#fff' }
                : undefined
            }
            title={
              activeCast
                ? t('ui.queuedForCastValue', activeCast.name)
                : t('ui.queuedWithSidebarSettings')
            }
            onCommit={(n) => void setReserve(scene.id, n)}
          />
          <button
            className="grid size-6 place-items-center rounded-full text-muted hover:bg-paper"
            onClick={() => void adjustReserve(scene.id, 1)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {source && (
        <p className="border-b border-line bg-surface-2 px-3 py-1 text-[11px] text-muted">
          {t(
            'ui.anI2iInpaintSourceIsSetSoImagesAreGeneratedAtTheSourceResolution57f81a9',
            source.width,
            source.height
          )}
        </p>
      )}

      {/* 스크롤 영역: 프롬프트 + 생성 이미지. scrollbar-gutter로 스크롤바 등장/소멸 시 밀림 방지 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
        <div className="grid gap-2">
          {/* resize-y: 우하단 핸들로 세로 크기 조절 (F10) */}
          <PromptEditor
            value={scene.prompt}
            onValueChange={(v) => void update(scene.id, { prompt: v })}
            placeholder={t('ui.scenePrompt')}
            tokensOverride={sceneTokens.pos}
            tokenLimit={tokenLimit}
            className="h-32 max-h-[520px] min-h-24 resize-y"
          />
          {isMediumEffortModel(model) && (
            // Medium effort는 씬 네거티브도 보내지 않는다
            <p className="text-[11.5px] leading-snug text-faint">
              {t('ui.negativeUnusedAtMediumEffort')}
            </p>
          )}
          <PromptEditor
            value={scene.negativePrompt}
            onValueChange={(v) => void update(scene.id, { negativePrompt: v })}
            placeholder={t('ui.sceneNegativePrompt')}
            negative
            tokensOverride={isMediumEffortModel(model) ? null : sceneTokens.neg}
            tokenLimit={tokenLimit}
            className="h-20 max-h-96 min-h-16 resize-y"
          />
        </div>

        <div className="mt-4 mb-2 flex items-center gap-2 text-[12px] text-muted">
          <span className="font-medium text-ink">{t('ui.generatedImages')}</span>
          <span>{t('ui.valueImages', imagesTotal.toLocaleString())}</span>
          <div className="flex-1" />
          {/* 즐겨찾기만 보기 (N4) */}
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly(!favoritesOnly)}
            className={cn(
              'flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
              favoritesOnly ? 'bg-favorite/90 text-black' : 'bg-surface-2 text-muted hover:text-ink'
            )}
            title={t('ui.showFavoritesOnly')}
          >
            <Star size={12} fill={favoritesOnly ? 'currentColor' : 'none'} /> {t('ui.favorites')}
          </button>
          {/* 즐겨찾기 제외 삭제 (N5) */}
          <button
            onClick={async () => {
              const ok = await askConfirm(t('ui.deleteNonFavorites'), {
                message: t(
                  'ui.deletesAllNonFavoritedImagesInThisSceneFilesIncludedThisCannotBeUndone'
                ),
                confirmLabel: t('ui.delete'),
                danger: true
              })
              if (!ok) return
              const n = await deleteNonFavorites(scene.id)
              toast(
                n > 0 ? t('ui.valueImagesDeleted', n.toLocaleString()) : t('ui.noImagesToDelete'),
                n > 0 ? 'success' : 'info'
              )
            }}
            className="flex h-6 items-center gap-1 rounded-md bg-surface-2 px-2 text-[11.5px] font-medium text-muted transition-colors hover:text-danger-ink"
            title={t('ui.deleteAllExceptFavorites')}
          >
            <Trash2 size={12} /> {t('ui.declutter')}
          </button>
          {studio ? (
            <Segmented
              value={String(cols)}
              options={['2', '3', '4', '5'].map((n) => ({
                value: n,
                label: n,
                name: t('ui.columnCount', n)
              }))}
              onChange={(n) => setCols(Number(n))}
              label={t('ui.cardColumns')}
              itemClassName="w-7"
            />
          ) : (
            <div role="group" className="flex items-center gap-0.5 rounded-md bg-surface-2 p-0.5">
              {[2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={cols === n}
                  onClick={() => setCols(n)}
                  className={cn(
                    'grid h-5 w-5 place-items-center rounded text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                    cols === n ? 'bg-paper text-ink' : 'text-muted hover:text-ink'
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          )}
        </div>

        {images.length === 0 && !imagesLoading && !showTile ? (
          <p className="py-10 text-center text-[13px] text-faint">
            {favoritesOnly
              ? t('ui.noFavoritedImages')
              : compact
                ? t('ui.noImagesYetGenerateFromThePromptTab')
                : t('ui.noImagesGeneratedYetQueueAboveAndPressTheGenerateButtonOnTheLeft')}
          </p>
        ) : (
          <div
            ref={gridRef}
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {/* F1: 스트리밍 타일 — 완성본이 로드될 때까지 마지막 프레임을 붙든다 (튐 방지) */}
            {showTile && (
              <div
                className="relative overflow-hidden rounded-md bg-surface-2 ring-2 ring-accent/50"
                style={{ aspectRatio: `${scene.width} / ${scene.height}` }}
              >
                <StreamingFrame key={scene.id} streaming={streaming} />
                {streaming && (
                  <span className="absolute bottom-1 left-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    {t('ui.generating')}
                  </span>
                )}
                {/* 완성본이 도착하면 숨겨서 미리 디코드 → 로드되는 순간 프레임 해제(끊김 없음) */}
                {newTop && (
                  <img
                    src={newTop.thumbnailUrl || imageUrl(newTop.filePath)}
                    // 그리드 카드와 같은 후보를 미리 디코드
                    srcSet={newTopSrcSet}
                    sizes={newTopSrcSet ? cardSizes : undefined}
                    className="hidden"
                    onLoad={() => setHolding(false)}
                    onError={() => setHolding(false)}
                    alt=""
                  />
                )}
              </div>
            )}
            {/* 프레임을 붙들고 있는 동안엔 완성본(최상단)을 중복 표시하지 않는다 */}
            {(newTop ? images.slice(1) : images).map((img) => {
              const srcSet = cardSrcSet(img.thumbnailUrl, img.filePath)
              return (
                <ImageContextMenu
                  key={img.id}
                  filePath={img.filePath}
                  onDelete={() => void confirmDeleteImage(img.id)}
                >
                  <div
                    className="group relative overflow-hidden rounded-md bg-surface-2"
                    style={{ aspectRatio: `${scene.width} / ${scene.height}` }}
                  >
                    <img
                      src={img.thumbnailUrl || imageUrl(img.filePath)}
                      srcSet={srcSet}
                      sizes={srcSet ? cardSizes : undefined}
                      className="h-full w-full cursor-pointer object-cover"
                      loading="lazy"
                      decoding="async"
                      {...thumbnailFallback(img.filePath)}
                      // 라이브러리/프리뷰로 드래그해서 추가 (히스토리 썸네일과 동일, 안드로이드는 끈다)
                      draggable={!isAndroid}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('nais/file-path', img.filePath)
                        e.dataTransfer.effectAllowed = 'copy'
                      }}
                      onClick={() => setLightboxPath(img.filePath)}
                      alt=""
                    />
                    <button
                      type="button"
                      aria-label={t('ui.favorites')}
                      aria-pressed={img.favorite}
                      className={cn(
                        'absolute left-1 top-1 grid size-6 place-items-center rounded-full outline-none backdrop-blur transition focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent/60',
                        img.favorite
                          ? 'bg-favorite/90 text-black'
                          : 'bg-black/40 text-white opacity-0 group-hover:opacity-100 touch:opacity-100'
                      )}
                      onClick={() => void toggleFavorite(img.id)}
                      title={t('ui.favorites')}
                    >
                      <Star size={13} fill={img.favorite ? 'currentColor' : 'none'} />
                    </button>
                    {/* 터치에선 숨긴다: 길게 눌러 여는 메뉴로만 지운다 */}
                    <button
                      type="button"
                      aria-label={t('ui.delete')}
                      className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/40 text-white opacity-0 outline-none backdrop-blur transition hover:bg-danger hover:text-on-danger focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent/60 group-hover:opacity-100 touch:hidden"
                      onClick={() => void confirmDeleteImage(img.id)}
                      title={t('ui.delete')}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </ImageContextMenu>
              )
            })}
          </div>
        )}
        <div ref={sentinelRef} className="h-4" />
        {imagesLoading && (
          <p className="py-3 text-center text-[12px] text-faint">{t('ui.loading')}</p>
        )}
      </div>

      {lightboxIdx >= 0 && (
        <Lightbox
          filePaths={images.map((i) => i.filePath)}
          index={lightboxIdx}
          onIndex={(next) => setLightboxPath(images[next]?.filePath ?? null)}
          onClose={() => setLightboxPath(null)}
        />
      )}
    </div>
  )
}

/**
 * Streaming tile image. Subscribes to the preview frame on its own so each step re-renders
 * only this tile, and keeps the last frame after streaming ends until the parent releases it.
 */
function StreamingFrame({ streaming }: { streaming: boolean }): React.JSX.Element {
  const previewPng = useGenerationStore((s) => s.previewPng)
  const [heldFrame, setHeldFrame] = useState<string | null>(null)
  // Remember the latest frame during render (no extra effect pass per step)
  if (streaming && previewPng && previewPng !== heldFrame) setHeldFrame(previewPng)
  const frame = streaming && previewPng ? previewPng : heldFrame
  return frame ? (
    <img src={`data:image/png;base64,${frame}`} className="h-full w-full object-cover" alt="" />
  ) : (
    <div className="grid h-full w-full place-items-center">
      <Loader2 size={26} className="animate-spin text-accent-ink" />
    </div>
  )
}
