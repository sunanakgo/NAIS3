import './buffer-global'
import { isHuggingFaceHost } from '../../../../main/images/background-removal'
import { createGatewayRouter, type GatewayResources } from '../../../../gateway/routes'
import type { TagEntry } from '@shared/tag-search'
import { canvasImageOps } from './image-ops'
import type { ResourceRequest, ResourceResponse } from './resource.worker'

/**
 * The browser gateway for the Android app. The WebView calls NovelAI and Hugging Face
 * directly (both allow cross-origin requests), so the router runs in the page instead
 * of behind the Vite development server.
 */

/** Where vite.android.config.ts copies the tokenizer and tag files */
const RESOURCE_BASE = new URL('nais-resources/', document.baseURI).href

type ResourceCall =
  | { kind: 'tags'; query: string; limit: number }
  | { kind: 't5' | 'qwen'; texts: string[] }

let worker: Worker | null = null
let nextRequestId = 0
const pending = new Map<
  number,
  { resolve: (response: ResourceResponse) => void; reject: (error: Error) => void }
>()

function resourceWorker(): Worker {
  if (worker) return worker
  const created = new Worker(new URL('./resource.worker.ts', import.meta.url), { type: 'module' })
  created.onmessage = (e: MessageEvent<ResourceResponse>) => {
    const request = pending.get(e.data.id)
    if (!request) return
    pending.delete(e.data.id)
    if ('error' in e.data) request.reject(new Error(e.data.error))
    else request.resolve(e.data)
  }
  created.onerror = (e) => {
    // The worker failed to start or crashed: fail what it held and start fresh next time
    e.preventDefault()
    created.terminate()
    if (worker === created) worker = null
    const error = new Error(e.message || 'Resource worker failed')
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  worker = created
  return created
}

function callResources(call: ResourceCall): Promise<ResourceResponse> {
  const id = ++nextRequestId
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    resourceWorker().postMessage({ ...call, id, resourceBase: RESOURCE_BASE } as ResourceRequest)
  })
}

async function counts(call: ResourceCall): Promise<number[]> {
  const response = await callResources(call)
  return 'counts' in response ? response.counts : []
}

const resources: GatewayResources = {
  countT5Tokens: (texts) => counts({ kind: 't5', texts }),
  countQwenTokens: (texts) => counts({ kind: 'qwen', texts }),
  searchTags: async (query, limit): Promise<TagEntry[]> => {
    const response = await callResources({ kind: 'tags', query, limit })
    return 'items' in response ? response.items : []
  }
}

/**
 * Space result downloads. The desktop follows redirects by hand to check each host, but
 * a page only sees an opaque response for `redirect: 'manual'`. Follow them here and
 * check where the download ended up; the page's CSP limits every hop to Hugging Face.
 */
const spaceFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, { ...init, redirect: 'follow' })
  if (response.url && !isHuggingFaceHost(new URL(response.url))) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Refusing to download from ${new URL(response.url).host}`)
  }
  return response
}

const route = createGatewayRouter({ images: canvasImageOps, resources, spaceFetch })

/** Same contract as the development gateway's HTTP route: an `error` field is thrown */
export async function inAppGateway<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  // The HTTP gateway receives a JSON copy; pass the same here so both see equal input
  const copy = JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>
  const result = (await route(path, copy, signal)) as T & { error?: string }
  if (result && typeof result === 'object' && result.error) throw new Error(result.error)
  return result
}
