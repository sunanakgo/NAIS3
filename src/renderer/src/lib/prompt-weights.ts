/**
 * NAI 가중치 문법 파서 — 프롬프트 에디터의 배경 하이라이트용.
 *
 * 실제 NAI 문법 (실캡처 fixture에서 확인):
 * - {...}  : 중첩당 ×1.05
 * - [...]  : 중첩당 ÷1.05
 * - N::...:: : 수치 가중치 (예: "1.0::mature women::", "-3:: artist collaboration ::")
 *   음수도 가능. 내부의 중괄호는 곱으로 누적된다.
 */

export interface WeightSegment {
  start: number
  end: number
  weight: number
}

const STEP = 1.05
const NUMERIC_OPEN = /(-?\d+(?:\.\d+)?)::/y

export function parseWeights(text: string): WeightSegment[] {
  const segments: WeightSegment[] = []
  let braces = 0
  let brackets = 0
  const numeric: number[] = []

  const effective = (): number => {
    const base = numeric.length > 0 ? numeric[numeric.length - 1] : 1
    return base * Math.pow(STEP, braces) * Math.pow(STEP, -brackets)
  }

  let segStart = 0
  let segWeight = effective()
  const boundary = (pos: number): void => {
    const w = effective()
    if (w === segWeight) return
    if (pos > segStart) segments.push({ start: segStart, end: pos, weight: segWeight })
    segStart = pos
    segWeight = w
  }

  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '{') {
      braces++
      boundary(i) // 여는 괄호는 안쪽 가중치에 포함
      i++
    } else if (ch === '}') {
      if (braces > 0) braces--
      boundary(i + 1) // 닫는 괄호까지 안쪽 가중치
      i++
    } else if (ch === '[') {
      brackets++
      boundary(i)
      i++
    } else if (ch === ']') {
      if (brackets > 0) brackets--
      boundary(i + 1)
      i++
    } else if (ch === ':' && numeric.length > 0 && text.startsWith('::', i)) {
      numeric.pop()
      boundary(i + 2)
      i += 2
    } else {
      if (ch === '-' || (ch >= '0' && ch <= '9')) {
        NUMERIC_OPEN.lastIndex = i
        const m = NUMERIC_OPEN.exec(text)
        if (m) {
          numeric.push(Number(m[1]))
          boundary(i)
          i += m[0].length
          continue
        }
      }
      i++
    }
  }
  if (text.length > segStart)
    segments.push({ start: segStart, end: text.length, weight: segWeight })
  return segments
}

/**
 * 가중치 → 하이라이트 배경. 1.0은 투명(null).
 * 강조(>1) = 붉은색, 약화(<1)·음수 = 파란색. 강도는 1.05 스텝 수 비례.
 */
export function weightBackground(weight: number): string | null {
  if (weight === 1) return null
  if (weight <= 0) return tint('--weight-down', MARK_ALPHA.weightNegative)
  const steps = Math.abs(Math.log(weight) / Math.log(STEP))
  const alpha = Math.min(0.1 + steps * 0.09, MARK_ALPHA.weight)
  return tint(weight > 1 ? '--weight-up' : '--weight-down', alpha)
}

/**
 * Maximum alpha per highlight. buildWhimsTokens pre-adjusts each theme's highlight colors
 * so body text stays readable even at these alphas.
 */
export const MARK_ALPHA = {
  weight: 0.48,
  weightNegative: 0.45,
  fragment: 0.3,
  comment: 0.28
} as const

/** Makes a CSS color token (a variable defined in main.css) translucent by alpha */
function tint(token: string, alpha: number): string {
  return `color-mix(in srgb, var(${token}) ${(alpha * 100).toFixed(1)}%, transparent)`
}

/** 조각 구문 <...> 하이라이트 (NAIS2의 녹색 계승) */
const FRAGMENT_BG = tint('--fragment-mark', MARK_ALPHA.fragment)

/** 주석 줄(#로 시작) — 전송에서 제외됨을 회색 배경으로 표시 */
const COMMENT_BG = tint('--comment-mark', MARK_ALPHA.comment)

/** #로 시작하는 줄 전체의 [시작, 끝) 구간 (removeComments와 동일 규칙 — 줄 중간 #는 태그) */
function commentSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) {
      spans.push({ start: offset, end: offset + line.length })
    }
    offset += line.length + 1 // '\n'
  }
  return spans
}

export interface HighlightRange {
  start: number
  end: number
  bg: string | null
}

/** 가중치 + 조각 + 주석을 합친 최종 하이라이트 구간. 주석 > 조각 > 가중치 순으로 우선 */
export function highlightRanges(text: string): HighlightRange[] {
  const fragments = [...text.matchAll(/<[^<>\n]+>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length
  }))
  const comments = commentSpans(text)

  // 경계점: 가중치 세그먼트 + 조각 + 주석 경계
  const bounds = new Set<number>([0, text.length])
  const weights = parseWeights(text)
  for (const s of weights) {
    bounds.add(s.start)
    bounds.add(s.end)
  }
  for (const f of fragments) {
    bounds.add(f.start)
    bounds.add(f.end)
  }
  for (const c of comments) {
    bounds.add(c.start)
    bounds.add(c.end)
  }
  const sorted = [...bounds].sort((a, b) => a - b)

  const ranges: HighlightRange[] = []
  let ci = 0
  let fi = 0
  let wi = 0
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i]
    const end = sorted[i + 1]
    while (ci < comments.length && comments[ci].end <= start) ci++
    while (fi < fragments.length && fragments[fi].end <= start) fi++
    while (wi < weights.length && weights[wi].end <= start) wi++
    const inComment = ci < comments.length && comments[ci].start <= start
    const inFragment = fi < fragments.length && fragments[fi].start <= start
    const weight = wi < weights.length && weights[wi].start <= start ? weights[wi].weight : 1
    const bg = inComment ? COMMENT_BG : inFragment ? FRAGMENT_BG : weightBackground(weight)
    // 같은 배경이면 직전 구간에 병합
    const prev = ranges[ranges.length - 1]
    if (prev && prev.bg === bg) prev.end = end
    else ranges.push({ start, end, bg })
  }
  return ranges
}
