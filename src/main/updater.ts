import electronUpdater from 'electron-updater'
import { app, shell } from 'electron'
import { execFile } from 'child_process'
import { createWriteStream, readFileSync } from 'fs'
import { access, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { promisify } from 'util'
import { broadcast } from './ipc'
import { t } from './i18n'
import { snapshotBeforeNightly } from './db'
import { getSetting, setSetting } from './db/settings'
import {
  NIGHTLY_TAG,
  UPDATE_CHANNEL_KEY,
  channelOffers,
  isPrereleaseVersion,
  pickMacUpdate,
  repoFromUpdateConfig,
  resolveUpdateChannel,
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
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

let channel: UpdateChannel = 'stable'
/** 지금 버튼에 띄운 업데이트 버전 — 받기 전에 나이틀리인지 보고 백업한다 */
let offeredVersion: string | null = null
let started = false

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

function releasePage(): string {
  return channel === 'nightly'
    ? `https://github.com/${nightlyRepo()}/releases/tag/${NIGHTLY_TAG}`
    : `https://github.com/${UPSTREAM_REPO}/releases/latest`
}

export function getUpdateChannel(): UpdateChannel {
  return resolveUpdateChannel(getSetting(UPDATE_CHANNEL_KEY), app.getVersion())
}

/** 설정에서 채널을 바꾸면 저장하고 바로 그 채널로 다시 확인한다 */
export function setUpdateChannel(next: UpdateChannel): void {
  setSetting(UPDATE_CHANNEL_KEY, next)
  channel = next
  if (!started) return
  offeredVersion = null
  macAsset = null
  broadcast('update:status', { state: 'none' })
  if (process.platform !== 'darwin') configureFeed()
  void checkForUpdates()
}

/**
 * 자동 업데이트.
 * - Windows: electron-updater (서명 불필요, 표준 경로)
 * - macOS: 커스텀 — Squirrel.Mac이 Apple 서명을 요구하므로, 앱이 직접 zip을 받아
 *   .app을 교체하고 재시작한다 (Tauri 방식). 최초 설치 때만 Gatekeeper를 넘기면
 *   이후 업데이트 파일은 앱이 받은 것이라 quarantine이 없어 재실행에 문제 없음.
 *
 * 정식과 나이틀리는 같은 앱·같은 작업 공간이다. 나이틀리로 업데이트하기 전에는 반드시 DB를 백업하고
 * (startUpdateDownload), 정식으로 돌아와 DB를 열 수 없으면 그 백업으로 되돌리기를 권한다 (index.ts).
 */
export function setupUpdater(): void {
  if (!app.isPackaged) return // dev에선 확인 안 함
  channel = getUpdateChannel()
  started = true

  if (process.platform !== 'darwin') {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    configureFeed()

    autoUpdater.on('update-available', (info) => {
      if (!channelOffers(channel, info.version, app.getVersion())) {
        offeredVersion = null
        broadcast('update:status', { state: 'none' })
        return
      }
      offeredVersion = info.version
      broadcast('update:status', { state: 'available', version: info.version })
    })
    autoUpdater.on('update-not-available', () => {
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
    autoUpdater.on('error', (err) => {
      broadcast('update:status', { state: 'error', message: err?.message ?? String(err) })
    })
  }

  void checkForUpdates()
  setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS)
}

function checkForUpdates(): Promise<void> {
  if (process.platform === 'darwin') return checkMacUpdate()
  return autoUpdater
    .checkForUpdates()
    .then(() => undefined)
    .catch(() => {
      /* 네트워크 오류 등은 조용히 무시 (버튼은 안 뜸) */
    })
}

/**
 * electron-updater는 앱 버전에 프리릴리스가 붙으면 프리릴리스도 받으려 한다 — 채널이 정하도록
 * 끈다. 나이틀리 릴리스는 태그 하나에 파일만 바꿔 다는 방식이라 (nightly.yml) GitHub 제공자 대신
 * 그 릴리스의 latest.yml을 바로 읽는다. 나이틀리에서 정식으로 돌아올 때는 더 낮은 정식 버전도 설치한다.
 */
function configureFeed(): void {
  autoUpdater.allowPrerelease = false
  if (channel === 'nightly') {
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: `https://github.com/${nightlyRepo()}/releases/download/${NIGHTLY_TAG}`
    })
    autoUpdater.allowDowngrade = false
  } else {
    autoUpdater.setFeedURL({ provider: 'github', owner: UPSTREAM_OWNER, repo: UPSTREAM_NAME })
    autoUpdater.allowDowngrade = isPrereleaseVersion(app.getVersion())
  }
}

/**
 * 나이틀리를 받기 전에 지금 작업 공간을 백업한다. 실패하면 받지 않는다 — Windows는 받아 둔 업데이트를
 * 앱을 끌 때 저절로 설치할 수 있어, 받기 전에 남겨야 한다.
 */
function backupBeforeNightly(version: string | null): boolean {
  if (!version || !isPrereleaseVersion(version)) return true
  try {
    snapshotBeforeNightly(app.getVersion())
    return true
  } catch (e) {
    broadcast('update:status', {
      state: 'error',
      message: t('ui.nightlyUpdateBackupFailedValue', e instanceof Error ? e.message : String(e))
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
  if (!backupBeforeNightly(offeredVersion)) return
  void autoUpdater.downloadUpdate().catch((err) => {
    broadcast('update:status', { state: 'error', message: err?.message ?? String(err) })
  })
}

// ─── macOS 커스텀 업데이터 ───────────────────────────────────────────

let macAsset: { version: string; asset: ReleaseAsset } | null = null

async function checkMacUpdate(): Promise<void> {
  const checkedChannel = channel
  try {
    // /releases/latest never returns a prerelease; the nightly channel reads the nightly release.
    const url =
      checkedChannel === 'nightly'
        ? `https://api.github.com/repos/${nightlyRepo()}/releases/tags/${NIGHTLY_TAG}`
        : `https://api.github.com/repos/${UPSTREAM_REPO}/releases/latest`
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } })
    if (!res.ok) return
    const body = (await res.json()) as GithubRelease | GithubRelease[]
    // 확인하는 사이 채널이 바뀌었으면 새 채널의 확인 결과를 덮지 않는다
    if (checkedChannel !== channel) return
    const update = pickMacUpdate(
      Array.isArray(body) ? body : [body],
      app.getVersion(),
      process.arch,
      checkedChannel
    )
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

async function downloadAndInstallMac(): Promise<void> {
  const update = macAsset
  if (!update) return
  if (!backupBeforeNightly(update.version)) return
  const { asset } = update
  try {
    broadcast('update:status', { state: 'downloading', percent: 0 })

    // 1. zip 다운로드 (진행률 브로드캐스트)
    const res = await fetch(asset.browser_download_url)
    if (!res.ok || !res.body) throw new Error(t('ui.downloadFailedValue', res.status))
    const tmp = await mkdtemp(join(tmpdir(), 'nais3-update-'))
    const zipPath = join(tmp, asset.name)
    const out = createWriteStream(zipPath)
    const reader = res.body.getReader()
    let received = 0
    let lastPct = -1
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      out.write(value)
      received += value.length
      const pct = Math.min(99, Math.round((received / asset.size) * 100))
      if (pct !== lastPct) {
        lastPct = pct
        broadcast('update:status', { state: 'downloading', percent: pct })
      }
    }
    await new Promise<void>((res2, rej) => out.end((e?: Error) => (e ? rej(e) : res2())))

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
      app.relaunch()
      app.exit(0)
    }, 1200)
  } catch (e) {
    // 권한 부족 등으로 실패하면 릴리즈 페이지로 폴백
    broadcast('update:status', {
      state: 'error',
      message: t(
        'ui.automaticInstallFailedOpeningTheReleasePageValue',
        e instanceof Error ? e.message : String(e)
      )
    })
    void shell.openExternal(releasePage())
  }
}
