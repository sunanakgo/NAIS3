import { LANGUAGES, SUPPORTED_LANGUAGES, translate, type Lang } from '@shared/i18n'

/** 웹 검색(인앱 브라우저) 주소창·퀵링크 해석 — 순수 함수라 테스트에서 바로 쓴다 */

export interface QuickLink {
  name: string
  url: string
}

export const HOME_URL = 'https://hijiribe.donmai.us'

// 로컬 개발 서버·공유기 같은 주소는 TLS가 없는 경우가 대부분이라 http로 연다
const LOCAL_HOST = String.raw`localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]+\]`
const DOMAIN_HOST = String.raw`(?:[a-z0-9-]+\.)+[a-z]{2,}`
// host[:port] 뒤에 /경로, ?쿼리, #조각 — 공백이 있으면 주소가 아니라 태그로 본다
const REST = String.raw`(?::\d{1,5})?(?:[/?#]\S*)?`
const LOCAL_RE = new RegExp(`^(?:${LOCAL_HOST})${REST}$`, 'i')
const DOMAIN_RE = new RegExp(`^${DOMAIN_HOST}${REST}$`, 'i')

/**
 * 단부루 태그 쿼리 — 쉼표로 나눈 구절 하나가 태그 하나, 구절 안의 공백은 `_`
 * (`long hair` → `long_hair`, `1girl, long hair` → `1girl long_hair`)
 */
export function toTagQuery(input: string): string {
  return input
    .split(',')
    .map((part) => part.trim().replace(/\s+/g, '_'))
    .filter(Boolean)
    .join(' ')
}

/**
 * 주소창 입력 → URL. 스킴이 있거나 주소 형태(도메인·localhost·IP)면 열고, 나머지는 단부루 태그 검색.
 * 도메인은 알파벳 TLD로 끝나야 하므로 `c.c.` 같은 점 태그는 검색으로 간다.
 */
export function toUrl(input: string): string {
  const text = input.trim()
  if (!text) return HOME_URL
  if (/^https?:\/\//i.test(text)) return text
  if (LOCAL_RE.test(text)) return `http://${text}`
  if (DOMAIN_RE.test(text)) return `https://${text}`
  const tags = toTagQuery(text)
  return tags ? `${HOME_URL}/posts?tags=${encodeURIComponent(tags)}` : HOME_URL
}

function translateUrl(lang: Lang): string {
  const sl = lang === 'ko' ? 'ko' : lang === 'zh-CN' ? 'zh-CN' : 'auto'
  return `https://translate.google.com/?sl=${sl}&tl=en&op=translate`
}

export function defaultQuickLinks(lang: Lang): QuickLink[] {
  return [
    { name: 'Danbooru', url: HOME_URL },
    { name: 'novelai.app', url: 'https://novelai.app' },
    { name: translate(lang, 'ui.googleTranslate', []), url: translateUrl(lang) }
  ]
}

// 저장된 기본 번역 링크를 알아보는 기준 — 어느 언어로 저장됐든 기본 이름·기본 주소 그대로인 것
const DEFAULT_TRANSLATE_NAMES = new Set<string>(
  SUPPORTED_LANGUAGES.map((lang) => LANGUAGES[lang].catalog['ui.googleTranslate'])
)
const DEFAULT_TRANSLATE_URL_RE =
  /^https:\/\/translate\.google\.com\/\?sl=(?:ko|zh-CN|auto)&tl=en&op=translate$/

/**
 * 표시용 퀵링크 — 기본 번역 링크는 저장 당시 언어가 아니라 현재 언어의 이름·원문 언어로 보여 준다.
 * 사용자가 이름이나 주소를 바꾼 링크는 그대로 둔다. 저장값은 건드리지 않는다.
 */
export function localizeQuickLink(link: QuickLink, lang: Lang): QuickLink {
  if (!DEFAULT_TRANSLATE_NAMES.has(link.name) || !DEFAULT_TRANSLATE_URL_RE.test(link.url))
    return link
  return { name: translate(lang, 'ui.googleTranslate', []), url: translateUrl(lang) }
}
