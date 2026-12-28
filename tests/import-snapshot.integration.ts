import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import JSZip from 'jszip'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importNais2 } from '../src/main/backup/nais2'
import { listRecoverableBackups } from '../src/main/backup/recovery'
import {
  captureBackupDatabase,
  exportNais,
  importNaisFile,
  restoreBackupDatabase
} from '../src/main/backup/repo'
import {
  closeDb,
  getDb,
  initDb,
  snapshotBeforeImport,
  snapshotBeforeImportAsync
} from '../src/main/db'
import { removeSnapshotTemps } from '../src/main/db/migrate'
import { migrations } from '../src/main/db/migrations'
import { libraryRoot } from '../src/main/images/storage'

const environment = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => environment.directory, getLocale: () => 'en' },
  BrowserWindow: {},
  dialog: {}
}))

// Lets a test write to the database while an async snapshot is between steps
const fsHooks = vi.hoisted(() => ({
  beforeReaddir: null as (() => void) | null,
  beforeRename: null as (() => void) | null
}))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  const readdir = ((...args: Parameters<typeof actual.readdir>) => {
    fsHooks.beforeReaddir?.()
    return actual.readdir(...args)
  }) as typeof actual.readdir
  const rename = ((...args: Parameters<typeof actual.rename>) => {
    fsHooks.beforeRename?.()
    return actual.rename(...args)
  }) as typeof actual.rename
  return { ...actual, default: { ...actual, readdir, rename }, readdir, rename }
})

const snapshotDir = (): string => join(environment.directory, 'backups', 'pre-import')
const snapshotFiles = (): string[] => readdirSync(snapshotDir()).sort()

function characterNames(database: Database.Database = getDb()): string[] {
  return database
    .prepare('SELECT name FROM character_prompts ORDER BY id')
    .pluck()
    .all() as string[]
}

function fragmentContent(name: string): string {
  return getDb().prepare('SELECT content FROM fragments WHERE name = ?').pluck().get(name) as string
}

const nais2Characters = {
  'nais2-character-prompts': {
    state: { characters: [{ name: 'imported', prompt: 'imported prompt' }] }
  }
}

beforeEach(() => {
  environment.directory = mkdtempSync(join(tmpdir(), 'nais3-import-snapshot-'))
  initDb()
  getDb()
    .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
    .run('existing', 'existing prompt')
  getDb().prepare('INSERT INTO fragments (name, content) VALUES (?, ?)').run('kept', 'before')
})

afterEach(() => {
  fsHooks.beforeReaddir = null
  fsHooks.beforeRename = null
  vi.restoreAllMocks()
  closeDb()
  rmSync(environment.directory, { recursive: true, force: true })
})

