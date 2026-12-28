import Database from 'better-sqlite3'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  countWorkspace,
  dismissRecoveryNotice,
  findDowngradeBackup,
  findRecoveryNotice,
  listRecoverableBackups,
  restoreBackupBeforeOpening,
  restoreRecoverableBackup
} from '../src/main/backup/recovery'
import {
  closeDb,
  getDb,
  getDbPath,
  initDb,
  pruneNightlySnapshots,
  snapshotBeforeNightly,
  snapshotBeforeNightlyAsync
} from '../src/main/db'
import { isNewerDatabaseError } from '../src/main/db/migrate'
import { migrations } from '../src/main/db/migrations'
import { DEFAULT_DANBOORU_FRAGMENTS } from '../src/main/fragments/defaults'
import { totalWorkspaceCount } from '../src/shared/workspace-counts'

const environment = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => environment.directory, getLocale: () => 'en' },
  BrowserWindow: {},
  dialog: {}
}))

const at = (path: string): string => join(environment.directory, path)

function addCharacter(name: string, database: Database.Database = getDb()): void {
  database
    .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
    .run(name, `${name} prompt`)
}

function characterNames(database: Database.Database = getDb()): string[] {
  return database
    .prepare('SELECT name FROM character_prompts ORDER BY id')
    .pluck()
    .all() as string[]
}

function setModified(path: string, iso: string): void {
  utimesSync(path, new Date(iso), new Date(iso))
}

/** 지금 DB를 백업 이름 규칙의 경로에 남긴다. edit로 백업 쪽만 고칠 수 있다 */
function writeBackup(
  id: string,
  modified: string,
  edit?: (database: Database.Database) => void
): string {
  const path = at(id)
  mkdirSync(dirname(path), { recursive: true })
  getDb().prepare('VACUUM INTO ?').run(path)
  if (edit) {
    const database = new Database(path)
    try {
      edit(database)
    } finally {
      database.close()
    }
  }
  setModified(path, modified)
  return path
}

/** 업데이트 직전 원본처럼 nais3.db와 -wal을 바이트 그대로 복사한다 */
function copyLiveDatabase(id: string, modified: string): string {
  const path = at(id)
  mkdirSync(dirname(path), { recursive: true })
  copyFileSync(getDbPath(), path)
  copyFileSync(`${getDbPath()}-wal`, `${path}-wal`)
  setModified(path, modified)
  return path
}

const restoreTemps = (): string[] =>
  readdirSync(environment.directory).filter((name) => name.includes('.restore-'))

beforeEach(() => {
  environment.directory = mkdtempSync(join(tmpdir(), 'nais3-backup-recovery-'))
  initDb()
})

afterEach(() => {
  closeDb()
  rmSync(environment.directory, { recursive: true, force: true })
})

describe('workspace counts', () => {
  it('treats a fresh database as empty', () => {
    expect(totalWorkspaceCount(countWorkspace(getDb()))).toBe(0)
  })

  it('counts user data and edited default fragments', () => {
    addCharacter('mine')
    const [first] = DEFAULT_DANBOORU_FRAGMENTS
    getDb()
      .prepare('UPDATE fragments SET content = ? WHERE name = ?')
      .run(`${first.content}\nedited`, first.name)
    getDb().prepare('INSERT INTO fragments (name, content) VALUES (?, ?)').run('own', 'a')

    const counts = countWorkspace(getDb())
    expect(counts.characters).toBe(1)
    expect(counts.fragments).toBe(2)
    expect(totalWorkspaceCount(counts)).toBe(3)
  })
})

