import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import {
  normalizeDelayMs,
  normalizeDelayRandomization,
  randomizedGenerationDelayMs
} from '../../shared/generation-delay'
import { FinishedQueueLog, queueItemSnapshot, reorderPending } from '../../shared/queue-status'
import { applyRandomCharacterPrompt } from '../../shared/random-character'
import type {
  CharacterPromptInput,
  GenerationDelayRandomization,
  GenerationRequest,
  QueueHalt,
  QueueItem,
  QueueStatus,
  SceneReservation
} from '../../shared/types'

/**
 * 생성 큐. 메인 프로세스 상주 — 렌더러가 리로드/크래시해도 큐는 살아있다.
 *
 * NAIS2에서 고치는 버그들의 구조적 해결 지점:
 * - 예약 취소 후 재예약 시 UI와 실제 큐 상태 불일치 → 큐가 단일 진실 공급원, UI는 'changed' 구독만
 * - 씬 모드에서 생성 지연시간 미적용 → 지연은 큐 루프 한 곳에서만 적용
 */
/** 재시도 대상 HTTP 상태 — 전이성(rate-limit/서버 일시 오류)만. 4xx 클라이언트 오류는 제외 */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])
/** 전이성 오류 최대 재시도 횟수 (초기 시도 제외) */
const MAX_RETRIES = 3
/** 백오프 기준·상한 (ms) — 실제 대기는 지수 백오프 + 지터, Retry-After가 더 크면 그걸 따름 */
const RETRY_BASE_MS = 2000
const RETRY_MAX_MS = 20000

export class GenerationQueue extends EventEmitter {
  private items = new Map<string, QueueItem>()
  private controllers = new Map<string, AbortController>()
  private finished = new FinishedQueueLog()
  private running = false
  /** 일시정지 — 지금 생성 중인 장은 끝까지 두고, 다음 장을 시작하지 않는다 */
  private paused = false
  /** 앱 종료 중 — 다시 시작하지 않고 새 예약도 받지 않는다 */
  private closed = false
  /** 다음 장을 시작해도 되는 시각 (생성 간격). 일시정지 후 재개해도 간격을 지킨다 */
  private readyAt = 0
  /** 일시정지·종료 시 즉시 깨울 대기들 (장 사이 간격, 재시도 백오프) */
  private pauseWakers = new Set<() => void>()
  private delayMs = 600
  private delayRandomization: GenerationDelayRandomization = {
    enabled: false,
    minusMs: 0,
    plusMs: 0
  }

  constructor(
    private readonly generate: (
      request: GenerationRequest,
      id: string,
      signal: AbortSignal
    ) => Promise<string>,
    private readonly random: () => number = Math.random
  ) {
    super()
  }

  enqueue(
    request: GenerationRequest,
    count: number,
    randomCharacterPrompts: readonly CharacterPromptInput[] = []
  ): string[] {
    this.assertOpen()
    const ids: string[] = []
    for (let i = 0; i < count; i++) {
      const id = randomUUID()
      // 배치는 장마다 시드+i — 같은 시드 N장(동일 그림 N장) 방지, 시드 고정 시에도 각 장 재현 가능
      const seededRequest =
        i === 0 ? request : { ...request, seed: (request.seed + i) % 4294967296 }
      const req = applyRandomCharacterPrompt(seededRequest, randomCharacterPrompts)
      // Each item owns its request object so detachDeletedScenes can edit one item in place.
      this.items.set(id, { id, state: 'pending', request: { ...req } })
      ids.push(id)
    }
    this.emitChanged()
    void this.run()
    return ids
  }

