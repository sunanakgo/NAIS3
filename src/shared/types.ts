import type { DanbooruAccountInfo, DanbooruFailure, DanbooruWikiResult } from './danbooru-wiki'

// 메인 프로세스와 렌더러가 공유하는 타입.
// 규칙: 렌더러는 이 타입들로만 메인과 대화한다 (IPC 계약).

import type { UpdateChannel } from './app-version'

export interface CharacterPromptInput {
  prompt: string
  negativePrompt: string
  /** 0~1 정규화 좌표. 미지정 시 NAI의 AI's choice에 맡긴다 */
  center?: { x: number; y: number }
  enabled: boolean
  /** UI 표시용 (라이브러리에서 추가한 경우) — payload에는 들어가지 않음 */
  name?: string
  thumbnail?: string
}

/**
 * UC 프리셋 인덱스 (NAI 웹 실캡처 확정): 0=Heavy, 1=Light, 3=Human Focus, 4=None. 2는 미사용.
 * 실제 병합되는 텍스트는 main/nai/payload.ts의 UC_PRESETS_V45_FULL 참조.
 */
export type UcPresetIndex = 0 | 1 | 2 | 3 | 4

/** i2i/인페인트 소스 — mask가 있으면 인페인트, 없으면 i2i */
export interface SourceImage {
  imageBase64: string
  maskBase64?: string
  strength: number
  noise: number
}

/** 레퍼런스 라이브러리 카드 공통 (바이브/캐릭레퍼) */
export interface VibeItem {
  id: number
  name: string
  thumbnail: string
  enabled: boolean
  strength: number
  infoExtracted: number
  /** 현재 infoExtracted로 인코딩돼 있는지 (아니면 생성 시 2 Anlas 소모) */
  encodedReady: boolean
  /** 현재 infoExtracted 값으로 캐시된 모델 목록 */
  encodedModels?: string[]
  /** 이미지 메타데이터에서 복원 — 원본 이미지가 없어 재인코딩 불가 (캐시된 모델·IE로만 사용) */
  encodedOnly?: boolean
  folderId: number | null
}

/**
 * Precise Reference types as sent in `base_caption`. `costume` is Outfit; the
 * `_mainoutfit` / `_anyoutfit` variants are the V5 "Prefer same outfit" toggle states.
 */
export type CharRefType =
  | 'character'
  | 'character_mainoutfit'
  | 'style'
  | 'character&style'
  | 'character&style_anyoutfit'
  | 'costume'
  | 'delta'

export interface CharRefItem {
  id: number
  name: string
  thumbnail: string
  enabled: boolean
  refType: CharRefType
  strength: number
  fidelity: number
  folderId: number | null
}

/** 경로/드롭 이미지로 레퍼런스 추가 요청 (vibes:addFrom · crefs:addFrom 공용) */
export interface RefAddFromRequest {
  folderId: number | null
  /** 앱이 보여 주는 이미지 경로 — 메인에서 저장 폴더/라이브러리/메모리 이미지인지 검증 */
  filePaths?: string[]
  /** 외부에서 드롭한 파일 (data URL 또는 base64) */
  images?: { name: string; base64: string }[]
}

export interface GenerationRequest {
  prompt: string
  /** Optional NAIS2-style split prompt parts. prompt is still the merged send text. */
  promptParts?: PromptParts
  negativePrompt: string
  model: string
  width: number
  height: number
  steps: number
  cfgScale: number
  cfgRescale: number
  sampler: string
  noiseSchedule: string
  seed: number
  variety: boolean
  qualityToggle: boolean
  /** V5 native alpha background generation. */
  transparentBackground?: boolean
  ucPreset: UcPresetIndex
  characterPrompts: CharacterPromptInput[]
  useCoords: boolean
  /** i2i/인페인트 강도·노이즈 (소스가 있을 때 사용) */
  i2iStrength?: number
  i2iNoise?: number
  /** i2i/인페인트 모드일 때만. 바이브/캐릭레퍼는 생성 시 메인이 DB에서 enabled 항목을 읽는다 */
  source?: SourceImage
  /** 씬 생성이면 씬 id (저장 시 images.scene_id 연결) */
  sceneId?: number
  /** 지정 시 enabled 대신 이 바이브들 사용 (출연 예약 — id 참조, [] = 바이브 없이) */
  vibeIds?: number[]
  /** 지정 시 enabled 대신 이 캐릭레퍼들 사용 (출연 예약 — id 참조, [] = 레퍼 없이) */
  charRefIds?: number[]
}

export interface PromptParts {
  base: string
  additional: string
  detail: string
}

export type QueueItemState = 'pending' | 'generating' | 'done' | 'failed' | 'cancelled'

export interface SceneReservation {
  sceneId: number
  /** Empty string means the sidebar cast. */
  castId: string
}

export interface QueueItem {
  id: string
  state: QueueItemState
  request: GenerationRequest
  /** Only reservation handoffs carry this; ad-hoc generations must not restore reservations. */
  reservation?: SceneReservation
  error?: string
  /** 생성 완료 시 저장된 이미지 파일 경로 */
  filePath?: string
  /** 전이성 오류(429/5xx 등)로 백오프 대기 중 — state는 'generating' 유지, UI 안내용 */
  retrying?: boolean
}

export interface QueueStatus {
  items: QueueItem[]
  running: boolean
  /** 일시정지 — 생성 중인 장은 끝까지 가고 다음 장을 시작하지 않는다. 남은 일이 없으면 풀린다 */
  paused: boolean
  delayMs: number
}

/** prompt: the system can still ask; denied: only its settings can allow notifications */
export type NotifyPermission = 'granted' | 'prompt' | 'denied'

/** Anlas 가드가 요청을 막아 큐를 멈춤 — reason은 사용자에게 보일 이유, stopped는 함께 멈춘 대기 항목 수 */
export interface QueueHalt {
  reason: string
  stopped: number
}

export interface GenerationDelayRandomization {
  enabled: boolean
  minusMs: number
  plusMs: number
}

