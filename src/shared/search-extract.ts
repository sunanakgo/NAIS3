import { generationModelFor } from './nai-models'
import type { ImageMetadata } from './types'

/**
 * 히스토리·라이브러리 검색 문서. 메인(SQLite 검색 메타 테이블)과 브라우저 작업 공간(인메모리 매처)이
 * 같은 규칙으로 만든다. 텍스트 필드는 모두 normalizeSearchText를 거친 값이다.
 */
export interface SearchDocument {
  kind: string | null
  /** 정규화 모델 id (인페인트 접미사 제거, V5 Full과 V5 Full Medium은 구분). 모르면 null */
  modelId: string | null
  seed: number | null
  promptText: string
  /** 작가 태그의 정규 이름(공백은 _)을 공백으로 이은 것 — 집계 때 공백으로 나눈다 */
  artistText: string
  characterText: string
  /** 라이브러리 파일 이름 (히스토리는 '') */
  nameText: string
}

/**
 * 검색용 정규화: 소문자, 가중치·강조 구문(`1.2::tag::`, `{}`, `[]`, `()`) 제거, 언더스코어를 공백으로.
 * Danbooru식 `blue_eyes`와 `blue eyes`가 같은 문서·같은 검색어가 된다.
 */
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/-?\d+(?:\.\d+)?::/g, ' ')
    .replace(/::/g, ' ')
    .replace(/[{}[\]()]/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 작가 태그의 정규 이름 — 정규화 후 공백을 _로 (artist_text의 공백 구분을 지키기 위해) */
export function canonicalArtist(name: string): string {
  return normalizeSearchText(name).replace(/ /g, '_')
}

const ARTIST_RE = /artist:\s*([^,\n{}[\]|:]+)/gi

/** 프롬프트들에서 `artist:이름` 태그를 뽑는다 (`1.2::artist:wlop::`, `{artist:foo}` 포함). 중복 제거 */
export function extractArtists(texts: readonly string[]): string[] {
  const out = new Set<string>()
  for (const text of texts) {
    for (const match of text.matchAll(ARTIST_RE)) {
      const name = canonicalArtist(match[1])
      if (name) out.add(name)
    }
  }
  return [...out]
}

/**
 * NovelAI PNG Source 문자열(`<모델 이름> <해시>`) → 모델 id. 같은 버전의 변형(Full·Curated 등)은
 * 해시로만 갈리므로 실제 NovelAI 출력에서 확인한 값만 둔다. 같은 모델의 해시가 바뀐 적이 있다
 * (V4.5 Full: 1229B44F → 4BDE2A90) — 그래서 예전 값도 남긴다. 키는 대문자로 맞춘 Source 전체.
 */
const SOURCE_MODELS: Record<string, string> = {
  'NOVELAI DIFFUSION V5 DB276663': 'nai-diffusion-5-curated',
  'NOVELAI DIFFUSION V5 0ADF9AB7': 'nai-diffusion-5-full',
  'NOVELAI DIFFUSION V5 70AB5786': 'nai-diffusion-5-full-medium',
  'NOVELAI DIFFUSION V4.5 C02D4F98': 'nai-diffusion-4-5-curated',
  'NOVELAI DIFFUSION V4.5 4BDE2A90': 'nai-diffusion-4-5-full',
  'NOVELAI DIFFUSION V4.5 1229B44F': 'nai-diffusion-4-5-full',
  'NOVELAI DIFFUSION V4 7ABFFA2A': 'nai-diffusion-4-curated-preview',
  'NOVELAI DIFFUSION V4 37442FCA': 'nai-diffusion-4-full',
  'STABLE DIFFUSION XL 7BCCAA2C': 'nai-diffusion-3',
  'STABLE DIFFUSION XL 37C2B166': 'nai-diffusion-furry-3'
}

/**
 * 해시를 모를 때의 버전 단위 id — 변형은 추측하지 않되 버전 필터에는 걸리게 한다.
 * V3(Anime·Furry)는 Source가 `Stable Diffusion XL <해시>`로 찍힌다.
 */
const SOURCE_FAMILY_MODELS: readonly (readonly [RegExp, string])[] = [
  [/^NovelAI Diffusion V5(?=\s|$)/i, 'nai-diffusion-5-unknown'],
  [/^NovelAI Diffusion V4\.5(?=\s|$)/i, 'nai-diffusion-4-5-unknown'],
  [/^NovelAI Diffusion V4(?=\s|$)/i, 'nai-diffusion-4-unknown'],
  [/^Stable Diffusion XL(?=\s|$)/i, 'nai-diffusion-3-unknown']
]

function modelFromSource(source: string): string | null {
  const exact = SOURCE_MODELS[source.replace(/\s+/g, ' ').toUpperCase()]
  if (exact) return exact
  return SOURCE_FAMILY_MODELS.find(([pattern]) => pattern.test(source))?.[1] ?? null
}

/**
 * 검색 필터용 모델 id. NAI API id는 인페인트 접미사만 떼고(Medium은 별도 모델로 유지),
 * PNG Source 문자열은 해시로 변형까지, 모르는 해시면 버전 단위 id로 바꾼다. 그 밖은 null.
 */
export function normalizeSearchModel(model: string | null | undefined): string | null {
  const trimmed = model?.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('nai-diffusion-')) return generationModelFor(trimmed)
  return modelFromSource(trimmed)
}

