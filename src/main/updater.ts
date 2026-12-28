import electronUpdater from 'electron-updater'
import { app, shell } from 'electron'
import { execFile } from 'child_process'
import { createWriteStream } from 'fs'
import { access, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { promisify } from 'util'
import { broadcast } from './ipc/broadcast'
import { t } from './i18n'

// electron-updater는 CJS — ESM에서 named import가 깨질 수 있어 default에서 구조분해
const { autoUpdater } = electronUpdater
const execFileP = promisify(execFile)

const REPO = 'sunanakgo/NAIS3'
const RELEASE_PAGE = `https://github.com/${REPO}/releases/latest`
/** 이 시간 동안 데이터가 한 바이트도 안 오면 연결이 죽은 것으로 본다 (와이파이 전환 등) */
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000

/** 다운로드 중 연결이 끊긴 오류 — 재시도로 해결되므로 릴리즈 페이지로 보내지 않는다 */
class UpdateNetworkError extends Error {}

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
])

/** electron-updater(Electron net)·fetch(undici) 오류 중 네트워크 단절로 볼 것 */
function isNetworkError(err: unknown): boolean {
  if (err instanceof UpdateNetworkError) return true
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown }
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return true
    if (typeof message === 'string' && /net::ERR_|socket hang up/i.test(message)) return true
    e = (e as { cause?: unknown }).cause
  }
  return false
}

/** 다운로드 실패를 화면에 알린다. 네트워크 단절이면 다시 시도하라고만 한다 */
function reportDownloadError(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  if (isNetworkError(err)) {
    broadcast('update:status', { state: 'error', reason: 'network', message })
    return
  }
  // 설치 실패 — macOS는 앱 포커스를 뺏지 않고 릴리즈 페이지를 뒤에 열 수 있다.
  // Windows에는 그런 옵션이 없어 알림만 띄운다.
  const releasePageOpened = process.platform === 'darwin'
  broadcast('update:status', { state: 'error', reason: 'install', message, releasePageOpened })
  if (releasePageOpened) void shell.openExternal(RELEASE_PAGE, { activate: false })
}

/** Windows: 지금 사용자가 누른 다운로드가 진행 중인지 */
let winDownloading = false
/** macOS 재시작 직전 정리 훅 (app.exit(0)은 before-quit를 건너뛴다) */
let onBeforeExit: (() => void) | undefined

/**
 * 자동 업데이트.
 * - Windows: electron-updater (서명 불필요, 표준 경로)
 * - macOS: 커스텀 — Squirrel.Mac이 Apple 서명을 요구하므로, 앱이 직접 zip을 받아
 *   .app을 교체하고 재시작한다 (Tauri 방식). 최초 설치 때만 Gatekeeper를 넘기면
 *   이후 업데이트 파일은 앱이 받은 것이라 quarantine이 없어 재실행에 문제 없음.
 */
export function setupUpdater(options?: { onBeforeExit?: () => void }): void {
  onBeforeExit = options?.onBeforeExit
  if (!app.isPackaged) return // dev에선 확인 안 함

  if (process.platform === 'darwin') {
    void checkMacUpdate()
    setInterval(() => void checkMacUpdate(), 6 * 60 * 60 * 1000)
    return
  }

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('update-available', (info) => {
    broadcast('update:status', { state: 'available', version: info.version })
  })
  autoUpdater.on('update-not-available', () => {
    broadcast('update:status', { state: 'none' })
  })
  autoUpdater.on('download-progress', (p) => {
    broadcast('update:status', { state: 'downloading', percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', () => {
    broadcast('update:status', { state: 'downloaded' })
    // 자동 진행 — 잠깐 상태를 보여준 뒤 재시작 설치
    setTimeout(() => autoUpdater.quitAndInstall(), 1200)
  })
  // 같은 실패가 error 이벤트와 downloadUpdate() reject로 두 번 올 수 있어 한 번만 알린다.
  // 백그라운드 확인 실패는 조용히 넘긴다 (다운로드 중이 아닐 때의 error).
  autoUpdater.on('error', (err) => {
    if (!winDownloading) return
    winDownloading = false
    reportDownloadError(err)
  })

  void autoUpdater.checkForUpdates().catch(() => {
    /* 네트워크 오류 등은 조용히 무시 (버튼은 안 뜸) */
  })
  setInterval(
    () => {
      void autoUpdater.checkForUpdates().catch(() => {})
    },
    6 * 60 * 60 * 1000
  )
}

/** 다운로드 시작 (타이틀바/설정 버튼 클릭) */
export function startUpdateDownload(): void {
  if (process.platform === 'darwin') {
    void downloadAndInstallMac()
    return
  }
  if (winDownloading) return
  winDownloading = true
  autoUpdater.downloadUpdate().then(
    () => {
      winDownloading = false
    },
    (err) => {
      if (!winDownloading) return
      winDownloading = false
      reportDownloadError(err)
    }
  )
}

// ─── macOS 커스텀 업데이터 ───────────────────────────────────────────

interface GhAsset {
  name: string
  browser_download_url: string
  size: number
}

let macAsset: GhAsset | null = null

function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return true
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return false
  }
  return false
}