  /** Publish a batch only after its synchronous reservation commit succeeds. */
  enqueueRequests(
    requests: GenerationRequest[],
    commit: () => void,
    reservations?: SceneReservation[]
  ): string[] {
    // 커밋(씬 예약 차감) 전에 막아야 종료 중에 예약이 사라지지 않는다
    this.assertOpen()
    if (reservations && reservations.length !== requests.length) {
      throw new Error('Reservation count must match request count')
    }
    const entries = requests.map((request, index): QueueItem => ({
      id: randomUUID(),
      state: 'pending',
      request: { ...request },
      ...(reservations ? { reservation: reservations[index] } : {})
    }))
    try {
      for (const item of entries) this.items.set(item.id, item)
      commit()
    } catch (error) {
      for (const item of entries) this.items.delete(item.id)
      throw error
    }
    if (entries.length > 0) {
      this.emitChanged()
      void this.run()
    }
    return entries.map((item) => item.id)
  }

  cancel(ids: string[]): void {
    const cancelled: QueueItem[] = []
    for (const id of ids) {
      const item = this.items.get(id)
      if (item && item.state === 'pending') {
        item.state = 'cancelled'
        this.markFinished(item)
        cancelled.push(item)
      } else if (item && item.state === 'generating') {
        this.controllers.get(id)?.abort()
      }
    }
    if (cancelled.length > 0) this.emit('cancelled', cancelled)
    this.emitChanged()
  }

  /** 대기 순서 바꾸기 — 실행 순서는 Map의 삽입 순서라 새 순서로 다시 담는다 */
  reorder(ids: string[]): void {
    const items = reorderPending([...this.items.values()], ids)
    this.items = new Map(items.map((item) => [item.id, item]))
    this.emitChanged()
  }

  /**
   * 일시정지/재개. 일시정지는 지금 생성 중인 장을 끊지 않는다 (이미 보낸 요청은 Anlas가 든다).
   * 다음 장부터 시작하지 않고, 재시도 백오프 중인 장은 실패한 요청이라 대기열로 되돌린다.
   * 대기·생성 중인 항목이 없으면 일시정지할 것이 없으므로 무시한다.
   */
  setPaused(paused: boolean): void {
    if (this.closed || paused === this.paused) return
    if (paused) {
      if (!this.hasActive()) return
      this.paused = true
      this.wakePaused()
      this.emitChanged()
      return
    }
    this.paused = false
    this.emitChanged()
    void this.run()
  }

  /**
   * 앱 종료 직전 (before-quit). 큐는 메모리에만 있어 재시작하면 사라지므로,
   * 씬 예약을 들고 있는 항목은 'cancelled'로 내보내 예약을 씬에 돌려준다.
   * 생성 중인 장도 저장되지 못하고 끝나니 예약을 돌려주고 요청을 끊는다 — 늦게 끝난
   * 요청이 같은 예약을 두 번 돌려주지 않게 항목에서는 예약을 떼어 낸다.
   * 여러 번 불려도 한 번만 동작한다.
   */
  shutdown(): void {
    if (this.closed) return
    this.closed = true
    this.wakePaused()
    const stopped = this.cancelPending()
    const inFlight: QueueItem[] = []
    for (const item of this.items.values()) {
      if (item.state !== 'generating') continue
      if (item.reservation) {
        inFlight.push({ ...item })
        delete item.reservation
      }
      this.controllers.get(item.id)?.abort()
    }
    if (stopped.length + inFlight.length > 0) this.emit('cancelled', [...inFlight, ...stopped])
    this.emitChanged()
  }

  /** 대기 중인 항목을 모두 취소로 돌리고 돌려준다 ('cancelled' 이벤트는 호출한 쪽이 낸다) */
  private cancelPending(): QueueItem[] {
    const cancelled: QueueItem[] = []
    for (const item of this.items.values()) {
      if (item.state !== 'pending') continue
      item.state = 'cancelled'
      cancelled.push(item)
    }
    for (const item of cancelled) this.markFinished(item)
    return cancelled
  }

