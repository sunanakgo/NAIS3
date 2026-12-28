import electronUpdater from 'electron-updater'
import { app, shell } from 'electron'
import { execFile } from 'child_process'
import { createWriteStream, readFileSync } from 'fs'
import { access, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { promisify } from 'util'
import { broadcast } from './ipc/broadcast'
import { t } from './i18n'
import { snapshotBeforeNightlyAsync } from './db'
import { getSetting, setSetting } from './db/settings'
import {
  NIGHTLY_TAG,
  UPDATE_CHANNEL_KEY,
  channelOffers,
  isPrereleaseVersion,
  nightlyChannelFeed,
  pickMacUpdate,
  repoFromUpdateConfig,
  resolveUpdateChannel,
  versionFromUpdateFeed,
  type GithubRelease,
  type ReleaseAsset,
  type UpdateChannel
} from '../shared/app-version'

// electron-updater는 CJS — ESM에서 named import가 깨질 수 있어 default에서 구조분해
const { autoUpdater } = electronUpdater
const execFileP = promisify(execFile)

const UPSTREAM_OWNER = 'sunanakgo'
const UPSTREAM_NAME = 'NAIS3'
const UPSTREAM_REPO = `${UPSTREAM_OWNER}/${UPSTREAM_NAME}`
const RELEASE_PAGE = `https://github.com/${UPSTREAM_REPO}/releases/latest`
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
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
function reportDownloadError(err: unknown, version?: string | null): void {
  const message = err instanceof Error ? err.message : String(err)
  if (isNetworkError(err)) {
    broadcast('update:status', { state: 'error', reason: 'network', message })
    return
  }
  // 설치 실패 — macOS는 앱 포커스를 뺏지 않고 릴리즈 페이지를 뒤에 열 수 있다.
  // Windows에는 그런 옵션이 없어 알림만 띄운다.
  const releasePageOpened = process.platform === 'darwin'
  broadcast('update:status', { state: 'error', reason: 'install', message, releasePageOpened })
  if (releasePageOpened)
    void shell.openExternal(version ? releasePage(version) : RELEASE_PAGE, { activate: false })
}

let channel: UpdateChannel = 'stable'
/** 지금 버튼에 띄운 업데이트 버전 — 받기 전에 나이틀리인지 보고 백업한다 */
let offeredVersion: string | null = null
let started = false
/** Windows: 지금 사용자가 누른 다운로드가 진행 중인지 */
let winDownloading = false
let winDownloadingVersion: string | null = null
/** macOS 재시작 직전 정리 훅 (app.exit(0)은 before-quit를 건너뛴다) */
let onBeforeExit: (() => void) | undefined

function isDownloading(): boolean {
  return winDownloading || macDownloading
}

/**
 * 나이틀리는 그 빌드를 만든 저장소의 나이틀리 릴리스를 읽는다 (build.yml이 app-update.yml을 그쪽으로
 * 맞춘다) — 포크도 자기 나이틀리를 시험할 수 있다. 정식 채널은 언제나 업스트림을 읽는다.
 */
function nightlyRepo(): string {
  try {
    return (
      repoFromUpdateConfig(readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8')) ??
      UPSTREAM_REPO
    )
  } catch {
    return UPSTREAM_REPO
  }
}

/** 그 버전을 받을 수 있는 릴리스 페이지 — 나이틀리 채널도 더 새로운 정식이면 정식 페이지다 */
function releasePage(version: string): string {
  return isPrereleaseVersion(version)
    ? `https://github.com/${nightlyRepo()}/releases/tag/${NIGHTLY_TAG}`
    : RELEASE_PAGE
}

export function getUpdateChannel(): UpdateChannel {
  return resolveUpdateChannel(getSetting(UPDATE_CHANNEL_KEY), app.getVersion())
}

/** 설정에서 채널을 바꾸면 저장하고 바로 그 채널로 다시 확인한다 */
export function setUpdateChannel(next: UpdateChannel): void {
  setSetting(UPDATE_CHANNEL_KEY, next)
  channel = next
  if (!started || isDownloading()) return
  offeredVersion = null
  macAsset = null
  broadcast('update:status', { state: 'none' })
  void checkForUpdates()
}

/**
 * 자동 업데이트.
 * - Windows: electron-updater (서명 불필요, 표준 경로)
 * - macOS: 커스텀 — Squirrel.Mac이 Apple 서명을 요구하므로, 앱이 직접 zip을 받아
 *   .app을 교체하고 재시작한다 (Tauri 방식). 최초 설치 때만 Gatekeeper를 넘기면
 *   이후 업데이트 파일은 앱이 받은 것이라 quarantine이 없어 재실행에 문제 없음.
 *
 * 정식과 나이틀리는 같은 앱·같은 작업 공간이다. 나이틀리를 받기 전과 나이틀리에서 다른 버전으로 넘어가기
 * 전에는 반드시 DB를 백업한다 (startUpdateDownload). 어느 채널도 더 낮은 버전으로는 업데이트하지 않는다 —
 * 정식으로 돌아가면 지금 나이틀리보다 새 정식이 나올 때까지 기다린다 (channelOffers). 손으로 옛 버전을
 * 설치해 DB를 열 수 없으면 그 백업으로 되돌리기를 권한다 (index.ts).
 */
export function setupUpdater(options?: { onBeforeExit?: () => void }): void {
  onBeforeExit = options?.onBeforeExit
  if (!app.isPackaged) return // dev에선 확인 안 함
  channel = getUpdateChannel()
  started = true

  if (process.platform !== 'darwin') {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('update-available', (info) => {
      if (winDownloading) return
      if (!channelOffers(channel, info.version, app.getVersion())) {
        offeredVersion = null
        broadcast('update:status', { state: 'none' })
        return
      }
      offeredVersion = info.version
      broadcast('update:status', { state: 'available', version: info.version })
    })
    autoUpdater.on('update-not-available', () => {
      if (winDownloading) return
      offeredVersion = null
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
      const version = winDownloadingVersion
      winDownloadingVersion = null
      reportDownloadError(err, version)
    })
  }

  void checkForUpdates()
  setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS)
}

function checkForUpdates(): Promise<void> {
  if (isDownloading()) return Promise.resolve()
  if (process.platform === 'darwin') return checkMacUpdate()
  return checkFeedUpdates()
}

let feedCheck: Promise<void> | null = null
let feedRecheck = false

/**
 * electron-updater는 확인이 진행 중이면 새 확인을 그 확인에 합친다 — 그 사이 채널을 바꾸면 새 채널은
 * 다음 정기 확인(6시간)까지 읽히지 않는다. 진행 중이면 표시만 해 두고, 끝난 뒤 한 번 더 확인한다.
 */
function checkFeedUpdates(): Promise<void> {
  if (feedCheck) {
    feedRecheck = true
    return feedCheck
  }
  feedCheck = (async () => {
    do {
      feedRecheck = false
      try {
        await checkFeedUpdate()
      } catch {
        /* 네트워크 오류 등은 조용히 무시 (버튼은 안 뜸) */
      }
    } while (feedRecheck && !isDownloading())
  })().finally(() => {
    feedCheck = null
  })
  return feedCheck
}

/** electron-builder가 Windows·Linux 업데이트 정보를 적는 파일 이름 */
function updateFeedFile(): string {
  return process.platform === 'linux' ? 'latest-linux.yml' : 'latest.yml'
}

/** 업데이트 정보 파일이 알리는 버전 — 읽지 못하면 null */
async function feedVersion(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    return res.ok ? versionFromUpdateFeed(await res.text()) : null
  } catch {
    return null
  }
}

