import { describe, expect, it, vi } from 'vitest'
import type {
  CharacterPromptInput,
  GenerationRequest,
  QueueHalt,
  QueueItem,
  SceneReservation
} from '../src/shared/types'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { FinishedQueueLog, MAX_FINISHED_QUEUE_ITEMS } from '../src/shared/queue-status'

/** NaiHttpError를 흉내낸 최소 오류 — 큐는 status 필드만 본다 */
class HttpErr extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(`http ${status}`)
    this.name = 'NaiHttpError'
  }
}

/** AnlasGuardError를 흉내낸 오류 — 큐는 haltQueue 필드만 본다 */
class HaltErr extends Error {
  readonly haltQueue = true
}

const REQ = {} as GenerationRequest // count=1이면 seed 접근 없음

const RANDOM_CANDIDATES: CharacterPromptInput[] = [
  { prompt: 'alpha', negativePrompt: '', enabled: true },
  { prompt: 'beta', negativePrompt: '', enabled: true }
]

describe('GenerationQueue 랜덤 캐릭터', () => {
  it('연속 생성의 각 큐 항목마다 후보 캐릭터를 독립 추첨한다', async () => {
    const random = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0.75)
      .mockReturnValueOnce(0.75)
    const q = new GenerationQueue(async () => '/img.png')
    q.setDelayMs(0)

    const ids = q.enqueue(
      {
        ...REQ,
        seed: 42,
        characterPrompts: [{ prompt: 'previous', negativePrompt: '', enabled: true }]
      },
      3,
      RANDOM_CANDIDATES
    )

    await vi.waitFor(() => {
      expect(
        q
          .status()
          .items.filter((item) => ids.includes(item.id))
          .every((item) => item.state === 'done')
      ).toBe(true)
    })
    expect(
      q
        .status()
        .items.filter((item) => ids.includes(item.id))
        .map((item) => item.request.characterPrompts.map((character) => character.prompt))
    ).toEqual([['alpha'], ['beta'], ['beta']])
    random.mockRestore()
  })
})