  /**
   * Called after scenes are deleted or replaced (single/bulk/preset delete, backup restore).
   * SQLite may reuse the numeric IDs, so nothing in the queue may keep pointing at them:
   * - reservations are dropped (there is no scene to give them back to),
   * - pending items are cancelled through the normal cancel path (no Anlas spent),
   * - in-flight items lose their sceneId, so the paid image is saved to plain history.
   *   The generator reads `request.sceneId` from the item-owned request at save time.
   * Idempotent: calling it again for the same IDs changes nothing.
   */
  detachDeletedScenes(sceneIds: readonly number[]): void {
    if (sceneIds.length === 0) return
    const deleted = new Set(sceneIds)
    const pending: string[] = []
    let detached = false
    for (const item of this.items.values()) {
      if (item.reservation && deleted.has(item.reservation.sceneId)) delete item.reservation
      const sceneId = item.request.sceneId
      if (sceneId === undefined || !deleted.has(sceneId)) continue
      if (item.state === 'pending') pending.push(item.id)
      else if (item.state === 'generating') {
        delete item.request.sceneId
        detached = true
      }
    }
    if (pending.length > 0) this.cancel(pending)
    else if (detached) this.emitChanged()
  }

  setDelayMs(ms: number, randomization?: GenerationDelayRandomization): void {
    this.delayMs = normalizeDelayMs(ms)
    if (randomization) this.delayRandomization = normalizeDelayRandomization(randomization)
  }

  status(): QueueStatus {
    return {
      items: [...this.items.values()].map(queueItemSnapshot),
      running: this.running,
      paused: this.paused,
      delayMs: this.delayMs
    }
  }

  private async run(): Promise<void> {
    if (this.running || this.paused || this.closed) return
    this.running = true
    try {
      let next: QueueItem | undefined
      while ((next = this.nextPending())) {
        // 생성 간격 — 일시정지하면 곧바로 깨어나 루프를 끝내고, 재개하면 남은 간격만 기다린다
        const wait = this.readyAt - Date.now()
        if (wait > 0) {
          await this.sleepUnlessPaused(wait)
          continue
        }
        next.state = 'generating'
        const controller = new AbortController()
        this.controllers.set(next.id, controller)
        this.emitChanged()
        let halt: string | undefined
        let requeued = false
        try {
          next.filePath = await this.generateWithRetry(next, controller)
          next.state = 'done'
        } catch (e) {
          if (e instanceof PausedRetry && !controller.signal.aborted) {
            // 실패한 요청을 재시도하기 전에 일시정지됐다 — 제자리(대기열 맨 앞)에서 다시 기다린다
            next.state = 'pending'
            requeued = true
          } else if (!controller.signal.aborted && isHaltError(e)) {
            // 보내기 전에 막힌 요청(Anlas 가드) — 취소로 돌려 씬 예약을 되돌리고 남은 예약도 멈춘다
            next.state = 'cancelled'
            next.error = e.message
            halt = e.message
          } else if (controller.signal.aborted || isAbortError(e)) {
            next.state = 'cancelled'
            // A late successful response is still done; only a confirmed abort restores it.
            this.emit('cancelled', [next])
          } else {
            next.state = 'failed'
            next.error = e instanceof Error ? e.message : String(e)
          }
        } finally {
          this.controllers.delete(next.id)
          next.retrying = false
          if (!requeued) this.markFinished(next)
        }
        if (halt !== undefined) {
          const stopped = this.cancelPending()
          this.emit('cancelled', [next, ...stopped])
          this.emit('halted', { reason: halt, stopped: stopped.length } satisfies QueueHalt)
        }
        // 되돌린 장도 재개 직후 바로 다시 보내지 않게 간격을 둔다 (방금 429/5xx를 받은 요청)
        if (this.hasPending()) this.readyAt = Date.now() + this.nextDelayMs()
        this.emitChanged()
      }
    } finally {
      this.running = false
      this.emitChanged()
    }
  }