export interface OpusUsageStatus {
  /** Remaining rechargeable allowance percentage. May exceed 100 during boosts. */
  percent: number
  /** True once the allowance is exhausted and V5 falls back to Anlas. */
  isNegative: boolean
  /**
   * Seconds per +1% (the refill period, not a countdown). 0 while the refill is paused,
   * which the server reports at or above 100%.
   */
  timeUntilNextPercent: number
  /** Extra Usage bought with boosts, spent after the regular allowance (0–400). */
  purchasedPercent?: number
}

export interface SubscriptionInfo {
  tier: 'paper' | 'tablet' | 'scroll' | 'opus'
  anlasFixed: number
  anlasPurchased: number
  usage?: OpusUsageStatus
  /** 유료 구독이 만료됨 — tier는 paper로 내려가고 V5 게이지도 쓸 수 없다 */
  expired?: boolean
}

/**
 * 저장된 NAI 토큰을 지금 쓸 수 없는 이유.
 * keychain = OS 키체인이 잠겨 해독할 수 없음 (잠금을 풀고 재시작하면 돌아온다),
 * corrupt = 해독은 되지만 내용이 손상됨 (삭제 후 다시 등록해야 한다).
 */
export type NaiTokenStoreLockReason = 'keychain' | 'corrupt'

/** 렌더러에 노출되는 NAI 계정 메타. 실제 토큰은 명시적으로 공개할 때만 전달한다. */
export interface NaiAccountInfo {
  id: string
  label: string
  prefix: string
  suffix: string
  length: number
  active: boolean
  tier: SubscriptionInfo['tier'] | null
  anlas: number | null
  usage?: OpusUsageStatus
}

/** 캐릭터 카드 (단일 리스트 모델 — 카드가 직접 생성 포함 여부·위치를 가짐) */
export interface CharacterCard {
  id: number
  name: string
  prompt: string
  negativePrompt: string
  /** webp 썸네일 base64, 없으면 '' */
  thumbnail: string
  enabled: boolean
  center: { x: number; y: number }
  folderId: number | null
}

/** 폴더 행 (캐릭터/조각 공용 리스트 모델) */
export interface ListFolder {
  id: number
  name: string
  collapsed: boolean
  /** 구분용 색 (hex). null = 기본 (틴트 없음) */
  color: string | null
}
export type CharacterFolder = ListFolder

/** 무채색 테마에 어울리는 채도 낮은 폴더 색 프리셋 */
export const FOLDER_COLORS = [
  '#c47a72', // red
  '#c9a34f', // amber
  '#6f9e78', // green
  '#6a9e9e', // teal
  '#7089b5', // blue
  '#9080b5', // purple
  '#b57a9e', // pink
  '#8a8a90' // gray
] as const

export type CharacterCardPatch = Partial<
  Pick<CharacterCard, 'name' | 'prompt' | 'negativePrompt' | 'enabled' | 'center'>
>

/** 리스트 전체 순서 (폴더 행 + 카드 행). 카드의 폴더 소속은 이 순서에서 파생된다 */
export type CharacterOrderEntry = { type: 'folder' | 'char'; id: number }

/** 조각 프롬프트 — content는 줄 단위 와일드카드 (빈 줄·# 주석은 치환 시 제외) */
export interface Fragment {
  id: number
  name: string
  content: string
  folderId: number | null
}

export interface HistoryItem {
  id: number
  filePath: string
  /** Stored webp thumbnail URL (nais-image protocol, or a data URL in the browser runtime); '' if none */
  thumbnailUrl: string
  kind: string
  seed: number | null
  createdAt: string
}

/** 디렉터 툴 (augment-image req_type) */
/** 디렉터 로컬 툴(API 없음) 결과의 히스토리 kind */
export type LocalEditKind = 'mosaic' | 'pixelate'

export type DirectorMethod =
  | 'bg-removal'
  | 'lineart'
  | 'sketch'
  | 'colorize'
  | 'emotion'
  | 'declutter'
  | 'declutter-keep-bubbles'

/** 표정 변경 감정 목록 (웹 번들 확정) */
export const EMOTIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'scared',
  'surprised',
  'shy',
  'disgusted',
  'smug',
  'bored',
  'laughing',
  'irritated',
  'aroused',
  'embarrassed',
  'worried',
  'love',
  'determined',
  'hurt',
  'playful'
] as const

/** 무료 배경 제거(HF Space) — primary: BRIA RMBG 2.0, fallback: anime-remove-background */
export type FreeBgRemovalSpace = 'primary' | 'fallback'

/** 무료 배경 제거 진행 상태 — position은 Space 대기열 순번(알 때만) */
export interface FreeBgRemovalProgress {
  space: FreeBgRemovalSpace
  stage: 'connecting' | 'queued' | 'processing'
  position?: number
}

/** 무료 배경 제거 시도 하나의 실패 사유 — 모든 Space가 실패하면 시도마다 하나씩 */
export interface FreeBgRemovalAttempt {
  spaceId: string
  reason: 'timeout' | 'error'
  message: string
}

/** 작가 태그 분석 결과 한 줄 — label은 `artist:이름`, score는 0~1 유사도 */
export interface ArtistTag {
  label: string
  score: number
}

/** NAI PNG에서 읽은 이미지 메타데이터 (정규화) */
export interface ImageMetadata {
  prompt: string
  promptParts?: PromptParts & { negative?: string; inpainting?: string }
  negativePrompt: string
  seed?: number
  steps?: number
  cfgScale?: number
  cfgRescale?: number
  sampler?: string
  noiseSchedule?: string
  width?: number
  height?: number
  /** Source 청크 (모델명 등, 표시용) */
  model?: string
  /** 저장된 요청의 NAI API 모델 id (DB payload가 있을 때만) — 재생성용 */
  modelId?: string
  /** 저장된 요청의 action (DB payload가 있을 때만) — i2i·인페인트 결과는 txt2img로 재생성할 수 없다 */
  generationAction?: 'generate' | 'img2img' | 'infill'
  /** V5 투명 배경 요청 여부 (요청의 straight_alpha) — 없으면 프롬프트 태그로 추정 */
  transparentBackground?: boolean
  software?: string
  variety?: boolean
  useCoords?: boolean
  /** 병합 최종본 기준 — 있으면 적용 시 프롬프트/네거티브에서 프리셋을 벗겨 재병합 */
  qualityToggle?: boolean
  ucPreset?: number
  characterPrompts?: { prompt: string; negativePrompt: string; center?: { x: number; y: number } }[]
  /** 생성에 쓰인 바이브 트랜스퍼 (인코딩만 있고 원본 이미지는 없다) */
  vibes?: MetadataVibe[]
  /** vibes가 인코딩된 모델의 API id. 모르면 undefined */
  vibeModel?: string
}

