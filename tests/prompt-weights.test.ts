import { describe, expect, it } from 'vitest'
import { highlightRanges, parseWeights } from '../src/renderer/src/lib/prompt-weights'

function segmentFor(text: string, sub: string): number {
  const idx = text.indexOf(sub)
  const segs = parseWeights(text)
  const seg = segs.find((s) => s.start <= idx && idx + sub.length <= s.end)
  if (!seg) throw new Error(`no segment covering ${sub}: ${JSON.stringify(segs)}`)
  return seg.weight
}

describe('NAI 가중치 파서', () => {
  it('가중치 없는 텍스트는 단일 세그먼트 1.0', () => {
    expect(parseWeights('1girl, solo')).toEqual([{ start: 0, end: 11, weight: 1 }])
  })

  it('중괄호는 중첩당 ×1.05', () => {
    expect(segmentFor('a {b} c', 'b')).toBeCloseTo(1.05, 10)
    expect(segmentFor('{{{best quality}}}', 'best quality')).toBeCloseTo(1.05 ** 3, 10)
  })

  it('대괄호는 중첩당 ÷1.05', () => {
    expect(segmentFor('a [b] c', 'b')).toBeCloseTo(1 / 1.05, 10)
    expect(segmentFor('[[x]]', 'x')).toBeCloseTo(1.05 ** -2, 10)
  })

  it('수치 가중치 N::...:: (실캡처 형식)', () => {
    expect(segmentFor('1.0::mature women::, black hair', 'mature women')).toBe(1.0)
    expect(segmentFor('-3:: artist collaboration ::, x', 'artist collaboration')).toBe(-3)
    expect(segmentFor('-1::flat color::', 'flat color')).toBe(-1)
  })

  it('수치 가중치 밖은 1.0으로 복귀', () => {
    expect(segmentFor('-1::flat color::, smile', 'smile')).toBe(1)
  })

  it('수치 가중치 안의 중괄호는 곱으로 누적', () => {
    expect(segmentFor('1.2::a {b} c::', 'b')).toBeCloseTo(1.2 * 1.05, 10)
  })

  it('세그먼트는 전체 텍스트를 빈틈없이 덮는다', () => {
    const text = '{{masterpiece}}, 1.5::glow::, [dark], plain'
    const segs = parseWeights(text)
    expect(segs[0].start).toBe(0)
    expect(segs[segs.length - 1].end).toBe(text.length)
    for (let i = 1; i < segs.length; i++) {
      expect(segs[i].start).toBe(segs[i - 1].end)
    }
  })

  it('짝이 안 맞는 닫는 괄호는 무시 (음수 깊이 방지)', () => {
    expect(segmentFor('a } b', 'b')).toBe(1)
  })

  it('단독 콜론이나 숫자는 수치 가중치로 오인하지 않는다', () => {
    expect(parseWeights('1girl, score: 9, -2026, ::orphan::')).toEqual([
      { start: 0, end: 34, weight: 1 }
    ])
  })

  it('highlightRanges는 주석 > 조각 > 가중치 우선순위로 빈틈없이 병합한다', () => {
    const text = '# {comment <frag>}\n{{a <hair> b}}, 1.5::c::'
    const ranges = highlightRanges(text)
    expect(ranges[0].start).toBe(0)
    expect(ranges[ranges.length - 1].end).toBe(text.length)
    for (let i = 1; i < ranges.length; i++) {
      expect(ranges[i].start).toBe(ranges[i - 1].end)
      expect(ranges[i].bg).not.toBe(ranges[i - 1].bg)
    }
    // 첫 줄 전체가 주석 배경으로 단일 병합
    expect(ranges[0].end).toBe('# {comment <frag>}'.length)
    expect(ranges[0].bg).toContain('--comment-mark')
    // <hair> 조각이 가중치보다 우선
    const fragIdx = text.indexOf('<hair>')
    const fragRange = ranges.find((r) => r.start <= fragIdx && fragIdx < r.end)
    expect(fragRange?.bg).toContain('--fragment-mark')
  })

  it('대용량 프롬프트에서도 모든 구간을 정확히 덮는다', () => {
    const chunk = '1girl, {masterpiece}, 1.2::lighting::, <style/base>, # note\n'
    const text = chunk.repeat(400)
    const ranges = highlightRanges(text)
    expect(ranges[0].start).toBe(0)
    expect(ranges[ranges.length - 1].end).toBe(text.length)
    for (let i = 1; i < ranges.length; i++) {
      expect(ranges[i].start).toBe(ranges[i - 1].end)
    }
  })
})
