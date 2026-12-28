import { createHash, randomBytes } from 'crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hasZipFileSignature, withZipBuffer, withZipFile } from '../src/main/zip-reader'
import { writeZipFile } from '../src/main/zip-writer'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nais3-zip-reader-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function replaceAscii(buffer: Buffer, from: string, to: string): Buffer {
  if (from.length !== to.length) throw new Error('replacement length must match')
  const copy = Buffer.from(buffer)
  const needle = Buffer.from(from, 'ascii')
  const replacement = Buffer.from(to, 'ascii')
  let offset = 0
  while ((offset = copy.indexOf(needle, offset)) !== -1) {
    replacement.copy(copy, offset)
    offset += replacement.length
  }
  return copy
}

function spoofUncompressedSize(buffer: Buffer, fakeSize: number): Buffer {
  const copy = Buffer.from(buffer)
  // Patch central directory header (PK\x01\x02) uncompressed size at +24
  const cdOffset = copy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  if (cdOffset === -1) throw new Error('central directory header not found')
  copy.writeUInt32LE(fakeSize, cdOffset + 24)
  // Patch local file header (PK\x03\x04) uncompressed size at +22 if populated
  const lfhOffset = copy.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  if (lfhOffset !== -1 && copy.readUInt32LE(lfhOffset + 22) !== 0) {
    copy.writeUInt32LE(fakeSize, lfhOffset + 22)
  }
  return copy
}