describe('recoverable backup list', () => {
  it('lists every kind of app backup with data, newest first', () => {
    addCharacter('kept')
    copyLiveDatabase('upgrade-backups/schema-v19/nais3.db', '2026-01-01T00:00:00Z')
    writeBackup('backups/pre-migration-v19.db', '2026-01-02T00:00:00Z', (database) =>
      database.pragma('user_version = 19')
    )
    writeBackup('backups/auto-2026-01-03.db', '2026-01-03T00:00:00Z')
    writeBackup('backups/pre-import/pre-import-2026-01-04.db', '2026-01-04T00:00:00Z')
    writeBackup(
      'backups/pre-restore/pre-restore-2026-01-05.db',
      '2026-01-05T00:00:00Z',
      (database) => addCharacter('extra', database)
    )

    const { items, current } = listRecoverableBackups()

    expect(current.characters).toBe(1)
    expect(items.map((item) => [item.id, item.kind, item.schemaVersion])).toEqual([
      ['backups/pre-restore/pre-restore-2026-01-05.db', 'restore', migrations.length],
      ['backups/pre-import/pre-import-2026-01-04.db', 'import', migrations.length],
      ['backups/auto-2026-01-03.db', 'auto', migrations.length],
      ['backups/pre-migration-v19.db', 'upgrade', 19],
      ['upgrade-backups/schema-v19/nais3.db', 'upgrade-original', migrations.length]
    ])
    expect(items.map((item) => item.counts.characters)).toEqual([2, 1, 1, 1, 1])
    expect(items.map((item) => item.hasMoreThanCurrent)).toEqual([true, false, false, false, false])
  })

  it('skips empty, newer, corrupt and unrelated files', () => {
    writeBackup('backups/auto-empty.db', '2026-01-01T00:00:00Z')
    addCharacter('kept')
    writeBackup('backups/pre-migration-v99.db', '2026-01-02T00:00:00Z', (database) =>
      database.pragma(`user_version = ${migrations.length + 1}`)
    )
    mkdirSync(at('backups/pre-import'), { recursive: true })
    writeFileSync(at('backups/pre-import/pre-import-broken.db'), 'not a database')
    writeBackup('backups/notes.db', '2026-01-03T00:00:00Z')
    writeBackup('backups/pre-import/other-name.db', '2026-01-03T00:00:00Z')

    expect(listRecoverableBackups().items).toEqual([])
  })

  it('removes only the sidecar files the scan created', () => {
    addCharacter('kept')
    const original = copyLiveDatabase('upgrade-backups/schema-v20/nais3.db', '2026-01-01T00:00:00Z')
    const snapshot = writeBackup('backups/pre-import/pre-import-a.db', '2026-01-02T00:00:00Z')

    expect(listRecoverableBackups().items).toHaveLength(2)

    expect(existsSync(`${original}-wal`)).toBe(true)
    expect(existsSync(`${original}-shm`)).toBe(false)
    expect(existsSync(`${snapshot}-wal`)).toBe(false)
    expect(existsSync(`${snapshot}-shm`)).toBe(false)
  })
})

describe('recovery notice', () => {
  it('appears only while the workspace is empty', () => {
    addCharacter('kept')
    writeBackup('backups/pre-import/pre-import-a.db', '2026-01-01T00:00:00Z')
    expect(findRecoveryNotice()).toBeNull()

    getDb().prepare('DELETE FROM character_prompts').run()

    expect(findRecoveryNotice()?.id).toBe('backups/pre-import/pre-import-a.db')
  })

  it('stays dismissed for that backup and returns for a newer one', () => {
    addCharacter('kept')
    writeBackup('backups/pre-import/pre-import-a.db', '2026-01-02T00:00:00Z')
    const older = writeBackup('backups/pre-migration-v20.db', '2026-01-01T00:00:00Z')
    getDb().prepare('DELETE FROM character_prompts').run()

    dismissRecoveryNotice('backups/pre-import/pre-import-a.db')
    expect(findRecoveryNotice()).toBeNull()

    // pre-migration-v{N}.db는 같은 이름으로 다시 쓰인다 — 새로 쓴 파일은 다른 백업이다
    setModified(older, '2026-01-03T00:00:00Z')
    expect(findRecoveryNotice()?.id).toBe('backups/pre-migration-v20.db')
  })
})

