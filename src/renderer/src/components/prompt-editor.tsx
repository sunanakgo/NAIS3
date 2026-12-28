import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { caretCoords } from '../lib/caret'
import {
  suggestionTokenAtCursor,
  suggestionTokenEnd,
  TAG_TOKEN_SEPARATORS
} from '../lib/prompt-suggest-token'
import { highlightRanges } from '../lib/prompt-weights'
import { cachedTagSuggestions, rememberTagSuggestions } from '../lib/tag-suggestions'
import { fragmentAtSelection, fragmentPaths, useFragmentsStore } from '../stores/fragments-store'
import { useDanbooruTooltipActive } from '../stores/danbooru-store'
import { textOffsetAtPoint } from '../lib/mirror-hit-test'
import { TagWikiTooltip } from './tag-wiki-tooltip'
import { promptTagAt } from '@shared/danbooru-wiki'
import type { TagEntry } from '@shared/tag-search'

/**
 * 프롬프트 에디터.
 *
 * 하이라이트 구조 (NAIS2의 커서/드래그 어긋남 문제를 피하는 설계):
 * - 글자는 textarea가 "단독으로" 그린다 — 선택·커서·IME 전부 네이티브 동작
 * - 미러(div)는 동일 타이포로 투명 글자를 깔고 배경색만 칠한다
 * - 테두리는 컨테이너가 가진다 (textarea/미러 metrics 완전 동일 보장)
 *
 * 색: 강조({}·양수 가중치)=붉은색, 약화([]·1 미만·음수)=파란색, <조각>=녹색
 * 자동완성: 커서 바로 아래 팝업. `<`는 조각, 그 외 토큰은 단부루 태그(IPC 검색 + 렌더러 캐시)
 */

// 폰트 크기는 설정값(--prompt-size)을 따름. mirror/textarea가 동일해야 배경 정렬이 맞는다.
// scrollbar-gutter:stable — 스크롤바 자리를 미리 배정(mirror도 동일해야 정렬 유지)
const TYPO =
  'whitespace-pre-wrap break-words p-2.5 font-mono text-[length:var(--prompt-size,15px)] leading-relaxed [scrollbar-gutter:stable]'

type Suggestion =
  { kind: 'frag'; path: string } | { kind: 'tag'; tag: string; count: number; type: string }

const TAG_SUGGESTION_LIMIT = 8
// 마우스가 이만큼 멈춰야 위키 툴팁을 띄운다 (지나가는 마우스로 단부루에 묻지 않게)
const WIKI_HOVER_DELAY_MS = 450
const WIKI_CLOSE_DELAY_MS = 200
const CARET_NAV_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

function formatCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`
  return String(count)
}

const TYPE_COLORS: Record<string, string> = {
  artist: 'text-tag-artist',
  character: 'text-tag-character',
  copyright: 'text-tag-copyright',
  meta: 'text-tag-meta'
}

/*
 * Find highlights. In some themes the fill alone barely differs in luminance from the surface,
 * so also draw a line with guaranteed contrast (current = ink outline, others = ink underline).
 * box-decoration-break: clone draws the line on every fragment split by line wraps.
 */
const FIND_HIT_BASE: React.CSSProperties = {
  borderRadius: 3,
  boxDecorationBreak: 'clone',
  WebkitBoxDecorationBreak: 'clone'
}
const FIND_HIT_STYLE: React.CSSProperties = {
  ...FIND_HIT_BASE,
  background: 'var(--search-hit)',
  boxShadow: 'inset 0 -2px 0 var(--ink)'
}
const FIND_HIT_CURRENT_STYLE: React.CSSProperties = {
  ...FIND_HIT_BASE,
  background: 'var(--search-hit-current)',
  boxShadow: '0 0 0 1.5px var(--ink)'
}

export const PromptEditor = memo(function PromptEditor({
  value,
  onValueChange,
  placeholder,
  className,
  ariaLabel,
  negative = false,
  tokensOverride,
  tokenModel,
  tokenLimit = 512
}: {
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  className?: string
  ariaLabel?: string
  negative?: boolean
  /** 외부에서 합산한 토큰 수 (기본+캐릭터 합산 등). undefined면 자체 카운트, null이면 숨김 */
  tokensOverride?: number | null
  /** 자체 카운트에 사용할 모델. 생략하면 자체 카운트를 숨김 */
  tokenModel?: string
  tokenLimit?: number
}): React.JSX.Element {
  const t = useT()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  // 검색 세대 — 이미 날아간(in-flight) 태그 검색의 스테일 결과가 뒤늦게 패널을 다시 여는 것 방지.
  // (패널이 남으면 Enter가 줄바꿈 대신 자동완성 삽입으로 먹혀 "줄바꿈이 안 된다"로 나타남)
  const searchSeqRef = useRef(0)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [selected, setSelected] = useState(0)
  const [tokenStart, setTokenStart] = useState(-1)
  // 커서를 옮겨 띄운 추천 — 그 자리 태그를 통째로 바꾸고 클릭으로만 완성한다.
  // Tab·Esc·Enter·방향키는 포커스 이동·창 닫기·줄바꿈·커서 이동 그대로 유지
  const [passive, setPassive] = useState(false)
  // 이미 추천을 살핀 커서 위치 — 입력 직후 이어 오는 select 이벤트가 같은 검색을 되풀이하지 않게
  const handledCaretRef = useRef(-1)
  // 방향키 등 커서 이동 키가 눌린 직후의 select/keyup에서만 패시브 추천을 연다 (포커스·Tab 진입 제외)
  const caretMovePendingRef = useRef(false)
  // 완성 직후 값 교체로 커서가 잠시 끝으로 튀는 동안은 커서 추천을 쉰다
  const completingRef = useRef(false)
  const [popupPos, setPopupPos] = useState<{ left: number; top: number } | null>(null)

  // 단부루 태그 위키 툴팁 — 태그 위에 마우스를 멈추면 뜬다
  const wikiActive = useDanbooruTooltipActive()
  const [wiki, setWiki] = useState<{
    tag: string
    start: number
    end: number
    anchor: { x: number; y: number }
    sourceValue: string
  } | null>(null)
  const wikiHoverTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const wikiCloseTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const wikiSeqRef = useRef(0)

  const closeWiki = (): void => {
    wikiSeqRef.current++
    clearTimeout(wikiHoverTimerRef.current)
    clearTimeout(wikiCloseTimerRef.current)
    setWiki(null)
  }
  const keepWiki = (): void => clearTimeout(wikiCloseTimerRef.current)
  const scheduleCloseWiki = (): void => {
    wikiSeqRef.current++
    clearTimeout(wikiHoverTimerRef.current)
    clearTimeout(wikiCloseTimerRef.current)
    wikiCloseTimerRef.current = setTimeout(() => setWiki(null), WIKI_CLOSE_DELAY_MS)
  }

  const hoverWiki = (x: number, y: number): void => {
    wikiSeqRef.current++
    clearTimeout(wikiHoverTimerRef.current)
    wikiHoverTimerRef.current = setTimeout(() => {
      const mirror = mirrorRef.current
      const ta = textareaRef.current
      if (!mirror || !ta) return
      const snapshotValue = ta.value
      const offset = textOffsetAtPoint(mirror, x, y)
      const hit = offset === null ? null : promptTagAt(snapshotValue, offset)
      if (!hit) {
        scheduleCloseWiki()
        return
      }
      const seq = ++wikiSeqRef.current
      // 로컬 태그 목록에 있는 이름만 연다 — 알 수 없는 단어에서 로딩 카드가 번쩍이거나
      // 열린 자동완성을 미리 닫지 않도록 먼저 확인한다
      void window.nais
        .invoke('tags:search', { query: hit.tag, exact: true })
        .then(({ items }) => {
          if (wikiSeqRef.current !== seq) return
          const currentTa = textareaRef.current
          if (!currentTa || currentTa.value !== snapshotValue) return
          if (!items || items.length === 0) {
            scheduleCloseWiki()
            return
          }
          keepWiki()
          // 마지막 동작이 이긴다: 실제 단부루 태그를 짚으면 자동완성을 닫고 툴팁을 띄운다
          // (쉼표로 닫지 않은 태그 끝에 커서가 있으면 추천이 열려 있어 툴팁이 막혔다).
          // 다시 타자를 치면 onKeyDown이 툴팁을 닫고 onChange가 추천을 되연다
          closeSuggestions()
          setWiki((prev) =>
            prev &&
            prev.tag === hit.tag &&
            prev.start === hit.start &&
            prev.sourceValue === snapshotValue
              ? prev
              : { ...hit, anchor: { x, y }, sourceValue: snapshotValue }
          )
        })
        .catch(() => {
          if (wikiSeqRef.current === seq) scheduleCloseWiki()
        })
    }, WIKI_HOVER_DELAY_MS)
  }

  const activeWiki = wiki && wiki.sourceValue === value && wikiActive ? wiki : null

  useEffect(() => {
    if (!wikiActive) closeWiki()
  }, [wikiActive])

  // 외부에서 value가 바뀌면(씬 전환·프리셋 적용·실행 취소 등) 툴팁과 보류 중인 호버를 닫는다
  useEffect(() => {
    closeWiki()
  }, [value])

  // 툴팁이 열려 있는 동안 조상 스크롤·창 리사이즈·Escape(포커스 없음 포함)로 닫는다
  const wikiOpen = activeWiki !== null
  useEffect(() => {
    if (!wikiOpen) return
    const onScroll = (e: Event): void => {
      if (e.target instanceof Element && e.target.closest('[data-tag-wiki-tooltip]')) return
      closeWiki()
    }
    const onResize = (): void => closeWiki()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      closeWiki()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [wikiOpen])

  useEffect(
    () => () => {
      clearTimeout(debounceRef.current)
      clearTimeout(blurTimerRef.current)
      clearTimeout(wikiHoverTimerRef.current)
      clearTimeout(wikiCloseTimerRef.current)
    },
    []
  )

  const ranges = useMemo(() => highlightRanges(value), [value])

  // 토큰 카운트 (V5=Qwen 3.5, 이전 모델=T5 — 주석·조각 전처리는 메인 IPC에서 적용)
  const [ownTokens, setOwnTokens] = useState<number | null>(null)
  const external = tokensOverride !== undefined
  useEffect(() => {
    if (external) return
    if (!tokenModel || !value.trim()) {
      const timer = setTimeout(() => setOwnTokens(null))
      return () => clearTimeout(timer)
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts: [value], model: tokenModel })
        .then(({ counts }) => {
          if (!cancelled) setOwnTokens(counts[0])
        })
        .catch(() => {
          if (!cancelled) setOwnTokens(null)
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [value, external, tokenModel])
  const tokens = external ? tokensOverride : tokenModel && value.trim() ? ownTokens : null

  // 세로 스크롤바가 생기면 textarea 콘텐츠 폭이 줄어 줄바꿈이 달라진다 —
  // 미러의 오른쪽을 스크롤바 폭만큼 좁혀 두 레이어의 줄바꿈을 항상 일치시킨다
  // 스크롤바 폭 보정은 하지 않는다 — mirror·textarea 둘 다 scrollbar-gutter:stable(TYPO)이라
  // 콘텐츠 폭이 항상 동일. 수동 right 보정을 더하면 이중 인셋으로 줄바꿈이 어긋난다(배경 오정렬).
  const syncScroll = (): void => {
    const ta = textareaRef.current
    if (!ta) return
    for (const mirror of [mirrorRef.current, findMirrorRef.current]) {
      if (!mirror) continue
      mirror.scrollTop = ta.scrollTop
      mirror.scrollLeft = ta.scrollLeft
    }
  }
  useEffect(syncScroll, [value])
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    const observer = new ResizeObserver(syncScroll)
    observer.observe(ta)
    return () => observer.disconnect()
  }, [])

  // 찾기 (Ctrl/Cmd+F) — 대소문자 무시, 일치 전부 하이라이트 + Enter로 순회
  const findMirrorRef = useRef<HTMLDivElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const hits = useMemo(() => {
    if (!findOpen || !query) return []
    const needle = query.toLowerCase()
    const hay = value.toLowerCase()
    const out: number[] = []
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
      out.push(i)
    }
    return out
  }, [findOpen, query, value])
  // 글자를 지워 일치 수가 줄면 현재 위치가 범위를 벗어난다
  const current = hits.length === 0 ? -1 : Math.min(hit, hits.length - 1)

  /** 현재 일치가 화면 밖이면 그 줄이 보이도록 스크롤 */
  function revealHit(index: number): void {
    const ta = textareaRef.current
    if (!ta || index < 0 || hits[index] == null) return // 0번째 글자 일치도 유효 (falsy 주의)
    const { top, height } = caretCoords(ta, hits[index])
    if (top < ta.scrollTop || top + height > ta.scrollTop + ta.clientHeight) {
      ta.scrollTop = Math.max(0, top - ta.clientHeight / 2)
      syncScroll()
    }
  }

  function step(delta: number): void {
    if (hits.length === 0) return
    const next = (current + delta + hits.length) % hits.length
    setHit(next)
    requestAnimationFrame(() => revealHit(next))
  }

  function openFind(): void {
    const ta = textareaRef.current
    // 드래그해 둔 글자가 있으면 그걸 찾는 말로 (에디터 공통 관례)
    const selected = ta ? value.slice(ta.selectionStart, ta.selectionEnd) : ''
    if (selected && !selected.includes('\n')) setQuery(selected)
    setHit(0)
    setFindOpen(true)
    closeSuggestions()
    requestAnimationFrame(() => findInputRef.current?.select())
  }

  function closeFind(): void {
    setFindOpen(false)
    const ta = textareaRef.current
    ta?.focus()
    // 찾던 자리에 커서를 두고 닫는다 — 바로 이어서 고칠 수 있게
    if (ta && current >= 0) {
      const start = hits[current]
      ta.setSelectionRange(start, start + query.length)
    }
  }

  // 일치 위치가 바뀌면(입력·타이핑) 현재 항목이 보이게
  useEffect(() => {
    if (findOpen && current >= 0) revealHit(current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, current, query])

  /** 커서 아래 팝업 좌표 (뷰포트 기준, 화면 밖으로 나가지 않게 클램프) */
  function placePopup(itemCount: number): void {
    const ta = textareaRef.current
    if (!ta) return
    const caret = caretCoords(ta, ta.selectionStart)
    const rect = ta.getBoundingClientRect()
    const estimatedHeight = Math.min(itemCount, 8) * 27 + 10
    let left = rect.left + caret.left - ta.scrollLeft
    let top = rect.top + caret.top - ta.scrollTop + caret.height + 4
    left = Math.max(8, Math.min(left, window.innerWidth - 288))
    if (top + estimatedHeight > window.innerHeight - 8) {
      top = rect.top + caret.top - ta.scrollTop - estimatedHeight - 4
    }
    setPopupPos({ left, top })
  }

  // 팝업은 뷰포트 고정 좌표라, 사이드바 폭 조절·창 크기 변경·스크롤로 textarea가 움직이면
  // 커서에서 떨어진다 — 열려 있는 동안 다시 잰다
  const suggestionCount = suggestions.length
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta || suggestionCount === 0) return
    let frame = 0
    const follow = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => placePopup(suggestionCount))
    }
    const observer = new ResizeObserver(follow)
    observer.observe(ta)
    window.addEventListener('resize', follow)
    // capture — 패널 등 조상 요소의 스크롤도 받는다 (scroll은 버블링하지 않음)
    window.addEventListener('scroll', follow, true)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', follow)
      window.removeEventListener('scroll', follow, true)
    }
  }, [suggestionCount])

  function closeSuggestions(): void {
    clearTimeout(debounceRef.current)
    searchSeqRef.current++ // 날아간 검색이 뒤늦게 패널을 되열지 못하게
    setSuggestions([])
  }

  /** 열린 추천이 아직 커서 앞 토큰을 가리키는지 — 클릭으로 커서를 옮기면 낡는다 */
  function suggestionsAtCaret(ta: HTMLTextAreaElement): boolean {
    return (
      suggestions.length > 0 &&
      ta.selectionStart === ta.selectionEnd &&
      suggestionTokenAtCursor(ta.value, tokenStart, ta.selectionStart, suggestions[0].kind)
    )
  }

  /** caret: 입력 없이 커서만 옮겨 띄우는 추천 (passive 참고) */
  function refreshSuggestions(text: string, cursor: number, caret = false): void {
    clearTimeout(debounceRef.current)
    clearTimeout(blurTimerRef.current)
    const seq = ++searchSeqRef.current // 이 시점 이전에 발사된 검색 결과는 전부 무효
    handledCaretRef.current = cursor
    setPassive(caret)
    const before = text.slice(0, cursor)

    // 주석 구간(# 뒤)에서는 추천 안 함 — 어차피 전송 안 되는 텍스트
    const lineStart = before.lastIndexOf('\n') + 1
    if (before.slice(lineStart).includes('#')) {
      setSuggestions([])
      return
    }

    const frag = /<([^<>|]*)$/.exec(before)
    if (frag) {
      // 커서를 옮겨 띄웠다면 커서 뒤까지 이어진 조각 이름 전체로 찾는다 (닫는 > 제외)
      const name = caret
        ? text
            .slice(cursor - frag[1].length, suggestionTokenEnd(text, cursor, 'frag'))
            .replace(/>$/, '')
        : frag[1]
      const paths = fragmentPaths(name)
      setTokenStart(cursor - frag[1].length)
      setSuggestions(paths.map((path) => ({ kind: 'frag', path })))
      setSelected(0)
      if (paths.length > 0) placePopup(paths.length)
      return
    }

    let sepIdx = -1
    for (let i = before.length - 1; i >= 0; i--) {
      if (TAG_TOKEN_SEPARATORS.test(before[i])) {
        sepIdx = i
        break
      }
    }
    const rawToken = before.slice(sepIdx + 1)
    const token = rawToken.trimStart()
    const start = sepIdx + 1 + (rawToken.length - token.length)
    // 커서를 옮겨 띄웠다면 커서 뒤까지 이어진 태그 전체로 찾는다 — 태그는 쉼표·줄바꿈으로
    // 나뉘므로 "blue |eyes"는 "blue"가 아니라 "blue eyes"로 찾아야 한다
    const tag = caret ? text.slice(start, suggestionTokenEnd(text, cursor, 'tag')) : token
    // 쉼표 바로 뒤(", |long hair")처럼 커서가 태그 앞 공백에 있으면 태그 위가 아니다
    const beforeTag = caret && token === '' && /\s/.test(text[cursor] ?? '')
    if (beforeTag || tag.trim().length < 2) {
      setSuggestions([])
      return
    }
    setTokenStart(start)
    const query = tag.trim()
    const showTags = (items: TagEntry[]): void => {
      setSuggestions(items.map((t) => ({ kind: 'tag' as const, ...t })))
      setSelected(0)
      if (items.length > 0) placePopup(items.length)
    }
    // 캐시로 답할 수 있으면 디바운스·IPC 없이 즉시
    const cached = cachedTagSuggestions(query, TAG_SUGGESTION_LIMIT)
    if (cached) {
      showTags(cached)
      return
    }
    // 다른 태그로 옮겨 간 경우 — 검색이 끝날 때까지 이전 태그의 목록을 남기지 않는다
    if (caret) setSuggestions([])
    debounceRef.current = setTimeout(() => {
      void window.nais
        .invoke('tags:search', { query, limit: TAG_SUGGESTION_LIMIT })
        .then(({ items }) => {
          rememberTagSuggestions(query, TAG_SUGGESTION_LIMIT, items)
          if (searchSeqRef.current !== seq) return // 스테일 — 그 사이 입력이 바뀜
          showTags(items)
        })
    }, 90)
  }

  function complete(s: Suggestion): void {
    const ta = textareaRef.current
    if (!ta || tokenStart < 0) return
    const cursor = ta.selectionStart
    // 커서가 토큰을 벗어났다면 넣지 않는다 — 넣으면 tokenStart~cursor 구간이 복제된다
    if (!suggestionTokenAtCursor(value, tokenStart, cursor, s.kind)) {
      closeSuggestions()
      return
    }
    // 입력 중이면 커서까지만, 커서를 옮겨 띄웠다면 그 태그 전체를 바꾼다
    const end = passive ? suggestionTokenEnd(value, cursor, s.kind) : cursor
    let insert = s.kind === 'frag' ? s.path + '>' : s.tag
    // 완성 후 바로 다음 태그를 이어 칠 수 있게 ", " 부착 (뒤에 이미 쉼표가 있으면 생략)
    if (!value.slice(end).trimStart().startsWith(',')) insert += ', '
    const next = value.slice(0, tokenStart) + insert + value.slice(end)
    onValueChange(next)
    closeSuggestions()
    caretMovePendingRef.current = false
    const pos = tokenStart + insert.length
    completingRef.current = true
    requestAnimationFrame(() => {
      ta.setSelectionRange(pos, pos)
      ta.focus()
      handledCaretRef.current = pos // 완성한 태그로 추천이 다시 뜨지 않게
      completingRef.current = false
    })
  }

  function handleCaretMove(ta: HTMLTextAreaElement): void {
    // 범위를 선택하면 닫는다 (남겨 두면 완성이 엉뚱한 자리에 들어간다)
    if (ta.selectionStart !== ta.selectionEnd) {
      handledCaretRef.current = -1
      if (suggestions.length > 0) closeSuggestions()
      return
    }
    if (findOpen || completingRef.current) return
    if (ta.selectionStart === handledCaretRef.current) return
    // 클릭·방향키로 커서를 옮기면 그 자리 태그로 다시 추천한다 (passive)
    refreshSuggestions(ta.value, ta.selectionStart, true)
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md border border-line bg-paper transition-colors',
        negative && 'border-danger/25',
        className
      )}
    >
      <div
        ref={mirrorRef}
        aria-hidden
        className={cn(
          TYPO,
          'pointer-events-none absolute inset-0 overflow-hidden text-transparent'
        )}
      >
        {ranges.map((r) =>
          r.bg ? (
            <span key={r.start} style={{ background: r.bg, borderRadius: 3 }}>
              {value.slice(r.start, r.end)}
            </span>
          ) : (
            <span key={r.start}>{value.slice(r.start, r.end)}</span>
          )
        )}
        {value.endsWith('\n') && '​'}
      </div>

      {/* 찾기 하이라이트 — 가중치 미러 위에 한 겹 더 (글자는 투명, 배경만) */}
      {findOpen && hits.length > 0 && (
        <div
          ref={findMirrorRef}
          aria-hidden
          className={cn(
            TYPO,
            'pointer-events-none absolute inset-0 overflow-hidden text-transparent'
          )}
        >
          {hits.map((start, i) => (
            <span key={start}>
              {value.slice(i === 0 ? 0 : hits[i - 1] + query.length, start)}
              <span style={i === current ? FIND_HIT_CURRENT_STYLE : FIND_HIT_STYLE}>
                {value.slice(start, start + query.length)}
              </span>
            </span>
          ))}
          {value.slice(hits[hits.length - 1] + query.length)}
        </div>
      )}

      <textarea
        ref={textareaRef}
        aria-label={ariaLabel}
        className={cn(
          TYPO,
          'relative block h-full w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted'
        )}
        style={{ caretColor: 'var(--ink)' }}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          caretMovePendingRef.current = false
          closeWiki()
          onValueChange(e.target.value)
          refreshSuggestions(e.target.value, e.target.selectionStart)
        }}
        onScroll={() => {
          syncScroll()
          closeWiki()
        }}
        onMouseMove={(e) => {
          if (wikiActive && e.buttons === 0) hoverWiki(e.clientX, e.clientY)
        }}
        onMouseLeave={() => {
          if (activeWiki) scheduleCloseWiki()
          else {
            wikiSeqRef.current++
            clearTimeout(wikiHoverTimerRef.current)
          }
        }}
        onMouseDown={closeWiki}
        onFocus={() => {
          clearTimeout(blurTimerRef.current)
          caretMovePendingRef.current = false
        }}
        onClick={(e) => {
          if (e.detail >= 2) return
          handleCaretMove(e.currentTarget)
        }}
        onSelect={(e) => {
          const ta = e.currentTarget
          // 범위를 선택하면 닫는다 (남겨 두면 완성이 엉뚱한 자리에 들어간다)
          if (ta.selectionStart !== ta.selectionEnd) {
            handledCaretRef.current = -1
            caretMovePendingRef.current = false
            if (suggestions.length > 0) closeSuggestions()
            return
          }
          if (suggestions.length > 0 && !suggestionsAtCaret(ta)) {
            closeSuggestions()
          }
          if (caretMovePendingRef.current) {
            handleCaretMove(ta)
          }
        }}
        onDoubleClick={(e) => {
          const ta = e.currentTarget
          const fragment = fragmentAtSelection(value, ta.selectionStart, ta.selectionEnd)
          if (!fragment) return
          closeSuggestions()
          useFragmentsStore.getState().openEditor(fragment.id)
        }}
        onKeyDown={(e) => {
          if (activeWiki) {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              e.stopPropagation()
              closeWiki()
              return
            }
            closeWiki()
          }
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault()
            e.stopPropagation()
            openFind()
            return
          }
          if (e.key === 'Escape' && findOpen) {
            e.preventDefault()
            e.stopPropagation()
            closeFind()
            return
          }
          const isCaretNav = !e.shiftKey && CARET_NAV_KEYS.has(e.key)
          if (suggestions.length > 0) {
            if (e.key !== 'Escape' && !suggestionsAtCaret(e.currentTarget)) {
              // 낡은 추천 — 닫고 키는 원래대로 (Enter는 줄바꿈, 방향키는 커서 이동)
              closeSuggestions()
              caretMovePendingRef.current = isCaretNav
              return
            }
            if (passive) {
              // 커서를 옮겨 띄운 추천은 클릭으로만 완성 — Tab·Esc·Enter·방향키는 원래 동작 유지
              if (e.key === 'Tab' || e.key === 'Escape') {
                closeSuggestions()
              }
              caretMovePendingRef.current = isCaretNav
              return
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSelected((selected + 1) % suggestions.length)
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSelected((selected - 1 + suggestions.length) % suggestions.length)
              return
            }
            if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
              e.preventDefault()
              complete(suggestions[selected])
              return
            }
            if (e.key === 'Tab') {
              closeSuggestions()
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              closeSuggestions()
              return
            }
          }
          caretMovePendingRef.current = isCaretNav
        }}
        onKeyUp={(e) => {
          if (!caretMovePendingRef.current) return
          caretMovePendingRef.current = false
          if (CARET_NAV_KEYS.has(e.key)) {
            handleCaretMove(e.currentTarget)
          }
        }}
        onBlur={() => {
          // 포커스가 떠나면 추천 닫기. seq를 올려 in-flight 검색 결과가 뒤늦게 패널을
          // 되열지 못하게 한다 (B7). 150ms 지연은 추천 클릭이 blur보다 먼저 처리되도록.
          clearTimeout(debounceRef.current)
          clearTimeout(blurTimerRef.current)
          searchSeqRef.current++
          caretMovePendingRef.current = false
          handledCaretRef.current = -1
          blurTimerRef.current = setTimeout(() => setSuggestions([]), 150)
        }}
      />

      {/* 찾기 바 — 우상단. Enter=다음, Shift+Enter=이전, Esc=닫기(그 자리에 커서) */}
      {findOpen && (
        <div
          data-prompt-find
          className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1 rounded-md border border-line bg-paper/95 p-1 shadow-lg backdrop-blur-sm"
        >
          <Search size={12} className="ml-0.5 shrink-0 text-faint" />
          <input
            ref={findInputRef}
            className="w-28 bg-transparent font-mono text-[12px] text-ink outline-none placeholder:font-sans placeholder:text-muted"
            placeholder={t('ui.find')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setHit(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                closeFind()
              } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault()
                e.stopPropagation()
                findInputRef.current?.select()
              }
            }}
          />
          <span className="shrink-0 font-mono text-[10.5px] text-muted">
            {query ? `${hits.length === 0 ? 0 : current + 1}/${hits.length}` : ''}
          </span>
          <button
            className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink disabled:opacity-30"
            title={t('ui.previousShiftEnter')}
            disabled={hits.length === 0}
            onClick={() => step(-1)}
          >
            <ChevronUp size={13} />
          </button>
          <button
            className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink disabled:opacity-30"
            title={t('ui.nextEnter')}
            disabled={hits.length === 0}
            onClick={() => step(1)}
          >
            <ChevronDown size={13} />
          </button>
          <button
            className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink"
            title={t('ui.closeEsc')}
            onClick={closeFind}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {tokens !== null && (
        <span
          className={cn(
            'pointer-events-none absolute bottom-1 right-1.5 rounded bg-paper/85 px-1 font-mono text-[10.5px] backdrop-blur-sm',
            tokens > tokenLimit ? 'text-danger-ink' : 'text-muted'
          )}
          title={
            tokens > tokenLimit
              ? t(
                  'ui.overTheLimitValueValueTokensTheExcessIsCutOffAndNotApplied',
                  tokens,
                  tokenLimit
                )
              : t('ui.valueValueTokens', tokens, tokenLimit)
          }
        >
          {tokens}/{tokenLimit}
        </span>
      )}

      {activeWiki && suggestions.length === 0 && (
        <TagWikiTooltip
          key={activeWiki.tag}
          tag={activeWiki.tag}
          anchor={activeWiki.anchor}
          onPointerEnter={keepWiki}
          onPointerLeave={scheduleCloseWiki}
        />
      )}

      {suggestions.length > 0 &&
        popupPos &&
        createPortal(
          <div
            data-prompt-suggestions={passive ? 'passive' : 'active'}
            className="fixed z-50 min-w-52 max-w-72 overflow-hidden rounded-md border border-line bg-surface shadow-xl"
            style={{ left: popupPos.left, top: popupPos.top, pointerEvents: 'auto' }}
          >
            {suggestions.map((s, i) => (
              <button
                key={s.kind === 'frag' ? `f:${s.path}` : `t:${s.tag}`}
                className={cn(
                  'flex w-full items-center gap-2 px-2.5 py-1 text-left font-mono text-[12px] text-muted hover:bg-surface-2 hover:text-ink',
                  !passive && i === selected && 'bg-surface-2 text-ink'
                )}
                onMouseDown={(e) => {
                  e.preventDefault()
                  complete(s)
                }}
              >
                {s.kind === 'frag' ? (
                  <span className="truncate text-tag-fragment">{`<${s.path}>`}</span>
                ) : (
                  <>
                    <span className={cn('min-w-0 flex-1 truncate', TYPE_COLORS[s.type])}>
                      {s.tag}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-faint">
                      {formatCount(s.count)}
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
})
