import { create } from 'zustand'
import type {
  GenerationRequest,
  HistoryItem,
  ImageSearchFilter,
  OpusUsageStatus,
  PromptParts,
  QueueStatus,
  SearchIndexStatus
} from '@shared/types'
import { reorderPending } from '@shared/queue-status'
import { hasActiveSearchFilter } from '@shared/search-query'
import {
  ANLAS_GUARD_KEYS,
  anlasGuardSettingEntries,
  readAnlasGuardSettings,
  type AnlasGuardSettings
} from '@shared/anlas-guard'
import { queueDoneAlert } from '../lib/completion-alert'
import { t } from '../lib/i18n'
import { enabledCharacters, randomCharacterCandidates } from './characters-store'
import { useVibesStore } from './refs-store'
import { toast } from './toast-store'

/**
 * UI 상태 전용 스토어 — persist 금지 (NAIS3 원칙).
 * 파라미터는 SQLite settings('main_params')에 저장/복원하고,
 * 큐/진행 상태의 진실 공급원은 메인 프로세스다 (이벤트 구독만).
 */

export const DEFAULT_REQUEST: GenerationRequest = {
  prompt: '',
  negativePrompt: '',
  model: 'nai-diffusion-5-curated',
  width: 832,
  height: 1216,
  steps: 23,
  cfgScale: 7,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: -1, // -1 = 랜덤
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  characterPrompts: [],
  useCoords: false
}

export function mergePromptParts(parts: PromptParts): string {
  return [parts.base, parts.additional, parts.detail].filter((p) => p.trim()).join(', ')
}

function withoutTransientSource(request: GenerationRequest): GenerationRequest {
  const rest = { ...request }
  delete rest.source
  return rest
}

interface GenerationState {
  request: GenerationRequest
  seedLocked: boolean
  batchCount: number
  promptSplitEnabled: boolean
  /** 무료 범위 지킴이 설정 — 실제 차단은 메인이 하고, 여기선 표시·미리 안내용 */
  anlasGuard: AnlasGuardSettings
  setAnlasGuard: (patch: Partial<AnlasGuardSettings>) => void
  /** paper | tablet | scroll | opus — Anlas 추정용 */
  subscriptionTier: string | null
  setSubscriptionTier: (tier: string) => void
  anlasBalance: number | null
  opusUsage: OpusUsageStatus | null
  refreshAnlas: () => Promise<void>
  queue: QueueStatus | null
  /** 진행 중 미리보기 (data URL 아님, base64) */
  previewPng: string | null
  progress: { stepIx: number; totalSteps: number } | null
  /** 현재 생성 시작 시각(ms). ETA 계산용 */
  genStartAt: number | null
  /** 최근 생성들의 평균 소요 시간(ms). 이전 기록 기반 예상 시간 */
  avgDurationMs: number | null
  /** 중앙에 표시할 이미지 (완성작 파일 경로) */
  viewingFilePath: string | null
  /** 생성 중 유저가 클릭해 고정한 보기 — 스트리밍보다 우선 표시 */
  viewPinned: boolean
  history: HistoryItem[]
  /** 필터가 있으면 일치 수 */
  historyTotal: number
  /** 필터 없는 전체 기록 수 */
  historyUnfilteredTotal: number
  historyLoading: boolean
  /** 히스토리 검색·필터 — 비어 있으면 평소 목록 */
  historyFilter: ImageSearchFilter
  /** 검색 색인 백필 상태 (null = 아직 모름) */
  searchIndex: SearchIndexStatus | null