describe('snapshot before a backup import', () => {
  it('keeps the characters a NAIS2 import replaces', () => {
    const before = characterNames()
    expect(before).toContain('existing')

    importNais2(nais2Characters, { beforeReplace: snapshotBeforeImport })

    expect(characterNames()).toEqual(['imported'])
    const [file, ...rest] = snapshotFiles()
    expect(rest).toEqual([])
    const snapshot = new Database(join(snapshotDir(), file), { readonly: true })
    try {
      expect(characterNames(snapshot)).toEqual(before)
      expect(snapshot.pragma('user_version', { simple: true })).toBe(migrations.length)
    } finally {
      snapshot.close()
    }
  })

  it('leaves the workspace unchanged when the snapshot fails', () => {
    const before = characterNames()
    const fail = (): void => {
      throw new Error('disk full')
    }

    expect(() => importNais2(nais2Characters, { beforeReplace: fail })).toThrow('disk full')
    expect(characterNames()).toEqual(before)

    const { database } = captureBackupDatabase()
    getDb().prepare('UPDATE fragments SET content = ? WHERE name = ?').run('after', 'kept')
    expect(() => restoreBackupDatabase(database, { beforeReplace: fail })).toThrow('disk full')
    expect(fragmentContent('kept')).toBe('after')
  })

  it('does not snapshot a backup it rejects', () => {
    const { database } = captureBackupDatabase()
    database.tables.fragments = [{ id: 1, name: 'x', content: 'y', unknown_column: 1 }]
    const beforeReplace = vi.fn(snapshotBeforeImport)

    expect(() => restoreBackupDatabase(database, { beforeReplace })).toThrow(
      'Unknown fragments column: unknown_column'
    )
    expect(beforeReplace).not.toHaveBeenCalled()
    expect(existsSync(snapshotDir())).toBe(false)
  })

  it('keeps the newest import snapshots apart from the upgrade snapshots', () => {
    const backups = join(environment.directory, 'backups')
    mkdirSync(snapshotDir(), { recursive: true })
    const older = [1, 2, 3].map((day) => `pre-import-2020-01-0${day}T00-00-00-000Z.db`)
    for (const name of older) writeFileSync(join(snapshotDir(), name), 'old snapshot')
    writeFileSync(join(snapshotDir(), 'pre-import-interrupted.db.abc.tmp'), 'partial')
    writeFileSync(join(backups, 'pre-migration-v17.db'), 'upgrade snapshot')

    const created = snapshotBeforeImport()

    expect(snapshotFiles()).toEqual([older[1], older[2], basename(created)])
    expect(readdirSync(backups).sort()).toEqual(['pre-import', 'pre-migration-v17.db'])
  })

  it('streams .nais import from disk with a non-blocking snapshot and reports progress', async () => {
    const sourceImage = join(environment.directory, 'curated.png')
    writeFileSync(sourceImage, Buffer.from('png-bytes'))
    getDb()
      .prepare('INSERT INTO library_images (name, file_path, sort_order) VALUES (?, ?, ?)')
      .run('curated', sourceImage, 1)

    const archivePath = join(environment.directory, 'workspace.nais')
    await exportNais(archivePath, '1.0.34')

    getDb()
      .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
      .run('unsaved-after-export', 'later prompt')

    const phases: string[] = []
    const result = await importNaisFile(archivePath, {
      beforeReplace: snapshotBeforeImportAsync,
      onProgress: (progress) => phases.push(progress.phase)
    })

    expect(result.imported).toBeGreaterThan(0)
    expect(characterNames()).toEqual(['existing'])
    const restoredPath = getDb()
      .prepare('SELECT file_path FROM library_images WHERE name = ?')
      .pluck()
      .get('curated') as string
    expect(readFileSync(restoredPath)).toEqual(Buffer.from('png-bytes'))
    expect(phases).toEqual(
      expect.arrayContaining(['reading', 'extracting', 'snapshotting', 'applying'])
    )

    // The non-blocking pre-import snapshot must preserve the pre-import state and be recoverable.
    const [file, ...rest] = snapshotFiles()
    expect(rest).toEqual([])
    const snapshot = new Database(join(snapshotDir(), file), { readonly: true })
    try {
      expect(characterNames(snapshot)).toEqual(['existing', 'unsaved-after-export'])
      expect(snapshot.pragma('user_version', { simple: true })).toBe(migrations.length)
    } finally {
      snapshot.close()
    }
    const recoverable = listRecoverableBackups()
    expect(recoverable.items.some((item) => item.kind === 'import')).toBe(true)
  })

  it('takes a blocking snapshot when a write lands after the async copy finished', async () => {
    let renamed = false
    fsHooks.beforeRename = () => {
      if (renamed) return
      renamed = true
      getDb()
        .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
        .run('written-after-copy', 'late prompt')
    }

    const created = await snapshotBeforeImportAsync()

    expect(renamed).toBe(true)
    expect(snapshotFiles()).toEqual([basename(created)])
    const snapshot = new Database(created, { readonly: true })
    try {
      expect(characterNames(snapshot)).toEqual(['existing', 'written-after-copy'])
    } finally {
      snapshot.close()
    }
  })

  it('does not prune older snapshots when the change marker mismatches and fallback fails', async () => {
    mkdirSync(snapshotDir(), { recursive: true })
    const older = [1, 2, 3].map((day) => `pre-import-2020-01-0${day}T00-00-00-000Z.db`)
    for (const name of older) writeFileSync(join(snapshotDir(), name), 'old snapshot')

    const db = getDb()
    const realPrepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.startsWith('VACUUM INTO')) {
        throw new Error('disk full during fallback')
      }
      return realPrepare(sql)
    }) as typeof db.prepare)

    let triggered = false
    fsHooks.beforeRename = () => {
      if (triggered) return
      triggered = true
      realPrepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)').run(
        'late-write',
        'prompt'
      )
    }

    await expect(snapshotBeforeImportAsync()).rejects.toThrow('disk full during fallback')
    expect(snapshotFiles()).toEqual(older)
  })

  it('cleans .tmp, .tmp-journal, .tmp-wal, and .tmp-shm files in removeSnapshotTemps', () => {
    mkdirSync(snapshotDir(), { recursive: true })
    writeFileSync(join(snapshotDir(), 'keep.db'), 'keep')
    writeFileSync(join(snapshotDir(), 'interrupted.db.abc.tmp'), 'partial')
    writeFileSync(join(snapshotDir(), 'interrupted.db.abc.tmp-journal'), 'journal')
    writeFileSync(join(snapshotDir(), 'interrupted.db.abc.tmp-wal'), 'wal')
    writeFileSync(join(snapshotDir(), 'interrupted.db.abc.tmp-shm'), 'shm')

    removeSnapshotTemps(snapshotDir())

    expect(snapshotFiles()).toEqual(['keep.db'])
  })

  it('cleans up staged files when beforeReplace fails during streaming .nais import', async () => {
    const sourceImage = join(environment.directory, 'curated.png')
    writeFileSync(sourceImage, Buffer.from('png-bytes'))
    getDb()
      .prepare('INSERT INTO library_images (name, file_path, sort_order) VALUES (?, ?, ?)')
      .run('curated', sourceImage, 1)

    const archivePath = join(environment.directory, 'workspace.nais')
    await exportNais(archivePath, '1.0.34')

    await expect(
      importNaisFile(archivePath, {
        beforeReplace: async () => {
          throw new Error('disk full')
        }
      })
    ).rejects.toThrow('disk full')

    const importedRoot = join(libraryRoot(), '_imported')
    expect(existsSync(importedRoot) ? readdirSync(importedRoot) : []).toEqual([])
  })

  it('cleans up staged files and leaves DB untouched on mid-extraction failure', async () => {
    const img1 = join(environment.directory, 'img1.png')
    const img2 = join(environment.directory, 'img2.png')
    writeFileSync(img1, Buffer.from('first-image'))
    writeFileSync(img2, Buffer.from('second-image'))
    getDb()
      .prepare('INSERT INTO library_images (name, file_path, sort_order) VALUES (?, ?, ?)')
      .run('first', img1, 1)
    getDb()
      .prepare('INSERT INTO library_images (name, file_path, sort_order) VALUES (?, ?, ?)')
      .run('second', img2, 2)

    const archivePath = join(environment.directory, 'workspace.nais')
    await exportNais(archivePath, '1.0.34')

    const zip = await JSZip.loadAsync(readFileSync(archivePath))
    const fileEntries = Object.keys(zip.files)
      .filter((name) => name.startsWith('assets/files/library_images/'))
      .sort()
    expect(fileEntries).toHaveLength(2)
    // Tamper the second image so the first extracts and the second fails checksum verification
    zip.file(fileEntries[1], Buffer.from('corrupt'))
    const tamperedPath = join(environment.directory, 'mid-fail.nais')
    writeFileSync(tamperedPath, await zip.generateAsync({ type: 'nodebuffer' }))

    getDb()
      .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
      .run('must-stay', 'stay prompt')
    const before = characterNames()
    const beforeReplace = vi.fn(snapshotBeforeImportAsync)

    await expect(importNaisFile(tamperedPath, { beforeReplace })).rejects.toThrow(
      'checksum mismatch'
    )

    expect(beforeReplace).not.toHaveBeenCalled()
    expect(characterNames()).toEqual(before)
    const importedRoot = join(libraryRoot(), '_imported')
    expect(existsSync(importedRoot) ? readdirSync(importedRoot) : []).toEqual([])
  })

  it('cleans up staged files and rolls back DB when table replacement fails', async () => {
    const sourceImage = join(environment.directory, 'curated.png')
    writeFileSync(sourceImage, Buffer.from('png-bytes'))
    getDb()
      .prepare('INSERT INTO library_images (name, file_path, sort_order) VALUES (?, ?, ?)')
      .run('curated', sourceImage, 1)

    const archivePath = join(environment.directory, 'workspace.nais')
    await exportNais(archivePath, '1.0.34')

    // Duplicate a primary key in character_prompts so replaceDatabaseTables fails mid-transaction
    const zip = await JSZip.loadAsync(readFileSync(archivePath))
    const tablePath = 'data/tables/character_prompts.json'
    const rows = JSON.parse(await zip.file(tablePath)!.async('string')) as Record<string, unknown>[]
    rows.push({ ...rows[0] })
    const updatedTable = Buffer.from(JSON.stringify(rows), 'utf-8')
    zip.file(tablePath, updatedTable)
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    manifest.tableCounts.character_prompts = rows.length
    zip.file('manifest.json', JSON.stringify(manifest))
    const checksums = JSON.parse(await zip.file('checksums.json')!.async('string'))
    checksums[tablePath] = {
      sha256: createHash('sha256').update(updatedTable).digest('hex'),
      bytes: updatedTable.byteLength
    }
    zip.file('checksums.json', JSON.stringify(checksums))
    const dupPkPath = join(environment.directory, 'dup-pk.nais')
    writeFileSync(dupPkPath, await zip.generateAsync({ type: 'nodebuffer' }))

    getDb()
      .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
      .run('untouched', 'keep me')
    const before = characterNames()

    await expect(
      importNaisFile(dupPkPath, { beforeReplace: snapshotBeforeImportAsync })
    ).rejects.toThrow(/UNIQUE constraint failed/)

    expect(characterNames()).toEqual(before)
    const importedRoot = join(libraryRoot(), '_imported')
    expect(existsSync(importedRoot) ? readdirSync(importedRoot) : []).toEqual([])
  })
})
