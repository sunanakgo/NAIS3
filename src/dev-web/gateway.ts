import { readFileSync } from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import { resolve } from 'path'
import JSZip from 'jszip'
import sharp from 'sharp'
import type { Plugin } from 'vite'
import type { GenerationRequest } from '../shared/types'
import { analyzeArtists } from '../main/images/artists'
import {
  FreeBgRemovalError,
  freeBgImageCodec,
  removeBackgroundFree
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
import { referencesSentFor, referenceTypeForModel } from '../shared/precise-reference'
import { prepareReferenceImage } from '../main/refs/reference-image'
import { parseSubscriptionResponse, type NaiSubscriptionResponse } from '../shared/subscription'
import { countWithQwenTokenizer, loadQwenTokenizer } from '../main/nai/qwen-tokenizer-core'
import { isWikiTranslationTarget } from '../shared/danbooru-wiki'
import {
  createDanbooruClient,
  type DanbooruClient,
  type DanbooruCredentials
} from '../main/danbooru-client'
import {
  buildTagIndex,
  createTagSearcher,
  type RawTag,
  type TagSearcher
} from '../shared/tag-search'

const API_PREFIX = '/__nais/api/'
const MAX_BODY_BYTES = 64 * 1024 * 1024
let qwenTokenizer: ReturnType<typeof loadQwenTokenizer> | null = null

function naiHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
    'x-correlation-id': Math.random().toString(36).slice(2, 8)
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error('Request body is too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(JSON.stringify(body))
}

async function subscription(token: string, signal?: AbortSignal): Promise<Response> {
  return fetch(ENDPOINTS.subscription, { headers: naiHeaders(token), signal })
}

async function extractZipImage(response: Response): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await response.arrayBuffer())
  const name = Object.keys(zip.files).find((entry) => !zip.files[entry]?.dir)
  if (!name) throw new Error('NovelAI response did not contain an image')
  return Buffer.from(await zip.file(name)!.async('nodebuffer'))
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
        imageBase64: await prepareReferenceImage(
          sharp,
          Buffer.from(input.imageBase64, 'base64'),
          mode
        )
      }))
  )
}