  patchRequest: (patch: Partial<GenerationRequest>) => void
  setSeedLocked: (locked: boolean) => void
  setBatchCount: (count: number) => void
  setPromptSplitEnabled: (enabled: boolean) => void
  patchPromptParts: (patch: Partial<PromptParts>) => void
  /** main_params까지 불러왔는지 — 그 전의 request는 DEFAULT_REQUEST라 프리셋에 자동 저장하면 안 된다 */
  hydrated: boolean
  hydrate: () => Promise<void>
  generate: () => Promise<void>
  cancelAll: () => Promise<void>
  /** 큐 일시정지/재개 — 일시정지해도 지금 생성 중인 장은 끝까지 간다 */
  setQueuePaused: (paused: boolean) => Promise<void>
  /** 대기 순서 바꾸기. 놓은 자리가 되돌아갔다 오지 않게 화면부터 바꾸고 큐에 알린다 */
  reorderQueue: (ids: string[]) => Promise<void>
  /** 첫 페이지부터 지금 보이는 만큼 다시 읽는다 (새 생성·삭제 후) */
  refreshHistory: () => Promise<void>
  /** 다음 페이지 (무한 스크롤) */
  loadMoreHistory: () => Promise<void>
  setHistoryFilter: (filter: ImageSearchFilter) => void
  view: (filePath: string | null) => void
  /** i2i/인페인트 소스 설정·해제 */
  source: { imageBase64: string; maskBase64?: string; width: number; height: number } | null
  setSource: (
    source: { imageBase64: string; maskBase64?: string; width: number; height: number } | null
  ) => void
  /** 인페인트 마스크 에디터 대상 (전역 — 어디서든 우클릭으로 열 수 있게). null=닫힘 */
  inpaintTarget: {
    base64: string
    width: number
    height: number
    /** 이어서 편집할 기존 마스크 (재편집일 때만) */
    initialMask?: string
    /** 재편집 — 이미 맞춰둔 strength/noise를 인페인트 기본값으로 덮지 않는다 */
    keepParams?: boolean
  } | null
  startInpaintFromPath: (filePath: string) => Promise<void>
  /** base64 이미지로 바로 인페인트 시작 (디렉터 등 파일 경로가 없는 소스용) */
  startInpaintFromImage: (base64: string, width: number, height: number) => void
  /** 현재 소스의 마스크를 다시 편집 (i2i 소스면 마스크를 새로 그려 인페인트로 전환) */
  editSourceMask: () => void
  confirmInpaint: (maskBase64: string) => void
  cancelInpaint: () => void
}

const HISTORY_PAGE = 60
/** 히스토리 응답 순서 보장 — 필터를 바꾸거나 새로 읽으면 이전 응답은 버린다 */
let historySeq = 0

