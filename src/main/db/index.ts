import Database from 'better-sqlite3'
import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'fs'
import { mkdir, readdir, rm } from 'fs/promises'
import { join } from 'path'
import { Worker } from 'worker_threads'
import { isPrereleaseVersion } from '../../shared/app-version'
import { isLang, type Lang } from '../../shared/i18n'
import {
  databaseChangeMarker,
  migrate,
  NewerDatabaseError,
  openDatabase,
  pruneBackups,
  pruneBackupsAsync,
  removeSnapshotTemps,
  removeSnapshotTempsAsync,
  writeSnapshot,
  writeSnapshotAsync,
  type MigrationWorkerData,
  type MigrationWorkerMessage
} from './migrate'
import { migrations } from './migrations'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (!db) throw new Error('DB not initialized — call initDb() first')
  return db
}

export function getDbPath(): string {
  return join(app.getPath('userData'), 'nais3.db')
}

export function getBackupDir(): string {
  return join(app.getPath('userData'), 'backups')
}

/** 업그레이드 직전 DB 원본 복사본 (schema-v{N}/) — backups/와 달리 정리하지 않는다 */
export function getUpgradeBackupDir(): string {
  return join(app.getPath('userData'), 'upgrade-backups')
}

/**
 * DB 열기 + 마이그레이션 (migrate.ts).
 *
 * WAL 모드: 크래시 시에도 커밋된 데이터 보존
 */
export function initDb(): { version: number; path: string; isNewDatabase: boolean } {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  const path = getDbPath()
  // Capture this before SQLite creates the file. An empty settings table does not
  // mean a new installation: older workspaces may already contain user data.
  const isNewDatabase = !existsSync(path)

  db = openDatabase(path)
  migrate(db, getBackupDir(), getUpgradeBackupDir())

  return { version: migrations.length, path, isNewDatabase }
}

export interface WorkspaceInfo {
  language: Lang
  /** 백업·마이그레이션이 남았는지 (진행 창 표시용) */
  pending: boolean
}

/**
 * 남은 마이그레이션을 워커 스레드에서 적용한다. 큰 워크스페이스의 백업·인덱스 생성은 몇 분 걸리는데,
 * 메인 스레드가 그동안 막히면 다시 실행한 쪽의 single-instance 확인에 답하지 못하고
 * 20초 뒤 이 프로세스가 강제 종료된다 — 업그레이드가 실행할 때마다 처음부터 다시 시작된다.
 * DB를 여는 것도 워커에서 한다: 메인 스레드 연결은 닫을 때 큰 WAL을 체크포인트할 수 있다.
 *
 * onOpened는 워커가 DB를 열자마자 그 DB의 언어·남은 업그레이드 여부로 불린다.
 * 마이그레이션 실패는 그 오류로 reject. 워커를 아예 돌리지 못했으면 false —
 * 그때는 initDb가 이전처럼 메인 스레드에서 마이그레이션한다. DB 파일이 없으면 워커 없이 true.
 */
export function migrateInWorker(
  workerFile: string,
  onOpened?: (info: WorkspaceInfo) => void
): Promise<boolean> {
  const workerData: MigrationWorkerData = {
    path: getDbPath(),
    backupDir: getBackupDir(),
    upgradeBackupDir: getUpgradeBackupDir()
  }
  // 새 설치 — initDb가 만들고 마이그레이션한다 (백업이 없어 금방 끝난다)
  if (!existsSync(workerData.path)) return Promise.resolve(true)
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(workerFile, { workerData })
    } catch (error) {
      console.error('DB migration worker failed:', error)
      resolve(false)
      return
    }
    worker.on('message', (message: MigrationWorkerMessage) => {
      if (message.type === 'opened') {
        // 언어 설정이 없는 기존 설치는 한국어 — resolveInitialLanguage와 같은 규칙
        const language = isLang(message.uiLanguage) ? message.uiLanguage : 'ko'
        onOpened?.({ language, pending: message.pending })
      } else if (message.type === 'done') resolve(true)
      else
        reject(
          message.code === 'newer-database'
            ? new NewerDatabaseError(message.message)
            : new Error(message.message)
        )
    })
    worker.once('error', (error) => {
      console.error('DB migration worker failed:', error)
      resolve(false)
    })
    // 결과를 보내기 전에 끝난 경우만 해당 — 이미 정해진 Promise는 바뀌지 않는다
    worker.once('exit', () => resolve(false))
  })
}

