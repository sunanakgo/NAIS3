/**
 * 단부루 태그 위키 툴팁의 순수 로직 (electron/DOM 비의존 — 메인·렌더러·테스트 공용).
 *
 * - promptTagAt: 프롬프트의 글자 위치 → 그 자리의 단부루 태그 이름
 * - parseDTextWiki: 위키 DText 본문 → 첫 문단 위주의 짧은 평문 요약
 * - parseGoogleTranslate: 비공식 Google 번역 응답 → 번역문
 */

export const DANBOORU_SITE = 'https://danbooru.donmai.us'

export type DanbooruErrorCode =
  'noAccount' | 'userNotFound' | 'unauthorized' | 'challenge' | 'rateLimited' | 'network' | 'http'

const DANBOORU_HOST_RE = /^(?:[a-z0-9-]+\.)?donmai\.us$/i

/**
 * 사용자가 넣은 단부루 숫자 ID. `123456`, `#123456`, `user #123456`, 프로필 주소
 * (`https://danbooru.donmai.us/users/123456`)를 받는다. 알아볼 수 없으면 null
 */
export function parseDanbooruUserId(input: string): number | null {
  const text = input.trim()
  if (!text) return null
  const direct =
    /^(\d+)$/.exec(text) ?? /^#\s*(\d+)$/.exec(text) ?? /^user(?:\s*#\s*|\s+)(\d+)$/i.exec(text)
  if (direct) {
    const id = Number(direct[1])
    return Number.isSafeInteger(id) && id > 0 ? id : null
  }
  if (/\s/.test(text)) return null
  try {
    const parsed = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      DANBOORU_HOST_RE.test(parsed.hostname)
    ) {
      const pathMatch = /^\/users\/(\d+)\/?$/.exec(parsed.pathname)
      if (pathMatch) {
        const id = Number(pathMatch[1])
        return Number.isSafeInteger(id) && id > 0 ? id : null
      }
    }
  } catch {
    return null
  }
  return null
}

export interface DanbooruAccountInfo {
  username: string
  userId: number | null
}

export interface DanbooruWikiInfo {
  /** 단부루 정식 태그 이름 (밑줄 표기) */
  tag: string
  /** 별칭을 따라왔다면 원래 물어본 이름 */
  aliasedFrom: string | null
  /** general·artist·character·copyright·meta. 모르면 null */
  category: string | null
  postCount: number | null
  /** 위키가 있으면 정리한 영어 요약, 없으면 '' */
  summary: string
  /** 앱 언어로 옮긴 요약. 영어 UI·번역 실패·요약 없음이면 null */
  translated: string | null
  translationFailed: boolean
  otherNames: string[]
  url: string
}

/**
 * 단부루 요청 실패. message는 단부루가 오류 JSON에 담아 돌려준 설명 그대로
 * (예: "Invalid API key", "Access denied") — 응답 코드만으로는 원인을 가릴 수 없을 때 보인다.
 */
export interface DanbooruFailure {
  error: DanbooruErrorCode
  status?: number
  message?: string
}

export type DanbooruWikiResult =
  | { info: DanbooruWikiInfo }
  /** 로컬 태그 목록에 없는 이름 — 단부루에 묻지 않았다 */
  | { unknown: true }
  | DanbooruFailure

const CATEGORY_NAMES: Record<number, string> = {
  0: 'general',
  1: 'artist',
  3: 'copyright',
  4: 'character',
  5: 'meta'
}

/** 설정 키: 위키 요약을 옮길 언어 ('app' | 'off' | 번역 대상) */
export const DANBOORU_WIKI_LANGUAGE_KEY = 'danbooru_wiki_language'

/** 번역 대상 언어 (원문이 영어라 영어는 없다) */
export const WIKI_TRANSLATION_TARGETS = ['ko', 'zh-CN'] as const
export type WikiTranslationTarget = (typeof WIKI_TRANSLATION_TARGETS)[number]
export type WikiLanguageChoice = 'app' | 'off' | WikiTranslationTarget

export function isWikiTranslationTarget(value: unknown): value is WikiTranslationTarget {
  return (WIKI_TRANSLATION_TARGETS as readonly unknown[]).includes(value)
}

export function parseWikiLanguageChoice(value: unknown): WikiLanguageChoice {
  if (value === 'off' || isWikiTranslationTarget(value)) return value
  return 'app'
}

/** 위키 요약을 번역할 언어. null이면 원문(영어)을 그대로 보인다 */
export function resolveWikiLanguage(
  choice: unknown,
  uiLanguage: unknown
): WikiTranslationTarget | null {
  const parsed = parseWikiLanguageChoice(choice)
  if (parsed === 'off') return null
  if (parsed === 'app') return isWikiTranslationTarget(uiLanguage) ? uiLanguage : null
  return parsed
}

export function categoryName(category: unknown): string | null {
  return typeof category === 'number' ? (CATEGORY_NAMES[category] ?? null) : null
}