async function route(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<unknown> {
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
    const source = request.source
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
              extraNoiseSeed: request.seed - 1,
              colorCorrect: false,
              imageBase64: source.imageBase64,
              ...(source.maskBase64 ? { maskBase64: source.maskBase64 } : {})
            }
          }
        : {}),
      transparentBackground: request.transparentBackground,
      vibes: preparedVibes.options,
      characterReferences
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
    const input = Buffer.from(String(body.imageBase64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
    const metadata = await sharp(input).metadata()
    const requestBody: Record<string, unknown> = {
      req_type: String(body.method ?? ''),
      image: input.toString('base64'),
      width: metadata.width ?? 0,
      height: metadata.height ?? 0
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
    const input = Buffer.from(String(body.imageBase64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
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
    const image = Buffer.from(String(body.imageBase64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
    const artistTags = await analyzeArtists(image)
    return artistTags.length > 0 ? { tags: artistTags } : { error: 'No artist tags found' }
  }

  if (path === 'remove-background-free') {
    const image = Buffer.from(String(body.imageBase64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
    try {
      const result = await removeBackgroundFree(image, freeBgImageCodec(sharp))
      return { base64: result.image.toString('base64'), space: result.spaceId }
    } catch (e) {
      // 번역은 화면 언어를 아는 렌더러에서 — 데스크톱과 같은 문구로 바꾼다
      if (e instanceof FreeBgRemovalError) return { attempts: e.attempts }
      throw e
    }
  }

  if (path === 'tokens') {
    const texts = Array.isArray(body.texts) ? body.texts.map(String) : []
    if (isV5Model(String(body.model ?? ''))) {
      qwenTokenizer ??= loadQwenTokenizer(resolve('resources/qwen35'))
      return { counts: countWithQwenTokenizer(qwenTokenizer, texts) }
    }
    return { counts: texts.map(countTokens) }
  }

  if (path === 'tags') {
    if (body.exact === true) {
      const hit = tags().exact(String(body.query ?? ''))
      return { items: hit ? [hit] : [] }
    }
    return { items: tags().search(String(body.query ?? ''), Number(body.limit)) }
  }

  // 단부루 결과는 { error } 모양도 정상 응답이므로 result로 감싸 보낸다 (gateway()는 error를 예외로 본다)
  if (path === 'danbooru-verify') {
    return {
      result: await danbooru().verify(String(body.userId ?? ''), String(body.apiKey ?? ''), signal)
    }
  }

  if (path === 'danbooru-wiki') {
    return {
      result: await danbooru().wiki(
        String(body.tag ?? ''),
        danbooruCredentials(body.credentials),
        isWikiTranslationTarget(body.lang) ? body.lang : null,
        body.refresh === true,
        signal
      )
    }
  }

  if (path === 'danbooru-clear-cache') {
    danbooruClient?.clearCache()
    return { ok: true }
  }

  if (path === 'danbooru-cancel-wiki') {
    danbooruClient?.cancelPendingWiki(typeof body.tag === 'string' ? body.tag : undefined)
    return { ok: true }
  }

  throw new Error(`Unknown browser gateway route: ${path}`)
}

let danbooruClient: DanbooruClient | null = null
function danbooru(): DanbooruClient {
  if (!danbooruClient) {
    const version = String(
      (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version?: unknown })
        .version ?? '0'
    )
    danbooruClient = createDanbooruClient({
      version: () => version,
      findTag: async (name) => tags().exact(name)
    })
  }
  return danbooruClient
}

function danbooruCredentials(value: unknown): DanbooruCredentials | null {
  if (!value || typeof value !== 'object') return null
  const { username, apiKey, userId } = value as Record<string, unknown>
  if (typeof username !== 'string' || !username) return null
  if (typeof apiKey !== 'string' || !apiKey) return null
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) return null
  return { username, apiKey, userId }
}

export function browserGateway(): Plugin {
  return {
    name: 'nais-browser-gateway',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = request.url ?? ''
        if (!url.startsWith(API_PREFIX)) {
          next()
          return
        }
        const expectedOrigin = `http://${request.headers.host}`
        const origin = request.headers.origin
        if (origin && origin !== expectedOrigin) {
          json(response, 403, { error: 'Origin rejected' })
          return
        }
        if (request.method !== 'POST') {
          json(response, 405, { error: 'Method not allowed' })
          return
        }
        try {
          const controller = new AbortController()
          response.on('close', () => {
            if (!response.writableEnded) controller.abort()
          })
          const body = await readJson(request)
          json(
            response,
            200,
            await route(url.slice(API_PREFIX.length).split('?')[0], body, controller.signal)
          )
        } catch (error) {
          json(response, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      })
    }
  }
}

let tagSearcher: TagSearcher | null = null
function tags(): TagSearcher {
  tagSearcher ??= createTagSearcher(
    buildTagIndex(JSON.parse(readFileSync(resolve('resources/tags.json'), 'utf8')) as RawTag[])
  )
  return tagSearcher
}

interface TokenizerDef {
  model: { vocab: [string, number][] }
}

let tokenVocab: { pieces: Map<string, number>; maxLength: number; unknown: number } | null = null
function tokenizer(): NonNullable<typeof tokenVocab> {
  if (tokenVocab) return tokenVocab
  const definition = JSON.parse(
    readFileSync(resolve('resources/t5_tokenizer.json'), 'utf8')
  ) as TokenizerDef
  const pieces = new Map<string, number>()
  let maxLength = 0
  let minimum = Infinity
  for (const [piece, score] of definition.model.vocab) {
    pieces.set(piece, score)
    maxLength = Math.max(maxLength, piece.length)
    minimum = Math.min(minimum, score)
  }
  tokenVocab = { pieces, maxLength, unknown: minimum - 10 }
  return tokenVocab
}

function countPiece(value: string): number {
  const vocab = tokenizer()
  const scores = new Float64Array(value.length + 1).fill(-Infinity)
  const counts = new Int32Array(value.length + 1)
  scores[0] = 0
  for (let start = 0; start < value.length; start += 1) {
    if (scores[start] === -Infinity) continue
    let matched = false
    for (let length = 1; length <= Math.min(vocab.maxLength, value.length - start); length += 1) {
      const score = vocab.pieces.get(value.slice(start, start + length))
      if (score === undefined) continue
      matched = true
      if (scores[start] + score > scores[start + length]) {
        scores[start + length] = scores[start] + score
        counts[start + length] = counts[start] + 1
      }
    }
    if (!matched && scores[start] + vocab.unknown > scores[start + 1]) {
      scores[start + 1] = scores[start] + vocab.unknown
      counts[start + 1] = counts[start] + 1
    }
  }
  return counts[value.length]
}

function countTokens(text: string): number {
  const cleaned = text.replace(/[[\]{}]/g, '').replace(/-?\d*\.?\d*::/g, '')
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .reduce((total, part) => total + countPiece(`▁${part}`), 1)
}