async function checkMacUpdate(): Promise<void> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!res.ok) return
    const rel = (await res.json()) as { tag_name?: string; assets?: GhAsset[] }
    const version = String(rel.tag_name ?? '').replace(/^v/, '')
    if (!version || !isNewer(version, app.getVersion())) {
      broadcast('update:status', { state: 'none' })
      return
    }
    // 아키텍처에 맞는 mac zip (예: nais3-1.0.1-arm64-mac.zip)
    const asset = (rel.assets ?? []).find((a) => a.name.endsWith(`${process.arch}-mac.zip`))
    if (!asset) return
    macAsset = asset
    broadcast('update:status', { state: 'available', version })
  } catch {
    /* 조용히 무시 */
  }
}

let macDownloading = false

async function downloadAndInstallMac(): Promise<void> {
  const asset = macAsset
  if (!asset || macDownloading) return
  macDownloading = true
  let tmp: string | null = null
  try {
    broadcast('update:status', { state: 'downloading', percent: 0 })

    // 1. zip 다운로드 (진행률 브로드캐스트)
    tmp = await mkdtemp(join(tmpdir(), 'nais3-update-'))
    const zipPath = join(tmp, asset.name)
    await downloadMacZip(asset, zipPath)

    // 2. 압축 해제 (ditto — 심볼릭 링크·번들 구조 보존)
    const extractDir = join(tmp, 'extracted')
    await execFileP('ditto', ['-xk', zipPath, extractDir])

    // 3. .app 교체: 현재 번들을 옆으로 치우고 새 번들을 제자리에 (mv는 볼륨 경계도 처리)
    const appBundle = resolve(app.getPath('exe'), '../../..') // .../NAIS3.app
    const newApp = join(extractDir, basename(appBundle))
    await access(join(newApp, 'Contents', 'Info.plist')) // 번들 검증
    const oldApp = `${appBundle}.old-${process.pid}`
    await execFileP('mv', [appBundle, oldApp])
    try {
      await execFileP('mv', [newApp, appBundle])
    } catch (e) {
      await execFileP('mv', [oldApp, appBundle]) // 실패 시 원복
      throw e
    }
    void rm(oldApp, { recursive: true, force: true }).catch(() => {})
    void rm(tmp, { recursive: true, force: true }).catch(() => {})

    // 4. 재시작
    broadcast('update:status', { state: 'downloaded' })
    setTimeout(() => {
      try {
        onBeforeExit?.()
      } finally {
        app.relaunch()
        app.exit(0)
      }
    }, 1200)
  } catch (e) {
    if (tmp) void rm(tmp, { recursive: true, force: true }).catch(() => {})
    macDownloading = false
    reportDownloadError(e)
  }
}

/**
 * zip을 받는다. 연결 단절(예외·응답 중단·무응답)은 UpdateNetworkError로 바꿔
 * 재시도 안내로 이어지게 한다. HTTP 오류나 디스크 쓰기 실패는 그대로 던진다.
 */
async function downloadMacZip(asset: GhAsset, zipPath: string): Promise<void> {
  const abort = new AbortController()
  let idle: ReturnType<typeof setTimeout> | undefined
  const armIdle = (): void => {
    clearTimeout(idle)
    idle = setTimeout(() => abort.abort(), DOWNLOAD_IDLE_TIMEOUT_MS)
  }
  const out = createWriteStream(zipPath)
  // 쓰기 실패는 write/end 콜백에서 받는다 — 처리 안 된 'error' 이벤트로 죽지 않게
  out.on('error', () => {})
  const network = <T>(p: Promise<T>): Promise<T> =>
    p.catch((e: unknown) => {
      throw new UpdateNetworkError(e instanceof Error ? e.message : String(e), { cause: e })
    })
  try {
    armIdle()
    const res = await network(fetch(asset.browser_download_url, { signal: abort.signal }))
    if (!res.ok || !res.body) throw new Error(t('ui.downloadFailedValue', res.status))
    const reader = res.body.getReader()
    let received = 0
    let lastPct = -1
    for (;;) {
      const { done, value } = await network(reader.read())
      if (done) break
      armIdle()
      // 백프레셔 — 디스크가 느리면 버퍼가 비워질 때까지 기다린다
      await new Promise<void>((ok, fail) =>
        out.write(value, (e?: Error | null) => (e ? fail(e) : ok()))
      )
      received += value.length
      const pct = Math.min(99, Math.round((received / asset.size) * 100))
      if (pct !== lastPct) {
        lastPct = pct
        broadcast('update:status', { state: 'downloading', percent: pct })
      }
    }
    // 오류 없이 스트림이 일찍 끝난 경우도 연결 단절
    if (received < asset.size) {
      throw new UpdateNetworkError(`received ${received} of ${asset.size} bytes`)
    }
    await new Promise<void>((ok, fail) => out.end((e?: Error | null) => (e ? fail(e) : ok())))
  } finally {
    clearTimeout(idle)
    if (!out.writableFinished) out.destroy()
  }
}
