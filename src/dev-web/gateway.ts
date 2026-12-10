import { readFileSync } from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import { resolve } from 'path'
import sharp from 'sharp'
import type { Plugin } from 'vite'
import { freeBgImageCodec } from '../main/images/background-removal'
import { normalizeInpaintMask } from '../main/images/inpaint-mask'
import { prepareReferenceImage } from '../main/refs/reference-image'
import { countWithQwenTokenizer, loadQwenTokenizer } from '../main/nai/qwen-tokenizer-core'
import { buildT5Vocab, countT5Tokens, type T5TokenizerDef } from '../main/nai/t5-tokenizer-core'
import { createGatewayRouter } from '../gateway/routes'
import {
  buildTagIndex,
  createTagSearcher,
  type RawTag,
  type TagSearcher
} from '../shared/tag-search'

const API_PREFIX = '/__nais/api/'
const MAX_BODY_BYTES = 64 * 1024 * 1024

let qwenTokenizer: ReturnType<typeof loadQwenTokenizer> | null = null
let t5Vocab: ReturnType<typeof buildT5Vocab> | null = null
let tagSearcher: TagSearcher | null = null

function readResourceJson<T>(name: string): T {
  return JSON.parse(readFileSync(resolve('resources', name), 'utf8')) as T
}

const route = createGatewayRouter({
  images: {
    size: async (image) => {
      const metadata = await sharp(image).metadata()
      return { width: metadata.width ?? 0, height: metadata.height ?? 0 }
    },
    prepareReference: (image, mode) => prepareReferenceImage(sharp, image, mode),
    resize: (image, width, height) =>
      sharp(image).resize(width, height, { fit: 'fill' }).png().toBuffer(),
    normalizeMask: (maskBase64, width, height) =>
      normalizeInpaintMask(sharp, maskBase64, width, height),
    freeBgCodec: freeBgImageCodec(sharp)
  },
  resources: {
    countT5Tokens: async (texts) => {
      t5Vocab ??= buildT5Vocab(readResourceJson<T5TokenizerDef>('t5_tokenizer.json'))
      const vocab = t5Vocab
      return texts.map((text) => countT5Tokens(vocab, text))
    },
    countQwenTokens: async (texts) => {
      qwenTokenizer ??= loadQwenTokenizer(resolve('resources/qwen35'))
      return countWithQwenTokenizer(qwenTokenizer, texts)
    },
    searchTags: async (query, limit) => {
      tagSearcher ??= createTagSearcher(buildTagIndex(readResourceJson<RawTag[]>('tags.json')))
      return tagSearcher.search(query, limit)
    }
  }
})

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
