import { createHash } from 'crypto'
import { mkdir, rm } from 'fs/promises'
import { extname, join } from 'path'
import type { BackupImportProgress } from '../../shared/types'
import {
  hasZipFileSignature,
  withZipBuffer,
  withZipFile,
  type ZipStreamReader
} from '../zip-reader'
import { writeZipFile, type ZipEntryDigest } from '../zip-writer'
import {
  BACKUP_FORMAT_VERSION,
  type BackupArchiveSource,
  type BackupDatabaseV1,
  type BackupFile,
  type BackupRow,
  type BackupSourceFile,
  type BackupTableName,
  isBackupTableName,
  type NaisArchiveManifestV1
} from './types'

const MAX_ARCHIVE_ENTRIES = 100_000
const MAX_METADATA_BYTES = 64 * 1024 * 1024
const MAX_ENTRY_BYTES = 256 * 1024 * 1024
const MAX_MEMORY_BYTES = 512 * 1024 * 1024
const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024
const PROGRESS_INTERVAL_MS = 80

interface AssetReference {
  __asset: string
}

interface ChecksumEntry {
  sha256: string
  bytes: number
}

type Checksums = Record<string, ChecksumEntry>

interface PendingFileAsset {
  table: BackupTableName
  rowId: number
  assetPath: string
  extension: string
  row: BackupRow
}

/**
 * Reads one checksummed entry through `read`, which receives the byte limit left for it, and
 * enforces the per-entry and total size budgets and the size and SHA-256 recorded in checksums.json.
 */
type VerifiedRead = <T extends ZipEntryDigest>(
  path: string,
  read: (maxBytes: number) => Promise<T>
) => Promise<T>

export interface StagedNaisArchive {
  version: typeof BACKUP_FORMAT_VERSION
  includedTables: BackupTableName[]
  tables: Partial<Record<BackupTableName, BackupRow[]>>
  mainParams: string | null
  wroteFiles: boolean
}

export interface ExtractNaisArchiveOptions {
  /** Runs after table JSON is parsed and before any file assets are written to disk. */
  validate?: (database: Omit<BackupDatabaseV1, 'files'>, pendingFileKeys: Set<string>) => void
  onProgress?: (progress: BackupImportProgress) => void
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function jsonBuffer(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf-8')
}

function safeSegment(value: string | number): string {
  return String(value).replace(/[^a-zA-Z0-9._-]/g, '_') || 'item'
}

function safeExtension(value: string): string {
  const extension = (value.startsWith('.') ? value : extname(value)).toLowerCase()
  return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : '.bin'
}

function assertSafeArchivePath(value: string): void {
  if (
    !value ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.startsWith('/') ||
    /^[a-zA-Z]:/.test(value) ||
    value.split('/').some((part) => part === '..')
  ) {
    throw new Error(`Unsafe archive path: ${value}`)
  }
}

function isAssetReference(value: unknown): value is AssetReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length === 1 && entries[0][0] === '__asset' && typeof entries[0][1] === 'string'
}