describe('restore', () => {
  it('replaces the database and keeps the current one as a pre-restore snapshot', () => {
    addCharacter('before')
    writeBackup('backups/pre-import/pre-import-a.db', '2026-01-01T00:00:00Z')
    getDb().prepare('DELETE FROM character_prompts').run()
    addCharacter('after')

    restoreRecoverableBackup('backups/pre-import/pre-import-a.db')

    expect(() => getDb()).toThrow()
    expect(restoreTemps()).toEqual([])
    const [snapshot, ...rest] = readdirSync(at('backups/pre-restore'))
    expect(rest).toEqual([])
    const kept = new Database(at(`backups/pre-restore/${snapshot}`), { readonly: true })
    try {
      expect(characterNames(kept)).toEqual(['after'])
    } finally {
      kept.close()
    }

    initDb()
    expect(characterNames()).toEqual(['before'])
    expect(listRecoverableBackups().items.map((item) => item.kind)).toEqual(['restore', 'import'])
  })

  it('restores a byte copy that still has its -wal', () => {
    addCharacter('before')
    const original = copyLiveDatabase('upgrade-backups/schema-v20/nais3.db', '2026-01-01T00:00:00Z')
    getDb().prepare('DELETE FROM character_prompts').run()

    restoreRecoverableBackup('upgrade-backups/schema-v20/nais3.db')

    expect(existsSync(`${original}-wal`)).toBe(true)
    initDb()
    expect(characterNames()).toEqual(['before'])
  })

  it('changes nothing for an unknown or unsupported backup', () => {
    addCharacter('current')
    writeBackup('backups/pre-migration-v99.db', '2026-01-01T00:00:00Z', (database) =>
      database.pragma(`user_version = ${migrations.length + 1}`)
    )

    expect(() => restoreRecoverableBackup('backups/missing.db')).toThrow()
    expect(() => restoreRecoverableBackup('../outside.db')).toThrow()
    expect(() => restoreRecoverableBackup('backups/pre-migration-v99.db')).toThrow()

    expect(characterNames()).toEqual(['current'])
    expect(existsSync(at('backups/pre-restore'))).toBe(false)
    expect(restoreTemps()).toEqual([])
  })
})

/** 나이틀리 앱이 마이그레이션해 이 앱보다 새 스키마가 된 DB를 흉내 낸다 */
function becomeNewerDatabase(): void {
  getDb().pragma(`user_version = ${migrations.length + 1}`)
  closeDb()
}

function schemaVersion(path: string): number {
  const database = new Database(path, { readonly: true })
  try {
    return database.pragma('user_version', { simple: true }) as number
  } finally {
    database.close()
  }
}

describe('nightly update backups', () => {
  it('lists the snapshot taken before a nightly update', () => {
    addCharacter('stable')

    const path = snapshotBeforeNightly('1.0.29')

    expect(path.endsWith('-v1.0.29.db')).toBe(true)
    const [newest] = listRecoverableBackups().items
    expect(newest.kind).toBe('nightly')
    expect(newest.id).toMatch(/^backups\/pre-nightly\/pre-nightly-.+-v1\.0\.29\.db$/)
    expect(newest.counts.characters).toBe(1)
  })

  it('keeps the latest snapshots and the newest one taken from a stable version', () => {
    const dir = at('backups/pre-nightly')
    mkdirSync(dir, { recursive: true })
    const name = (day: number, version: string): string =>
      `pre-nightly-2026-01-0${day}T00-00-00-000Z-v${version}.db`
    const files = [
      name(1, '1.0.28'),
      name(2, '1.0.29'),
      name(3, '1.0.30-nightly.20260103.1'),
      name(4, '1.0.30-nightly.20260104.1'),
      name(5, '1.0.30-nightly.20260105.1'),
      name(6, '1.0.30-nightly.20260106.1'),
      'notes.db'
    ]
    for (const file of files) writeFileSync(join(dir, file), '')

    pruneNightlySnapshots(dir)

    expect(readdirSync(dir).sort()).toEqual(
      [
        name(2, '1.0.29'),
        name(4, '1.0.30-nightly.20260104.1'),
        name(5, '1.0.30-nightly.20260105.1'),
        name(6, '1.0.30-nightly.20260106.1'),
        'notes.db'
      ].sort()
    )
  })

  it('takes a non-blocking pre-nightly snapshot, cleans temps, and keeps the stable backup', async () => {
    addCharacter('stable-async')
    const dir = at('backups/pre-nightly')
    mkdirSync(dir, { recursive: true })
    const name = (day: number, version: string): string =>
      `pre-nightly-2020-01-0${day}T00-00-00-000Z-v${version}.db`
    const older = [
      name(1, '1.0.28'),
      name(2, '1.0.29'),
      name(3, '1.0.30-nightly.20200103.1'),
      name(4, '1.0.30-nightly.20200104.1'),
      name(5, '1.0.30-nightly.20200105.1')
    ]
    for (const file of older) writeFileSync(join(dir, file), '')
    writeFileSync(join(dir, 'pre-nightly-interrupted.db.abc.tmp'), 'partial')

    const created = await snapshotBeforeNightlyAsync('1.0.30-nightly.20200106.1')

    expect(created.endsWith('-v1.0.30-nightly.20200106.1.db')).toBe(true)
    const createdName = created.split(/[\\/]/).at(-1)!
    expect(readdirSync(dir).sort()).toEqual(
      [
        name(2, '1.0.29'),
        name(4, '1.0.30-nightly.20200104.1'),
        name(5, '1.0.30-nightly.20200105.1'),
        createdName
      ].sort()
    )
    const [newest] = listRecoverableBackups().items
    expect(newest.kind).toBe('nightly')
    expect(newest.counts.characters).toBe(1)
    const snapshot = new Database(created, { readonly: true })
    try {
      expect(characterNames(snapshot)).toEqual(['stable-async'])
      expect(snapshot.pragma('user_version', { simple: true })).toBe(migrations.length)
    } finally {
      snapshot.close()
    }
  })
})