/** 이미지 메타데이터에서 읽은 바이브 한 장 */
export interface MetadataVibe {
  /** 인코딩된 바이브 (base64). 메타데이터에 인코딩이 없으면 undefined — 복원 불가 */
  encoded?: string
  strength: number
  /** 메타데이터에 information extracted가 있을 때만 */
  informationExtracted?: number
}

/** 씬 프리셋 (씬들의 그룹) */
export interface ScenePreset {
  id: number
  name: string
  /** 새 씬 기본 해상도 (null = 832×1216) */
  defaultWidth: number | null
  defaultHeight: number | null
  /** 바인드된 캐릭터 카드 id들 — 이 프리셋 생성 시 사이드바 대신 이 캐릭터들로 교체 (null = 바인드 없음) */
  characterIds: number[] | null
}

/** 프리셋에 함께 저장되는 생성 파라미터 (시드·캐릭터는 제외) */
export type PresetParams = Partial<
  Pick<
    GenerationRequest,
    | 'model'
    | 'width'
    | 'height'
    | 'steps'
    | 'cfgScale'
    | 'cfgRescale'
    | 'sampler'
    | 'noiseSchedule'
    | 'variety'
    | 'qualityToggle'
    | 'ucPreset'
  >
>

/** 프롬프트 프리셋 (기본 프롬프트+네거티브+파라미터 저장) */
export interface PromptPreset {
  id: number
  name: string
  prompt: string
  negativePrompt: string
  /** 스텝·CFG 등 — 프리셋 전환 시 함께 복원 (구버전 프리셋은 null) */
  params: PresetParams | null
  /** 3분할 조각 — 실질 분할일 때만 저장 (null = 병합 프롬프트만) */
  promptParts: PromptParts | null
}

/** 씬 (미리 저장한 프롬프트+해상도. 예약 수만큼 생성) */
/**
 * 출연(Cast) — 씬 예약에 붙는 캐릭터/레퍼런스 구성.
 * 예약이 "누구로 뽑을지"를 기억하므로 예약 수 = 생성 수가 항상 성립한다.
 */
export interface SceneCast {
  id: string
  name: string
  /** 예약 배지 색 (hex) — 사이드바 예약(빨강)과 구분되는 출연 고유색 */
  color: string
  /** 캐릭터 카드 id들 (여러 명 = 한 장에 함께) */
  characterIds: number[]
  charRefIds: number[]
  vibeIds: number[]
}

export interface Scene {
  id: number
  presetId: number
  name: string
  prompt: string
  negativePrompt: string
  width: number
  height: number
  /** 총 예약 수 (출연별 합계 — 카드 배지 표시용) */
  reserveCount: number
  /** 출연별 예약 내역 — 키는 출연 id ('' = 사이드바 설정) */
  reserves: Record<string, number>
  /** Card thumbnail URL — the top favorite if any, otherwise the newest image ('' if none) */
  thumbnailUrl: string
  /** 썸네일 원본 파일 경로 (카드에 풀해상도로 선명하게 표시. 없으면 '') */
  thumbnailPath: string
  /** 이 씬으로 생성된 이미지 수 */
  imageCount: number
  /** 즐겨찾기 보유 여부 — 카드 낙관적 썸네일 교체 억제용 (즐겨찾기가 썸네일 고정) */
  hasFavorite: boolean
}

/** 씬 상세의 생성 이미지 (페이지네이션 단위) */
export interface SceneImage {
  id: number
  filePath: string
  /** Stored webp / Android thumbnail URL ('' if none) */
  thumbnailUrl: string
  seed: number | null
  favorite: boolean
}

/** 라이브러리 — 사용자가 직접 모아두는 큐레이션 이미지 (원본은 앱 내부 복사본) */
export interface LibraryImage {
  id: number
  name: string
  filePath: string
  /** Stored webp thumbnail URL ('' if none) */
  thumbnailUrl: string
  width: number | null
  height: number | null
  stackId: number | null
  /** 소속 스택 이름 — 모든 스택을 포함한 검색 결과에만 채운다 */
  stackName?: string | null
}

/** 라이브러리 스택(그룹) — 카드 여러 장을 묶어 보관 */
export interface LibraryStack {
  id: number
  name: string
  count: number
  /** Thumbnail URL of the stack's newest image ('' if none) */
  coverUrl: string
}

/** 검색 필터의 생성 종류 묶음. director = 디렉터 툴과 로컬 편집(모자이크·픽셀화) 전체 */
export type SearchKindGroup = 't2i' | 'i2i' | 'inpaint' | 'upscale' | 'scene' | 'director'

/** 히스토리·라이브러리 공용 검색 필터. 비어 있으면 기존 목록 쿼리를 그대로 쓴다 */
export interface ImageSearchFilter {
  /** 자유 검색어 — 프롬프트·작가·캐릭터·파일명, 인라인 토큰(artist:, char:, seed:, model:, kind:, -제외) */
  query?: string
  /** 작가 태그 (모두 포함 — AND) */
  artists?: string[]
  /** 캐릭터 키워드 (모두 포함 — AND) */
  characters?: string[]
  /** 정규화 모델 id (하나라도 — OR) */
  models?: string[]
  /** 정확히 일치하는 시드 */
  seed?: number | null
  /** 생성 종류 (하나라도 — OR) */
  kinds?: SearchKindGroup[]
  /** 로컬 날짜 경계를 UTC 'YYYY-MM-DD HH:MM:SS'로 바꾼 하한·상한 (포함) */
  dateFromUtc?: string | null
  dateToUtc?: string | null
  /** 히스토리 전용: 즐겨찾기만 */
  favoritesOnly?: boolean
}

export interface SearchFacetCount {
  value: string
  count: number
}

