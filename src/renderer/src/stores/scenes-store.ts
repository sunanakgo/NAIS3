import { create } from 'zustand'
import { applySceneRequest } from '@shared/scene-request'
import { toast } from './toast-store'
import { t } from '../lib/i18n'
import { recordNav } from '../lib/nav-history'
import type { GenerationRequest, Scene, SceneCast, SceneImage, ScenePreset } from '@shared/types'
import { enabledCharacters, useCharactersStore } from './characters-store'
import { randomSeed, useGenerationStore } from './generation-store'

export { appendPrompt } from '@shared/scene-request'

const PAGE = 80 // 씬 상세 이미지 페이지 크기 (수만 장 대비: 한 번에 전부 로드 금지)
let reserving = false
let loadSeq = 0 // load() 비동기 응답 순서 보장용
let imagesSeq = 0 // loadImages() 비동기 응답 순서 보장용
let selectionAnchor: number | null = null // 쉬프트 범위 선택 기준점 (마지막 일반 클릭 씬)

interface ScenesState {
  presets: ScenePreset[]
  activePresetId: number
  scenes: Scene[]
  selectedId: number | null // 상세로 연 씬
  editMode: boolean
  selection: Set<number> // 편집 모드 체크된 씬들
  columns: number // 2~5
  cardOrientation: 'portrait' | 'landscape' | 'square' // 카드 비율 고정 (해상도 무관)

  // 상세 이미지 (페이지네이션)
  images: SceneImage[]
  imagesTotal: number
  imagesLoading: boolean
  /** 씬 상세 "즐겨찾기만 보기" 필터 (N4) */
  favoritesOnly: boolean

  loadPresets: () => Promise<void>
  setActivePreset: (id: number) => Promise<void>
  createPreset: (name: string) => Promise<void>
  renamePreset: (id: number, name: string) => Promise<void>
  deletePreset: (id: number) => Promise<void>
  /** 프리셋 순서 이동 (dir: -1 위 / +1 아래) */
  /** 프리셋 드래그 정렬 — 새 id 순서 반영 */
  reorderPresets: (ids: number[]) => Promise<void>

  load: () => Promise<void>
  select: (id: number | null) => void
  setEditMode: (v: boolean) => void
  setColumns: (n: number) => void
  setCardOrientation: (o: 'portrait' | 'landscape' | 'square') => void
  toggleSelected: (id: number) => void
  /** 쉬프트 클릭 — 마지막 클릭 씬과 이 씬 사이(양끝 포함)를 모두 선택 */
  rangeSelect: (id: number) => void
  selectAll: () => void
  clearSelection: () => void

  create: (name: string) => Promise<void>
  update: (id: number, patch: Partial<Scene>) => Promise<void>
  duplicate: (id: number) => Promise<void>
  remove: (id: number) => Promise<void>
  reorder: (ids: number[]) => Promise<void>
  /** 프리셋의 새 씬 기본 해상도 설정 (N3) */
  setPresetDefaultResolution: (id: number, width: number, height: number) => Promise<void>

  // 출연(Cast) — 예약에 붙는 캐릭터/레퍼런스 구성 ('' = 사이드바 설정)
  casts: SceneCast[]
  activeCastId: string
  setActiveCast: (id: string) => void
  addCast: (data: Pick<SceneCast, 'name' | 'characterIds' | 'charRefIds' | 'vibeIds'>) => void
  updateCast: (id: string, patch: Partial<SceneCast>) => void
  removeCast: (id: string) => void
  reorderCasts: (ids: string[]) => void

  // 예약
  /** 모든 프리셋의 예약 총합 — 좌측 "씬 생성 n장" 표시 (예약 수 = 생성 수) */
  reservedTotal: number
  refreshReservedTotal: () => Promise<void>
  adjustReserve: (id: number, delta: number) => Promise<void>
  /** 예약 수 직접 지정 — 배지 숫자를 클릭해 입력 (배치 단위 증감과 달리 입력값 그대로) */
  setReserve: (id: number, count: number) => Promise<void>
  adjustReserveAll: (delta: number) => Promise<void>
  clearReserveAll: () => Promise<void>

