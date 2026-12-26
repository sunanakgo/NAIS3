import { describe, expect, it } from 'vitest'
import { dayLabel, groupByDay, parseCreatedAt } from '../src/renderer/src/lib/history-groups'

const at = (id: number, createdAt: string): { id: number; createdAt: string } => ({ id, createdAt })
const local = (y: number, m: number, d: number, h = 12): number => new Date(y, m, d, h).getTime()

describe('history day groups', () => {
  it('reads SQLite timestamps as UTC', () => {
    expect(parseCreatedAt('2026-03-01 09:30:00')).toBe(Date.UTC(2026, 2, 1, 9, 30))
    expect(parseCreatedAt('2026-03-01T09:30:00.000Z')).toBe(Date.UTC(2026, 2, 1, 9, 30))
    expect(parseCreatedAt('not a date')).toBeNull()
  })

  it('groups by local day, keeps the order, and leaves undated items in place', () => {
    const iso = (time: number): string => new Date(time).toISOString()
    const groups = groupByDay([
      at(1, iso(local(2026, 2, 2, 23))),
      at(2, 'unknown'),
      at(3, iso(local(2026, 2, 2, 1))),
      at(4, iso(local(2026, 2, 1, 23)))
    ])
    expect(groups.map((g) => g.items.map((i) => i.id))).toEqual([[1, 2, 3], [4]])
    expect(groups[0].day).toBe(new Date(2026, 2, 2).getTime())
  })

  it('uses relative names only for the last three days', () => {
    const now = local(2026, 2, 10)
    const day = (d: number): number => new Date(2026, 2, d).getTime()
    expect(dayLabel(day(10), now, 'en')).toBe('today')
    expect(dayLabel(day(9), now, 'en')).toBe('yesterday')
    expect(dayLabel(day(7), now, 'en')).toContain('March 7')
    expect(dayLabel(new Date(2025, 11, 31).getTime(), now, 'en')).toContain('2025')
  })
})