/** 필터 팝오버의 선택지 — 색인된 이미지에 실제로 있는 값과 그 수 */
export interface SearchFacets {
  models: SearchFacetCount[]
  kinds: SearchFacetCount[]
  topArtists: SearchFacetCount[]
}

/** 검색 색인 백필 상태 — indexed/total은 히스토리와 라이브러리를 합친 수 */
export interface SearchIndexStatus {
  indexing: boolean
  indexed: number
  total: number
}

/**
 * 앱이 데이터 폴더 안에 스스로 남긴 DB 백업의 출처.
 * upgrade-original = 업데이트 직전 원본 복사본(upgrade-backups/), upgrade = 업데이트 직전 스냅샷,
 * import = 백업 가져오기 직전, restore = 백업으로 되돌리기 직전, auto = 주기 스냅샷
 */
export type RecoverableBackupKind =
  'upgrade-original' | 'upgrade' | 'import' | 'restore' | 'auto' | 'nightly'

/** 사용자가 만든 데이터 수. 새 DB가 미리 넣는 폴더·씬 프리셋·손대지 않은 기본 조각은 세지 않는다 */
export interface WorkspaceCounts {
  characters: number
  fragments: number
  promptPresets: number
  scenes: number
  /** 생성 기록 (images) */
  history: number
  library: number
  vibes: number
  characterReferences: number
}

export interface RecoverableBackup {
  /** 데이터 폴더 기준 상대 경로 — 메인은 복원할 때 이 값으로 목록을 다시 찾는다 */
  id: string
  kind: RecoverableBackupKind
  /** 백업 파일을 쓴 시각 (ms) */
  createdAt: number
  /** 백업의 DB 스키마 버전 — 지금보다 낮으면 복원 후 다음 시작에서 업그레이드한다 */
  schemaVersion: number
  counts: WorkspaceCounts
  /** 지금 작업 공간보다 데이터가 많은지 */
  hasMoreThanCurrent: boolean
}

