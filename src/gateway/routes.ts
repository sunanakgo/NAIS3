import JSZip from 'jszip'
import type { GenerationRequest } from '../shared/types'
import { analyzeArtists } from '../main/images/artists'
import {
  FreeBgRemovalError,
  removeBackgroundFree,
  type FreeBgRemovalOptions
} from '../main/images/background-removal'
import {
  buildGenerateImagePayload,
  type BuildOptions,
  type CharacterReferenceOptions,
  type VibeOptions
} from '../main/nai/payload'
import { ENDPOINTS } from '../main/nai/endpoints'
import { upscaleRequest } from '../main/nai/upscale-request'
import { inpaintingModelFor, isV5Model, modelCapabilities } from '../shared/nai-models'
import { snapNaiResolution } from '../shared/nai-resolution'
import { referencesSentFor, referenceTypeForModel } from '../shared/precise-reference'
import { parseSubscriptionResponse, type NaiSubscriptionResponse } from '../shared/subscription'
import type { TagEntry } from '../shared/tag-search'

/**
 * The browser runtime's NovelAI and Hugging Face calls. The Vite development gateway runs
 * these in Node, and the Android app runs them inside its WebView, so each host supplies
 * its own image codec and resource loaders. Both expect a global `Buffer`; the Android
 * bundle installs a polyfill before it loads this module.
 */
export interface GatewayImageOps {
  size: (image: Buffer) => Promise<{ width: number; height: number }>
  /** Precise Reference preprocessing for the model's reference format, as base64 PNG */
  prepareReference: (image: Buffer, mode: 'canvas' | 'bucket') => Promise<string>
  /** Stretches the image to exactly width×height, as PNG (sharp's fit: 'fill') */
  resize: (image: Buffer, width: number, height: number) => Promise<Buffer>
  /** The inpaint mask as NAI expects it: opaque black and white on 8×8 blocks, as base64 PNG */
  normalizeMask: (maskBase64: string, width: number, height: number) => Promise<string>
  freeBgCodec: Required<Pick<FreeBgRemovalOptions, 'prepare' | 'decode'>>
}

export interface GatewayResources {
  countT5Tokens: (texts: string[]) => Promise<number[]>
  countQwenTokens: (texts: string[]) => Promise<number[]>
  searchTags: (query: string, limit: number) => Promise<TagEntry[]>
  exactTag?: (query: string) => Promise<TagEntry | null>
}

export interface GatewayHost {
  images: GatewayImageOps
  resources: GatewayResources
  /** fetch for Space result downloads; defaults to the global fetch */
  spaceFetch?: typeof fetch
}

export type GatewayRouter = (
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<unknown>

function naiHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
    'x-correlation-id': Math.random().toString(36).slice(2, 8)
  }
}

async function subscription(token: string, signal?: AbortSignal): Promise<Response> {
  return fetch(ENDPOINTS.subscription, { headers: naiHeaders(token), signal })
}

async function extractZipImage(response: Response): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await response.arrayBuffer())
  const name = Object.keys(zip.files).find((entry) => !zip.files[entry]?.dir)
  if (!name) throw new Error('NovelAI response did not contain an image')
  return Buffer.from(await zip.file(name)!.async('uint8array'))
}

function imageInput(value: unknown): Buffer {
  return Buffer.from(String(value ?? '').replace(/^data:[^,]+,/, ''), 'base64')
}

interface BrowserVibeInput {
  id: number
  imageBase64: string
  strength: number
  informationExtracted: number
  encodedBase64?: string
  /** 메타데이터에서 복원한 바이브 — imageBase64는 원본이 아닌 썸네일이라 인코딩하면 안 된다 */
  encodedOnly?: boolean
}

interface BrowserCharRefInput {
  imageBase64: string
  referenceType: CharacterReferenceOptions['referenceType']
  strength: number
  fidelity: number
}