describe('return from a nightly build', () => {
  it('restores the newest backup this version can open and keeps the newer database', () => {
    addCharacter('stable')
    writeBackup('backups/auto-2026-01-01.db', '2026-01-01T00:00:00Z')
    writeBackup(
      'backups/pre-nightly/pre-nightly-2026-01-02T00-00-00-000Z-v1.0.29.db',
      '2026-01-02T00:00:00Z'
    )
    // 나이틀리가 남긴 자동 백업은 더 새 스키마라 이 앱이 열 수 없다
    writeBackup('backups/auto-2026-01-03.db', '2026-01-03T00:00:00Z', (database) =>
      database.pragma(`user_version = ${migrations.length + 1}`)
    )
    addCharacter('nightly')
    becomeNewerDatabase()

    let error: unknown
    try {
      initDb()
    } catch (e) {
      error = e
    }
    expect(isNewerDatabaseError(error)).toBe(true)

    const backup = findDowngradeBackup()
    expect(backup?.id).toBe('backups/pre-nightly/pre-nightly-2026-01-02T00-00-00-000Z-v1.0.29.db')
    expect(backup?.kind).toBe('nightly')

    restoreBackupBeforeOpening(backup!.id)

    expect(() => getDb()).toThrow()
    expect(restoreTemps()).toEqual([])
    const [snapshot, ...rest] = readdirSync(at('backups/pre-restore'))
    expect(rest).toEqual([])
    const kept = at(`backups/pre-restore/${snapshot}`)
    expect(schemaVersion(kept)).toBe(migrations.length + 1)
    const keptDatabase = new Database(kept, { readonly: true })
    try {
      expect(characterNames(keptDatabase)).toEqual(['stable', 'nightly'])
    } finally {
      keptDatabase.close()
    }

    initDb()
    expect(characterNames()).toEqual(['stable'])
  })

  it('changes nothing when no backup can be opened', () => {
    addCharacter('nightly')
    writeBackup('backups/auto-2026-01-03.db', '2026-01-03T00:00:00Z', (database) =>
      database.pragma(`user_version = ${migrations.length + 1}`)
    )
    becomeNewerDatabase()

    expect(findDowngradeBackup()).toBeNull()
    expect(() => restoreBackupBeforeOpening('backups/missing.db')).toThrow()
    expect(() => restoreBackupBeforeOpening('backups/auto-2026-01-03.db')).toThrow()

    expect(schemaVersion(getDbPath())).toBe(migrations.length + 1)
    expect(existsSync(at('backups/pre-restore'))).toBe(false)
    expect(restoreTemps()).toEqual([])
  })
})
