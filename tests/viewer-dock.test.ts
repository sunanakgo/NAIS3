import { describe, expect, it } from 'vitest'
import {
  DOCK_BOTTOM,
  DOCK_RIGHT,
  DOCK_RIGHT_WIDE,
  skipIconDock,
  viewerDock
} from '../src/renderer/src/lib/viewer-dock'

const PORTRAIT = 832 / 1216
const LANDSCAPE = 1216 / 832

describe('viewer dock', () => {
  it.each([
    [PORTRAIT, 998, 603],
    [1, 1328, 933],
    [LANDSCAPE, 1778, 1383]
  ])(
    'skips the icon rail between a labeled rail and a bottom bar at ratio %f',
    (ratio, wide, narrow) => {
      const height = 1036
      const widths = [wide, wide - 90, wide - 180, wide - 270, narrow]
      for (const path of [widths, widths.toReversed()]) {
        const skip = skipIconDock({ from: path[0], to: path.at(-1)! }, height, ratio)
        expect(skip).toBe(true)
        const docks = path.map((width) => viewerDock({ width, height }, ratio, skip))
        expect(docks.some((d) => d.edge === 'right' && d.thickness === DOCK_RIGHT)).toBe(false)
        expect(docks.filter((d, i) => i && d.edge !== docks[i - 1].edge)).toHaveLength(1)
        expect(docks.at(-1)).toEqual(viewerDock({ width: path.at(-1)!, height }, ratio))
      }
    }
  )

  it('keeps the icon rail when it is an endpoint or the width is changed manually', () => {
    const height = 1036
    expect(skipIconDock({ from: 998, to: 800 }, height, PORTRAIT)).toBe(false)
    expect(skipIconDock({ from: 603, to: 800 }, height, PORTRAIT)).toBe(false)
    expect(viewerDock({ width: 800, height }, PORTRAIT)).toMatchObject({
      edge: 'right',
      thickness: DOCK_RIGHT
    })
  })

  it('reserves the same 32px controls and 10px insets on either edge', () => {
    // Leave 12px beyond a full-size landscape and its toolbar for the opposite margin.
    expect(viewerDock({ width: 1236, height: 916 }, LANDSCAPE)).toEqual({
      edge: 'bottom',
      thickness: 52,
      balance: 12
    })
    expect(viewerDock({ width: 916, height: 1236 }, PORTRAIT)).toEqual({
      edge: 'right',
      thickness: 52,
      balance: 12
    })
  })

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
