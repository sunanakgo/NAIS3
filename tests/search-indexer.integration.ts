import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  beforeRead: null as ((path: string) => void) | null
}))

vi.mock('../src/main/db', () => ({ getDb: mocks.getDb }))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    readFile: (path: string, ...rest: unknown[]) => {
      mocks.beforeRead?.(path)
      return (actual.readFile as (...args: unknown[]) => Promise<Buffer>)(path, ...rest)
    }
  }
})

import { migrations } from '../src/main/db/migrations'
import {
  initSearchIndex,
  setSearchProgressListener,
  startSearchBackfill
} from '../src/main/search/indexer'

let db: Database.Database
let dir: string

beforeEach(() => {
  db = new Database(':memory:')
  for (const migrate of migrations) migrate(db)
  mocks.getDb.mockReturnValue(db)
  mocks.beforeRead = null
  dir = mkdtempSync(join(tmpdir(), 'nais3-search-indexer-'))
  expect(initSearchIndex()).toBe(true)
})

afterEach(() => {
  setSearchProgressListener(() => {})
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** tEXt 청크만 가진 PNG (파서는 CRC를 보지 않는다) */
function pngWithText(text: Record<string, string>): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    return Buffer.concat([length, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)])
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...Object.entries(text).map(([key, value]) =>
      chunk('tEXt', Buffer.from(`${key}\0${value}`, 'latin1'))
    ),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const PROMPT = '1girl, artist:wlop, night sky'
const CHARACTER = 'girl, silver hair'

function novelAiPng(input: { seed: number; source: string; character?: string }): Buffer {
  return pngWithText({
    Source: input.source,
    Comment: JSON.stringify({
      prompt: PROMPT,
      seed: input.seed,
      v4_prompt: {
        caption: {
          base_caption: PROMPT,
          char_captions: [{ char_caption: input.character ?? CHARACTER }]
        }
      }
    })
  })
}

function addHistory(input: { kind: string; seed: number; model: string; createdAt: string }): void {
  const payload = JSON.stringify({
    input: PROMPT,
    model: input.model,
    parameters: {
      seed: input.seed,
      v4_prompt: { caption: { base_caption: PROMPT, char_captions: [{ char_caption: CHARACTER }] } }
    },
    nais3: { characterNames: ['아리스'] }
  })
  db.prepare(
    'INSERT INTO images (file_path, kind, seed, payload_json, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(`/out/${input.seed}-${input.kind}.png`, input.kind, input.seed, payload, input.createdAt)
}

function addLibrary(name: string, png: Buffer, createdAt = '2026-03-06 12:00:00'): number {
  const filePath = join(dir, name)
  writeFileSync(filePath, png)
  return Number(
    db
      .prepare('INSERT INTO library_images (name, file_path, created_at) VALUES (?, ?, ?)')
      .run(name, filePath, createdAt).lastInsertRowid
  )
}

function libraryMeta(
  id: number
): { kind: string | null; model_id: string | null; character_text: string } | undefined {
  return db
    .prepare(
      'SELECT kind, model_id, character_text FROM library_search_meta WHERE library_image_id = ?'
    )
    .get(id) as never
}

function backfill(): Promise<void> {
  return new Promise((resolve) => {
    setSearchProgressListener((status) => {
      if (!status.indexing) resolve()
    })
    startSearchBackfill()
  })
}

describe('library backfill', () => {
  const V45_FULL = 'NovelAI Diffusion V4.5 4BDE2A90'

  it('borrows the kind and character names of the matching history record', async () => {
    addHistory({
      kind: 'inpaint',
      seed: 1234567,
      model: 'nai-diffusion-4-5-full-inpainting',
      createdAt: '2026-03-05 12:00:00'
    })
    const id = addLibrary('a.png', novelAiPng({ seed: 1234567, source: V45_FULL }))
    await backfill()
    expect(libraryMeta(id)).toEqual({
      kind: 'inpaint',
      model_id: 'nai-diffusion-4-5-full',
      character_text: '아리스, girl, silver hair'
    })
  })

  it('takes the variant from history only when the PNG knows the version alone', async () => {
    addHistory({
      kind: 't2i',
      seed: 1234567,
      model: 'nai-diffusion-4-5-curated',
      createdAt: '2026-03-05 12:00:00'
    })
    const unknown = addLibrary(
      'unknown.png',
      novelAiPng({ seed: 1234567, source: 'NovelAI Diffusion V4.5 FFFFFFFF' })
    )
    const otherVersion = addLibrary(
      'v4.png',
      novelAiPng({ seed: 1234567, source: 'NovelAI Diffusion V4 FFFFFFFF' })
    )
    const otherVariant = addLibrary('full.png', novelAiPng({ seed: 1234567, source: V45_FULL }))
    await backfill()
    expect(libraryMeta(unknown)).toMatchObject({
      kind: 't2i',
      model_id: 'nai-diffusion-4-5-curated'
    })
    expect(libraryMeta(otherVersion)).toMatchObject({
      kind: null,
      model_id: 'nai-diffusion-4-unknown'
    })
    expect(libraryMeta(otherVariant)).toMatchObject({
      kind: null,
      model_id: 'nai-diffusion-4-5-full'
    })
  })

  it('does not pair seed 0, later records or different characters', async () => {
    for (const seed of [0, 1234567]) {
      addHistory({
        kind: 'upscale',
        seed,
        model: 'nai-diffusion-4-5-full',
        createdAt: '2026-03-05 12:00:00'
      })
    }
    const zero = addLibrary('zero.png', novelAiPng({ seed: 0, source: V45_FULL }))
    const earlier = addLibrary(
      'earlier.png',
      novelAiPng({ seed: 1234567, source: V45_FULL }),
      '2026-03-04 12:00:00'
    )
    const otherCharacter = addLibrary(
      'other.png',
      novelAiPng({ seed: 1234567, source: V45_FULL, character: 'boy, black hair' })
    )
    await backfill()
    expect(libraryMeta(zero)).toMatchObject({ kind: null, character_text: 'girl, silver hair' })
    expect(libraryMeta(earlier)).toMatchObject({ kind: null })
    expect(libraryMeta(otherCharacter)).toMatchObject({
      kind: null,
      character_text: 'boy, black hair'
    })
  })

  it('skips a row that a restore replaced while its file was being read', async () => {
    const id = addLibrary('old.png', novelAiPng({ seed: 1111111, source: V45_FULL }))
    const replacement = join(dir, 'new.png')
    writeFileSync(
      replacement,
      pngWithText({ Comment: JSON.stringify({ prompt: 'scenery, replaced', seed: 2222222 }) })
    )
    mocks.beforeRead = (path) => {
      if (!path.endsWith('old.png')) return
      mocks.beforeRead = null
      db.prepare('UPDATE library_images SET name = ?, file_path = ? WHERE id = ?').run(
        'new.png',
        replacement,
        id
      )
    }
    await backfill()
    expect(libraryMeta(id)).toBeUndefined()

    await backfill()
    expect(
      db.prepare('SELECT seed FROM library_search_meta WHERE library_image_id = ?').pluck().get(id)
    ).toBe(2222222)
  })
})

describe('history backfill', () => {
  it('extracts fields from large base64 payloads across byte-budgeted chunks and tolerates invalid JSON', async () => {
    // 2.5 MB짜리 인페인트 페이로드 3건 → 4 MB 바이트 예산으로 여러 청크에 나뉘어 처리된다
    const hugeBlob = 'A'.repeat(2_500_000)
    const insert = db.prepare(
      'INSERT INTO images (file_path, kind, seed, payload_json, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    for (let i = 1; i <= 3; i++) {
      insert.run(
        `/out/inpaint-${i}.png`,
        'inpaint',
        1000 + i,
        JSON.stringify({
          input: `1girl, artist:wlop, sample_${i}`,
          model: 'nai-diffusion-5-full-inpainting',
          parameters: {
            seed: 1000 + i,
            image: hugeBlob,
            v4_prompt: {
              caption: {
                base_caption: `1girl, artist:wlop, sample_${i}`,
                char_captions: [{ char_caption: 'girl, blue eyes' }]
              }
            }
          },
          nais3: { characterNames: ['아리스'] }
        }),
        `2026-03-05 12:00:0${i}`
      )
    }
    // 깨진 JSON과 빈 페이로드도 json_extract 오류 없이 색인되어야 한다
    insert.run('/out/broken.png', 'mosaic', 4001, '{broken json', '2026-03-05 12:00:04')
    insert.run('/out/empty.png', 'upscale', 4002, '', '2026-03-05 12:00:05')

    const progressUpdates: number[] = []
    await new Promise<void>((resolve) => {
      setSearchProgressListener((status) => {
        if (status.indexing) progressUpdates.push(status.indexed)
        else resolve()
      })
      startSearchBackfill()
    })

    // 바이트 예산 덕분에 5행이 한 청크로 뭉치지 않고 2회 이상 진행 알림을 낸다
    expect(progressUpdates.filter((n) => n > 0).length).toBeGreaterThanOrEqual(2)

    const rows = db
      .prepare(
        'SELECT kind, model_id, seed, prompt_text, artist_text, character_text FROM image_search_meta ORDER BY image_id'
      )
      .all() as {
      kind: string | null
      model_id: string | null
      seed: number | null
      prompt_text: string
      artist_text: string
      character_text: string
    }[]
    expect(rows).toHaveLength(5)
    expect(rows[0]).toEqual({
      kind: 'inpaint',
      model_id: 'nai-diffusion-5-full',
      seed: 1001,
      prompt_text: '1girl, artist:wlop, sample 1',
      artist_text: 'wlop',
      character_text: '아리스, girl, blue eyes'
    })
    expect(rows[3]).toEqual({
      kind: 'mosaic',
      model_id: null,
      seed: 4001,
      prompt_text: '',
      artist_text: '',
      character_text: ''
    })
    expect(rows[4]).toEqual({
      kind: 'upscale',
      model_id: null,
      seed: 4002,
      prompt_text: '',
      artist_text: '',
      character_text: ''
    })
  })
})
