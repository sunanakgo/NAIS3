import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createGatewayRouter, type GatewayImageOps } from '../src/gateway/routes'
import { expandMaskBlocks, maskBlockGrid } from '../src/shared/inpaint-mask'
import type { GenerationRequest } from '../src/shared/types'

const request: GenerationRequest = {
  prompt: '1girl',
  negativePrompt: '',
  model: 'nai-diffusion-4-5-full',
  width: 300,
  height: 412,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: 0,
  variety: false,
  qualityToggle: false,
  ucPreset: 2,
  characterPrompts: [],
  useCoords: false
}

interface FakeImages extends GatewayImageOps {
  resize: Mock<GatewayImageOps['resize']>
  normalizeMask: Mock<GatewayImageOps['normalizeMask']>
}

function fakeImages(): FakeImages {
  return {
    size: async () => ({ width: 1, height: 1 }),
    prepareReference: async () => '',
    resize: vi.fn(async (_image: Buffer, width: number, height: number) =>
      Buffer.from(`resized ${width}x${height}`)
    ),
    normalizeMask: vi.fn(
      async (_mask: string, width: number, height: number) => `mask ${width}x${height}`
    ),
    freeBgCodec: { prepare: async (image) => image, decode: async (image) => image }
  }
}

const resources = {
  countT5Tokens: async () => [],
  countQwenTokens: async () => [],
  searchTags: async () => []
}

/** Runs the generate route and returns the payload it sent to NovelAI */
async function sentPayload(
  images: GatewayImageOps,
  changes: Partial<GenerationRequest>
): Promise<Record<string, unknown>> {
  let body = ''
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      body = String(init.body)
      return new Response('stop here', { status: 500 })
    })
  )
  const route = createGatewayRouter({ images, resources })
  await expect(
    route('generate', { token: 't', request: { ...request, ...changes } })
  ).rejects.toThrow('Generation failed 500')
  return JSON.parse(body) as Record<string, unknown>
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('browser gateway image to image', () => {
  it('snaps the source to multiples of 64 and normalizes the mask, as the desktop app does', async () => {
    const images = fakeImages()
    const payload = await sentPayload(images, {
      source: {
        imageBase64: Buffer.from('source').toString('base64'),
        maskBase64: 'raw mask',
        strength: 0.7,
        noise: 0
      }
    })
    expect(images.resize).toHaveBeenCalledWith(expect.any(Buffer), 320, 384)
    expect(images.normalizeMask).toHaveBeenCalledWith('raw mask', 320, 384)
    const parameters = payload.parameters as Record<string, unknown>
    expect(parameters.width).toBe(320)
    expect(parameters.height).toBe(384)
    expect(parameters.image).toBe(Buffer.from('resized 320x384').toString('base64'))
    expect(parameters.mask).toBe('mask 320x384')
  })

  it('leaves a source that already fits alone and never sends a negative noise seed', async () => {
    const images = fakeImages()
    const payload = await sentPayload(images, {
      width: 832,
      height: 1216,
      source: { imageBase64: 'c291cmNl', strength: 0.7, noise: 0 }
    })
    expect(images.resize).not.toHaveBeenCalled()
    expect(images.normalizeMask).not.toHaveBeenCalled()
    const parameters = payload.parameters as Record<string, unknown>
    expect(parameters.image).toBe('c291cmNl')
    // The request's seed is 0: seed - 1 would be -1
    expect(parameters.extra_noise_seed).toBe(0)
  })
})

describe('inpaint mask blocks', () => {
  it('turns each 8×8 block white when its average is brighter than 25', () => {
    expect(maskBlockGrid(16, 8)).toEqual({ width: 2, height: 1 })
    const rgba = expandMaskBlocks([26, 25], 1, 16, 8, 4)
    // First block white and opaque, second black and opaque
    expect([...rgba.slice(0, 4)]).toEqual([255, 255, 255, 255])
    expect([...rgba.slice(8 * 4, 8 * 4 + 4)]).toEqual([0, 0, 0, 255])
    expect(expandMaskBlocks([26, 25], 1, 16, 8, 3)).toHaveLength(16 * 8 * 3)
  })
})