  // 편집 모드 일괄
  bulkMove: (presetId: number) => Promise<void>
  bulkDelete: () => Promise<void>
  bulkSetResolution: (width: number, height: number) => Promise<void>
  bulkAdjustReserve: (delta: number) => Promise<void>
  bulkClearFavorites: () => Promise<void>
  bulkClearImages: () => Promise<void>
  bulkExportZip: () => Promise<void>

  /** 완료 즉시 카드 썸네일을 새 원본으로 낙관적 갱신 (튐 방지) */
  setSceneThumb: (sceneId: number, filePath: string) => void
  loadImages: (sceneId: number, reset: boolean) => Promise<void>
  toggleFavorite: (imageId: number) => Promise<void>
  deleteImage: (imageId: number) => Promise<void>
  /** 즐겨찾기만 보기 토글 (N4) */
  setFavoritesOnly: (v: boolean) => void
  /** 즐겨찾기 제외 전체 삭제 (N5) */
  deleteNonFavorites: (sceneId: number) => Promise<number>

  /** 모든 프리셋의 예약을 프리셋 순서대로 전부 큐에 넣는다 (프리셋별 캐릭터 바인드 적용) */
  generateReserved: () => Promise<void>
  /** 프리셋 캐릭터 바인드 (null = 해제) */
  /** 이 씬 1장 바로 생성 (예약 없이 — NAIS2식 즉석 생성) */
  generateOne: (sceneId: number) => Promise<void>
}

/**
 * 출연의 캐릭터 카드 해석 — 출연이 있으면 그 카드들(enabled 무시),
 * 사이드바 출연(null)이면 켜둔 캐릭터. 삭제된 카드 id는 건너뛴다.
 */
function resolveCharacters(cast: SceneCast | null): ReturnType<typeof enabledCharacters> {
  if (!cast) return enabledCharacters()
  const byId = new Map(useCharactersStore.getState().items.map((c) => [c.id, c]))
  return cast.characterIds.map((id) => byId.get(id)).filter((c) => c != null)
}

/** Capture the renderer-owned parameters for one cast; scene fields are applied separately.
 * Reference data and wildcard expansion keep their existing generation-time behavior.
 */
function buildCastRequest(cast: SceneCast | null): GenerationRequest {
  const base = useGenerationStore.getState().request
  const src = useGenerationStore.getState().source
  // 3분할 꺼진 상태면 promptParts를 요청/메타데이터에 싣지 않는다
  const splitEnabled = useGenerationStore.getState().promptSplitEnabled
  const characterPrompts = resolveCharacters(cast).map((c) => ({
    prompt: c.prompt,
    negativePrompt: c.negativePrompt,
    center: c.center,
    enabled: true as const
  }))
  return {
    ...base,
    promptParts: splitEnabled ? base.promptParts : undefined,
    width: src ? src.width : base.width,
    height: src ? src.height : base.height,
    characterPrompts,
    // 출연 예약이면 바이브/캐릭레퍼도 출연 것으로 (빈 배열 = 없이 생성)
    ...(cast ? { vibeIds: cast.vibeIds, charRefIds: cast.charRefIds } : {}),
    source: src
      ? {
          imageBase64: src.imageBase64,
          maskBase64: src.maskBase64,
          strength: base.i2iStrength ?? 0.7,
          noise: base.i2iNoise ?? 0
        }
      : undefined
  }
}