describe('GenerationQueue 생성 간격 랜덤화', () => {
  it('활성화하면 설정한 마이너스 범위까지 생성 간격을 줄인다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0
      )
      q.setDelayMs(1000, { enabled: true, minusMs: 300, plusMs: 700 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(700)
    } finally {
      vi.useRealTimers()
    }
  })

  it('활성화하면 설정한 플러스 범위 안에서 생성 간격을 늘린다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0.5
      )
      q.setDelayMs(1000, { enabled: true, minusMs: 0, plusMs: 400 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(1200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('비활성화하면 기존의 고정 생성 간격을 유지한다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0
      )
      q.setDelayMs(1000, { enabled: false, minusMs: 300, plusMs: 700 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(1000)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('GenerationQueue 재시도', () => {
  it('전이성 오류(429)는 백오프 후 재시도해 성공한다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        if (calls === 1) throw new HttpErr(429)
        return '/img.png'
      })
      // 방출 시점의 값을 즉시 읽어 기록 (items 객체는 재사용되므로 나중에 읽으면 뒤덮임)
      const retryingSeen: boolean[] = []
      q.on('changed', (s) => retryingSeen.push(!!s.items[0]?.retrying))
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(2)
      expect(q.status().items[0].state).toBe('done')
      expect(q.status().items[0].filePath).toBe('/img.png')
      // 대기 중 retrying=true가 한 번은 방송됐다 (UI 안내용)
      expect(retryingSeen.some(Boolean)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('4xx 클라이언트 오류는 재시도하지 않고 즉시 실패한다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(400)
      })
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(1)
      expect(q.status().items[0].state).toBe('failed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('전이성 오류가 계속되면 재시도를 소진하고 실패한다 (1 + 3회)', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(503)
      })
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(4)
      expect(q.status().items[0].state).toBe('failed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('백오프 대기 중 취소하면 즉시 취소되고 더는 호출하지 않는다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(429)
      })
      const [id] = q.enqueue(REQ, 1)
      // 첫 시도 실패 + 백오프 진입까지만 진행 (백오프 최소 2s라 타이머는 미만료)
      await vi.advanceTimersByTimeAsync(10)
      q.cancel([id])
      await vi.runAllTimersAsync()

      expect(calls).toBe(1)
      expect(q.status().items[0].state).toBe('cancelled')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('GenerationQueue broadcast slimming', () => {
  const SOURCE = { imageBase64: 'SOURCE', maskBase64: 'MASK', strength: 1, noise: 0 }

  it('strips the source image from broadcasts but still passes it to the generate callback', async () => {
    const seen: (GenerationRequest['source'] | undefined)[] = []
    const q = new GenerationQueue(async (request) => {
      seen.push(request.source)
      return '/img.png'
    })
    q.setDelayMs(0)
    const broadcastSources: unknown[] = []
    q.on('changed', (s) => broadcastSources.push(...s.items.map((i) => i.request.source)))

    q.enqueue({ ...REQ, source: SOURCE }, 1)
    await vi.waitFor(() => expect(q.status().items[0].state).toBe('done'))

    expect(seen).toEqual([SOURCE])
    expect(broadcastSources.length).toBeGreaterThan(0)
    expect(broadcastSources.every((s) => s === undefined)).toBe(true)
    expect(q.status().items[0].request).not.toHaveProperty('source')
  })

  it('keeps only the latest MAX_FINISHED_QUEUE_ITEMS finished items, dropping the oldest first', async () => {
    const q = new GenerationQueue(async () => '/img.png')
    q.setDelayMs(0)
    const ids = q.enqueue({ ...REQ, seed: 1 }, MAX_FINISHED_QUEUE_ITEMS + 5)
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    const remaining = q.status().items.map((i) => i.id)
    expect(remaining).toEqual(ids.slice(5))
  })

  it('always includes a just-finished item in its broadcast (even with many later cancellations)', async () => {
    let release!: () => void
    const q = new GenerationQueue(
      () => new Promise<string>((resolve) => (release = () => resolve('/first.png')))
    )
    q.setDelayMs(0)
    const [first] = q.enqueue({ ...REQ, seed: 1 }, 1)
    await vi.waitFor(() => expect(release).toBeDefined())
    const rest = q.enqueue({ ...REQ, seed: 2 }, MAX_FINISHED_QUEUE_ITEMS + 3)
    q.cancel(rest)

    const doneSeen: boolean[] = []
    q.on('changed', (s) => doneSeen.push(s.items.some((i) => i.id === first && i.state === 'done')))
    release()
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    expect(doneSeen.some(Boolean)).toBe(true)
    expect(q.status().items.length).toBe(MAX_FINISHED_QUEUE_ITEMS)
  })

  it('never prunes pending or generating items, even past the limit', async () => {
    const q = new GenerationQueue(() => new Promise<string>(() => {}))
    q.setDelayMs(0)
    const ids = q.enqueue({ ...REQ, seed: 1 }, MAX_FINISHED_QUEUE_ITEMS + 10)
    await vi.waitFor(() => expect(q.status().items[0].state).toBe('generating'))

    expect(q.status().items.map((i) => i.id)).toEqual(ids)
  })
})

describe('GenerationQueue 대기 순서', () => {
  it('바꾼 순서대로 실행하고, 이미 시작한 항목과 모르는 id는 무시한다', async () => {
    const seeds: number[] = []
    const releases: (() => void)[] = []
    const q = new GenerationQueue((request) => {
      seeds.push(request.seed)
      return new Promise<string>((resolve) => releases.push(() => resolve('/img.png')))
    })
    q.setDelayMs(0)
    const [running, a, b, c] = q.enqueue({ ...REQ, seed: 1 }, 4)
    await vi.waitFor(() => expect(releases).toHaveLength(1))

    q.reorder([c, running, 'gone', a, b])
    expect(q.status().items.map((item) => item.id)).toEqual([running, c, a, b])

    for (let done = 1; done <= 4; done++) {
      releases[done - 1]()
      if (done < 4) await vi.waitFor(() => expect(releases).toHaveLength(done + 1))
    }
    expect(seeds).toEqual([1, 4, 2, 3])
  })

  it('일시정지 중 순서를 바꿔도 재개할 때까지 기다리고 새 순서대로 생성한다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const [first, a, b] = q.enqueue(REQ, 3)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    q.reorder([b, a])
    expect(q.status()).toMatchObject({ paused: true, running: false })
    expect(calls).toHaveLength(1)
    q.setPaused(false)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    calls[1].resolve('/2.png')
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    calls[2].resolve('/3.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(calls.map((call) => call.id)).toEqual([first, b, a])
  })

  it('순서를 바꾸는 사이에 들어온 항목은 맨 뒤에 남는다', async () => {
    const q = new GenerationQueue(() => new Promise<string>(() => {}))
    const [running, a, b] = q.enqueue({ ...REQ, seed: 1 }, 3)
    const [late] = q.enqueue({ ...REQ, seed: 9 }, 1)
    q.reorder([b, a])
    expect(q.status().items.map((item) => item.id)).toEqual([running, b, a, late])
  })
})

describe('FinishedQueueLog', () => {
  it('returns the earliest-finished ids beyond the limit', () => {
    const log = new FinishedQueueLog(2)
    expect(log.record('a')).toEqual([])
    expect(log.record('b')).toEqual([])
    expect(log.record('c')).toEqual(['a'])
    expect(log.record('d')).toEqual(['b'])
  })
})

describe('GenerationQueue 정지 (Anlas 가드)', () => {
  it('보내기 전에 막히면 그 항목과 남은 예약을 취소로 돌리고 이유를 알린다', async () => {
    const generate = vi.fn(async (): Promise<string> => {
      throw new HaltErr('하루 Anlas 상한')
    })
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const halted: QueueHalt[] = []
    const cancelled: string[] = []
    q.on('halted', (halt: QueueHalt) => halted.push(halt))
    q.on('cancelled', (items: QueueItem[]) => cancelled.push(...items.map((item) => item.id)))

    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)

    await vi.waitFor(() => expect(halted).toHaveLength(1))
    expect(halted[0]).toEqual({ reason: '하루 Anlas 상한', stopped: 2 })
    // 재시도하지 않고, 남은 항목은 보내지 않는다
    expect(generate).toHaveBeenCalledTimes(1)
    // 취소 이벤트로 씬 예약이 되돌아간다
    expect([...cancelled].sort()).toEqual([...ids].sort())
    const items = q.status().items
    expect(items.map((item) => item.state)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(items.find((item) => item.id === ids[0])?.error).toBe('하루 Anlas 상한')
  })
})

/** 생성 콜백을 테스트가 직접 끝내도록 — 호출마다 resolve/reject를 쌓는다 */
function controlledGenerate(): {
  generate: (request: GenerationRequest, id: string, signal: AbortSignal) => Promise<string>
  calls: { id: string; resolve: (path: string) => void; signal: AbortSignal }[]
} {
  const calls: { id: string; resolve: (path: string) => void; signal: AbortSignal }[] = []
  const generate = (
    _request: GenerationRequest,
    id: string,
    signal: AbortSignal
  ): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      calls.push({ id, resolve, signal })
      signal.addEventListener('abort', () => {
        const e = new Error('Aborted')
        e.name = 'AbortError'
        reject(e)
      })
    })
  return { generate, calls }
}

const states = (q: GenerationQueue): string[] => q.status().items.map((item) => item.state)

describe('GenerationQueue 일시정지', () => {
  it('생성 중인 장은 끝까지 두고 다음 장을 시작하지 않으며, 재개하면 이어서 생성한다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    q.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    q.setPaused(true)
    expect(q.status().paused).toBe(true)
    // 일시정지가 진행 중인 요청을 끊지 않는다
    expect(calls[0].signal.aborted).toBe(false)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(states(q)).toEqual(['done', 'pending', 'pending'])
    expect(calls).toHaveLength(1)

    q.setPaused(false)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    calls[1].resolve('/2.png')
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    calls[2].resolve('/3.png')
    await vi.waitFor(() => expect(states(q)).toEqual(['done', 'done', 'done']))
    expect(q.status().paused).toBe(false)
  })

  it('장 사이 간격 중에 멈추면 바로 루프를 끝내고, 재개하면 남은 간격만 기다린다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(async () => {
        startedAt.push(Date.now())
        return '/img.png'
      })
      q.setDelayMs(1000)
      q.enqueue({ ...REQ, seed: 1 }, 2)
      await vi.advanceTimersByTimeAsync(300)
      expect(startedAt).toHaveLength(1)

      q.setPaused(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(q.status().running).toBe(false)
      await vi.advanceTimersByTimeAsync(200)

      q.setPaused(false)
      await vi.advanceTimersByTimeAsync(499)
      expect(startedAt).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(startedAt).toHaveLength(2)
      expect(startedAt[1] - startedAt[0]).toBe(1000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('재시도 백오프 중에 멈추면 그 장을 취소하지 않고 대기열 맨 앞으로 되돌린다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        if (calls === 1) throw new HttpErr(429)
        return '/img.png'
      })
      q.setDelayMs(0)
      const cancelled: QueueItem[] = []
      q.on('cancelled', (items: QueueItem[]) => cancelled.push(...items))
      const [first, second] = q.enqueue({ ...REQ, seed: 1 }, 2)
      await vi.advanceTimersByTimeAsync(10)
      expect(q.status().items[0].retrying).toBe(true)

      q.setPaused(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(q.status().running).toBe(false)
      expect(q.status().items.find((item) => item.id === first)).toMatchObject({
        state: 'pending',
        retrying: false
      })
      // 백오프가 끝날 시간이 지나도 다시 보내지 않는다
      await vi.advanceTimersByTimeAsync(30000)
      expect(calls).toBe(1)
      expect(cancelled).toEqual([])

      q.setPaused(false)
      await vi.runAllTimersAsync()
      expect(calls).toBe(3)
      expect(states(q)).toEqual(['done', 'done'])
      expect(q.status().items.map((item) => item.id)).toEqual([first, second])
    } finally {
      vi.useRealTimers()
    }
  })

  it('남은 일이 없으면 일시정지가 풀리고, 빈 큐는 일시정지하지 않는다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)

    q.setPaused(true)
    expect(q.status().paused).toBe(false)

    const ids = q.enqueue({ ...REQ, seed: 1 }, 2)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    q.cancel(ids)
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(false)

    // 다음 생성은 바로 시작한다
    q.enqueue({ ...REQ, seed: 3 }, 1)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
  })

  it('일시정지 중에 들어온 예약은 쌓이기만 하고 재개할 때 시작한다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    q.enqueue({ ...REQ, seed: 1 }, 1)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    q.enqueue({ ...REQ, seed: 2 }, 1)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(states(q)).toEqual(['done', 'pending'])

    q.setPaused(false)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
  })
})

