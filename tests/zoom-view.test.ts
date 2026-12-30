import { describe, expect, it } from 'vitest'
import {
  clampView,
  containSize,
  detailZoom,
  FIT_VIEW,
  MAX_ZOOM,
  panBy,
  stepZoom,
  viewTransform,
  zoomAt
} from '../src/renderer/src/lib/zoom-view'

const BOX = { width: 1000, height: 800 }
const FITTED = containSize(BOX, { width: 832, height: 1216 })

describe('zoom view', () => {
  it('fits an image inside the box without cropping', () => {
    expect(FITTED.height).toBe(800)
    expect(FITTED.width).toBeCloseTo((800 * 832) / 1216)
    expect(containSize(BOX, { width: 0, height: 0 })).toEqual({ width: 0, height: 0 })
  })

  it('keeps the point under the pointer still while zooming', () => {
    const point = { x: 60, y: -120 }
    const at = (view: typeof FIT_VIEW): { x: number; y: number } => ({
      x: view.x + point.x / (FITTED.width * view.zoom),
      y: view.y + point.y / (FITTED.height * view.zoom)
    })
    const near = zoomAt(FIT_VIEW, 4, BOX, FITTED, point)
    const far = zoomAt(near, 7, BOX, FITTED, point)
    expect(at(far).x).toBeCloseTo(at(near).x)
    expect(at(far).y).toBeCloseTo(at(near).y)
    expect(at(near).y).toBeCloseTo(at(FIT_VIEW).y)
  })

  it('centers an axis that still fits and never pulls the edge into view', () => {
    // 1.5배에서 세로는 넘치지만 가로는 아직 칸보다 좁다
    const view = clampView({ zoom: 1.5, x: 0, y: 0 }, BOX, FITTED)
    expect(view.x).toBe(0.5)
    expect(view.y).toBeCloseTo(BOX.height / 2 / (FITTED.height * 1.5))
    const dragged = panBy({ zoom: 4, x: 0.5, y: 0.5 }, 99999, -99999, BOX, FITTED)
    expect(dragged.x).toBeCloseTo(BOX.width / 2 / (FITTED.width * 4))
    expect(dragged.y).toBeCloseTo(1 - BOX.height / 2 / (FITTED.height * 4))
  })

  it('returns to the whole image at the smallest zoom', () => {
    const zoomed = zoomAt(FIT_VIEW, 6, BOX, FITTED, { x: 200, y: 200 })
    expect(zoomAt(zoomed, 0.2, BOX, FITTED)).toEqual(FIT_VIEW)
    expect(viewTransform(FIT_VIEW, FITTED)).toBeUndefined()
    expect(viewTransform({ zoom: 2, x: 0.5, y: 0.5 }, FITTED)).toBe('translate(0px, 0px) scale(2)')
  })

  it('steps through round pixel ratios and stops at both ends', () => {
    const pixelZoom = 1216 / 800
    const percents: number[] = []
    let zoom = 1
    for (let i = 0; i < 20 && zoom < MAX_ZOOM; i++) {
      zoom = stepZoom(zoom, pixelZoom, 'in')
      percents.push(Math.round((zoom / pixelZoom) * 100))
    }
    expect(percents.slice(0, 5)).toEqual([75, 100, 150, 200, 300])
    expect(zoom).toBe(MAX_ZOOM)
    expect(stepZoom(pixelZoom, pixelZoom, 'out')).toBeCloseTo(0.75 * pixelZoom)
    expect(stepZoom(0.75 * pixelZoom, pixelZoom, 'out')).toBe(1)
    expect(stepZoom(1, pixelZoom, 'out')).toBe(1)
  })

  it('skips steps too small to notice', () => {
    // 맞춤이 이미 97%면 100%가 아니라 150%로 간다
    expect(stepZoom(1, 1 / 0.97, 'in') * 0.97).toBeCloseTo(1.5)
  })

  it('goes to actual size, or doubles an image already shown that large', () => {
    expect(detailZoom(1.52)).toBe(1.52)
    expect(detailZoom(0.6)).toBe(2)
  })
})