describe('streaming ZIP reader', () => {
  it('detects ZIP signatures from the file header without reading the whole file', async () => {
    const zipPath = join(directory, 'archive.nais')
    await writeZipFile(zipPath, async (zip) => {
      zip.addBuffer('hello.txt', Buffer.from('hi'), { compress: false })
    })
    const jsonPath = join(directory, 'backup.json')
    writeFileSync(jsonPath, '{"_app":"NAIS3"}')
    const shortPath = join(directory, 'tiny.bin')
    writeFileSync(shortPath, 'PK')

    await expect(hasZipFileSignature(zipPath)).resolves.toBe(true)
    await expect(hasZipFileSignature(jsonPath)).resolves.toBe(false)
    await expect(hasZipFileSignature(shortPath)).resolves.toBe(false)
  })

  it('streams entries directly to disk and computes exact SHA-256 digests', async () => {
    const payload = randomBytes(300 * 1024)
    const sourcePath = join(directory, 'source.png')
    writeFileSync(sourcePath, payload)
    const archivePath = join(directory, 'backup.nais')
    await writeZipFile(archivePath, async (zip) => {
      await zip.addFile('assets/files/library_images/1.png', sourcePath, { compress: false })
      zip.addBuffer('manifest.json', Buffer.from('{"ok":true}'), { compress: true })
    })

    const extractedPath = join(directory, 'extracted.png')
    const result = await withZipFile(archivePath, { maxEntries: 100 }, async (zip) => {
      const manifest = await zip.readBuffer('manifest.json', 1024)
      const digest = await zip.extractToFile(
        'assets/files/library_images/1.png',
        extractedPath,
        payload.byteLength
      )
      return { manifest, digest }
    })

    expect(result.manifest.data.toString('utf-8')).toBe('{"ok":true}')
    expect(result.manifest.sha256).toBe(sha256(Buffer.from('{"ok":true}')))
    expect(result.digest).toEqual({ sha256: sha256(payload), bytes: payload.byteLength })
    expect(readFileSync(extractedPath)).toEqual(payload)
  })

  it('enforces maxEntries and maxBytes and leaves no partial extracted file on failure', async () => {
    const archivePath = join(directory, 'limits.nais')
    await writeZipFile(archivePath, async (zip) => {
      zip.addBuffer('a.bin', randomBytes(2048), { compress: true })
      zip.addBuffer('b.bin', Buffer.from('ok'), { compress: false })
    })

    await expect(
      withZipFile(archivePath, { maxEntries: 1 }, async () => undefined)
    ).rejects.toThrow('too many entries')

    const extractedPath = join(directory, 'too-large.bin')
    await expect(
      withZipFile(archivePath, { maxEntries: 10 }, (zip) =>
        zip.extractToFile('a.bin', extractedPath, 1024)
      )
    ).rejects.toThrow('Archive entry is too large')

    expect(readdirSync(directory)).toEqual(['limits.nais'])
  })

  it('rejects Zip Slip traversal and absolute entry paths', async () => {
    const archivePath = join(directory, 'base.nais')
    await writeZipFile(archivePath, async (zip) => {
      zip.addBuffer('aa/x.txt', Buffer.from('hello'), { compress: false })
    })
    const base = readFileSync(archivePath)

    const traversal = replaceAscii(base, 'aa/x.txt', '../x.txt')
    await expect(
      withZipBuffer(traversal, { maxEntries: 10 }, async () => undefined)
    ).rejects.toThrow()

    const absolute = replaceAscii(base, 'aa/x.txt', '/a/x.txt')
    await expect(
      withZipBuffer(absolute, { maxEntries: 10 }, async () => undefined)
    ).rejects.toThrow()
  })

  it('rejects archives containing duplicate entry names', async () => {
    const archivePath = join(directory, 'dups.nais')
    await writeZipFile(archivePath, async (zip) => {
      zip.addBuffer('dup1.txt', Buffer.from('one'), { compress: false })
      zip.addBuffer('dup2.txt', Buffer.from('two'), { compress: false })
    })
    const duplicated = replaceAscii(readFileSync(archivePath), 'dup2.txt', 'dup1.txt')

    await expect(
      withZipBuffer(duplicated, { maxEntries: 10 }, async () => undefined)
    ).rejects.toThrow('duplicate entry: dup1.txt')
  })

  it('aborts on a decompression bomb with a spoofed uncompressedSize header', async () => {
    const archivePath = join(directory, 'bomb.nais')
    await writeZipFile(archivePath, async (zip) => {
      // Highly compressible 128 KiB payload that compresses down to a few hundred bytes
      zip.addBuffer('bomb.bin', Buffer.alloc(128 * 1024, 0x41), { compress: true })
    })
    const spoofed = spoofUncompressedSize(readFileSync(archivePath), 16)

    await expect(
      withZipBuffer(spoofed, { maxEntries: 10 }, (zip) => zip.readBuffer('bomb.bin', 1024))
    ).rejects.toThrow(/too many bytes|Archive entry is too large/)

    const extractedPath = join(directory, 'bomb.out')
    await expect(
      withZipBuffer(spoofed, { maxEntries: 10 }, (zip) =>
        zip.extractToFile('bomb.bin', extractedPath, 1024)
      )
    ).rejects.toThrow(/too many bytes|Archive entry is too large/)

    expect(readdirSync(directory)).toEqual(['bomb.nais'])
  })

  it('does not delete a pre-existing destination file on EEXIST', async () => {
    const archivePath = join(directory, 'existing.nais')
    await writeZipFile(archivePath, async (zip) => {
      zip.addBuffer('file.txt', Buffer.from('new content'), { compress: false })
    })
    const bombPath = join(directory, 'existing-bomb.nais')
    await writeZipFile(bombPath, async (zip) => {
      zip.addBuffer('bomb.bin', Buffer.alloc(64 * 1024, 0x42), { compress: true })
    })
    const spoofed = spoofUncompressedSize(readFileSync(bombPath), 16)

    const existingPath = join(directory, 'keep.txt')
    writeFileSync(existingPath, 'original sentinel')

    await expect(
      withZipFile(archivePath, { maxEntries: 10 }, (zip) =>
        zip.extractToFile('file.txt', existingPath, 1024)
      )
    ).rejects.toThrow(/EEXIST/)
    expect(readFileSync(existingPath, 'utf-8')).toBe('original sentinel')

    await expect(
      withZipBuffer(spoofed, { maxEntries: 10 }, (zip) =>
        zip.extractToFile('bomb.bin', existingPath, 1024)
      )
    ).rejects.toThrow(/EEXIST/)
    expect(readFileSync(existingPath, 'utf-8')).toBe('original sentinel')
  })
})
