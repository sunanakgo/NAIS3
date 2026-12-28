// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import type { NotifyPermission, QueueItemState, QueueStatus } from '../src/shared/types'

const native = vi.hoisted(() => ({
  notificationPermission: vi.fn(),
  requestNotificationPermission: vi.fn(),
  showGeneration: vi.fn(),
  hideGeneration: vi.fn(),
  addListener: vi.fn()
}))

vi.mock('../src/renderer/src/browser/android/native', () => ({ NaisNative: native }))

let settings: Record<string, string>
let permission: NotifyPermission
let answer: NotifyPermission
let follow: (queue: QueueStatus) => void

const queue = (...states: QueueItemState[]): QueueStatus =>
  ({
    items: states.map((state, i) => ({ id: String(i), state })),
    running: true,
    paused: false,
    delayMs: 0
  }) as unknown as QueueStatus

const pausedQueue = (running: boolean, ...states: QueueItemState[]): QueueStatus =>
  ({
    items: states.map((state, i) => ({ id: String(i), state })),
    running,
    paused: true,
    delayMs: 0
  }) as unknown as QueueStatus

/** Lets askAgain run its awaits */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** A fresh launch of the app: background.ts keeps its state in the module */
async function launch(): Promise<void> {
  vi.resetModules()
  const { installBackgroundGeneration } =
    await import('../src/renderer/src/browser/android/background')
  installBackgroundGeneration()
}

beforeEach(() => {
  settings = { alert_native: '1' }
  permission = 'prompt'
  answer = 'granted'
  native.notificationPermission.mockReset().mockImplementation(async () => ({ state: permission }))
  native.requestNotificationPermission.mockReset().mockImplementation(async () => {
    permission = answer
    return { state: permission }
  })
  native.showGeneration.mockReset().mockResolvedValue({ running: true })
  native.hideGeneration.mockReset().mockResolvedValue(undefined)
  native.addListener.mockReset().mockResolvedValue({ remove: async () => {} })
  const invoke = vi.fn(async (channel: string, request?: Record<string, string>) => {
    if (channel === 'settings:get') return { value: settings[request!.key] ?? null }
    if (channel === 'settings:set') settings[request!.key] = request!.value
    return undefined
  })
  const on = vi.fn((channel: string, listener: (queue: QueueStatus) => void) => {
    if (channel === 'queue:changed') follow = listener
    return () => {}
  })
  window.nais = { invoke, on, runtime: 'browser' } as unknown as NaisApi
})

describe('Android background generation', () => {
  it('asks again for notifications once per launch, after the service starts', async () => {
    await launch()
    follow(queue('pending'))
    await settle()
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1)
    expect(native.showGeneration.mock.invocationCallOrder[0]).toBeLessThan(
      native.requestNotificationPermission.mock.invocationCallOrder[0]
    )
    expect(settings.alert_native).toBe('1')

    // The next batch in the same launch does not ask again
    permission = 'prompt'
    follow(queue('done'))
    follow(queue('done', 'pending'))
    await settle()
    expect(native.notificationPermission).toHaveBeenCalledTimes(1)
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1)
  })

  it('turns completion notifications off when asked again and refused', async () => {
    answer = 'prompt'
    await launch()
    follow(queue('pending'))
    await settle()
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1)
    expect(settings.alert_native).toBe('0')
  })

  it('does not ask when notifications are off in the app or Android will not ask', async () => {
    settings.alert_native = '0'
    await launch()
    follow(queue('pending'))
    await settle()
    expect(native.notificationPermission).not.toHaveBeenCalled()

    settings.alert_native = '1'
    permission = 'denied'
    await launch()
    follow(queue('pending'))
    await settle()
    expect(native.notificationPermission).toHaveBeenCalledTimes(1)
    expect(native.requestNotificationPermission).not.toHaveBeenCalled()
    expect(settings.alert_native).toBe('1')
  })

  it('hides the foreground service when paused and idle, and resumes with the same batch progress', async () => {
    await launch()
    follow(queue('generating', 'pending', 'pending'))
    expect(native.showGeneration).toHaveBeenCalledTimes(1)
    expect(native.showGeneration).toHaveBeenLastCalledWith(
      expect.objectContaining({ done: 0, total: 3 })
    )

    // Pausing while the current image is still generating keeps the foreground service alive
    follow(pausedQueue(true, 'generating', 'pending', 'pending'))
    expect(native.hideGeneration).not.toHaveBeenCalled()

    // Once the current image finishes and only pending items remain, stop the service
    follow(pausedQueue(false, 'done', 'pending', 'pending'))
    expect(native.hideGeneration).toHaveBeenCalledTimes(1)

    // Another update while still paused and idle does not call hideGeneration again
    follow(pausedQueue(false, 'done', 'pending', 'pending'))
    expect(native.hideGeneration).toHaveBeenCalledTimes(1)

    // Resuming restarts the service with the preserved batch count (done=1 of total=3)
    follow(queue('done', 'generating', 'pending'))
    expect(native.showGeneration).toHaveBeenCalledTimes(2)
    expect(native.showGeneration).toHaveBeenLastCalledWith(
      expect.objectContaining({ done: 1, total: 3 })
    )
  })

  it('updates the preserved batch count when an item is cancelled while paused', async () => {
    await launch()
    follow(queue('generating', 'pending', 'pending'))
    follow(pausedQueue(false, 'done', 'pending', 'pending'))
    expect(native.hideGeneration).toHaveBeenCalledTimes(1)

    // Cancel one pending item while paused; service stays hidden and total shrinks to 2
    follow(pausedQueue(false, 'done', 'pending', 'cancelled'))
    expect(native.hideGeneration).toHaveBeenCalledTimes(1)

    // Resuming reports done=1 of total=2
    follow(queue('done', 'generating', 'cancelled'))
    expect(native.showGeneration).toHaveBeenLastCalledWith(
      expect.objectContaining({ done: 1, total: 2 })
    )
  })
})