describe('GenerationQueue 종료 (before-quit)', () => {
  const reservation = (sceneId: number): SceneReservation => ({ sceneId, castId: '' })

  it('대기·생성 중인 씬 예약을 한 번씩만 돌려주고 요청을 끊는다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const returned: number[] = []
    q.on('cancelled', (items: QueueItem[]) => {
      for (const item of items) if (item.reservation) returned.push(item.reservation.sceneId)
    })
    q.enqueueRequests(
      [REQ, REQ, REQ].map((request, seed) => ({ ...request, seed })),
      () => {},
      [reservation(1), reservation(2), reservation(3)]
    )
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    q.shutdown()
    expect([...returned].sort()).toEqual([1, 2, 3])
    expect(calls[0].signal.aborted).toBe(true)
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    // 늦게 끝난 취소가 같은 예약을 또 돌려주지 않는다
    expect([...returned].sort()).toEqual([1, 2, 3])
    expect(states(q)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(calls).toHaveLength(1)

    // 두 번 불러도 다시 돌려주지 않는다
    q.shutdown()
    expect(returned).toHaveLength(3)
  })

  it('종료 뒤의 예약은 씬 예약을 차감하기 전에 거절한다', () => {
    const q = new GenerationQueue(async () => '/img.png')
    q.shutdown()
    const commit = vi.fn()
    expect(() => q.enqueueRequests([REQ], commit, [reservation(1)])).toThrow()
    expect(commit).not.toHaveBeenCalled()
    expect(() => q.enqueue(REQ, 1)).toThrow()
    expect(q.status().items).toEqual([])
  })

  it('일시정지 중에 종료해도 남은 예약을 돌려준다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const returned: number[] = []
    q.on('cancelled', (items: QueueItem[]) => {
      for (const item of items) if (item.reservation) returned.push(item.reservation.sceneId)
    })
    q.enqueueRequests(
      [REQ, REQ].map((request, seed) => ({ ...request, seed })),
      () => {},
      [reservation(1), reservation(2)]
    )
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    q.shutdown()
    expect(returned).toEqual([2])
    expect(states(q)).toEqual(['done', 'cancelled'])
  })
})