function parseJsonObject<T>(data: Buffer, label: string): T {
  try {
    const parsed = JSON.parse(data.toString('utf-8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('root value must be an object')
    }
    return parsed as T
  } catch (error) {
    throw new Error(
      `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function fileKey(table: BackupTableName, rowId: number, column: string): string {
  return `${table}:${rowId}:${column}`
}

/**
 * Writes a .nais archive to `destination`, streaming each row's file from disk.
 *
 * Rows come from one synchronous snapshot, but their files are read later while the archive is
 * written, and a file can be deleted in between. Every table's assets are therefore written
 * before its JSON, so a row whose file can no longer be opened is left out of the table (and
 * counted in `skippedFiles`) instead of pointing at a missing asset.
 */
export async function writeNaisArchive(
  destination: string,
  source: BackupArchiveSource,
  appVersion: string,
  createdAt = new Date().toISOString()
): Promise<{ skippedFiles: number }> {
  const files = new Map(
    source.files.map((file) => [fileKey(file.table, file.rowId, file.column), file])
  )

  return writeZipFile(destination, async (zip) => {
    const checksums: Checksums = {}
    const tableCounts: Partial<Record<BackupTableName, number>> = {}
    let skippedFiles = 0

    const addBuffer = (path: string, data: Buffer, compress: boolean): void => {
      assertSafeArchivePath(path)
      zip.addBuffer(path, data, { compress })
      checksums[path] = { sha256: sha256(data), bytes: data.byteLength }
    }

    for (const table of source.includedTables) {
      const rows = source.tables[table]
      if (!Array.isArray(rows)) throw new Error(`Missing backup table: ${table}`)
      const encodedRows: Record<string, unknown>[] = []
      for (const row of rows) {
        const rowId = row.id
        if (typeof rowId !== 'number') throw new Error(`${table} row is missing a numeric id`)
        const encoded: Record<string, unknown> = {}
        const blobs: [string, Buffer][] = []
        let asset: { path: string; file: BackupSourceFile } | undefined
        for (const [column, value] of Object.entries(row)) {
          if (Buffer.isBuffer(value)) {
            const path = `assets/blobs/${table}/${safeSegment(rowId)}-${safeSegment(column)}.bin`
            blobs.push([path, value])
            encoded[column] = { __asset: path }
            continue
          }
          if (column === 'file_path') {
            const file = files.get(fileKey(table, rowId, column))
            if (!file) throw new Error(`Missing asset for ${table} row ${rowId}`)
            const path = `assets/files/${table}/${safeSegment(rowId)}${safeExtension(file.extension)}`
            asset = { path, file }
            encoded[column] = { __asset: path }
            continue
          }
          encoded[column] = value
        }

        if (asset) {
          assertSafeArchivePath(asset.path)
          const digest = await zip.addFile(asset.path, asset.file.sourcePath, { compress: false })
          if (!digest) {
            skippedFiles++
            continue
          }
          checksums[asset.path] = digest
        }
        for (const [path, data] of blobs) addBuffer(path, data, false)
        encodedRows.push(encoded)
      }
      tableCounts[table] = encodedRows.length
      addBuffer(`data/tables/${table}.json`, jsonBuffer(encodedRows), true)
    }

    addBuffer('data/settings.json', jsonBuffer({ mainParams: source.mainParams }), true)
    const manifest: NaisArchiveManifestV1 = {
      format: 'NAIS',
      formatVersion: BACKUP_FORMAT_VERSION,
      app: 'NAIS3',
      appVersion,
      createdAt,
      scope: 'workspace',
      tables: [...source.includedTables],
      tableCounts
    }
    zip.addBuffer('manifest.json', jsonBuffer(manifest), { compress: true })
    zip.addBuffer('checksums.json', jsonBuffer(checksums), { compress: true })
    return { skippedFiles }
  })
}

async function parseNaisArchiveMetadata(zip: ZipStreamReader): Promise<{
  manifest: NaisArchiveManifestV1
  checksums: Checksums
  mainParams: string | null
  tables: Partial<Record<BackupTableName, BackupRow[]>>
  pendingFiles: PendingFileAsset[]
  readVerified: VerifiedRead
}> {
  let totalBytes = 0
  let memoryBytes = 0

  async function readMetadata(path: string): Promise<Buffer> {
    assertSafeArchivePath(path)
    const limit = Math.min(
      MAX_METADATA_BYTES,
      MAX_MEMORY_BYTES - memoryBytes,
      MAX_TOTAL_BYTES - totalBytes
    )
    if (limit < 0) throw new Error('Archive metadata exceeds the allowed size')
    const entry = await zip.readBuffer(path, limit)
    totalBytes += entry.bytes
    memoryBytes += entry.bytes
    return entry.data
  }

  const manifest = parseJsonObject<NaisArchiveManifestV1>(
    await readMetadata('manifest.json'),
    'manifest.json'
  )
  if (manifest.format !== 'NAIS' || manifest.app !== 'NAIS3') {
    throw new Error('This is not a NAIS3 archive')
  }
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported NAIS archive version: ${String(manifest.formatVersion)}`)
  }
  if (!Array.isArray(manifest.tables) || !manifest.tables.every(isBackupTableName)) {
    throw new Error('manifest.json contains an invalid table list')
  }
  if (new Set(manifest.tables).size !== manifest.tables.length) {
    throw new Error('manifest.json contains duplicate tables')
  }

  const checksums = parseJsonObject<Checksums>(
    await readMetadata('checksums.json'),
    'checksums.json'
  )

  function requireChecksum(path: string): ChecksumEntry {
    assertSafeArchivePath(path)
    const expected = checksums[path]
    if (
      !expected ||
      typeof expected.sha256 !== 'string' ||
      !Number.isSafeInteger(expected.bytes) ||
      expected.bytes < 0
    ) {
      throw new Error(`Checksum metadata is missing or invalid: ${path}`)
    }
    if (expected.bytes > MAX_ENTRY_BYTES) {
      throw new Error(`Archive entry is too large: ${path}`)
    }
    if (!zip.has(path)) {
      throw new Error(`Archive entry is missing: ${path}`)
    }
    return expected
  }

  const readVerified: VerifiedRead = async (path, read) => {
    const expected = requireChecksum(path)
    if (totalBytes + expected.bytes > MAX_TOTAL_BYTES) {
      throw new Error('Archive expands beyond the allowed size')
    }
    const maxBytes = Math.min(expected.bytes, MAX_ENTRY_BYTES, MAX_TOTAL_BYTES - totalBytes)
    const result = await read(maxBytes)
    totalBytes += result.bytes
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('Archive expands beyond the allowed size')
    if (result.bytes !== expected.bytes || result.sha256 !== expected.sha256) {
      throw new Error(`Archive checksum mismatch: ${path}`)
    }
    return result
  }

  async function readCheckedBuffer(path: string): Promise<Buffer> {
    const expected = requireChecksum(path)
    if (memoryBytes + expected.bytes > MAX_MEMORY_BYTES) {
      throw new Error('Archive in-memory data exceeds the allowed size')
    }
    const result = await readVerified(path, (maxBytes) =>
      zip.readBuffer(path, Math.min(maxBytes, MAX_MEMORY_BYTES - memoryBytes))
    )
    memoryBytes += result.bytes
    if (memoryBytes > MAX_MEMORY_BYTES) {
      throw new Error('Archive in-memory data exceeds the allowed size')
    }
    return result.data
  }

  const settings = parseJsonObject<{ mainParams?: unknown }>(
    await readCheckedBuffer('data/settings.json'),
    'data/settings.json'
  )
  if (settings.mainParams !== null && typeof settings.mainParams !== 'string') {
    throw new Error('data/settings.json contains invalid mainParams')
  }

  const tables: Partial<Record<BackupTableName, BackupRow[]>> = {}
  const pendingFiles: PendingFileAsset[] = []

  for (const table of manifest.tables) {
    const path = `data/tables/${table}.json`
    let parsed: unknown
    try {
      parsed = JSON.parse((await readCheckedBuffer(path)).toString('utf-8'))
    } catch (error) {
      throw new Error(
        `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (!Array.isArray(parsed)) throw new Error(`${path} must contain an array`)
    if (manifest.tableCounts?.[table] !== parsed.length) {
      throw new Error(`${path} row count does not match manifest.json`)
    }

    const rows: BackupRow[] = []
    for (const value of parsed) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${path} contains an invalid row`)
      }
      const decoded: BackupRow = {}
      for (const [column, columnValue] of Object.entries(value)) {
        if (isAssetReference(columnValue)) {
          if (!columnValue.__asset.startsWith('assets/')) {
            throw new Error(`Invalid asset reference in ${path}`)
          }
          if (column === 'file_path') {
            const rowId = (value as Record<string, unknown>).id
            if (typeof rowId !== 'number') throw new Error(`${path} row is missing a numeric id`)
            requireChecksum(columnValue.__asset)
            pendingFiles.push({
              table,
              rowId,
              assetPath: columnValue.__asset,
              extension: safeExtension(columnValue.__asset),
              row: decoded
            })
            decoded[column] = ''
          } else {
            decoded[column] = await readCheckedBuffer(columnValue.__asset)
          }
        } else if (
          columnValue === null ||
          typeof columnValue === 'string' ||
          typeof columnValue === 'number'
        ) {
          decoded[column] = columnValue
        } else {
          throw new Error(`${path} contains an invalid value for ${column}`)
        }
      }
      rows.push(decoded)
    }
    tables[table] = rows
  }

  return {
    manifest,
    checksums,
    mainParams: settings.mainParams ?? null,
    tables,
    pendingFiles,
    readVerified
  }
}