/**
 * Windows·Linux. 나이틀리 채널은 나이틀리 릴리스와 최신 정식을 둘 다 보고 더 새로운 쪽을 읽는다 —
 * 아침 빌드 뒤 오후에 나온 정식이 나이틀리를 앞서면 그날 바로 정식을 받는다.
 */
async function checkFeedUpdate(): Promise<void> {
  if (isDownloading()) return
  const checkedChannel = channel
  let feed: UpdateChannel = 'stable'
  if (checkedChannel === 'nightly') {
    const file = updateFeedFile()
    const [nightlyVersion, stableVersion] = await Promise.all([
      feedVersion(`https://github.com/${nightlyRepo()}/releases/download/${NIGHTLY_TAG}/${file}`),
      feedVersion(`https://github.com/${UPSTREAM_REPO}/releases/latest/download/${file}`)
    ])
    feed = nightlyChannelFeed(nightlyVersion, stableVersion)
  }
  // 확인하는 사이 채널이 바뀌었거나 다운로드가 시작됐으면 건드리지 않는다
  if (checkedChannel !== channel || isDownloading()) return
  configureFeed(feed)
  await autoUpdater.checkForUpdates()
}

/**
 * electron-updater는 앱 버전에 프리릴리스가 붙으면 프리릴리스도 받으려 한다 — 채널이 정하도록
 * 끈다. 나이틀리 릴리스는 태그 하나에 파일만 바꿔 다는 방식이라 (nightly.yml) GitHub 제공자 대신
 * 그 릴리스의 latest.yml을 바로 읽는다. 더 낮은 버전은 어느 채널에서도 받지 않는다 (channelOffers).
 */