export const useScenesStore = create<ScenesState>((set, get) => ({
  presets: [],
  activePresetId: 1,
  scenes: [],
  selectedId: null,
  editMode: false,
  selection: new Set(),
  columns: Number(localStorage.getItem('scene_columns')) || 3,
  cardOrientation:
    (localStorage.getItem('scene_orientation') as 'portrait' | 'landscape' | 'square') ||
    'portrait',
  images: [],
  imagesTotal: 0,
  imagesLoading: false,
  favoritesOnly: false,

  loadPresets: async () => {
    const { items } = await window.nais.invoke('scenePresets:list', undefined)
    set({ presets: items })
    if (!items.some((p) => p.id === get().activePresetId) && items[0]) {
      set({ activePresetId: items[0].id })
    }
    await get().load()
  },
  setActivePreset: async (id) => {
    selectionAnchor = null
    set({ activePresetId: id, selectedId: null, selection: new Set() })
    await get().load()
  },
  createPreset: async (name) => {
    const { id } = await window.nais.invoke('scenePresets:create', { name })
    await get().loadPresets()
    await get().setActivePreset(id)
  },
  renamePreset: async (id, name) => {
    set({ presets: get().presets.map((p) => (p.id === id ? { ...p, name } : p)) })
    await window.nais.invoke('scenePresets:rename', { id, name })
  },
  deletePreset: async (id) => {
    await window.nais.invoke('scenePresets:delete', { id })
    await get().loadPresets()
  },
  reorderPresets: async (ids) => {
    const byId = new Map(get().presets.map((p) => [p.id, p]))
    set({ presets: ids.map((pid) => byId.get(pid)!).filter(Boolean) })
    await window.nais.invoke('scenePresets:reorder', { ids })
  },
  setPresetDefaultResolution: async (id, width, height) => {
    set({
      presets: get().presets.map((p) =>
        p.id === id ? { ...p, defaultWidth: width, defaultHeight: height } : p
      )
    })
    await window.nais.invoke('scenePresets:setDefaultResolution', { id, width, height })
  },

  load: async () => {
    // 시퀀스 가드: 생성 중 scenes:changed가 연달아 오면 응답이 뒤섞여 옛 썸네일이 남을 수 있음
    const seq = ++loadSeq
    const presetId = get().activePresetId
    const { items } = await window.nais.invoke('scenes:list', { presetId })
    void get().refreshReservedTotal() // 예약 총합(전 프리셋)도 함께 갱신
    if (seq !== loadSeq || get().activePresetId !== presetId) return // 더 최신 로드가 있으면 폐기
    set({ scenes: items })
  },
  select: (selectedId) => {
    if (selectedId !== get().selectedId) recordNav() // 마우스 뒤로/앞으로용 히스토리
    set({ selectedId, images: [], imagesTotal: 0, favoritesOnly: false })
    if (selectedId != null) void get().loadImages(selectedId, true)
  },
  setEditMode: (editMode) => {
    selectionAnchor = null
    set({ editMode, selection: new Set() })
  },
  setColumns: (columns) => {
    set({ columns })
    localStorage.setItem('scene_columns', String(columns))
  },
  setCardOrientation: (cardOrientation) => {
    set({ cardOrientation })
    localStorage.setItem('scene_orientation', cardOrientation)
  },
  toggleSelected: (id) => {
    const next = new Set(get().selection)
    next.has(id) ? next.delete(id) : next.add(id)
    selectionAnchor = id
    set({ selection: next })
  },
  rangeSelect: (id) => {
    const { scenes } = get()
    const from = scenes.findIndex((s) => s.id === selectionAnchor)
    const to = scenes.findIndex((s) => s.id === id)
    if (from === -1 || to === -1) {
      get().toggleSelected(id)
      return
    }
    const next = new Set(get().selection)
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(scenes[i].id)
    // 앵커는 유지 — 파일탐색기처럼 연속 쉬프트 클릭이 같은 기준점에서 범위를 다시 잡는다
    set({ selection: next })
  },
  selectAll: () => set({ selection: new Set(get().scenes.map((s) => s.id)) }),
  clearSelection: () => set({ selection: new Set() }),

  create: async (name) => {
    await window.nais.invoke('scenes:create', { presetId: get().activePresetId, name })
    await get().load()
  },
  update: async (id, patch) => {
    set({ scenes: get().scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)) })
    await window.nais.invoke('scenes:update', {
      id,
      patch: {
        name: patch.name,
        prompt: patch.prompt,
        negativePrompt: patch.negativePrompt,
        width: patch.width,
        height: patch.height,
        reserveCount: patch.reserveCount
      }
    })
  },
  duplicate: async (id) => {
    await window.nais.invoke('scenes:duplicate', { id })
    await get().load()
  },
  remove: async (id) => {
    await window.nais.invoke('scenes:delete', { id })
    if (get().selectedId === id) set({ selectedId: null })
    await get().load()
  },
  reorder: async (ids) => {
    set({ scenes: ids.map((id) => get().scenes.find((s) => s.id === id)!).filter(Boolean) })
    await window.nais.invoke('scenes:reorder', { ids })
  },

  reservedTotal: 0,
  refreshReservedTotal: async () => {
    const { total } = await window.nais.invoke('scenes:reservedTotal', undefined)
    set({ reservedTotal: total })
  },
  adjustReserve: async (id, delta) => {
    const scene = get().scenes.find((s) => s.id === id)
    if (!scene) return
    // 예약은 배치 생성 개수 단위로 (배치 3이면 +3/-3 — NAIS2 워크플로).
    // 현재 선택된 출연의 예약을 증감 — 예약이 "누구로 뽑을지"를 기억한다
    const castId = get().activeCastId
    const step = delta * (useGenerationStore.getState().batchCount || 1)
    const reserves = { ...scene.reserves }
    const next = Math.max(0, (reserves[castId] ?? 0) + step)
    if (next > 0) reserves[castId] = next
    else delete reserves[castId]
    const reserveCount = Object.values(reserves).reduce((a, b) => a + b, 0)
    set({
      scenes: get().scenes.map((s) => (s.id === id ? { ...s, reserves, reserveCount } : s))
    })
    await window.nais.invoke('scenes:setReserves', { id, reserves })
    void get().refreshReservedTotal()
  },
  setReserve: async (id, count) => {
    const scene = get().scenes.find((s) => s.id === id)
    if (!scene) return
    // 숫자를 직접 입력한 경우 — 배치 단위 증감이 아니라 입력값 그대로 (0이면 예약 해제)
    const castId = get().activeCastId
    const reserves = { ...scene.reserves }
    const next = Math.max(0, Math.min(9999, Math.floor(count)))
    if (next > 0) reserves[castId] = next
    else delete reserves[castId]
    const reserveCount = Object.values(reserves).reduce((a, b) => a + b, 0)
    set({
      scenes: get().scenes.map((s) => (s.id === id ? { ...s, reserves, reserveCount } : s))
    })
    await window.nais.invoke('scenes:setReserves', { id, reserves })
    void get().refreshReservedTotal()
  },
  adjustReserveAll: async (delta) => {
    const castId = get().activeCastId
    const step = delta * (useGenerationStore.getState().batchCount || 1)
    set({
      scenes: get().scenes.map((s) => {
        const reserves = { ...s.reserves }
        const next = Math.max(0, (reserves[castId] ?? 0) + step)
        if (next > 0) reserves[castId] = next
        else delete reserves[castId]
        return { ...s, reserves, reserveCount: Object.values(reserves).reduce((a, b) => a + b, 0) }
      })
    })
    await window.nais.invoke('scenes:adjustReserveAll', {
      presetId: get().activePresetId,
      castId,
      delta: step
    })
    void get().refreshReservedTotal()
  },
  clearReserveAll: async () => {
    set({ scenes: get().scenes.map((s) => ({ ...s, reserveCount: 0, reserves: {} })) })
    await window.nais.invoke('scenes:setReserveAll', { presetId: get().activePresetId, count: 0 })
    void get().refreshReservedTotal()
  },

  bulkMove: async (presetId) => {
    const ids = [...get().selection]
    await window.nais.invoke('scenes:bulkMove', { ids, presetId })
    set({ selection: new Set() })
    await get().load()
  },
  bulkDelete: async () => {
    const ids = [...get().selection]
    await window.nais.invoke('scenes:bulkDelete', { ids })
    set({ selection: new Set() })
    await get().load()
  },
  bulkSetResolution: async (width, height) => {
    const ids = [...get().selection]
    await window.nais.invoke('scenes:bulkSetResolution', { ids, width, height })
    await get().load()
  },
  bulkAdjustReserve: async (delta) => {
    // 선택한 씬만 증감 — 단위·대상 출연은 카드의 +/-와 동일 (배치 개수 × 현재 출연)
    const ids = get().selection
    if (ids.size === 0) return
    const castId = get().activeCastId
    const step = delta * (useGenerationStore.getState().batchCount || 1)
    set({
      scenes: get().scenes.map((s) => {
        if (!ids.has(s.id)) return s
        const reserves = { ...s.reserves }
        const next = Math.max(0, (reserves[castId] ?? 0) + step)
        if (next > 0) reserves[castId] = next
        else delete reserves[castId]
        return { ...s, reserves, reserveCount: Object.values(reserves).reduce((a, b) => a + b, 0) }
      })
    })
    await window.nais.invoke('scenes:bulkAdjustReserve', { ids: [...ids], castId, delta: step })
    void get().refreshReservedTotal()
  },
  bulkClearFavorites: async () => {
    await window.nais.invoke('scenes:bulkClearFavorites', { ids: [...get().selection] })
    await get().load()
  },
  bulkClearImages: async () => {
    await window.nais.invoke('scenes:bulkClearImages', { ids: [...get().selection] })
    set({ selection: new Set() })
    await get().load()
  },
  bulkExportZip: async () => {
    const ids = [...get().selection]
    const totalImages = get()
      .scenes.filter((s) => ids.includes(s.id))
      .reduce((sum, s) => sum + s.imageCount, 0)
    if (totalImages === 0) {
      toast(t('ui.noImagesToExport'), 'info')
      return
    }
    try {
      const { count } = await window.nais.invoke('scenes:bulkExportZip', { ids })
      if (count > 0) toast(t('ui.exportedValueImages', count), 'success')
    } catch {
      toast(t('ui.exportFailed'), 'error')
    }
  },

  setSceneThumb: (sceneId, filePath) =>
    set({
      // thumbnailUrl 비우고 thumbnailPath로 → 카드가 새 원본을 즉시 표시.
      // 즐겨찾기가 있는 씬은 즐겨찾기가 썸네일 고정이라 교체하지 않는다 (개수만 갱신)
      scenes: get().scenes.map((s) =>
        s.id === sceneId
          ? s.hasFavorite
            ? { ...s, imageCount: s.imageCount + 1 }
            : { ...s, thumbnailUrl: '', thumbnailPath: filePath, imageCount: s.imageCount + 1 }
          : s
      )
    }),

  loadImages: async (sceneId, reset) => {
    if (!reset && get().imagesLoading) return // 페이지네이션 중복 방지 (reset은 항상 허용)
    const seq = ++imagesSeq
    set({ imagesLoading: true })
    const offset = reset ? 0 : get().images.length
    try {
      const { items, total } = await window.nais.invoke('scenes:images', {
        sceneId,
        // 같은 씬을 다시 읽을 땐(생성 완료 등) 이미 펼친 만큼 유지 — 스크롤·라이트박스가 튀지 않게
        limit: reset ? Math.max(PAGE, get().images.length) : PAGE,
        offset,
        favoritesOnly: get().favoritesOnly
      })
      if (seq !== imagesSeq || get().selectedId !== sceneId) return // 더 최신 로드가 있으면 폐기
      set((s) => ({
        images: reset ? items : [...s.images, ...items],
        imagesTotal: total,
        imagesLoading: false
      }))
    } catch {
      if (seq === imagesSeq && get().selectedId === sceneId) set({ imagesLoading: false })
    }
  },
  toggleFavorite: async (imageId) => {
    const img = get().images.find((i) => i.id === imageId)
    if (!img) return
    const favorite = !img.favorite
    if (get().favoritesOnly && !favorite) {
      set({
        images: get().images.filter((i) => i.id !== imageId),
        imagesTotal: Math.max(0, get().imagesTotal - 1)
      })
    } else {
      set({ images: get().images.map((i) => (i.id === imageId ? { ...i, favorite } : i)) })
    }
    await window.nais.invoke('images:setFavorite', { id: imageId, favorite })
    // 카드 썸네일이 즐겨찾기 우선이라 목록도 갱신
    await get().load()
  },
  deleteImage: async (imageId) => {
    const index = get().images.findIndex((i) => i.id === imageId)
    const target = index >= 0 ? get().images[index] : undefined
    set({
      images: get().images.filter((i) => i.id !== imageId),
      imagesTotal: Math.max(0, get().imagesTotal - 1)
    })
    // 메인 프리뷰가 이 파일을 보고 있으면 정리 — 삭제 후 깨진(NULL) 이미지 방지 (B8)
    const gen = useGenerationStore.getState()
    if (target && gen.viewingFilePath === target.filePath) gen.view(null)
    try {
      // 씬 상세의 명시적 삭제 — 파일까지 삭제 (히스토리 삭제와 달리)
      await window.nais.invoke('images:delete', { id: imageId, deleteFile: true })
    } catch (error) {
      // The image stays: put it back where it was. A declined trash prompt (Android) needs no
      // message, since the person chose it
      if (target && !get().images.some((i) => i.id === imageId)) {
        const images = [...get().images]
        images.splice(Math.min(index, images.length), 0, target)
        set({ images, imagesTotal: get().imagesTotal + 1 })
      }
      if (!(error instanceof Error && error.name === 'AbortError'))
        toast(error instanceof Error ? error.message : String(error), 'error')
      return
    }
    await get().load()
    void gen.refreshHistory()
  },
  setFavoritesOnly: (v) => {
    if (v === get().favoritesOnly) return
    set({ favoritesOnly: v, images: [], imagesTotal: 0 })
    const id = get().selectedId
    if (id != null) void get().loadImages(id, true)
  },
  deleteNonFavorites: async (sceneId) => {
    const { deleted } = await window.nais.invoke('scenes:deleteNonFavorites', { sceneId })
    if (deleted > 0) {
      await get().loadImages(sceneId, true)
      void get().load() // 카드 썸네일/카운트 갱신
      void useGenerationStore.getState().refreshHistory()
    }
    return deleted
  },

  generateReserved: async () => {
    if (reserving) return
    reserving = true
    try {
      // Capture all renderer-owned settings before the first asynchronous boundary.
      const casts = [null, ...get().casts].map((cast) => ({
        castId: cast?.id ?? '',
        request: buildCastRequest(cast)
      }))
      // 브라우저 런타임은 이 채널에 결과를 돌려주지 않으므로(undefined) 구조 분해하지 않는다
      const result = (await window.nais.invoke('scenes:enqueueReserved', {
        casts,
        seedLocked: useGenerationStore.getState().seedLocked
      })) as { blocked?: string } | undefined
      // 무료 범위 지킴이가 예약 전에 막음 — 예약은 그대로 남는다
      if (result?.blocked) toast(result.blocked, 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      try {
        await Promise.all([get().load(), get().refreshReservedTotal()])
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        reserving = false
      }
    }
  },

  generateOne: async (sceneId) => {
    const scene = get().scenes.find((s) => s.id === sceneId)
    if (!scene) return
    // 단건 생성도 현재 선택된 출연으로 (셀렉터가 곧 "지금 누구로 뽑는지")
    const castId = get().activeCastId
    const cast = castId === '' ? null : (get().casts.find((c) => c.id === castId) ?? null)
    const { blocked } = await window.nais.invoke('queue:enqueue', {
      request: { ...applySceneRequest(buildCastRequest(cast), scene), seed: sceneSeed(0) },
      count: 1
    })
    if (blocked) toast(blocked, 'error')
  },

  // ── 출연(Cast) ──────────────────────────────────────────
  casts: [],
  activeCastId: localStorage.getItem('scene_active_cast') ?? '',
  setActiveCast: (activeCastId) => {
    set({ activeCastId })
    localStorage.setItem('scene_active_cast', activeCastId)
  },
  addCast: (data) => {
    const cast: SceneCast = {
      id: `${Date.now()}${Math.random().toString(36).slice(2, 7)}`,
      color: nextCastColor(get().casts),
      ...data
    }
    set({ casts: [...get().casts, cast] })
    persistCasts()
  },
  updateCast: (id, patch) => {
    set({ casts: get().casts.map((c) => (c.id === id ? { ...c, ...patch } : c)) })
    persistCasts()
  },
  removeCast: (id) => {
    set({ casts: get().casts.filter((c) => c.id !== id) })
    if (get().activeCastId === id) get().setActiveCast('')
    persistCasts()
  },
  reorderCasts: (ids) => {
    const byId = new Map(get().casts.map((c) => [c.id, c]))
    const next = ids.map((id) => byId.get(id)).filter((c): c is SceneCast => !!c)
    if (next.length !== get().casts.length) return // 목록이 어긋나면 무시 (동시 삭제 등)
    set({ casts: next })
    persistCasts()
  }
}))