/** IPC invoke 채널 계약: 채널명 → (요청, 응답) */
export interface IpcInvokeMap {
  'db:status': { req: void; res: { version: number; path: string } }
  /** 앱 버전 */
  'app:version': { req: void; res: { version: string } }
  'nai:verifyToken': {
    req: { token: string }
    res: { valid: boolean; subscription?: SubscriptionInfo; error?: string }
  }
  'nai:setToken': {
    req: { token: string }
    res: { valid: boolean; subscription?: SubscriptionInfo; error?: string }
  }
  /**
   * locked = 저장된 토큰이 있지만 지금은 읽을 수 없어 변경을 거부함, lockReason = 그 이유
   * (locked가 false면 null)
   */
  'nai:tokenStatus': {
    req: void
    res: {
      hasToken: boolean
      prefix: string
      length: number
      locked: boolean
      lockReason: NaiTokenStoreLockReason | null
      /** OS 키체인 암호화를 쓸 수 없어 새로 저장하는 토큰이 base64 평문으로 저장됨 */
      plaintextStorage: boolean
    }
  }
  'nai:revealToken': { req: void; res: { token: string | null } }
  'nai:deleteToken': { req: void; res: void }
  /** 암호화 저장된 NAI 계정 목록과 각 계정의 현재 구독 상태 */
  'nai:listAccounts': {
    req: void
    res: {
      accounts: NaiAccountInfo[]
      activeId: string | null
      locked: boolean
      lockReason: NaiTokenStoreLockReason | null
      /** OS 키체인 암호화를 쓸 수 없어 새로 저장하는 토큰이 base64 평문으로 저장됨 */
      plaintextStorage: boolean
    }
  }
  'nai:addAccount': {
    req: { token: string; label?: string }
    res: {
      valid: boolean
      accountId?: string
      /** 저장된 계정 이름 — 잔액까지 묻는 nai:listAccounts 없이 바로 보여 줄 수 있게 */
      label?: string
      subscription?: SubscriptionInfo
      error?: string
    }
  }
  'nai:setActiveAccount': {
    req: { id: string }
    res: {
      active: boolean
      anlas: number | null
      tier: SubscriptionInfo['tier'] | null
      usage?: OpusUsageStatus
    }
  }
  'nai:revealAccountToken': { req: { id: string }; res: { token: string | null } }
  /**
   * locked = 저장된 토큰을 읽을 수 없어 지우지 않음 (activeId: null이 "활성 계정 없음"과 구분되도록).
   * 잠긴 값은 nai:deleteToken으로만 지운다
   */
  'nai:deleteAccount': {
    req: { id: string }
    res: {
      activeId: string | null
      locked: boolean
      lockReason: NaiTokenStoreLockReason | null
    }
  }
  /** 잔액 조회 (스냅샷 로그에도 기록) */
  'nai:balance': {
    req: void
    res: {
      anlas: number | null
      tier: SubscriptionInfo['tier'] | null
      usage?: OpusUsageStatus
    }
  }
  'nai:anlasUsage': { req: void; res: { today: number; week: number } }
  'scenes:enqueueReserved': {
    req: { casts: { castId: string; request: GenerationRequest }[]; seedLocked: boolean }
    /** blocked: Anlas 가드가 예약 전에 막은 이유 (ids는 빈 배열) */
    res: { ids: string[]; blocked?: string }
  }
  'queue:enqueue': {
    req: {
      request: GenerationRequest
      count: number
      /** When provided, each queue item independently samples one candidate. */
      randomCharacterPrompts?: CharacterPromptInput[]
    }
    /** blocked: Anlas 가드가 예약 전에 막은 이유 (ids는 빈 배열) */
    res: { ids: string[]; blocked?: string }
  }
  'queue:cancel': { req: { ids: string[] }; res: void }
  'queue:setPaused': { req: { paused: boolean }; res: void }
  /** 대기 중인 항목을 ids 순서로 — 이미 시작했거나 끝난 항목의 id는 무시한다 */
  'queue:reorder': { req: { ids: string[] }; res: void }
  'queue:status': { req: void; res: QueueStatus }
  /** filter가 있으면 일치하는 기록만 — total은 일치 수, unfilteredTotal은 전체 기록 수 */
  'images:list': {
    req: { limit: number; offset: number; filter?: ImageSearchFilter }
    res: { items: HistoryItem[]; total: number; unfilteredTotal: number }
  }
  /** 필터 팝오버 선택지 (모델·종류·자주 쓴 작가) */
  'search:facets': { req: { scope: 'history' | 'library' }; res: SearchFacets }
  'search:indexStatus': { req: void; res: SearchIndexStatus }
  'images:payload': { req: { id: number }; res: { payloadJson: string | null } }
  'settings:get': { req: { key: string }; res: { value: string | null } }
  'settings:set': { req: { key: string; value: string }; res: void }
  'window:control': { req: { action: 'minimize' | 'maximize' | 'close' }; res: void }
  /** 리사이즈 시 노출되는 네이티브 창 배경색 (테마 전환 시 갱신) */
  'window:setBackground': { req: { color: string }; res: void }
  /** 앱 화면 배율 (1 = 100%) */
  'window:getZoom': { req: void; res: { factor: number } }
  /** 단축키와 같은 단계로 확대·축소하거나 100%로 되돌린다 */
  'window:zoom': { req: { command: 'in' | 'out' | 'reset' }; res: { factor: number } }
  'chars:list': { req: void; res: { folders: CharacterFolder[]; items: CharacterCard[] } }
  'chars:create': { req: { name: string; folderId: number | null }; res: { id: number } }
  'chars:update': { req: { id: number; patch: CharacterCardPatch }; res: void }
  'chars:delete': { req: { id: number }; res: void }
  'chars:duplicate': { req: { id: number }; res: { id: number } }
  /** 네이티브 파일 선택 → sharp 리사이즈 → BLOB 저장. 취소 시 thumbnail null */
  'chars:pickThumbnail': { req: { id: number }; res: { thumbnail: string | null } }
  'chars:clearThumbnail': { req: { id: number }; res: void }
  'chars:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'chars:folderCreate': { req: { name: string }; res: { id: number } }
  'chars:folderRename': { req: { id: number; name: string }; res: void }
  'chars:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'chars:folderColor': { req: { id: number; color: string | null }; res: void }
  /** 폴더 삭제 — 소속 카드는 미분류로 이동 */
  'chars:folderDelete': { req: { id: number }; res: void }
  'frags:list': { req: void; res: { folders: ListFolder[]; items: Fragment[] } }
  'frags:create': { req: { name: string; folderId: number | null }; res: { id: number } }
  'frags:update': {
    req: { id: number; patch: { name?: string; content?: string } }
    res: void
  }
  'frags:delete': { req: { id: number }; res: void }
  'frags:duplicate': { req: { id: number }; res: { id: number | null } }
  'frags:importTxt': { req: void; res: { count: number } }
  'frags:exportTxt': { req: { id: number }; res: { saved: boolean } }
  /** 조각 전체를 ZIP으로 내보내기 (공유/백업) */
  'frags:exportAll': { req: void; res: { count: number } }
  /** 순차 선택(<*이름>) 카운터 전체 리셋 — 다시 처음 줄부터 (NAIS2 기능) */
  'frags:resetSequential': { req: void; res: void }
  'frags:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'frags:folderCreate': { req: { name: string }; res: { id: number } }
  'frags:folderRename': { req: { id: number; name: string }; res: void }
  'frags:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'frags:folderColor': { req: { id: number; color: string | null }; res: void }
  'frags:folderDelete': { req: { id: number }; res: void }
  'tags:search': {
    req: { query: string; limit?: number; exact?: boolean }
    res: { items: { tag: string; count: number; type: string; rank: number }[] }
  }
  /** 단부루 계정 (태그 위키 툴팁) — API 키는 렌더러로 돌려주지 않는다 */
  'danbooru:getAccount': { req: void; res: { account: DanbooruAccountInfo | null } }
  /** 숫자 ID(사용자가 넣은 문자열 그대로)로 이름을 받아 /profile.json으로 확인한 뒤에만 저장 */
  'danbooru:setAccount': {
    req: { userId: string; apiKey: string }
    res: { account: DanbooruAccountInfo } | DanbooruFailure
  }
  'danbooru:clearAccount': { req: void; res: void }
  /** 태그 하나의 위키 요약 (+ 앱 언어 번역) */
  'danbooru:wiki': { req: { tag: string; refresh?: boolean }; res: DanbooruWikiResult }
  /** 대기 중인(또는 지정한 태그의) 위키 조회를 취소 */
  'danbooru:cancelWiki': { req: { tag?: string } | void; res: void }
  /** 모델별 토큰 카운트 (V5=Qwen 3.5, 이전 모델=T5) */
  'tokens:count': { req: { texts: string[]; model: string }; res: { counts: number[] } }
  /** 히스토리 이미지를 i2i/인페인트 소스로 읽기 */
  'images:readForSource': {
    req: { filePath: string }
    res: { base64: string; width: number; height: number } | { error: string }
  }
  /** 파일 탐색기에서 해당 파일 위치 열기 (파일 선택 상태로) */
  'images:showInFolder': { req: { filePath: string }; res: void }
  /** 다른 이름으로 저장 — 파일 저장 다이얼로그로 복사 */
  'images:saveAs': { req: { filePath: string }; res: { saved: boolean } }
  /** 편집기(모자이크 등)의 결과 base64 PNG를 곧바로 원하는 위치에 저장 — 적용/저장 단계 없이 바로 내려받기 */
  'images:saveBase64As': { req: { base64: string; defaultName?: string }; res: { saved: boolean } }
  /** 이미지를 클립보드로 복사 */
  'images:copy': { req: { filePath: string }; res: { copied: boolean } }
  /** 저장 폴더: 현재 경로 조회 / 폴더 선택 / 기본값으로 초기화 */
  /** target 생략 = main(메인 모드). 'scene' = 씬 모드 저장 폴더 */
  'settings:getSaveDir': {
    req: { target?: 'main' | 'scene' } | void
    res: { dir: string; isDefault: boolean }
  }
  'settings:pickSaveDir': { req: { target?: 'main' | 'scene' } | void; res: { dir: string | null } }
  'settings:resetSaveDir': { req: { target?: 'main' | 'scene' } | void; res: { dir: string } }
  /** 생성 지연 시간(ms)과 랜덤 범위 설정 — 큐에 즉시 반영 + 영속 */
  'gen:setDelay': { req: { ms: number; randomization?: GenerationDelayRandomization }; res: void }
  /** 큐 완료 네이티브 알림 (창이 포커스 없을 때만 표시) */
  'notify:done': {
    /** stopped: 큐가 Anlas 가드로 멈춘 이유 */
    req: { done: number; failed: number; stopped?: string }
    res: void
  }
  /** Whether the completion notification can appear; denied: only the system settings allow it */
  'notify:permission': { req: void; res: { state: NotifyPermission } }
  /** Asks to allow notifications where the system can still ask (Android 13+) */
  'notify:requestPermission': { req: void; res: { state: NotifyPermission } }
  /** Opens the system's notification settings for the app (Android) */
  'notify:openSettings': { req: void; res: void }
  /** 디렉터 툴 실행 — 결과를 히스토리에 저장하고 파일 경로 + 결과 base64 반환 */
  'director:run': {
    req: { method: DirectorMethod; imageBase64: string; prompt?: string; defry?: number }
    res: { filePath: string; base64: string } | { error: string }
  }
  /** V5 Curated 업스케일 (2x) — 결과를 히스토리에 저장하고 파일 경로 + 결과 base64 반환 */
  'images:upscale': {
    req: { imageBase64: string }
    res: { filePath: string; base64: string } | { error: string }
  }
  /**
   * 무료 배경 제거 — 이미지를 공개 Hugging Face Space로 보내 처리 (Anlas 없음, 인터넷 필요).
   * 결과를 히스토리에 저장하고 파일 경로 + 결과 base64 반환. 진행은 images:removeBackgroundFreeProgress
   */
  'images:removeBackgroundFree': {
    req: { imageBase64: string }
    res: { filePath: string; base64: string } | { error: string }
  }
  /** 렌더러 로컬 편집 결과(base64 PNG)를 히스토리에 저장 — 모자이크 등 API 없는 디렉터 로컬 툴용 */
  'images:saveLocal': {
    req: { base64: string; kind: LocalEditKind }
    res: { filePath: string } | { error: string }
  }
  /** 이미지 메타데이터 읽기 (filePath는 우리 파일, base64는 외부 드롭). PNG tEXt→DB→stealth */
  'images:readMetadata': {
    req: { filePath?: string; base64?: string }
    res: { meta: ImageMetadata } | { error: string }
  }
  /** 작가 태그 분석 — Kaloscope 스타일 분류기(HF Space)로 artist: 태그 추출 (인터넷 필요) */
  'images:analyzeArtists': {
    req: { filePath?: string; base64?: string }
    res: { tags: ArtistTag[] } | { error: string }
  }
  'scenePresets:list': { req: void; res: { items: ScenePreset[] } }
  'scenePresets:create': { req: { name: string }; res: { id: number } }
  'scenePresets:rename': { req: { id: number; name: string }; res: void }
  'scenePresets:delete': { req: { id: number }; res: void }
  'scenePresets:reorder': { req: { ids: number[] }; res: void }
  /** 프리셋의 새 씬 기본 해상도 (N3) */
  'scenePresets:setDefaultResolution': {
    req: { id: number; width: number; height: number }
    res: void
  }
  /** 프리셋 캐릭터 바인드 — null = 해제 (사이드바 캐릭터 사용) */
  'scenePresets:setCharacters': {
    req: { id: number; characterIds: number[] | null }
    res: void
  }
  'promptPresets:reorder': { req: { ids: number[] }; res: void }
  'promptPresets:list': { req: void; res: { items: PromptPreset[] } }
  'promptPresets:create': {
    req: { name: string; prompt: string; negativePrompt: string; params?: PresetParams }
    res: { id: number }
  }
  'promptPresets:update': {
    req: {
      id: number
      patch: Partial<
        Pick<PromptPreset, 'name' | 'prompt' | 'negativePrompt' | 'params' | 'promptParts'>
      >
    }
    res: void
  }
  'promptPresets:delete': { req: { id: number }; res: void }
  /** 프리셋 복제 — 내용 전체 복사, 이름에 복제 표시, 목록 끝에 추가. 원본이 없으면 id 0 */
  'promptPresets:duplicate': { req: { id: number }; res: { id: number } }
  /** 업데이트 다운로드 시작 (완료 시 자동 설치/재시작). 나이틀리면 먼저 DB를 백업한다 */
  'update:start': { req: void; res: void }
  /** 업데이트 채널 — 저장값이 없으면 실행 중인 빌드가 정식인지 나이틀리인지로 정한다 */
  'update:getChannel': { req: void; res: { channel: UpdateChannel } }
  /** 채널을 저장하고 그 채널로 바로 다시 확인한다 */
  'update:setChannel': { req: { channel: UpdateChannel }; res: void }
  /** 전체 데이터 .nais 내보내기 (저장 다이얼로그) */
  'backup:export': {
    req: void
    /** path: 앱이 위치를 정해 저장했을 때(Android) 파일 관리자에 보이는 그 파일의 위치 */
    res: { saved: boolean; skippedFiles?: number; error?: string; path?: string }
  }
  /** 이전 NAIS3 버전에서 읽을 수 있는 JSON 내보내기 */
  'backup:exportLegacy': {
    req: void
    res: { saved: boolean; error?: string }
  }
  /** .nais/NAIS3 JSON/NAIS2 JSON 가져오기. summary=사람이 읽는 결과 */
  'backup:import': {
    req: void
    res: { summary: string; needsPromptReload: boolean } | { error: string } | { canceled: true }
  }
  /** 데이터가 남은 앱 내부 백업 (최신순) + 지금 작업 공간의 데이터 수 */
  'backup:listRecoverable': {
    req: void
    res: { items: RecoverableBackup[]; current: WorkspaceCounts } | { error: string }
  }
  /** 작업 공간이 비었는데 데이터가 남은 백업이 있고 그 알림을 아직 닫지 않았으면 그 백업 */
  'backup:recoveryNotice': { req: void; res: { backup: RecoverableBackup | null } }
  /** 이 백업의 알림을 다시 띄우지 않는다 (더 새 백업이 생기면 다시 알린다) */
  'backup:dismissRecoveryNotice': { req: { id: string }; res: void }
  /** 앱 내부 백업으로 작업 공간 전체를 되돌린다. 성공하면 앱이 곧 다시 시작된다 */
  'backup:restore': { req: { id: string }; res: { restarting: true } | { error: string } }
  /** 특정 프리셋의 씬 목록 */
  'scenes:list': { req: { presetId: number }; res: { items: Scene[] } }
  'scenes:create': { req: { presetId: number; name: string }; res: { id: number } }
  'scenes:get': { req: { id: number }; res: { scene: Scene | null } }
  'scenes:update': {
    req: {
      id: number
      patch: Partial<
        Pick<Scene, 'name' | 'prompt' | 'negativePrompt' | 'width' | 'height' | 'reserveCount'>
      >
    }
    res: void
  }
  'scenes:duplicate': { req: { id: number }; res: { id: number } }
  'scenes:delete': { req: { id: number }; res: void }
  'scenes:reorder': { req: { ids: number[] }; res: void }
  /** 예약: 전체 취소(count=0 등 절대값 설정 — 출연 내역도 함께 초기화) */
  'scenes:setReserveAll': { req: { presetId: number; count: number }; res: void }
  /** 예약: 전체 씬의 해당 출연 예약을 delta만큼 증감 (최소 0). castId '' = 사이드바 */
  'scenes:adjustReserveAll': { req: { presetId: number; castId: string; delta: number }; res: void }
  /** 씬 하나의 출연별 예약 내역 설정 (합계는 메인이 계산) */
  'scenes:setReserves': { req: { id: number; reserves: Record<string, number> }; res: void }
  /** 모든 프리셋의 예약 총합 — 좌측 "씬 생성 n장" 표시용 */
  'scenes:reservedTotal': { req: void; res: { total: number } }
  /** 편집 모드 일괄 작업 (선택 씬 대상) */
  'scenes:bulkMove': { req: { ids: number[]; presetId: number }; res: void }
  'scenes:bulkDelete': { req: { ids: number[] }; res: void }
  'scenes:bulkSetResolution': { req: { ids: number[]; width: number; height: number }; res: void }
  /** 선택 씬들의 해당 출연 예약을 delta만큼 증감 (최소 0). castId '' = 사이드바 */
  'scenes:bulkAdjustReserve': { req: { ids: number[]; castId: string; delta: number }; res: void }
  'scenes:bulkClearFavorites': { req: { ids: number[] }; res: void }
  'scenes:bulkClearImages': { req: { ids: number[] }; res: { deleted: number } }
  'scenes:bulkExportZip': { req: { ids: number[] }; res: { count: number } }
  /** 씬 상세 이미지 페이지네이션 (수만 장 대비) */
  'scenes:images': {
    req: { sceneId: number; limit: number; offset: number; favoritesOnly?: boolean }
    res: { items: SceneImage[]; total: number }
  }
  /** 씬의 즐겨찾기 제외 전체 삭제 (파일 포함) */
  'scenes:deleteNonFavorites': { req: { sceneId: number }; res: { deleted: number } }
  'images:setFavorite': { req: { id: number; favorite: boolean }; res: void }
  /** 이미지 삭제 — deleteFile=true면 파일까지(씬 상세), 아니면 기록만(히스토리, 파일 보존) */
  'images:delete': { req: { id: number; deleteFile?: boolean }; res: void }
  /** 히스토리 전체 비우기 (레코드+파일, 씬 이미지 포함) */
  'images:clearAll': { req: void; res: { count: number } }
  /** 씬 이미지 폴더 열기 (NAIS3_scene/<프리셋>/<씬>) */
  'scenes:openFolder': { req: { sceneId: number }; res: { ok: boolean } }
  /** 씬 JSON 내보내기/불러오기 (파일 다이얼로그, 활성 프리셋 기준) */
  'scenes:exportJson': { req: { presetId: number }; res: { saved: boolean } }
  'scenes:importJson': {
    req: { presetId: number }
    /** unrecognized = 알 수 없는 JSON 형식, canceled = 파일을 고르지 않음 */
    res: { count: number; unrecognized?: boolean; canceled?: boolean }
  }
  /** 즐겨찾기 이미지 또는 각 씬 최상단 이미지를 ZIP으로 (파일 다이얼로그) */
  /** 활성 프리셋 ZIP 내보내기 (NAIS2 방식 — 씬별 즐겨찾기 전부, 없으면 최상단 1장) */
  'scenes:exportZip': { req: { presetId: number }; res: { count: number } }
  'vibes:list': { req: void; res: { folders: ListFolder[]; items: VibeItem[] } }
  /** 파일 다이얼로그(다중)로 추가 */
  'vibes:add': { req: { folderId: number | null }; res: { count: number } }
  /**
   * 앱 안 이미지 경로(히스토리·라이브러리·씬) 또는 외부 드롭(base64)으로 추가.
   * failed = 허용되지 않은 경로·읽기 실패·PNG/JPEG/WebP가 아닌 항목 수
   */
  'vibes:addFrom': {
    req: RefAddFromRequest
    res: { count: number; failed: number }
  }
  'vibes:update': {
    req: {
      id: number
      patch: Partial<Pick<VibeItem, 'name' | 'enabled' | 'strength' | 'infoExtracted'>>
    }
    res: void
  }
  'vibes:delete': { req: { id: number }; res: void }
  'vibes:duplicate': { req: { id: number }; res: { id: number } }
  'vibes:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'vibes:folderCreate': { req: { name: string }; res: { id: number } }
  'vibes:folderRename': { req: { id: number; name: string }; res: void }
  'vibes:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'vibes:folderColor': { req: { id: number; color: string | null }; res: void }
  'vibes:folderDelete': { req: { id: number }; res: void }
  /** 메타데이터의 바이브를 라이브러리에 넣고 그것만 켠다 (같은 인코딩의 기존 항목은 재사용) */
  'vibes:importFromMetadata': {
    req: {
      vibes: MetadataVibe[]
      model: string
      /** 썸네일용 — 메타데이터를 읽은 이미지 */
      source: { filePath?: string; base64?: string }
    }
    res: { ids: number[]; created: number; reused: number }
  }
  'crefs:list': { req: void; res: { folders: ListFolder[]; items: CharRefItem[] } }
  'crefs:add': { req: { folderId: number | null }; res: { count: number } }
  'crefs:addFrom': {
    req: RefAddFromRequest
    res: { count: number; failed: number }
  }
  'crefs:update': {
    req: {
      id: number
      patch: Partial<Pick<CharRefItem, 'name' | 'enabled' | 'refType' | 'strength' | 'fidelity'>>
    }
    res: void
  }
  'crefs:delete': { req: { id: number }; res: void }
  'crefs:duplicate': { req: { id: number }; res: { id: number } }
  'crefs:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'crefs:folderCreate': { req: { name: string }; res: { id: number } }
  'crefs:folderRename': { req: { id: number; name: string }; res: void }
  'crefs:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'crefs:folderColor': { req: { id: number; color: string | null }; res: void }
  'crefs:folderDelete': { req: { id: number }; res: void }