/** 주기 백업용: 압축 정리된 스냅샷을 원자적으로 생성 */
export function backupNow(): string {
  return writeTimestampedSnapshot(getDb(), getBackupDir(), 'auto', 10)
}

/** 가져오기 직전 스냅샷 보관 수 — 가져올 때마다 DB 전체 크기만큼 쌓인다 */
const IMPORT_SNAPSHOTS_KEPT = 3

/**
 * 백업 가져오기 직전 상태를 backups/pre-import/에 남긴다. 가져오기는 대상 테이블을 비우고 다시
 * 채운다 — 잘못 고른 파일이나 NAIS2 세이브가 기존 캐릭터·프리셋·조각을 덮어도 되돌릴 수 있도록.
 * backups/ 바로 아래에 두지 않는다: 그쪽 정리(10개)가 업그레이드 직전 스냅샷을 밀어내지 않게
 */
export function snapshotBeforeImport(): string {
  return writeTimestampedSnapshot(
    getDb(),
    join(getBackupDir(), 'pre-import'),
    'pre-import',
    IMPORT_SNAPSHOTS_KEPT
  )
}

/**
 * Non-blocking version of snapshotBeforeImport so large databases do not freeze the main thread.
 *
 * The import replaces its tables right after this resolves, with only microtasks in between, so
 * the snapshot must hold every row that replace wipes. The rename and prune after the copy yield
 * to the event loop, and another handler may write in that gap; such a row would be in neither
 * the snapshot nor the backup. Verify the change marker immediately after the rename before
 * pruning old snapshots, and fall back to a blocking snapshot if anything changed.
 */
export async function snapshotBeforeImportAsync(): Promise<string> {
  const dir = join(getBackupDir(), 'pre-import')
  const { dest, marker } = await writeTimestampedSnapshotAsync(dir, 'pre-import')
  if (databaseChangeMarker(getDb()) !== marker) {
    try {
      rmSync(dest, { force: true })
    } catch {
      /* transient lock — stale file is cleaned on the next snapshot */
    }
    return snapshotBeforeImport()
  }
  await pruneBackupsAsync(dir, IMPORT_SNAPSHOTS_KEPT)
  if (databaseChangeMarker(getDb()) !== marker) {
    try {
      rmSync(dest, { force: true })
    } catch {
      /* transient lock — stale file is cleaned on the next snapshot */
    }
    return snapshotBeforeImport()
  }
  return dest
}

/** 백업으로 되돌리기 직전 스냅샷 보관 수 — 복원을 되돌릴 수 있게 남긴다 */
const RESTORE_SNAPSHOTS_KEPT = 3

/** 앱 내부 백업으로 되돌리기 직전 상태를 backups/pre-restore/에 남긴다 (복원 목록에도 나온다) */
export function snapshotBeforeRestore(database: Database.Database = getDb()): string {
  return writeTimestampedSnapshot(
    database,
    join(getBackupDir(), 'pre-restore'),
    'pre-restore',
    RESTORE_SNAPSHOTS_KEPT
  )
}

function writeTimestampedSnapshot(
  database: Database.Database,
  dir: string,
  prefix: string,
  keep: number
): string {
  mkdirSync(dir, { recursive: true })
  removeSnapshotTemps(dir)
  // ISO 시각이라 이름순 정렬이 시간순 — pruneBackups가 가장 오래된 것부터 지운다
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(dir, `${prefix}-${stamp}.db`)
  writeSnapshot(database, dest)
  pruneBackups(dir, keep)
  return dest
}