/** 씬 생성 시드 — 시드 고정을 존중 (고정이면 base+offset, 아니면 랜덤) */
function sceneSeed(offset: number): number {
  const g = useGenerationStore.getState()
  return g.seedLocked && g.request.seed >= 0 ? (g.request.seed + offset) % 4294967296 : randomSeed()
}

/**
 * 출연 배지 색 팔레트 — 사이드바 예약 배지(danger 빨강)와 겹치지 않는 색만.
 * 흰 글자 대비가 나오는 500~600 톤.
 */
export const CAST_COLORS = [
  '#0ea5e9', // sky
  '#10b981', // emerald
  '#8b5cf6', // violet
  '#d97706', // amber
  '#d946ef', // fuchsia
  '#6366f1', // indigo
  '#0d9488', // teal
  '#65a30d' // lime
]

/** 다음 출연 색 — 아직 안 쓴 색 우선, 다 쓰면 순환 */
export function nextCastColor(casts: SceneCast[]): string {
  const used = new Set(casts.map((c) => c.color))
  return CAST_COLORS.find((c) => !used.has(c)) ?? CAST_COLORS[casts.length % CAST_COLORS.length]
}

/** 출연 목록 persist (settings JSON — 디바운스) */
let castsSaveTimer: ReturnType<typeof setTimeout> | undefined
function persistCasts(): void {
  clearTimeout(castsSaveTimer)
  castsSaveTimer = setTimeout(() => {
    void window.nais.invoke('settings:set', {
      key: 'scene_casts',
      value: JSON.stringify(useScenesStore.getState().casts)
    })
  }, 300)
}