async function prepareVibes(
  token: string,
  model: string,
  inputs: BrowserVibeInput[],
  signal?: AbortSignal
): Promise<{ options: VibeOptions[]; encodings: { id: number; encodedBase64: string }[] }> {
  const options: VibeOptions[] = []
  const encodings: { id: number; encodedBase64: string }[] = []
  for (const input of inputs) {
    let encoded = input.encodedBase64
    if (!encoded && input.encodedOnly) {
      // 렌더러가 먼저 번역된 오류로 멈춘다 — 여기는 Anlas를 쓰지 않기 위한 마지막 방어선
      throw new Error(
        `Vibe ${input.id} was restored from image metadata and has no encoding for ${model} at Info ${input.informationExtracted}`
      )
    }
    if (!encoded) {
      const response = await fetch(ENDPOINTS.encodeVibe, {
        method: 'POST',
        headers: naiHeaders(token),
        body: JSON.stringify({
          image: input.imageBase64,
          information_extracted: input.informationExtracted,
          model
        }),
        signal
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`Vibe encoding failed ${response.status}: ${detail.slice(0, 200)}`)
      }
      encoded = Buffer.from(await response.arrayBuffer()).toString('base64')
      encodings.push({ id: input.id, encodedBase64: encoded })
    }
    options.push({ strength: input.strength, encodedVibeBase64: encoded })
  }
  return { options, encodings }
}