export const useGenerationStore = create<GenerationState>((set, get) => ({
  request: DEFAULT_REQUEST,
  hydrated: false,
  seedLocked: localStorage.getItem('seed_locked') === '1',
  batchCount: Number(localStorage.getItem('batch_count')) || 1,
  promptSplitEnabled: false,
  anlasGuard: readAnlasGuardSettings(() => null),
  setAnlasGuard: (patch) => {
    const anlasGuard = { ...get().anlasGuard, ...patch }
    set({ anlasGuard })
    for (const [key, value] of anlasGuardSettingEntries(anlasGuard)) {
      void window.nais.invoke('settings:set', { key, value })
    }
  },
  subscriptionTier: null,
  setSubscriptionTier: (tier) => {
    set({ subscriptionTier: tier })
    void window.nais.invoke('settings:set', { key: 'nai_tier', value: tier })
  },
  anlasBalance: null,
  opusUsage: null,
  refreshAnlas: async () => {
    // 잔액과 함께 구독 tier도 갱신 (무료 판정이 최신 tier를 쓰도록)
    const { anlas, tier, usage } = await window.nais.invoke('nai:balance', undefined)
    set({
      anlasBalance: anlas,
      opusUsage: usage ?? null
    })
    if (tier) {
      set({ subscriptionTier: tier })
      void window.nais.invoke('settings:set', { key: 'nai_tier', value: tier })
    }
  },
  queue: null,
  previewPng: null,
  progress: null,
  genStartAt: null,
  avgDurationMs: Number(localStorage.getItem('gen_avg_ms')) || null,
  viewingFilePath: null,
  viewPinned: false,
  history: [],
  historyTotal: 0,
  historyUnfilteredTotal: 0,
  historyLoading: false,
  historyFilter: {},
  searchIndex: null,

  patchRequest: (patch) => {
    const request = withoutTransientSource({ ...get().request, ...patch })
    set({ request })
    // 편집도 즉시 영속(디바운스) — 생성 안 하고 재시작해도 롤백되지 않게
    persistParams(request)
  },
  setSeedLocked: (seedLocked) => {
    // 시드가 -1(랜덤)인 채로 잠그면 아무것도 고정되지 않음 — 잠그는 순간 시드를 확정
    if (seedLocked && get().request.seed < 0) {
      get().patchRequest({ seed: randomSeed() })
    }
    set({ seedLocked })
    localStorage.setItem('seed_locked', seedLocked ? '1' : '0')
  },
  setBatchCount: (batchCount) => {
    const clamped = Math.max(1, Math.min(99, batchCount))
    set({ batchCount: clamped })
    localStorage.setItem('batch_count', String(clamped))
  },
  setPromptSplitEnabled: (promptSplitEnabled) => {
    const request = get().request
    const existingParts = request.promptParts
    const promptParts =
      existingParts && mergePromptParts(existingParts) === request.prompt
        ? existingParts
        : ({ base: request.prompt, additional: '', detail: '' } satisfies PromptParts)
    set({ promptSplitEnabled, request: { ...request, promptParts } })
    void window.nais.invoke('settings:set', {
      key: 'prompt_split_enabled',
      value: promptSplitEnabled ? '1' : '0'
    })
    persistParams({ ...request, promptParts })
  },
  patchPromptParts: (patch) => {
    const prev = get().request.promptParts ?? {
      base: get().request.prompt,
      additional: '',
      detail: ''
    }
    const promptParts = { ...prev, ...patch }
    get().patchRequest({ promptParts, prompt: mergePromptParts(promptParts) })
  },

  hydrate: async () => {
    const { value: tier } = await window.nais.invoke('settings:get', { key: 'nai_tier' })
    if (tier) set({ subscriptionTier: tier })
    const { value: split } = await window.nais.invoke('settings:get', {
      key: 'prompt_split_enabled'
    })
    set({ promptSplitEnabled: split === '1' })
    const guardKeys = Object.values(ANLAS_GUARD_KEYS)
    const guardValues = await Promise.all(
      guardKeys.map((key) => window.nais.invoke('settings:get', { key }))
    )
    const guard = new Map(guardKeys.map((key, i) => [key as string, guardValues[i].value]))
    set({ anlasGuard: readAnlasGuardSettings((key) => guard.get(key)) })
    const { value } = await window.nais.invoke('settings:get', { key: 'main_params' })
    if (value) {
      try {
        set({ request: withoutTransientSource({ ...DEFAULT_REQUEST, ...JSON.parse(value) }) })
      } catch {
        // 손상된 저장값은 기본값으로
      }
    }
    set({ hydrated: true })
    const queue = await window.nais.invoke('queue:status', undefined)
    set({ queue })
    await get().refreshHistory()
    void window.nais
      .invoke('search:indexStatus', undefined)
      .then((searchIndex) => set({ searchIndex }))
      .catch(() => undefined)
    void get().refreshAnlas()
  },

  generate: async () => {
    const { request, seedLocked, batchCount, promptSplitEnabled } = get()
    const seed = seedLocked && request.seed >= 0 ? request.seed : randomSeed()
    const baseRequest = withoutTransientSource({ ...request, seed })
    // 3분할 꺼진 상태로 뽑은 이미지에 promptParts 메타데이터가 담기면 안 됨
    if (!promptSplitEnabled) delete baseRequest.promptParts
    // 캐릭터는 라이브러리의 enabled 카드에서 구성 (리스트 순서 = v4 use_order 순서)
    const characterPrompts = enabledCharacters().map((c) => ({
      prompt: c.prompt,
      negativePrompt: c.negativePrompt,
      center: c.center,
      enabled: true as const
    }))
    const randomCharacterPrompts = randomCharacterCandidates().map((c) => ({
      prompt: c.prompt,
      negativePrompt: c.negativePrompt,
      center: c.center,
      enabled: true as const
    }))
    const src = get().source
    const finalRequest = {
      ...baseRequest,
      characterPrompts,
      source: src
        ? {
            imageBase64: src.imageBase64,
            maskBase64: src.maskBase64,
            // 공식 웹 기본값: i2i 0.7, 인페인트 1.0
            strength: request.i2iStrength ?? (src.maskBase64 ? 1 : 0.7),
            noise: request.i2iNoise ?? 0
          }
        : undefined,
      // i2i는 소스 이미지 해상도를 따른다
      ...(src ? { width: src.width, height: src.height } : {})
    }
    if (!seedLocked) set({ request: baseRequest })

    void window.nais.invoke('settings:set', {
      key: 'main_params',
      value: JSON.stringify(baseRequest)
    })
    const viewing = get().viewingFilePath
    set({ previewPng: null, progress: null, viewingFilePath: null })
    const res = await window.nais.invoke('queue:enqueue', {
      request: finalRequest,
      count: batchCount,
      ...(randomCharacterPrompts.length > 0 ? { randomCharacterPrompts } : {})
    })
    // 무료 범위 지킴이가 예약 전에 막았으면 이유를 알리고 보던 이미지를 되돌린다
    if (res?.blocked) {
      toast(res.blocked, 'error')
      if (get().viewingFilePath === null) set({ viewingFilePath: viewing })
    }
  },

  cancelAll: async () => {
    const queue = get().queue
    if (!queue) return
    const ids = queue.items
      .filter((i) => i.state === 'pending' || i.state === 'generating')
      .map((i) => i.id)
    await window.nais.invoke('queue:cancel', { ids })
  },
  reorderQueue: async (ids) => {
    const { queue } = get()
    if (queue) set({ queue: { ...queue, items: reorderPending(queue.items, ids) } })
    await window.nais.invoke('queue:reorder', { ids })
  },

  setQueuePaused: async (paused) => {
    await window.nais.invoke('queue:setPaused', { paused })
  },

  refreshHistory: async () => {
    // 스크롤해 둔 만큼은 유지한다 — 새 생성마다 60장으로 줄면 보던 자리가 사라진다
    await loadHistoryPage(Math.max(HISTORY_PAGE, get().history.length), true)
  },
  loadMoreHistory: async () => {
    const { history, historyTotal, historyLoading } = get()
    if (historyLoading || history.length >= historyTotal) return
    await loadHistoryPage(HISTORY_PAGE, false)
  },
  setHistoryFilter: (historyFilter) => {
    set({ historyFilter })
    void loadHistoryPage(HISTORY_PAGE, true)
  },

  // 생성 중에 유저가 다른 이미지를 클릭하면 "고정 보기" — 스트리밍이 화면을 덮지 않는다 (B11)
  view: (viewingFilePath) => {
    const active =
      get().queue?.items.some((i) => i.state === 'pending' || i.state === 'generating') ?? false
    set({ viewingFilePath, viewPinned: viewingFilePath != null && active })
  },
  source: null,
  setSource: (source) =>
    set({
      source,
      inpaintTarget: null,
      request: withoutTransientSource(get().request)
    }),
  inpaintTarget: null,
  startInpaintFromPath: async (filePath) => {
    const res = await window.nais.invoke('images:readForSource', { filePath })
    if ('error' in res) {
      toast(res.error, 'error')
      return
    }
    set({ inpaintTarget: { base64: res.base64, width: res.width, height: res.height } })
  },
  startInpaintFromImage: (base64, width, height) =>
    set({ inpaintTarget: { base64, width, height } }),
  editSourceMask: () => {
    const s = get().source
    if (!s) return
    set({
      inpaintTarget: {
        base64: s.imageBase64,
        width: s.width,
        height: s.height,
        initialMask: s.maskBase64,
        // 이미 인페인트면 맞춰둔 strength/noise 유지. i2i→인페인트 전환은 인페인트 기본값(1.0/0)으로
        keepParams: Boolean(s.maskBase64)
      }
    })
  },
  confirmInpaint: (maskBase64) => {
    const t = get().inpaintTarget
    if (!t) return
    // 인페인트 기본 strength 1.0 / noise 0 (NAI 웹). 재편집(keepParams)은 맞춰둔 값 유지
    const request = t.keepParams ? get().request : { ...get().request, i2iStrength: 1, i2iNoise: 0 }
    set({
      request,
      source: { imageBase64: t.base64, maskBase64, width: t.width, height: t.height },
      inpaintTarget: null
    })
  },
  cancelInpaint: () => set({ inpaintTarget: null })
}))

