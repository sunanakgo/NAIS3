// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryItem, LibraryImage, LibraryStack } from '../src/shared/types'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const { useGenerationStore } = await import('../src/renderer/src/stores/generation-store')
const { useLibraryStore } = await import('../src/renderer/src/stores/library-store')

function historyItem(id: number): HistoryItem {
  return {
    id,
    filePath: `/out/${id}.png`,
    thumbnailUrl: null,
    favorite: false,
    kind: 't2i',
    seed: id,
    createdAt: '2026-03-05 12:00:00'
  }
}

function libraryItem(id: number, stackId: number | null = null): LibraryImage {
  return {
    id,
    name: `${id}.png`,
    filePath: `/lib/${id}.png`,
    thumbnailUrl: null,
    width: 512,
    height: 512,
    stackId
  }
}

function stack(id: number, name: string): LibraryStack {
  return { id, name, count: 1, coverUrl: null }
}

describe('store search sequence guards', () => {
  let invoke: ReturnType<typeof vi.fn>

  beforeEach(() => {
    invoke = vi.fn()
    Object.defineProperty(window, 'nais', {
      configurable: true,
      value: { invoke, on: vi.fn(() => () => {}) }
    })
    useGenerationStore.setState({
      history: [],
      historyTotal: 0,
      historyUnfilteredTotal: 0,
      historyLoading: false,
      historyFilter: {}
    })
    useLibraryStore.setState({
      stacks: [],
      images: [],
      total: 0,
      unfilteredTotal: 0,
      loading: false,
      loaded: false,
      filter: {},
      searchAllStacks: false,
      currentStack: null,
      selection: new Set()
    })
  })

  it('drops stale images:list responses when historyFilter changes rapidly', async () => {
    const first = deferred<{ items: HistoryItem[]; total: number; unfilteredTotal: number }>()
    const second = deferred<{ items: HistoryItem[]; total: number; unfilteredTotal: number }>()
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    useGenerationStore.getState().setHistoryFilter({ query: 'first' })
    useGenerationStore.getState().setHistoryFilter({ query: 'second' })

    // 두 번째 응답이 먼저 도착한다
    second.resolve({ items: [historyItem(2)], total: 1, unfilteredTotal: 10 })
    await second.promise
    await Promise.resolve()

    expect(useGenerationStore.getState().history.map((i) => i.id)).toEqual([2])
    expect(useGenerationStore.getState().historyTotal).toBe(1)
    expect(useGenerationStore.getState().historyUnfilteredTotal).toBe(10)
    expect(useGenerationStore.getState().historyLoading).toBe(false)

    // 뒤늦게 도착한 첫 번째 응답은 버려야 한다
    first.resolve({ items: [historyItem(1)], total: 99, unfilteredTotal: 10 })
    await first.promise
    await Promise.resolve()

    expect(useGenerationStore.getState().history.map((i) => i.id)).toEqual([2])
    expect(useGenerationStore.getState().historyTotal).toBe(1)
  })

  it('drops stale library:list responses when filter changes rapidly', async () => {
    const first = deferred<{
      items: LibraryImage[]
      stacks: LibraryStack[]
      total: number
      unfilteredTotal: number
    }>()
    const second = deferred<{
      items: LibraryImage[]
      stacks: LibraryStack[]
      total: number
      unfilteredTotal: number
    }>()
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    useLibraryStore.getState().setFilter({ query: 'first' })
    useLibraryStore.getState().setFilter({ query: 'second' })

    second.resolve({
      items: [libraryItem(20)],
      stacks: [stack(2, 'Second')],
      total: 1,
      unfilteredTotal: 5
    })
    await second.promise
    await Promise.resolve()

    expect(useLibraryStore.getState().images.map((i) => i.id)).toEqual([20])
    expect(useLibraryStore.getState().stacks.map((s) => s.name)).toEqual(['Second'])

    first.resolve({
      items: [libraryItem(10)],
      stacks: [stack(1, 'First')],
      total: 3,
      unfilteredTotal: 5
    })
    await first.promise
    await Promise.resolve()

    expect(useLibraryStore.getState().images.map((i) => i.id)).toEqual([20])
    expect(useLibraryStore.getState().stacks.map((s) => s.name)).toEqual(['Second'])
    expect(useLibraryStore.getState().total).toBe(1)
  })

  it('refreshes stacks while filtering when a new stack is created', async () => {
    useLibraryStore.setState({
      filter: { query: 'sky' },
      stacks: [stack(1, 'Old')],
      currentStack: null
    })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'library:stackCreate') return { id: 2 }
      if (channel === 'library:list') {
        return {
          items: [libraryItem(3)],
          stacks: [stack(2, 'Fresh'), stack(1, 'Old')],
          total: 1,
          unfilteredTotal: 4
        }
      }
      return undefined
    })

    await useLibraryStore.getState().createStackWith('Fresh', [3])

    expect(useLibraryStore.getState().stacks.map((s) => s.name)).toEqual(['Fresh', 'Old'])
  })

  it('keeps stacks fresh inside a stack when searchAllStacks is enabled', async () => {
    useLibraryStore.setState({
      filter: { query: 'sky' },
      searchAllStacks: true,
      currentStack: stack(1, 'Current'),
      stacks: [stack(1, 'Current')]
    })
    invoke.mockResolvedValueOnce({
      items: [libraryItem(5, null)],
      stacks: [stack(2, 'Created'), stack(1, 'Current')],
      total: 1,
      unfilteredTotal: 4
    })

    await useLibraryStore.getState().load(true)

    expect(useLibraryStore.getState().stacks.map((s) => s.name)).toEqual(['Created', 'Current'])
  })
})