export function createGatewayRouter(host: GatewayHost): GatewayRouter {
  const { images, resources } = host

  async function prepareCharRefs(
    model: string,
    inputs: BrowserCharRefInput[]
  ): Promise<CharacterReferenceOptions[]> {
    const mode = modelCapabilities(model).characterReferenceImages
    return Promise.all(
      inputs
        .filter((input) => referenceTypeForModel(input.referenceType, model) !== null)
        .map(async (input) => ({
          referenceType: input.referenceType,
          strength: input.strength,
          fidelity: input.fidelity,
          imageBase64: await images.prepareReference(Buffer.from(input.imageBase64, 'base64'), mode)
        }))
    )
  }

  return async function route(path, body, signal) {
    if (path === 'verify-token') {
      const token = String(body.token ?? '')
      const response = await subscription(token, signal)
      if (response.status === 401) return { valid: false, error: 'Invalid API token' }
      if (!response.ok) return { valid: false, error: `API error: ${response.status}` }
      return {
        valid: true,
        subscription: parseSubscriptionResponse((await response.json()) as NaiSubscriptionResponse)
      }
    }

    if (path === 'balance') {
      const response = await subscription(String(body.token ?? ''), signal)
      if (!response.ok) return { anlas: null, tier: null }
      const parsed = parseSubscriptionResponse((await response.json()) as NaiSubscriptionResponse)
      return {
        anlas: parsed.anlasFixed + parsed.anlasPurchased,
        tier: parsed.tier,
        ...(parsed.usage ? { usage: parsed.usage } : {})
      }
    }

    if (path === 'generate') {
      const token = String(body.token ?? '')
      let request = body.request as GenerationRequest
      let source = request.source
      // As the desktop app does (src/main/index.ts): NAI answers 400 unless width and height are
      // multiples of 64, so an i2i source of any other size is snapped and stretched to fit
      if (source) {
        const snapped = snapNaiResolution(request.width, request.height)
        if (snapped.width !== request.width || snapped.height !== request.height) {
          const resized = await images.resize(
            Buffer.from(source.imageBase64, 'base64'),
            snapped.width,
            snapped.height
          )
          source = { ...source, imageBase64: resized.toString('base64') }
          request = { ...request, width: snapped.width, height: snapped.height }
        }
      }
      const maskBase64 = source?.maskBase64
        ? await images.normalizeMask(source.maskBase64, request.width, request.height)
        : undefined
      const preparedVibes = await prepareVibes(
        token,
        request.model,
        (body.vibes as BrowserVibeInput[] | undefined) ?? [],
        signal
      )
      // Electron과 같이 마스크가 있으면 인페인트 모델로 보내고, 레퍼런스도 그 모델 기준으로 준비한다
      // (V5 인페인트는 레퍼런스 미지원 — 보내지 않을 이미지는 전처리하지 않는다)
      const hasMask = Boolean(source?.maskBase64)
      if (hasMask && !request.model.includes('inpainting')) {
        request = { ...request, model: inpaintingModelFor(request.model) }
      }
      const characterReferences = referencesSentFor(request.model, hasMask)
        ? await prepareCharRefs(
            request.model,
            (body.characterReferences as BrowserCharRefInput[] | undefined) ?? []
          )
        : []
      const buildOptions: BuildOptions = {
        ...(source
          ? {
              i2i: {
                strength: source.strength,
                noise: source.noise,
                extraNoiseSeed: Math.max(0, request.seed - 1),
                colorCorrect: false,
                imageBase64: source.imageBase64,
                ...(maskBase64 ? { maskBase64 } : {})
              }
            }
          : {}),
        transparentBackground: request.transparentBackground,
        vibes: preparedVibes.options,
        characterReferences,
        // The image format setting, as the desktop app sends it (src/main/index.ts)
        imageFormat: body.imageFormat === 'webp' ? 'webp' : 'png'
      }
      const payload = buildGenerateImagePayload(request, buildOptions)
      const sentPayload = JSON.stringify(payload)
      const response = await fetch(ENDPOINTS.generateImage, {
        method: 'POST',
        headers: naiHeaders(token),
        body: sentPayload,
        signal
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`Generation failed ${response.status}: ${detail.slice(0, 300)}`)
      }
      const png = await extractZipImage(response)
      return {
        base64: png.toString('base64'),
        payloadJson: sentPayload,
        vibeEncodings: preparedVibes.encodings
      }
    }

    if (path === 'director') {
      const token = String(body.token ?? '')
      const input = imageInput(body.imageBase64)
      const size = await images.size(input)
      const requestBody: Record<string, unknown> = {
        req_type: String(body.method ?? ''),
        image: input.toString('base64'),
        width: size.width,
        height: size.height
      }
      if (body.prompt !== undefined) requestBody.prompt = body.prompt
      if (body.defry !== undefined) requestBody.defry = body.defry
      const response = await fetch(ENDPOINTS.augmentImage, {
        method: 'POST',
        headers: naiHeaders(token),
        body: JSON.stringify(requestBody),
        signal
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`Director request failed ${response.status}: ${detail.slice(0, 300)}`)
      }
      return { base64: (await extractZipImage(response)).toString('base64') }
    }

    if (path === 'upscale') {
      const token = String(body.token ?? '')
      const input = imageInput(body.imageBase64)
      const response = await fetch(ENDPOINTS.upscale, {
        ...upscaleRequest(token, input.toString('base64')),
        signal
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`Upscale failed ${response.status}: ${detail.slice(0, 300)}`)
      }
      const zip = await JSZip.loadAsync(await response.arrayBuffer())
      const entry = Object.keys(zip.files).find((name) => /^image.*\.png$/i.test(name))
      if (!entry) throw new Error('Upscale response did not contain an image')
      return { base64: await zip.file(entry)!.async('base64') }
    }

    if (path === 'analyze-artists') {
      const artistTags = await analyzeArtists(imageInput(body.imageBase64))
      return artistTags.length > 0 ? { tags: artistTags } : { error: 'No artist tags found' }
    }

    if (path === 'remove-background-free') {
      try {
        const result = await removeBackgroundFree(imageInput(body.imageBase64), {
          ...images.freeBgCodec,
          ...(host.spaceFetch ? { fetch: host.spaceFetch } : {})
        })
        return { base64: result.image.toString('base64'), space: result.spaceId }
      } catch (e) {
        // 번역은 화면 언어를 아는 렌더러에서 — 데스크톱과 같은 문구로 바꾼다
        if (e instanceof FreeBgRemovalError) return { attempts: e.attempts }
        throw e
      }
    }

    if (path === 'tokens') {
      const texts = Array.isArray(body.texts) ? body.texts.map(String) : []
      const counts = isV5Model(String(body.model ?? ''))
        ? await resources.countQwenTokens(texts)
        : await resources.countT5Tokens(texts)
      return { counts }
    }

    if (path === 'tags') {
      if (body.exact === true && resources.exactTag) {
        const hit = await resources.exactTag(String(body.query ?? ''))
        return { items: hit ? [hit] : [] }
      }
      return { items: await resources.searchTags(String(body.query ?? ''), Number(body.limit)) }
    }

    throw new Error(`Unknown browser gateway route: ${path}`)
  }
}
