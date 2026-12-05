import { Tokenizer } from '@huggingface/tokenizers'
import { buildTagIndex, createTagSearcher, type RawTag, type TagEntry } from '@shared/tag-search'
import { countWithQwenTokenizer } from '../../../../main/nai/qwen-tokenizer-count'
import {
  buildT5Vocab,
  countT5Tokens,
  type T5TokenizerDef
} from '../../../../main/nai/t5-tokenizer-core'

/**
 * Tag search and token counting for the Android app. The resource files are large
 * (tags.json is 18 MB), so they are parsed and indexed here, off the UI thread, and
 * kept for the life of the worker.
 */

export type ResourceRequest = { id: number; resourceBase: string } & (
  | { kind: 'tags'; query: string; limit: number }
  | { kind: 't5' | 'qwen'; texts: string[] }
)

export type ResourceResponse =
  | { id: number; items: TagEntry[] }
  | { id: number; counts: number[] }
  | { id: number; error: string }

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ResourceRequest>) => void) | null
  postMessage: (message: ResourceResponse) => void
}

async function fetchBytes(base: string, name: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(new URL(name, base))
  if (!response.ok) throw new Error(`Could not load ${name} (${response.status})`)
  return new Uint8Array(await response.arrayBuffer())
}

async function readJson<T>(base: string, name: string): Promise<T> {
  const bytes = await fetchBytes(base, name)
  // .gz files may arrive already decoded, so check the gzip signature
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
  const text = gzipped
    ? await new Response(
        new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
      ).text()
    : new TextDecoder().decode(bytes)
  return JSON.parse(text) as T
}

/** Loads once; a failed load is retried on the next request */
function lazy<T>(load: (base: string) => Promise<T>): (base: string) => Promise<T> {
  let loading: Promise<T> | null = null
  return (base) => {
    loading ??= load(base).catch((error: unknown) => {
      loading = null
      throw error
    })
    return loading
  }
}

const tagSearcher = lazy(async (base) =>
  createTagSearcher(buildTagIndex(await readJson<RawTag[]>(base, 'tags.json')))
)

const t5Vocab = lazy(async (base) =>
  buildT5Vocab(await readJson<T5TokenizerDef>(base, 't5_tokenizer.json'))
)

const qwenTokenizer = lazy(async (base) => {
  const [tokenizer, config] = await Promise.all([
    readJson<object>(base, 'qwen35/tokenizer.json.gz'),
    readJson<object>(base, 'qwen35/tokenizer_config.json.gz')
  ])
  return new Tokenizer(tokenizer, config)
})

async function handle(request: ResourceRequest): Promise<ResourceResponse> {
  const { id, resourceBase } = request
  if (request.kind === 'tags') {
    const searcher = await tagSearcher(resourceBase)
    return { id, items: searcher.search(request.query, request.limit) }
  }
  if (request.kind === 'qwen') {
    return { id, counts: countWithQwenTokenizer(await qwenTokenizer(resourceBase), request.texts) }
  }
  const vocab = await t5Vocab(resourceBase)
  return { id, counts: request.texts.map((text) => countT5Tokens(vocab, text)) }
}

scope.onmessage = (e) => {
  handle(e.data).then(
    (response) => scope.postMessage(response),
    (error: unknown) =>
      scope.postMessage({
        id: e.data.id,
        error: error instanceof Error ? error.message : String(error)
      })
  )
}