export function wikiPageUrl(tag: string): string {
  return `${DANBOORU_SITE}/wiki_pages/show_or_new?title=${encodeURIComponent(tag)}`
}

/** NAI 표기(공백) → 단부루 표기(밑줄, 소문자) */
export function toDanbooruTagName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '_')
}

// 태그를 끊는 글자. 자동완성과 달리 `:`와 `/`는 넣지 않는다 — `:d`, `^_^`, `ok_sign`처럼
// 태그 안에 들어가는 글자이고, `artist:` 접두어와 `1.2::` 가중치는 아래에서 따로 벗긴다.
const SEGMENT_SEPARATORS = /[,\n{}[\]|<>]/
const WEIGHT_PREFIX = /^-?\d+(?:\.\d+)?::/
const NAI_PREFIX = /^(?:artist|character|copyright|general|meta|art|char|copy|gen)\s*:\s*/i

export interface PromptTagHit {
  /** 단부루 표기 이름 */
  tag: string
  /** 프롬프트에서 태그가 차지하는 구간 [start, end) */
  start: number
  end: number
}

/**
 * offset 글자가 속한 태그. 주석 줄(`#`로 시작)·조각(`<이름>`)·숫자뿐인 토막·빈 자리는 null.
 * 가중치 구문(`1.2::tag::`, `{}`, `[]`)과 NAI 접두어(`artist:`)는 벗긴다.
 */
export function promptTagAt(text: string, offset: number): PromptTagHit | null {
  if (offset < 0 || offset >= text.length) return null
  if (SEGMENT_SEPARATORS.test(text[offset])) return null

  const lineStart = text.lastIndexOf('\n', offset - 1) + 1
  const nextNewline = text.indexOf('\n', offset)
  const lineEnd = nextNewline === -1 ? text.length : nextNewline
  const line = text.slice(lineStart, lineEnd)
  // removeComments·commentSpans와 동일 규칙: 줄 첫머리가 `#`인 줄만 주석 (줄 중간 `#`는 태그)
  if (line.trimStart().startsWith('#')) return null
  // prompt-weights.ts와 동일 규칙: 짝이 맞는 `<...>` 조각 안만 제외 (`<3` 같은 이모티콘은 줄을 막지 않음)
  for (const m of line.matchAll(/<[^<>\n]+>/g)) {
    const fragStart = lineStart + m.index
    if (offset >= fragStart && offset < fragStart + m[0].length) return null
  }

  let start = offset
  while (start > 0 && !SEGMENT_SEPARATORS.test(text[start - 1])) start--
  let end = offset + 1
  while (end < text.length && !SEGMENT_SEPARATORS.test(text[end])) end++

  let segment = text.slice(start, end)
  // 가중치 `1.2::tag::` — 앞의 숫자와 `::`, 뒤의 `::`를 벗긴다
  const lead = segment.length - segment.trimStart().length
  start += lead
  segment = segment.slice(lead)
  const weight = WEIGHT_PREFIX.exec(segment)
  if (weight) {
    start += weight[0].length
    segment = segment.slice(weight[0].length)
    const afterWeightLead = segment.length - segment.trimStart().length
    start += afterWeightLead
    segment = segment.slice(afterWeightLead)
  }
  const closing = segment.indexOf('::')
  if (closing !== -1) segment = segment.slice(0, closing)
  // `::` 뒤나 앞(가중치 숫자·공백) 위를 가리키고 있었다면 태그 위가 아니다
  if (offset < start || offset >= start + segment.length) return null

  const prefix = NAI_PREFIX.exec(segment)
  if (prefix) {
    if (offset < start + prefix[0].length) return null
    start += prefix[0].length
    segment = segment.slice(prefix[0].length)
  }

  const trimmed = segment.trimEnd()
  if (offset >= start + trimmed.length) return null
  const tag = toDanbooruTagName(trimmed)
  if (!tag || /^[-\d.]+$/.test(tag)) return null
  return { tag, start, end: start + trimmed.length }
}

/* ---------------- DText ---------------- */

const STOP_SECTION_RE =
  /^(see also|external links?|related tags?|examples?|gallery|visual guide|list of\b|subtags?|aliases|characters?|series|appearances|sources?|references?|categories|navigation|templates?|similar tags?)\b/i

/** `[expand]...[/expand]`처럼 짝이 맞는 블록 태그를 통째로 지운다 */
function stripBlockTag(text: string, tagName: string): string {
  const openRe = new RegExp(`^\\[${tagName}(?:[=\\s][^\\]]*)?\\]$`, 'i')
  const combinedRe = new RegExp(`(\\[${tagName}(?:[=\\s][^\\]]*)?\\]|\\[\\/${tagName}\\])`, 'gi')
  let out = ''
  let depth = 0
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = combinedRe.exec(text)) !== null) {
    if (depth === 0) out += text.slice(lastIndex, match.index)
    if (openRe.test(match[0])) depth++
    else if (depth > 0) depth--
    lastIndex = combinedRe.lastIndex
  }
  if (depth === 0) out += text.slice(lastIndex)
  return out
}

