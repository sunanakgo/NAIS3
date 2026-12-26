/** 스튜디오 히스토리의 날짜 묶음 — 스크롤하면서 언제 만든 것인지 알 수 있게 */

export interface HistoryGroup<T> {
  /** 로컬 자정 (ms) — 묶음의 key. 시각을 모르는 기록만 있으면 null */
  day: number | null
  items: T[]
}

/** SQLite의 datetime('now')는 시간대 표시가 없는 UTC라 그대로 읽으면 현지 시각으로 오해된다 */
const SQLITE_UTC = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

export function parseCreatedAt(value: string): number | null {
  const time = Date.parse(value.replace(SQLITE_UTC, '$1T$2Z'))
  return Number.isNaN(time) ? null : time
}

export const startOfDay = (time: number): number => new Date(time).setHours(0, 0, 0, 0)

/** 목록 순서를 지키며 날짜별로 묶는다. 시각을 모르는 기록은 앞 묶음에 둔다 */
export function groupByDay<T extends { createdAt: string }>(
  items: readonly T[]
): HistoryGroup<T>[] {
  const groups: HistoryGroup<T>[] = []
  for (const item of items) {
    const time = parseCreatedAt(item.createdAt)
    const day = time === null ? null : startOfDay(time)
    const last = groups[groups.length - 1]
    if (last && (day === null || last.day === day)) last.items.push(item)
    else groups.push({ day, items: [item] })
  }
  return groups
}

/** 오늘·어제·그저께는 상대 표현, 그 전은 날짜로 적는다 */
export function dayLabel(day: number, now: number, lang: string): string {
  // 서머타임이 바뀌는 날은 23/25시간이라 반올림한다
  const days = Math.round((startOfDay(now) - day) / 86_400_000)
  if (days >= 0 && days < 3) {
    return new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-days, 'day')
  }
  const sameYear = new Date(day).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(lang, {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(day)
}