  /**
   * 전이성 오류(429/5xx)면 백오프 후 재시도. 취소는 즉시 중단하고,
   * 재시도 대기 중엔 retrying 플래그로 UI에 알린다 (state는 'generating' 유지).
   * 같은 controller를 재시도 내내 공유하므로 대기 중 취소도 정상 반영된다.
   */
  private async generateWithRetry(item: QueueItem, controller: AbortController): Promise<string> {
    const { signal } = controller
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.generate(item.request, item.id, signal)
      } catch (e) {
        if (signal.aborted || isAbortError(e)) throw e
        if (attempt >= MAX_RETRIES || !isRetryableError(e)) throw e
        if (this.paused || this.closed) throw new PausedRetry()
        item.retrying = true
        this.emitChanged()
        await this.sleepUnlessPaused(retryDelayMs(e, attempt), signal)
        item.retrying = false
        if (signal.aborted) throw abortError()
        if (this.paused || this.closed) throw new PausedRetry()
        this.emitChanged()
      }
    }
  }

  /** Records a finished item and drops old finished items past the limit (no unbounded growth per session) */
  private markFinished(item: QueueItem): void {
    for (const id of this.finished.record(item.id)) this.items.delete(id)
  }

  /** 다음에 시작할 항목 — 일시정지·종료 중이면 없다 */
  private nextPending(): QueueItem | undefined {
    if (this.paused || this.closed) return undefined
    return this.firstPending()
  }

  private firstPending(): QueueItem | undefined {
    for (const item of this.items.values()) {
      if (item.state === 'pending') return item
    }
    return undefined
  }

  private hasPending(): boolean {
    return this.firstPending() !== undefined
  }

  private hasActive(): boolean {
    for (const item of this.items.values()) {
      if (item.state === 'pending' || item.state === 'generating') return true
    }
    return false
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Generation queue is shutting down')
  }

  /** ms 동안 기다린다. 일시정지·종료되거나 signal이 끊기면 곧바로 깨어난다 */
  private sleepUnlessPaused(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (this.paused || this.closed || signal?.aborted) return resolve()
      const done = (): void => {
        clearTimeout(timer)
        this.pauseWakers.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.pauseWakers.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  private wakePaused(): void {
    for (const wake of [...this.pauseWakers]) wake()
  }

  private nextDelayMs(): number {
    return randomizedGenerationDelayMs(this.delayMs, this.delayRandomization, this.random)
  }

  private emitChanged(): void {
    // 남은 일이 없으면 일시정지도 풀린다 — 다음 생성 버튼이 조용히 멈춰 있지 않게
    if (this.paused && !this.hasActive()) this.paused = false
    this.emit('changed', this.status())
  }
}

/** 재시도 전에 일시정지됨 — 항목을 실패가 아닌 대기로 되돌리라는 큐 내부 신호 */
class PausedRetry extends Error {}

function abortError(): Error {
  const e = new Error('Aborted')
  e.name = 'AbortError'
  return e
}

function isAbortError(e: unknown): boolean {
  return (
    e instanceof Error && (e.name === 'AbortError' || e.message.toLowerCase().includes('abort'))
  )
}

/** 남은 예약까지 멈춰야 하는 오류인지 (AnlasGuardError.haltQueue) */
function isHaltError(e: unknown): e is Error {
  return e instanceof Error && (e as { haltQueue?: unknown }).haltQueue === true
}

/** 전이성(재시도 가능) 오류인지 — NaiHttpError.status가 429/5xx 계열일 때만 */
function isRetryableError(e: unknown): boolean {
  const status = (e as { status?: number })?.status
  return typeof status === 'number' && RETRYABLE_STATUS.has(status)
}

/** 재시도 대기 시간 — 지수 백오프 + 지터, 서버가 준 Retry-After가 더 크면 그걸 존중 */
function retryDelayMs(e: unknown, attempt: number): number {
  const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)
  const jittered = backoff + backoff * 0.25 * Math.random()
  const retryAfter = (e as { retryAfterMs?: number })?.retryAfterMs ?? 0
  return Math.max(jittered, retryAfter)
}