async function writeTimestampedSnapshotAsync(
  dir: string,
  prefix: string
): Promise<{ dest: string; marker: string }> {
  await mkdir(dir, { recursive: true })
  await removeSnapshotTempsAsync(dir)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(dir, `${prefix}-${stamp}.db`)
  const marker = await writeSnapshotAsync(getDb(), dest)
  return { dest, marker }
}

/** pre-nightly-<ISO 시각, : . 대신 ->-v<버전>.db — 시각에는 v가 없다 */
const NIGHTLY_SNAPSHOT_NAME = /^pre-nightly-[0-9TZ-]+-v(.+)\.db$/

/** 나이틀리 업데이트 직전 스냅샷 보관 수 — 정식판에서 넘어간 마지막 것은 따로 늘 남긴다 */
const NIGHTLY_SNAPSHOTS_KEPT = 3

/**
 * 나이틀리로 업데이트하기 직전 상태를 backups/pre-nightly/에 남긴다. 정식과 나이틀리는 같은 작업 공간을 쓴다 —
 * 나이틀리가 스키마를 올리면 정식판으로 돌아왔을 때 이 백업으로 되돌린다 (backup/recovery.ts).
 * 이름은 pre-nightly-<시각>-v<지금 버전>.db라 이름순이 시간순이다
 */
export function snapshotBeforeNightly(fromVersion: string): string {
  const dir = join(getBackupDir(), 'pre-nightly')
  mkdirSync(dir, { recursive: true })
  removeSnapshotTemps(dir)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(dir, `pre-nightly-${stamp}-v${fromVersion}.db`)
  writeSnapshot(getDb(), dest)
  pruneNightlySnapshots(dir)
  return dest
}

/**
 * Non-blocking version of snapshotBeforeNightly so large databases do not freeze the main thread
 * before downloading an update.
 */
export async function snapshotBeforeNightlyAsync(fromVersion: string): Promise<string> {
  const dir = join(getBackupDir(), 'pre-nightly')
  await mkdir(dir, { recursive: true })
  await removeSnapshotTempsAsync(dir)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(dir, `pre-nightly-${stamp}-v${fromVersion}.db`)
  await writeSnapshotAsync(getDb(), dest)
  await pruneNightlySnapshotsAsync(dir)
  return dest
}

function nightlySnapshotsToDelete(entries: string[]): string[] {
  const files = entries.filter((f) => NIGHTLY_SNAPSHOT_NAME.test(f)).sort()
  const keep = new Set(files.slice(-NIGHTLY_SNAPSHOTS_KEPT))
  const fromStable = files
    .filter((f) => !isPrereleaseVersion(NIGHTLY_SNAPSHOT_NAME.exec(f)?.[1] ?? ''))
    .at(-1)
  if (fromStable) keep.add(fromStable)
  return files.filter((f) => !keep.has(f))
}

/**
 * 최근 NIGHTLY_SNAPSHOTS_KEPT개와, 정식 버전에서 나이틀리로 넘어갈 때 남긴 것 중 가장 최근 하나를 남긴다.
 * 나이틀리끼리 여러 번 업데이트해도 정식판 데이터로 돌아갈 백업은 밀려나지 않는다
 */
export function pruneNightlySnapshots(dir: string): void {
  for (const f of nightlySnapshotsToDelete(readdirSync(dir))) {
    rmSync(join(dir, f), { force: true })
  }
}

async function pruneNightlySnapshotsAsync(dir: string): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  for (const f of nightlySnapshotsToDelete(entries)) {
    await rm(join(dir, f), { force: true }).catch(() => {})
  }
}

export function closeDb(): void {
  db?.close()
  db = null
}