/** 출연 목록 복원 — SceneMode 마운트 시 1회 */
let castsLoaded = false
export async function loadCasts(): Promise<void> {
  if (castsLoaded) return
  castsLoaded = true
  const { value } = await window.nais.invoke('settings:get', { key: 'scene_casts' })
  if (!value) return
  try {
    const casts = JSON.parse(value) as SceneCast[]
    if (Array.isArray(casts)) {
      // color 없는 구버전 저장분 백필
      const filled: SceneCast[] = []
      for (const c of casts) filled.push(c.color ? c : { ...c, color: nextCastColor(filled) })
      useScenesStore.setState({ casts: filled })
    }
  } catch {
    // 깨진 저장값은 무시
  }
  // 삭제된 출연이 활성으로 남아있으면 사이드바로
  const st = useScenesStore.getState()
  if (st.activeCastId && !st.casts.some((c) => c.id === st.activeCastId)) st.setActiveCast('')
}

/**
 * 씬 생성 완료 이벤트 바인딩 (목록 썸네일/개수 + 열린 상세 이미지 갱신).
 * 대량 배치 시 이벤트가 쏟아지므로 디바운스로 DB 부하·리렌더를 줄인다.
 */
export function bindSceneEvents(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let reloadSelected = false
  const offImages = window.nais.on('scenes:changed', ({ sceneId, filePath }) => {
    const st = useScenesStore.getState()
    // 완료 즉시 카드 낙관적 갱신 — 스트리밍 프레임이 사라진 뒤 옛 썸네일이 튀는 것 방지.
    // 새 원본을 바로 표시(thumbnailUrl 비워 thumbnailPath로 폴백), load()가 곧 정식 썸네일로 대체.
    st.setSceneThumb(sceneId, filePath)
    if (st.selectedId === sceneId) reloadSelected = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      const s = useScenesStore.getState()
      void s.load()
      if (reloadSelected && s.selectedId != null) void s.loadImages(s.selectedId, true)
      reloadSelected = false
    }, 300)
  })
  const offReservations = window.nais.on('scenes:reservationsChanged', () => {
    // Reservation-only changes must not increment image counts or replace thumbnails.
    void useScenesStore.getState().load()
  })
  return () => {
    clearTimeout(timer)
    offImages()
    offReservations()
  }
}