/** 히스토리/파일에서 i2i 소스 설정 (마스크 없이). filePath 또는 base64+크기 */
export async function setI2iSource(filePath: string): Promise<void> {
  const res = await window.nais.invoke('images:readForSource', { filePath })
  if ('error' in res) {
    toast(res.error, 'error')
    return
  }
  useGenerationStore.getState().setSource({
    imageBase64: res.base64,
    width: res.width,
    height: res.height
  })
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 4294967295)
}

/** 파라미터를 settings('main_params')에 디바운스 저장 (편집 중 매 키 입력마다 쓰지 않도록) */
let persistTimer: ReturnType<typeof setTimeout> | undefined
let pendingParams: GenerationRequest | null = null
function persistParams(request: GenerationRequest): void {
  pendingParams = request
  clearTimeout(persistTimer)
  persistTimer = setTimeout(flushParams, 400)
}
function flushParams(): void {
  clearTimeout(persistTimer)
  if (!pendingParams) return
  void window.nais.invoke('settings:set', {
    key: 'main_params',
    value: JSON.stringify(withoutTransientSource(pendingParams))
  })
  pendingParams = null
}
// 프리셋 전환 직후 종료·새로고침하면 활성 프리셋(localStorage, 즉시 저장)과 main_params가 어긋나
// 다음 시작 때 직전 프리셋 값이 새 활성 프리셋에 자동 저장된다
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flushParams)