  /** 라이브러리 — stackId 미지정=루트(스택 목록 + 미분류 이미지), 지정=해당 스택 내부 */
  'library:list': {
    req: {
      stackId?: number | null
      limit: number
      offset: number
      /** 있으면 스택 카드 없이 일치하는 이미지만 */
      filter?: ImageSearchFilter
      /** 필터가 있을 때 스택 구분 없이 라이브러리 전체에서 찾는다 */
      searchAllStacks?: boolean
    }
    /** unfilteredTotal = 같은 범위(루트·스택)의 필터 없는 이미지 수 */
    res: { items: LibraryImage[]; stacks: LibraryStack[]; total: number; unfilteredTotal: number }
  }
  /** 파일 다이얼로그(다중)로 가져오기 — 라이브러리 폴더에 복사 + 썸네일 생성 */
  'library:import': { req: { stackId?: number | null }; res: { count: number } }
  /** 앱 내부 이미지 경로(히스토리 드래그 등)로 가져오기 */
  'library:importPaths': {
    req: { filePaths: string[]; stackId?: number | null }
    res: { count: number }
  }
  /** 외부 드롭(base64)으로 가져오기 */
  'library:importImages': {
    req: { images: { name: string; base64: string }[]; stackId?: number | null }
    res: { count: number }
  }
  /** 삭제 — DB 행 + 복사본 파일 모두 */
  'library:delete': { req: { ids: number[] }; res: void }
  /** 드래그 정렬 — 로드된 이미지 id들의 새 순서 (기존 슬롯 재배분) */
  'library:reorder': { req: { ids: number[] }; res: void }
  'library:stackCreate': { req: { name: string; imageIds: number[] }; res: { id: number } }
  'library:stackRename': { req: { id: number; name: string }; res: void }
  /** 스택 삭제 — 소속 이미지는 미분류로 (이미지 삭제 아님) */
  'library:stackDelete': { req: { id: number }; res: void }
  /** 이미지들을 스택에 넣기/빼기 (stackId null = 해제) */
  'library:stackSet': { req: { imageIds: number[]; stackId: number | null }; res: void }
  /**
   * 선택 이미지 일괄 내보내기 — 폴더 선택 후 배치 순서대로 001, 002… 파일명으로 복사.
   * prefix가 있으면 "prefix_001"처럼 머리에 붙는다 (스택 안에서 내보낼 때 = 스택 이름)
   */
  'library:export': { req: { ids: number[]; prefix?: string }; res: { count: number } }
  /** 스택 전체 내보내기 — 파일명 머리에 스택 이름을 붙여 다른 스택과 안 섞이게 */
  'library:exportStack': { req: { id: number }; res: { count: number } }
}