export async function readNaisArchive(input: Buffer): Promise<BackupDatabaseV1> {
  return withZipBuffer(
    input,
    { maxEntries: MAX_ARCHIVE_ENTRIES, assertPath: assertSafeArchivePath },
    async (zip) => {
      const parsed = await parseNaisArchiveMetadata(zip)
      const files: BackupFile[] = []
      for (const pending of parsed.pendingFiles) {
        const { data } = await parsed.readVerified(pending.assetPath, (maxBytes) =>
          zip.readBuffer(pending.assetPath, maxBytes)
        )
        files.push({
          table: pending.table,
          rowId: pending.rowId,
          column: 'file_path',
          extension: pending.extension,
          data
        })
      }
      return {
        version: BACKUP_FORMAT_VERSION,
        includedTables: [...parsed.manifest.tables],
        tables: parsed.tables,
        mainParams: parsed.mainParams,
        files
      }
    }
  )
}

/**
 * Reads a .nais archive directly from disk and streams every file-backed image straight into
 * `importRoot` while verifying its SHA-256 checksum. Neither the archive nor the extracted images
 * are held in memory at once, and the event loop stays responsive between stream chunks.
 */
export async function extractNaisArchive(
  sourcePath: string,
  importRoot: string,
  options: ExtractNaisArchiveOptions = {}
): Promise<StagedNaisArchive> {
  return withZipFile(
    sourcePath,
    { maxEntries: MAX_ARCHIVE_ENTRIES, assertPath: assertSafeArchivePath },
    async (zip) => {
      options.onProgress?.({ phase: 'reading' })
      const parsed = await parseNaisArchiveMetadata(zip)
      const includedTables = [...parsed.manifest.tables]

      const pendingFileKeys = new Set(
        parsed.pendingFiles.map((file) => fileKey(file.table, file.rowId, 'file_path'))
      )
      options.validate?.(
        {
          version: BACKUP_FORMAT_VERSION,
          includedTables,
          tables: parsed.tables,
          mainParams: parsed.mainParams
        },
        pendingFileKeys
      )

      const total = parsed.pendingFiles.length
      let wroteFiles = false
      if (total > 0) {
        await mkdir(importRoot, { recursive: true })
        wroteFiles = true
        try {
          let lastReported = 0
          options.onProgress?.({ phase: 'extracting', completed: 0, total })

          for (let index = 0; index < total; index++) {
            const pending = parsed.pendingFiles[index]
            const destination = join(
              importRoot,
              `${pending.table}_${pending.rowId}${pending.extension}`
            )
            await parsed.readVerified(pending.assetPath, (maxBytes) =>
              zip.extractToFile(pending.assetPath, destination, maxBytes)
            )
            pending.row.file_path = destination

            const completed = index + 1
            const now = Date.now()
            if (completed === total || now - lastReported >= PROGRESS_INTERVAL_MS) {
              lastReported = now
              options.onProgress?.({ phase: 'extracting', completed, total })
            }
          }
        } catch (error) {
          await rm(importRoot, { recursive: true, force: true }).catch(() => {})
          throw error
        }
      }

      return {
        version: BACKUP_FORMAT_VERSION,
        includedTables,
        tables: parsed.tables,
        mainParams: parsed.mainParams,
        wroteFiles
      }
    }
  )
}

export function hasZipSignature(input: Buffer): boolean {
  return input.length >= 4 && input[0] === 0x50 && input[1] === 0x4b
}

export { hasZipFileSignature }