function strings(values: unknown[]): string[] {
  return values.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function finiteInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function buildDocument(input: {
  kind: string | null
  model: string | null | undefined
  seed: number | null
  prompt: string
  characterPrompts: string[]
  characterNames: string[]
  name?: string
}): SearchDocument {
  return {
    kind: input.kind,
    modelId: normalizeSearchModel(input.model),
    seed: input.seed,
    promptText: normalizeSearchText(input.prompt),
    artistText: extractArtists([input.prompt, ...input.characterPrompts]).join(' '),
    characterText: normalizeSearchText(
      [...input.characterNames, ...input.characterPrompts].join(', ')
    ),
    nameText: normalizeSearchText(input.name ?? '')
  }
}

interface PayloadFields {
  prompt: string
  model: string | null
  seed: number | null
  characterPrompts: string[]
  characterNames: string[]
}

export type SearchPayloadInput = string | Record<string, unknown> | null | undefined

function payloadFields(payloadInput: SearchPayloadInput): PayloadFields {
  let payload: Record<string, unknown> = {}
  if (typeof payloadInput === 'string') {
    try {
      payload = record(JSON.parse(payloadInput))
    } catch {
      payload = {}
    }
  } else {
    payload = record(payloadInput)
  }
  const params = record(payload.parameters)
  const caption = record(record(params.v4_prompt).caption)
  const prompt =
    typeof payload.input === 'string'
      ? payload.input
      : typeof caption.base_caption === 'string'
        ? caption.base_caption
        : ''
  const characterPrompts = strings([
    ...list(caption.char_captions).map((c) => record(c).char_caption),
    ...list(params.characterPrompts).map((c) => record(c).prompt)
  ])
  return {
    prompt,
    model: typeof payload.model === 'string' ? payload.model : null,
    seed: finiteInt(params.seed),
    // v4_prompt와 레거시 characterPrompts는 같은 캐릭터를 두 번 담는다
    characterPrompts: [...new Set(characterPrompts)],
    characterNames: strings(list(record(payload.nais3).characterNames))
  }
}

/**
 * 우리 payload_json({action, input, model, parameters, nais3}) → 검색 문서.
 * 디렉터·업스케일 요청처럼 프롬프트·모델이 없는 payload도 kind·시드만으로 문서가 된다.
 */
export function searchDocumentFromPayload(
  payloadJson: SearchPayloadInput,
  base: { kind: string | null; seed: number | null; name?: string }
): SearchDocument {
  const fields = payloadFields(payloadJson)
  return buildDocument({
    kind: base.kind,
    model: fields.model,
    seed: base.seed ?? fields.seed,
    prompt: fields.prompt,
    characterPrompts: fields.characterPrompts,
    characterNames: fields.characterNames,
    name: base.name
  })
}

/** 히스토리 기록 — 라이브러리 PNG 문서에 모자란 kind·캐릭터 이름을 빌려 올 곳 */
export interface SearchHistorySource {
  kind: string | null
  payloadJson: SearchPayloadInput
}

/**
 * 이 문서로 히스토리 기록을 찾아도 되는지. 시드 0·빈 프롬프트는 업스케일·디렉터·로컬 편집 결과가
 * 흔히 갖는 값이라 서로 다른 이미지가 엉뚱하게 짝지어진다.
 */
export function canMatchSearchHistory(doc: SearchDocument): boolean {
  return doc.seed !== null && doc.seed !== 0 && doc.promptText !== ''
}

/** 변형까지 확실한 모델 id — Source 해시를 몰라 버전만 아는 `*-unknown`은 아니다 */
export function isDefiniteSearchModel(modelId: string | null): modelId is string {
  return modelId !== null && !modelId.endsWith('-unknown')
}

/** 모델 id의 버전 — `*-unknown`과 변형 id를 같은 줄에 세울 때 쓴다 */
function modelVersion(modelId: string): string | null {
  if (modelId === 'nai-diffusion-furry-3' || modelId.startsWith('nai-diffusion-3')) return 'v3'
  if (modelId.startsWith('nai-diffusion-4-5-')) return 'v4.5'
  if (modelId.startsWith('nai-diffusion-4-')) return 'v4'
  if (modelId.startsWith('nai-diffusion-5-')) return 'v5'
  return null
}

const sameCharacters = (a: readonly string[], b: readonly string[]): boolean => {
  const norm = (list: readonly string[]): string =>
    [...new Set(list.map(normalizeSearchText))].sort().join('\n')
  return norm(a) === norm(b)
}

/** PNG 메타데이터(외부 파일·라이브러리 가져오기) → 검색 문서. 메타가 없으면 이름만 */
export function searchDocumentFromMetadata(
  meta: ImageMetadata | null,
  base: { kind?: string | null; name?: string }
): SearchDocument {
  return buildDocument(metadataInput(meta, base))
}

function metadataInput(
  meta: ImageMetadata | null,
  base: { kind?: string | null; name?: string }
): Parameters<typeof buildDocument>[0] {
  return {
    kind: base.kind ?? null,
    model: meta?.modelId ?? meta?.model ?? null,
    seed: meta?.seed ?? null,
    prompt: meta?.prompt ?? '',
    characterPrompts: strings((meta?.characterPrompts ?? []).map((c) => c.prompt)),
    characterNames: [],
    name: base.name
  }
}

/**
 * PNG 문서에 히스토리 기록의 정보를 보탠다. PNG가 가진 프롬프트·캐릭터 프롬프트·모델은 그대로 두고,
 * PNG에 없는 kind·캐릭터 이름(과 PNG가 버전만 아는 모델)만 빌린다. 모델·캐릭터 프롬프트가 어긋나면
 * 다른 생성이니 아무것도 빌리지 않고 null.
 */
export function searchDocumentWithHistory(
  meta: ImageMetadata | null,
  base: { name?: string },
  history: SearchHistorySource
): SearchDocument | null {
  const input = metadataInput(meta, base)
  const fields = payloadFields(history.payloadJson)
  if (!sameCharacters(input.characterPrompts, fields.characterPrompts)) return null
  const pngModel = normalizeSearchModel(input.model)
  const historyModel = normalizeSearchModel(fields.model)
  if (pngModel && historyModel) {
    const differs = isDefiniteSearchModel(pngModel)
      ? pngModel !== historyModel
      : modelVersion(pngModel) !== modelVersion(historyModel)
    if (differs) return null
  }
  return buildDocument({
    ...input,
    kind: history.kind,
    model: isDefiniteSearchModel(pngModel) ? input.model : (fields.model ?? input.model),
    characterNames: fields.characterNames
  })
}
