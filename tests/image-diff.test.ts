import { describe, expect, it } from 'vitest'
import { diffImageMetadata } from '../src/renderer/src/lib/image-diff'
import type { ImageMetadata } from '../src/shared/types'

const META: ImageMetadata = {
  prompt: '1girl, solo, blue hair',
  negativePrompt: 'blurry',
  seed: 1,
  steps: 28,
  cfgScale: 5,
  sampler: 'k_euler_ancestral',
  width: 832,
  height: 1216
}

describe('image metadata diff', () => {
  it('returns nothing for the same settings and reordered tags', () => {
    const diff = diffImageMetadata(META, { ...META, prompt: 'solo, blue hair,\n1girl' })
    expect(diff).toEqual({ rows: [], added: [], removed: [] })
  })

  it('lists only changed settings, including a value one side lacks', () => {
    const { rows } = diffImageMetadata(META, {
      ...META,
      seed: 2,
      cfgRescale: 0.2,
      width: 1216,
      height: 832
    })
    expect(rows.map(({ key, a, b }) => [key, a, b])).toEqual([
      ['resolution', '832×1216', '1216×832'],
      ['seed', '1', '2'],
      ['cfgRescale', '—', '0.2']
    ])
  })

  it('compares character prompts together with the main prompt', () => {
    const { added, removed } = diffImageMetadata(META, {
      ...META,
      prompt: '1girl, solo',
      characterPrompts: [{ prompt: 'red eyes', negativePrompt: '', center: { x: 0.5, y: 0.5 } }]
    })
    expect(added).toEqual(['red eyes'])
    expect(removed).toEqual(['blue hair'])
  })
})