function configureFeed(feed: UpdateChannel): void {
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  if (feed === 'nightly') {
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: `https://github.com/${nightlyRepo()}/releases/download/${NIGHTLY_TAG}`
    })
  } else {
    autoUpdater.setFeedURL({ provider: 'github', owner: UPSTREAM_OWNER, repo: UPSTREAM_NAME })
  }
}

/**
 * 나이틀리를 받기 전, 그리고 나이틀리에서 정식으로 넘어가기 전에 지금 작업 공간을 백업한다. 정식으로 넘어갈
 * 때도 남기는 건 나이틀리에만 있던 마이그레이션이 정식에 오기 전에 빠졌을 수 있어서다 — 그러면 정식은 그 DB를
 * 열지 못하고, 나이틀리 시절 작업은 이 백업에 남는다. 실패하면 받지 않는다 — Windows는 받아 둔 업데이트를
 * 앱을 끌 때 저절로 설치할 수 있어, 받기 전에 남겨야 한다.
 */
async function backupBeforeNightly(version: string | null): Promise<boolean> {
  if (!version) return true
  if (!isPrereleaseVersion(version) && !isPrereleaseVersion(app.getVersion())) return true
  try {
    await snapshotBeforeNightlyAsync(app.getVersion())
    return true
  } catch (e) {
    broadcast('update:status', {
      state: 'error',
      reason: 'backup',
      message: e instanceof Error ? e.message : String(e)
    })
    return false
  }
}

/** 다운로드 시작 (타이틀바/설정 버튼 클릭) */
export function startUpdateDownload(): void {
  if (process.platform === 'darwin') {
    void downloadAndInstallMac()
    return
  }
  void downloadAndInstallFeed()
}

async function downloadAndInstallFeed(): Promise<void> {
  if (winDownloading) return
  const version = offeredVersion
  if (!version) {
    broadcast('update:status', { state: 'none' })
    return
  }
  winDownloading = true
  winDownloadingVersion = version
  if (!(await backupBeforeNightly(version))) {
    winDownloading = false
    winDownloadingVersion = null
    return
  }
  try {
    await autoUpdater.downloadUpdate()
  } catch (err) {
    if (!winDownloading) return
    winDownloading = false
    winDownloadingVersion = null
    reportDownloadError(err, version)
  }
}

// ─── macOS 커스텀 업데이터 ───────────────────────────────────────────

let macAsset: { version: string; asset: ReleaseAsset } | null = null

async function fetchRelease(url: string): Promise<GithubRelease | null> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } })
    return res.ok ? ((await res.json()) as GithubRelease) : null
  } catch {
    return null
  }
}

async function checkMacUpdate(): Promise<void> {
  if (isDownloading()) return
  const checkedChannel = channel
  try {
    // /releases/latest never returns a prerelease. The nightly channel also reads the nightly
    // release and takes whichever is newer (see channelOffers).
    const urls = [`https://api.github.com/repos/${UPSTREAM_REPO}/releases/latest`]
    if (checkedChannel === 'nightly') {
      urls.push(`https://api.github.com/repos/${nightlyRepo()}/releases/tags/${NIGHTLY_TAG}`)
    }
    const releases = (await Promise.all(urls.map(fetchRelease))).filter(
      (release): release is GithubRelease => release !== null
    )
    if (!releases.length) return
    // 확인하는 사이 채널이 바뀌었거나 다운로드가 시작됐으면 결과를 덮지 않는다
    if (checkedChannel !== channel || isDownloading()) return
    const update = pickMacUpdate(releases, app.getVersion(), process.arch, checkedChannel)
    macAsset = update
    offeredVersion = update?.version ?? null
    if (!update) {
      broadcast('update:status', { state: 'none' })
      return
    }
    broadcast('update:status', { state: 'available', version: update.version })
  } catch {
    /* 조용히 무시 */
  }
}

let macDownloading = false

async function downloadAndInstallMac(): Promise<void> {
  if (macDownloading) return
  const update = macAsset
  if (!update) {
    broadcast('update:status', { state: 'none' })
    return
  }
  macDownloading = true
  if (!(await backupBeforeNightly(update.version))) {
    macDownloading = false
    return
  }
  const { asset } = update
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
    reportDownloadError(e, update.version)
  }
}

/**
 * zip을 받는다. 연결 단절(예외·응답 중단·무응답)은 UpdateNetworkError로 바꿔
 * 재시도 안내로 이어지게 한다. HTTP 오류나 디스크 쓰기 실패는 그대로 던진다.
 */
async function downloadMacZip(asset: ReleaseAsset, zipPath: string): Promise<void> {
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