describe('GenerationQueue 일시정지 기능 시나리오', () => {
  const reservation = (sceneId: number, castId = ''): SceneReservation => ({ sceneId, castId })

  it('생성 중에 멈추면 그 장만 끝나고, 끝난 뒤에는 running false·paused true로 남은 장이 대기한다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const generatingSeen: string[] = []
    q.on('changed', (status: ReturnType<GenerationQueue['status']>) => {
      for (const item of status.items) {
        if (item.state === 'generating' && !generatingSeen.includes(item.id)) {
          generatingSeen.push(item.id)
        }
      }
    })
    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    q.setPaused(true)
    expect(q.status()).toMatchObject({ running: true, paused: true })
    expect(states(q)).toEqual(['generating', 'pending', 'pending'])

    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    const status = q.status()
    expect(status.running).toBe(false)
    expect(status.paused).toBe(true)
    expect(status.items.map((item) => [item.id, item.state])).toEqual([
      [ids[0], 'done'],
      [ids[1], 'pending'],
      [ids[2], 'pending']
    ])
    expect(status.items[0].filePath).toBe('/1.png')

    // 시간이 흘러도 다음 장을 시작하지 않는다
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls).toHaveLength(1)
    expect(generatingSeen).toEqual([ids[0]])
    expect(q.status()).toMatchObject({ running: false, paused: true })
  })

  it('생성 중에 멈춘 뒤 재개하면 마지막 장이 끝난 시각 기준으로 남은 간격만 기다린다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(async () => {
        startedAt.push(Date.now())
        await new Promise((resolve) => setTimeout(resolve, 100))
        return '/img.png'
      })
      q.setDelayMs(1000)
      const t0 = Date.now()
      q.enqueue({ ...REQ, seed: 1 }, 3)
      await vi.advanceTimersByTimeAsync(50)
      expect(startedAt).toEqual([t0])

      q.setPaused(true)
      // t0+100에 첫 장이 끝나고 readyAt = t0+1100. 루프는 기다리지 않고 바로 끝난다
      await vi.advanceTimersByTimeAsync(50)
      expect(q.status()).toMatchObject({ running: false, paused: true })

      // 간격의 일부(300ms)가 지난 시점에 재개 → 남은 700ms만 기다린다
      await vi.advanceTimersByTimeAsync(300)
      q.setPaused(false)
      expect(q.status().paused).toBe(false)
      await vi.advanceTimersByTimeAsync(699)
      expect(startedAt).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(startedAt).toHaveLength(2)
      expect(startedAt[1] - t0).toBe(1100)

      // 두 번째 장 생성 중에 다시 멈추고, 간격이 다 지난 뒤 재개하면 곧바로 시작한다
      q.setPaused(true)
      await vi.advanceTimersByTimeAsync(100)
      expect(q.status()).toMatchObject({ running: false, paused: true })
      await vi.advanceTimersByTimeAsync(5000)
      expect(startedAt).toHaveLength(2)
      const resumedAt = Date.now()
      q.setPaused(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(startedAt).toHaveLength(3)
      expect(startedAt[2]).toBe(resumedAt)
    } finally {
      vi.useRealTimers()
    }
  })

  it('일시정지 중에 남은 장을 모두 취소하면 paused가 풀리고, 일부만 취소하면 유지된다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const pausedHistory: boolean[] = []
    q.on('changed', (status: ReturnType<GenerationQueue['status']>) =>
      pausedHistory.push(status.paused)
    )
    const [, second, third] = q.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(true)

    q.cancel([second])
    expect(q.status().paused).toBe(true)
    expect(states(q)).toEqual(['done', 'cancelled', 'pending'])

    q.cancel([third])
    expect(q.status().paused).toBe(false)
    expect(pausedHistory.at(-1)).toBe(false)
    expect(states(q)).toEqual(['done', 'cancelled', 'cancelled'])

    // 풀린 뒤 새 예약은 바로 시작한다
    q.enqueue({ ...REQ, seed: 9 }, 1)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(q.status().paused).toBe(false)
  })

  it('대기·생성 중인 항목이 없으면 setPaused(true)는 상태도 이벤트도 바꾸지 않는다', async () => {
    const q = new GenerationQueue(async (_request, id) => {
      if (id === failId) throw new Error('boom')
      return '/img.png'
    })
    let failId = ''
    q.setDelayMs(0)
    // 끝난 항목(done·failed·cancelled)만 남긴다
    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)
    failId = ids[1]
    q.cancel([ids[2]])
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(states(q)).toEqual(['done', 'failed', 'cancelled'])

    const changed = vi.fn()
    q.on('changed', changed)
    q.setPaused(true)
    expect(q.status().paused).toBe(false)
    expect(changed).not.toHaveBeenCalled()

    // 이미 풀린 상태에서 재개도 아무 일 없다
    q.setPaused(false)
    expect(changed).not.toHaveBeenCalled()
    expect(q.status().running).toBe(false)
  })

  it('일시정지 중 shutdown은 대기 항목을 예약과 함께 cancelled로 한 번에 내보내고 이후 예약을 거절한다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const batches: QueueItem[][] = []
    q.on('cancelled', (items: QueueItem[]) => batches.push(items))
    const ids = q.enqueueRequests(
      [REQ, REQ, REQ].map((request, seed) => ({ ...request, seed })),
      () => {},
      [reservation(1), reservation(2, 'cast-a'), reservation(3, 'cast-b')]
    )
    const [plain] = q.enqueue({ ...REQ, seed: 9 }, 1)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)
    calls[0].resolve('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(true)

    q.shutdown()
    expect(batches).toHaveLength(1)
    expect(batches[0].map((item) => item.id)).toEqual([ids[1], ids[2], plain])
    expect(batches[0].map((item) => item.state)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(batches[0].map((item) => item.reservation)).toEqual([
      reservation(2, 'cast-a'),
      reservation(3, 'cast-b'),
      undefined
    ])
    expect(states(q)).toEqual(['done', 'cancelled', 'cancelled', 'cancelled'])
    // 남은 일이 없으니 일시정지도 풀리고, 재개해도 다시 시작하지 않는다
    expect(q.status()).toMatchObject({ running: false, paused: false })
    q.setPaused(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toHaveLength(1)

    expect(() => q.enqueue(REQ, 1)).toThrow('Generation queue is shutting down')
    const commit = vi.fn()
    expect(() => q.enqueueRequests([REQ], commit, [reservation(4)])).toThrow(
      'Generation queue is shutting down'
    )
    expect(commit).not.toHaveBeenCalled()
    expect(q.status().items).toHaveLength(4)
    expect(batches).toHaveLength(1)
  })

  it('생성 중에 멈춘 채 shutdown하면 생성 중인 장의 예약도 돌려주고 요청을 끊는다', async () => {
    const { generate, calls } = controlledGenerate()
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const returned: SceneReservation[] = []
    q.on('cancelled', (items: QueueItem[]) => {
      for (const item of items) if (item.reservation) returned.push(item.reservation)
    })
    q.enqueueRequests(
      [REQ, REQ].map((request, seed) => ({ ...request, seed })),
      () => {},
      [reservation(1), reservation(2)]
    )
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    q.setPaused(true)

    q.shutdown()
    expect(calls[0].signal.aborted).toBe(true)
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(returned).toEqual([reservation(1), reservation(2)])
    expect(states(q)).toEqual(['cancelled', 'cancelled'])
    expect(q.status().paused).toBe(false)
    expect(() => q.enqueue(REQ, 1)).toThrow()
  })
})
