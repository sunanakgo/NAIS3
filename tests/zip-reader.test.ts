import { createHash, randomBytes } from 'crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hasZipFileSignature, withZipFile } from '../src/main/zip-reader'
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
})
