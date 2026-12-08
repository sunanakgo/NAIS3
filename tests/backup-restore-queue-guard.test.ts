import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationRequest, IpcInvokeMap } from '../src/shared/types'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { translate } from '../src/shared/i18n'

/** What ipcMain.handle receives: Electron calls it with (event, request) */
type Handler = (event: unknown, req: unknown) => unknown

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  relaunch: vi.fn(),
  exit: vi.fn()
}))
vi.mock('electron', () => ({
  app: {
    getPath: () => '/nonexistent',
    getLocale: () => 'ko',
    getVersion: () => '0.0.0-test',
    relaunch: electron.relaunch,
    exit: electron.exit
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  clipboard: {},
  ClipboardItem: class {},
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler)
  },
  nativeImage: {},
  Notification: class {},
  shell: {}
}))

// electron-updater loads the real electron through CJS require, which the mock above can't reach
vi.mock('../src/main/updater', () => ({ startUpdateDownload: vi.fn() }))
// These import their workers through electron-vite's ?modulePath, which plain Vitest would run
vi.mock('../src/main/nai/token-counter', () => ({ countPromptTokens: vi.fn() }))
vi.mock('../src/main/tags', () => ({ searchTags: vi.fn() }))

const restoreRecoverableBackup = vi.hoisted(() => vi.fn())
vi.mock('../src/main/backup/recovery', async (original) => ({
  ...(await original<typeof import('../src/main/backup/recovery')>()),
  restoreRecoverableBackup
}))

const REQ = {} as GenerationRequest
type RestoreResult = IpcInvokeMap['backup:restore']['res']

/** Generation the test finishes itself; each test gets fresh resolvers on the shared queue */
let resolvers: ((path: string) => void)[] = []
const queue = new GenerationQueue(
  () =>
    new Promise<string>((resolve) => {
      resolvers.push(resolve)
    })
)
queue.setDelayMs(0)

beforeAll(async () => {
  const { registerIpcHandlers } = await import('../src/main/ipc')
  // Registration subscribes to the queue, so all tests share this one queue
  registerIpcHandlers({ dbVersion: 0, queue })
})
beforeEach(() => {
  resolvers = []
  restoreRecoverableBackup.mockReset()
  electron.relaunch.mockReset()
  electron.exit.mockReset()
})
afterEach(async () => {
  vi.useRealTimers()
  // Leave nothing pending, generating, or paused for the next test
  queue.cancel(
    queue
      .status()
      .items.filter((item) => item.state === 'pending')
      .map((item) => item.id)
  )
  resolvers.forEach((resolve) => resolve('/leftover.png'))
  await vi.waitFor(() => expect(queue.status()).toMatchObject({ running: false, paused: false }))
})

function restore(): RestoreResult {
  const handler = electron.handlers.get('backup:restore')
  if (!handler) throw new Error('backup:restore is not registered')
  return handler({}, { id: 'backup-1' }) as RestoreResult
}

// No database is open here, so the main-process t() falls back to Korean
const QUEUE_BUSY = translate('ko', 'ui.recoveryQueueRunning', [])

describe('backup:restore queue guard', () => {
  it('refuses while the queue is paused with pending items even though running is false', async () => {
    queue.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    queue.setPaused(true)
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))
    expect(queue.status()).toMatchObject({ running: false, paused: true })

    expect(restore()).toEqual({ error: QUEUE_BUSY })
    expect(restoreRecoverableBackup).not.toHaveBeenCalled()
  })

  it('refuses while an item is generating', async () => {
    queue.enqueue({ ...REQ, seed: 1 }, 1)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    expect(restore()).toEqual({ error: QUEUE_BUSY })
    expect(restoreRecoverableBackup).not.toHaveBeenCalled()
  })

  it('restores once the paused items are cancelled', async () => {
    vi.useFakeTimers()
    const ids = queue.enqueue({ ...REQ, seed: 1 }, 2)
    await vi.advanceTimersByTimeAsync(0)
    queue.setPaused(true)
    resolvers[0]('/1.png')
    await vi.advanceTimersByTimeAsync(0)
    expect(queue.status()).toMatchObject({ running: false, paused: true })
    expect(restore()).toEqual({ error: QUEUE_BUSY })

    queue.cancel([ids[1]])
    expect(queue.status()).toMatchObject({ running: false, paused: false })
    expect(restore()).toEqual({ restarting: true })
    expect(restoreRecoverableBackup).toHaveBeenCalledWith('backup-1')
    await vi.advanceTimersByTimeAsync(600)
    expect(electron.relaunch).toHaveBeenCalledTimes(1)
    expect(electron.exit).toHaveBeenCalledWith(0)
  })
})
