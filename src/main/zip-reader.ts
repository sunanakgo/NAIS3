import { createHash } from 'crypto'
import type { WriteStream } from 'fs'
import { open, rm } from 'fs/promises'
import { type Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import yauzl from 'yauzl'
import type { ZipEntryDigest } from './zip-writer'

export interface ZipEntryBuffer extends ZipEntryDigest {
  data: Buffer
}

export interface ZipStreamReader {
  has(path: string): boolean
  entryNames(): string[]
  /** Reads an entry into memory while computing its SHA-256 and enforcing `maxBytes`. */
  readBuffer(path: string, maxBytes: number): Promise<ZipEntryBuffer>
  /**
   * Streams an entry directly to `destination` without holding the whole entry in memory,
   * computing its SHA-256 and enforcing `maxBytes` on the fly.
   */
  extractToFile(path: string, destination: string, maxBytes: number): Promise<ZipEntryDigest>
}

export interface OpenZipOptions {
  maxEntries: number
  assertPath?: (path: string) => void
}

/** Reads only the first 4 bytes of `filePath` asynchronously to check for a ZIP signature (`PK`). */
export async function hasZipFileSignature(filePath: string): Promise<boolean> {
  const handle = await open(filePath, 'r')
  try {
    const header = Buffer.allocUnsafe(4)
    const { bytesRead } = await handle.read(header, 0, 4, 0)
    return bytesRead >= 4 && header[0] === 0x50 && header[1] === 0x4b
  } finally {
    await handle.close()
  }
}

async function indexEntries(
  zipfile: yauzl.ZipFile,
  options: OpenZipOptions
): Promise<Map<string, yauzl.Entry>> {
  if (zipfile.entryCount > options.maxEntries) {
    throw new Error('Archive contains too many entries')
  }
  const entries = new Map<string, yauzl.Entry>()
  for await (const entry of zipfile.eachEntry()) {
    if (entries.size >= options.maxEntries) {
      throw new Error('Archive contains too many entries')
    }
    options.assertPath?.(entry.fileName)
    if (entries.has(entry.fileName)) {
      throw new Error(`Archive contains duplicate entry: ${entry.fileName}`)
    }
    entries.set(entry.fileName, entry)
  }
  return entries
}

function createReader(zipfile: yauzl.ZipFile, entries: Map<string, yauzl.Entry>): ZipStreamReader {
  const requireEntry = (path: string, maxBytes: number): yauzl.Entry => {
    const entry = entries.get(path)
    if (!entry) throw new Error(`Archive entry is missing: ${path}`)
    if (entry.uncompressedSize > maxBytes) {
      throw new Error(`Archive entry is too large: ${path}`)
    }
    return entry
  }

  return {
    has(path) {
      return entries.has(path)
    },
    entryNames() {
      return [...entries.keys()]
    },
    async readBuffer(path, maxBytes) {
      const entry = requireEntry(path, maxBytes)
      const source = await zipfile.openReadStreamPromise(entry)
      const hash = createHash('sha256')
      const chunks: Buffer[] = []
      let bytes = 0
      try {
        for await (const rawChunk of source) {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array)
          bytes += chunk.byteLength
          if (bytes > maxBytes) {
            source.destroy()
            throw new Error(`Archive entry is too large: ${path}`)
          }
          hash.update(chunk)
          chunks.push(chunk)
        }
      } catch (error) {
        source.destroy()
        throw error
      }
      return {
        data: Buffer.concat(chunks, bytes),
        sha256: hash.digest('hex'),
        bytes
      }
    },
    async extractToFile(path, destination, maxBytes) {
      const entry = requireEntry(path, maxBytes)
      // Exclusively create destination first so an EEXIST failure never deletes a pre-existing file
      const fileHandle = await open(destination, 'wx')
      const hash = createHash('sha256')
      let bytes = 0
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.byteLength
          if (bytes > maxBytes) {
            callback(new Error(`Archive entry is too large: ${path}`))
            return
          }
          hash.update(chunk)
          callback(null, chunk)
        }
      })
      let source: Readable | undefined
      let target: WriteStream | undefined
      try {
        source = await zipfile.openReadStreamPromise(entry)
        target = fileHandle.createWriteStream()
        await pipeline(source, meter, target)
      } catch (error) {
        source?.destroy()
        meter.destroy()
        target?.destroy()
        await fileHandle.close().catch(() => {})
        await rm(destination, { force: true }).catch(() => {})
        throw error
      }
      return { sha256: hash.digest('hex'), bytes }
    }
  }
}

// eachEntry() only works on a lazy ZipFile; the fd is closed explicitly once every read is done
const YAUZL_OPTIONS = { autoClose: false, lazyEntries: true, strictFileNames: true } as const

async function runWithZipFile<T>(
  openZip: () => Promise<yauzl.ZipFile>,
  options: OpenZipOptions,
  fn: (zip: ZipStreamReader) => Promise<T>
): Promise<T> {
  const zipfile = await openZip()
  try {
    const entries = await indexEntries(zipfile, options)
    return await fn(createReader(zipfile, entries))
  } finally {
    zipfile.close()
  }
}

/**
 * Opens a ZIP archive directly on disk so entries can be streamed one at a time without loading
 * the archive into memory (avoiding both main-thread freezes and the 2 GiB Buffer ceiling).
 */
export async function withZipFile<T>(
  sourcePath: string,
  options: OpenZipOptions,
  fn: (zip: ZipStreamReader) => Promise<T>
): Promise<T> {
  return runWithZipFile(() => yauzl.openPromise(sourcePath, YAUZL_OPTIONS), options, fn)
}

/** Opens an in-memory ZIP buffer through the same streaming reader interface (used by tests). */
export async function withZipBuffer<T>(
  buffer: Buffer,
  options: OpenZipOptions,
  fn: (zip: ZipStreamReader) => Promise<T>
): Promise<T> {
  return runWithZipFile(() => yauzl.fromBufferPromise(buffer, YAUZL_OPTIONS), options, fn)
}