function formatWikiLink(inner: string): string {
  const pipe = inner.indexOf('|')
  if (pipe !== -1) {
    const label = inner.slice(pipe + 1).trim()
    if (label) return label
    // 파이프 트릭: `[[hatsune_miku_(append)|]]` → `hatsune miku`
    return inner
      .slice(0, pipe)
      .replace(/#.*$/, '')
      .replace(/[_ ]\([^)]*\)$/, '')
      .replace(/_/g, ' ')
      .trim()
  }
  return inner.replace(/#.*$/, '').replace(/_/g, ' ').trim()
}

export function cleanInlineDText(line: string): string {
  let s = line
  s = s.replace(/\[tn\]([\s\S]*?)\[\/tn\]/gi, ' ($1)')
  s = s.replace(/\[nodtext\]([\s\S]*?)\[\/nodtext\]/gi, '$1')
  s = s.replace(/(?:^|\s)(?:!post|!asset|thumb)\s+#\d+\b/gi, ' ')
  s = s.replace(/\[\[([^[\]]+)\]\]/g, (_, inner: string) => formatWikiLink(inner))
  s = s.replace(/\{\{([^{}]+)\}\}/g, (_, inner: string) => {
    const [query, label] = inner.split('|')
    return (label || query || '').replace(/_/g, ' ').trim()
  })
  s = s.replace(/"([^"]+?)":\[[^\]]+\]/g, '$1')
  s = s.replace(/"([^"]+?)":https?:\/\/\S+/gi, '$1')
  s = s.replace(/\[url=[^\]]+\]([\s\S]*?)\[\/url\]/gi, '$1')
  s = s.replace(/<https?:\/\/[^>]+>/gi, '')
  s = s.replace(/\[\/?(?:b|i|u|s|spoilers?|code|quote|br)(?:=[^\]]*)?\]/gi, '')
  s = s.replace(/`([^`]+)`/g, '$1')
  return s.replace(/[ \t]{2,}/g, ' ').trim()
}

function truncateCleanly(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const slice = text.slice(0, maxChars)
  const paragraphBreak = slice.lastIndexOf('\n\n')
  if (paragraphBreak >= maxChars * 0.55) return `${slice.slice(0, paragraphBreak).trim()}…`
  const sentenceBreak = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? '),
    slice.lastIndexOf('.\n')
  )
  if (sentenceBreak >= maxChars * 0.5) return slice.slice(0, sentenceBreak + 1).trim()
  const wordBreak = slice.lastIndexOf(' ')
  const cut = wordBreak >= maxChars * 0.7 ? slice.slice(0, wordBreak) : slice
  return `${cut.trim()}…`
}

/** 위키 DText → 도입부 위주의 평문 요약 (목록·표·갤러리·관련 태그 절은 버린다) */
export function parseDTextWiki(body: string, maxChars = 700): string {
  if (!body.trim()) return ''
  let cleaned = body.replace(/\r\n?/g, '\n')
  for (const tag of ['expand', 'gallery', 'table', 'code']) cleaned = stripBlockTag(cleaned, tag)

  const paragraphs: string[] = []
  let buffer: string[] = []
  let collected = 0
  const flush = (): void => {
    const joined = buffer.join('\n').trim()
    buffer = []
    if (!joined) return
    paragraphs.push(joined)
    collected += joined.length
  }

  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      flush()
      if (collected >= maxChars) break
      continue
    }
    if (/^[-*_]{3,}$/.test(line)) {
      flush()
      continue
    }
    if (/^(?:(?:!post|!asset|thumb)\s+#\d+\s*)+$/i.test(line)) continue

    const heading = /^h[1-6](?:#[^\s.]+)?\.\s*(.+)$/i.exec(line)
    if (heading) {
      flush()
      const title = cleanInlineDText(heading[1])
      if (STOP_SECTION_RE.test(title)) {
        if (paragraphs.length > 0) break
        continue
      }
      if (paragraphs.length > 0 && collected >= maxChars * 0.7) break
      if (title) buffer.push(`[${title}]`)
      continue
    }

    const bullet = /^\*+\s+(.+)$/.exec(line)
    const text = cleanInlineDText(bullet ? bullet[1] : line)
    if (text) buffer.push(bullet ? `• ${text}` : text)
  }
  flush()

  return truncateCleanly(paragraphs.join('\n\n').trim(), maxChars)
}

/* ---------------- 번역 ---------------- */

/** `translate_a/single?client=gtx&dt=t` 응답 `[[["번역","원문",...],...],...]` → 번역문 */
export function parseGoogleTranslate(data: unknown): string | null {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null
  const text = (data[0] as unknown[])
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim()
  return text || null
}