/** 메인 프로세스 이벤트 구독 — 앱 시작 시 1회 */
async function loadHistoryPage(limit: number, reset: boolean): Promise<void> {
  const store = useGenerationStore
  const seq = reset ? ++historySeq : historySeq
  const { historyFilter, history } = store.getState()
  const filter = hasActiveSearchFilter(historyFilter) ? historyFilter : undefined
  store.setState({ historyLoading: true })
  try {
    const res = await window.nais.invoke('images:list', {
      limit,
      offset: reset ? 0 : history.length,
      ...(filter ? { filter } : {})
    })
    if (seq !== historySeq) return
    // 그사이 새 생성이 앞에 붙으면 offset이 밀려 같은 행이 다시 온다 — id로 거른다
    const seen = new Set(reset ? [] : store.getState().history.map((item) => item.id))
    store.setState({
      history: reset
        ? res.items
        : [...store.getState().history, ...res.items.filter((i) => !seen.has(i.id))],
      historyTotal: res.total,
      historyUnfilteredTotal: res.unfilteredTotal
    })
  } finally {
    if (seq === historySeq) store.setState({ historyLoading: false })
  }
}

export function bindGenerationEvents(): () => void {
  // 생성 소요 시간 추적 (id별 시작 시각 → 완료 시 평균 갱신)
  const startTimes = new Map<string, number>()
  // For the completion alert — items that became done/failed during the current batch
  let batchDone = 0
  let batchFailed = 0
  // 이번 배치가 Anlas 가드로 멈췄으면 그 이유 (완료 알림에 붙인다)
  let haltReason: string | undefined

  // 실패 토스트 합치기 — 배치가 통째로 막히면(예: rate-limit) 장마다 토스트가 쏟아지므로
  // 짧은 창으로 모아 한 번만 알린다. 동일 사유면 개수만, 사유가 여러 개면 종류 수를 표기.
  const failBuffer: string[] = []
  let failTimer: ReturnType<typeof setTimeout> | undefined
  const flushFailures = (): void => {
    const errs = failBuffer.splice(0)
    if (errs.length === 0) return
    const uniq = [...new Set(errs)]
    if (errs.length === 1) toast(errs[0], 'error')
    else if (uniq.length === 1) toast(t('ui.valueImagesFailedValue', errs.length, uniq[0]), 'error')
    else toast(t('ui.valueImagesFailedValueDistinctErrors', errs.length, uniq.length), 'error')
  }
  const reportFailure = (msg: string): void => {
    failBuffer.push(msg)
    clearTimeout(failTimer)
    failTimer = setTimeout(flushFailures, 500)
  }
  // 전이성 오류로 자동 재시도가 시작되면 배치당 한 번만 안내
  let retryNoticeShown = false

  const offQueue = window.nais.on('queue:changed', (queue) => {
    const prev = useGenerationStore.getState().queue
    const prevStates = new Map(prev?.items.map((i) => [i.id, i.state]))

    // 새로 'generating'이 된 항목의 시작 시각 기록
    for (const item of queue.items) {
      if (item.state === 'generating' && prevStates.get(item.id) !== 'generating') {
        startTimes.set(item.id, Date.now())
      }
    }
    // 현재 생성 중 항목의 시작 시각(ETA용)
    const gen = queue.items.find((i) => i.state === 'generating')
    const genStartAt = gen ? (startTimes.get(gen.id) ?? Date.now()) : null

    // 완료된 항목의 소요 시간으로 평균(EMA) 갱신
    let avg = useGenerationStore.getState().avgDurationMs
    let doneNow = 0
    let failedNow = 0
    for (const item of queue.items) {
      if (item.state === 'failed' && prevStates.get(item.id) !== 'failed') failedNow++
      if (item.state === 'done' && prevStates.get(item.id) !== 'done') {
        doneNow++
        const start = startTimes.get(item.id)
        if (start) {
          const d = Date.now() - start
          if (d > 500 && d < 600000) avg = avg == null ? d : Math.round(avg * 0.7 + d * 0.3)
        }
      }
      if (item.state !== 'generating' && item.state !== 'pending') startTimes.delete(item.id)
    }
    if (avg !== useGenerationStore.getState().avgDurationMs && avg != null) {
      localStorage.setItem('gen_avg_ms', String(avg))
    }

    useGenerationStore.setState({ queue, genStartAt, avgDurationMs: avg })
    // 새로 실패한 항목은 토스트로 알림 (여러 장 동시 실패는 합쳐서 한 번만)
    const prevFailed = new Set(prev?.items.filter((i) => i.state === 'failed').map((i) => i.id))
    for (const item of queue.items) {
      if (item.state === 'failed' && !prevFailed.has(item.id)) {
        reportFailure(item.error ?? t('ui.generationFailed'))
      }
    }
    // 전이성 오류로 자동 재시도 중이면 배치당 한 번만 안내 (에러 토스트 대신)
    if (queue.items.some((i) => i.retrying) && !retryNoticeShown) {
      retryNoticeShown = true
      toast(t('ui.tooManyRequestsRetryingAutomaticallyInAMoment'), 'info')
    }
    // 방금 완료된 항목이 있으면 히스토리 갱신 + 중앙에 표시 (고정 보기 중엔 보기 유지)
    const prevDone = new Set(prev?.items.filter((i) => i.state === 'done').map((i) => i.id))
    const newlyDone = queue.items.find((i) => i.state === 'done' && !prevDone.has(i.id))
    if (newlyDone?.filePath) {
      const pinned = useGenerationStore.getState().viewPinned
      useGenerationStore.setState(
        pinned
          ? { previewPng: null, progress: null }
          : { viewingFilePath: newlyDone.filePath, previewPng: null, progress: null }
      )
      void useGenerationStore.getState().refreshHistory()
    }
    // 큐가 다 끝나면 고정 해제
    const stillActive = queue.items.some((i) => i.state === 'pending' || i.state === 'generating')
    if (!stillActive && useGenerationStore.getState().viewPinned) {
      useGenerationStore.setState({ viewPinned: false })
    }
    // Per-batch (active → drained) completion alert. Old finished items are pruned from the
    // main queue, so sum per-event state transitions over the batch instead of cumulative counts
    const prevActive =
      prev?.items.some((i) => i.state === 'pending' || i.state === 'generating') ?? false
    if (!prevActive && stillActive) {
      batchDone = 0
      batchFailed = 0
      haltReason = undefined
      retryNoticeShown = false // 새 배치 — 재시도 안내 다시 허용
    } else {
      batchDone += doneNow
      batchFailed += failedNow
      if (prevActive && !stillActive && (batchDone + batchFailed > 0 || haltReason)) {
        // 멈춘 이유는 가드가 큐를 세웠을 때만 넘긴다
        if (haltReason) void queueDoneAlert(batchDone, batchFailed, haltReason)
        else void queueDoneAlert(batchDone, batchFailed)
        haltReason = undefined
      }
    }
  })
  // 무료 범위 지킴이가 생성 직전에 막아 큐를 멈춤 — 이유와 함께 멈춘 예약 수를 알린다
  const offHalted = window.nais.on('queue:halted', ({ reason, stopped }) => {
    haltReason = reason
    toast(stopped > 0 ? `${reason} ${t('ui.anlasGuardQueueStopped', stopped)}` : reason, 'error')
  })
  const offProgress = window.nais.on('generation:progress', (e) => {
    useGenerationStore.setState({
      progress: { stepIx: e.stepIx, totalSteps: e.totalSteps },
      ...(e.previewPng ? { previewPng: e.previewPng } : {})
    })
  })
  const offAnlas = window.nais.on('anlas:balance', ({ anlas, tier, usage }) => {
    useGenerationStore.setState({
      anlasBalance: anlas,
      opusUsage: usage ?? null,
      ...(tier ? { subscriptionTier: tier } : {})
    })
    if (tier) void window.nais.invoke('settings:set', { key: 'nai_tier', value: tier })
  })
  const offAccount = window.nais.on('nai:accountChanged', ({ reason, label }) => {
    if (reason === 'rotation') {
      toast(t('ui.v5GaugeDepletedSwitchedToValue', label ?? t('ui.nextAccount')), 'info')
    }
  })
  // The server's usage percentage recharges while idle. Refresh periodically so an
  // exhausted allowance does not remain shown as paid until the next generation.
  const usageRefreshTimer = setInterval(
    () => {
      void useGenerationStore.getState().refreshAnlas()
    },
    5 * 60 * 1000
  )
  // 바이브 인코딩 완료 시 목록 재로드 → 카드의 인코딩 표시 갱신
  const offVibes = window.nais.on('vibes:encoded', () => {
    void useVibesStore.getState().load()
  })
  // 색인이 다 차면 필터 결과를 다시 읽는다 (색인 중엔 아직 안 된 기록이 결과에서 빠져 있다)
  const offSearchIndex = window.nais.on('search:indexProgress', (status) => {
    const state = useGenerationStore.getState()
    const finished = state.searchIndex?.indexing === true && !status.indexing
    useGenerationStore.setState({ searchIndex: status })
    if (finished && hasActiveSearchFilter(state.historyFilter)) void state.refreshHistory()
  })
  return () => {
    offQueue()
    offHalted()
    offProgress()
    offAnlas()
    offAccount()
    clearInterval(usageRefreshTimer)
    offVibes()
    offSearchIndex()
  }
}