/** 메인 → 렌더러 이벤트 채널 */
export interface IpcEventMap {
  'queue:changed': QueueStatus
  'queue:halted': QueueHalt
  /** 생성 완료 등으로 잔액이 갱신될 때 */
  'anlas:balance': {
    anlas: number
    tier?: SubscriptionInfo['tier'] | null
    usage?: OpusUsageStatus
  }
  /** 수동 선택 또는 V5 게이지 소진으로 활성 계정이 바뀜 */
  'nai:accountChanged': {
    accountId: string | null
    reason: 'added' | 'selected' | 'rotation' | 'deleted'
    label?: string
  }
  'generation:progress': {
    id: string
    stepIx: number
    totalSteps: number
    /** 중간 미리보기 PNG base64 (없을 수 있음) */
    previewPng?: string
  }
  /** 씬에 새 이미지가 생성됨 (목록/상세 갱신). filePath로 카드 즉시 낙관적 갱신 */
  'scenes:changed': { sceneId: number; filePath: string }
  'scenes:reservationsChanged': Record<string, never>
  /** 단축키로 앱 화면 배율이 바뀜 */
  'window:zoomChanged': { factor: number }
  /** 웹 검색 페이지 안에서 Mod+L — 게스트의 키 입력은 앱 창에 오지 않으므로 메인이 전달 */
  'websearch:focusAddress': Record<string, never>
  /** 바이브 인코딩 완료 — 카드의 인코딩 표시 갱신용 */
  'vibes:encoded': Record<string, never>
  /** 검색 색인 백필 진행 (시작·청크마다·끝) */
  'search:indexProgress': SearchIndexStatus
  /** 무료 배경 제거(HF Space) 진행 — 연결·대기열·처리, 폴백 Space로 넘어갔는지 */
  'images:removeBackgroundFreeProgress': FreeBgRemovalProgress
  /** 자동 업데이트 상태 (GitHub release) */
  'update:status': {
    state: 'available' | 'none' | 'downloading' | 'downloaded' | 'error'
    version?: string
    percent?: number
    message?: string
    /** error: network = connection lost mid-download (retry), backup = pre-update DB snapshot failed, install = anything else */
    reason?: 'network' | 'install' | 'backup'
    /** error/install: the release page was opened in the background */
    releasePageOpened?: boolean
  }
  /** 백업 불러오기 진행 상태 (아카이브 추출·안전 스냅샷·DB 반영) */
  'backup:importProgress': BackupImportProgress
}

export interface BackupImportProgress {
  phase: 'reading' | 'extracting' | 'snapshotting' | 'applying'
  completed?: number
  total?: number
}
