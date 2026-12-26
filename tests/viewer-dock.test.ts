import { describe, expect, it } from 'vitest'
import {
  DOCK_BOTTOM,
  DOCK_RIGHT,
  DOCK_RIGHT_WIDE,
  viewerDock
} from '../src/renderer/src/lib/viewer-dock'

const PORTRAIT = 832 / 1216
const LANDSCAPE = 1216 / 832

describe('viewer dock', () => {
  it('stands beside a portrait image and lies under a landscape one', () => {
    for (const panel of [
      { width: 420, height: 572 },
      { width: 532, height: 652 },
      { width: 692, height: 832 },
      { width: 1170, height: 938 }
    ]) {
      expect(viewerDock(panel, PORTRAIT).edge).toBe('right')
      expect(viewerDock(panel, LANDSCAPE).edge).toBe('bottom')
    }
  })

  it('follows the panel shape for a square image', () => {
    expect(viewerDock({ width: 532, height: 652 }, 1).edge).toBe('bottom')
    expect(viewerDock({ width: 1170, height: 938 }, 1).edge).toBe('right')
  })

  it('centers the image in the panel only with space the image cannot use', () => {
    // 세로 그림 양옆이 넉넉하면 막대 폭만큼 맞은편도 비운다
    expect(viewerDock({ width: 692, height: 832 }, PORTRAIT).balance).toBe(DOCK_RIGHT)
    expect(viewerDock({ width: 692, height: 832 }, LANDSCAPE).balance).toBe(DOCK_BOTTOM)
    // 폭이 빠듯하면 그림을 줄이지 않고 그만큼만 비운다
    const tight = viewerDock({ width: 532, height: 652 }, PORTRAIT)
    expect(tight.balance).toBeGreaterThan(0)
    expect(tight.balance).toBeLessThan(DOCK_RIGHT)
    expect(viewerDock({ width: 420, height: 572 }, PORTRAIT).balance).toBe(0)
  })

  it('widens for labels only when a centered image keeps its full height', () => {
    // 1920×1008 창의 뷰어
    const fhd = { width: 1170, height: 938 }
    expect(viewerDock(fhd, PORTRAIT)).toEqual({
      edge: 'right',
      thickness: DOCK_RIGHT_WIDE,
      balance: DOCK_RIGHT_WIDE
    })
    expect(viewerDock(fhd, 1).thickness).toBe(DOCK_RIGHT)
    expect(viewerDock({ width: 692, height: 832 }, PORTRAIT).thickness).toBe(DOCK_RIGHT)
  })
})
