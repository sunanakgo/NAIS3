import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDb, getDb, initDb } from '../src/main/db'
import { listImages } from '../src/main/images/storage'
import { createStack, listLibrary } from '../src/main/library/repo'
import { indexImage, initSearchIndex } from '../src/main/search/indexer'
import { searchDocumentFromPayload } from '../src/shared/search-extract'

const environment = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => environment.directory, getLocale: () => 'en-US' },
  BrowserWindow: {},
  dialog: {},
  safeStorage: { isEncryptionAvailable: () => false }
}))

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nais3-search-list-'))
  environment.directory = root
  initDb()
  expect(initSearchIndex()).toBe(true)
})

afterEach(() => {
  closeDb()
  rmSync(root, { recursive: true, force: true })
})

function addHistory(input: {
  prompt: string
  kind?: string
  model?: string
  seed: number
  favorite?: boolean
  createdAt?: string
}): number {
  const db = getDb()
  const payload = JSON.stringify({
    input: input.prompt,
    model: input.model ?? 'nai-diffusion-5-full',
    parameters: { seed: input.seed }
  })
  const id = Number(
    db
      .prepare(
        'INSERT INTO images (file_path, kind, seed, payload_json, favorite, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        `/out/${input.seed}.png`,
        input.kind ?? 't2i',
        input.seed,
        payload,
        input.favorite ? 1 : 0,
        input.createdAt ?? '2026-03-05 12:00:00'
      ).lastInsertRowid
  )
  indexImage(id)
  return id
}

function addLibrary(input: {
  name: string
  prompt: string
  stackId?: number | null
  sortOrder: number
  createdAt?: string
}): number {
  const db = getDb()
  const createdAt = input.createdAt ?? '2026-03-05 12:00:00'
  const id = Number(
    db
      .prepare(
        'INSERT INTO library_images (name, file_path, stack_id, sort_order, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(input.name, `/lib/${input.name}`, input.stackId ?? null, input.sortOrder, createdAt)
      .lastInsertRowid
  )
  const doc = searchDocumentFromPayload(
    JSON.stringify({ input: input.prompt, model: 'nai-diffusion-5-full' }),
    { kind: 't2i', seed: id, name: input.name }
  )
  db.prepare(
    `INSERT INTO library_search_meta
       (library_image_id, kind, model_id, seed, created_at, name_text, prompt_text, artist_text,
        character_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    doc.kind,
    doc.modelId,
    doc.seed,
    createdAt,
    doc.nameText,
    doc.promptText,
    doc.artistText,
    doc.characterText
  )
  return id
}

describe('listImages search SQL', () => {
  it('pages and sorts filtered history rows in descending id order with accurate totals', () => {
    const a = addHistory({ prompt: '1girl, blue sky', seed: 101 })
    const b = addHistory({ prompt: '1girl, red sky', seed: 102, favorite: true })
    const c = addHistory({ prompt: '1girl, blue ocean', seed: 103, favorite: true })
    const d = addHistory({ prompt: '1girl, blue night', seed: 104 })
    const e = addHistory({ prompt: '1girl, blue forest', seed: 105, favorite: true })

    const unfiltered = listImages(2, 0)
    expect(unfiltered.items.map((i) => i.id)).toEqual([e, d])
    expect(unfiltered.total).toBe(5)
    expect(unfiltered.unfilteredTotal).toBe(5)

    const page1 = listImages(2, 0, { query: 'blue' })
    expect(page1.items.map((i) => i.id)).toEqual([e, d])
    expect(page1.total).toBe(4)
    expect(page1.unfilteredTotal).toBe(5)

    const page2 = listImages(2, 2, { query: 'blue' })
    expect(page2.items.map((i) => i.id)).toEqual([c, a])
    expect(page2.total).toBe(4)
    expect(page2.unfilteredTotal).toBe(5)

    const favBlue = listImages(10, 0, { query: 'blue', favoritesOnly: true })
    expect(favBlue.items.map((i) => i.id)).toEqual([e, c])
    expect(favBlue.total).toBe(2)
    expect(favBlue.unfilteredTotal).toBe(5)

    // b is favorite but not blue
    expect(favBlue.items.map((i) => i.id)).not.toContain(b)
  })
})

describe('listLibrary search SQL', () => {
  it('handles root, stack, searchAllStacks combos, sort_order paging and fresh stacks', () => {
    const db = getDb()
    const stackA = Number(
      db.prepare("INSERT INTO library_stacks (name) VALUES ('Portraits')").run().lastInsertRowid
    )
    const stackB = Number(
      db.prepare("INSERT INTO library_stacks (name) VALUES ('Landscapes')").run().lastInsertRowid
    )

    // 의도적으로 id 순서와 다른 sort_order를 부여해 정렬 기준(sort_order DESC, id DESC)을 검증한다
    const rootLow = addLibrary({ name: 'root-low.png', prompt: 'starlight', sortOrder: 10 })
    const rootHigh = addLibrary({ name: 'root-high.png', prompt: 'starlight', sortOrder: 50 })
    const rootOther = addLibrary({ name: 'root-other.png', prompt: 'forest', sortOrder: 40 })
    const inA = addLibrary({
      name: 'a-star.png',
      prompt: 'starlight',
      stackId: stackA,
      sortOrder: 30
    })
    const inAOther = addLibrary({
      name: 'a-other.png',
      prompt: 'sunset',
      stackId: stackA,
      sortOrder: 20
    })
    const inB = addLibrary({
      name: 'b-star.png',
      prompt: 'starlight',
      stackId: stackB,
      sortOrder: 60
    })

    // 1) 루트 비필터: 미분류 이미지만 sort_order DESC + 스택 목록 포함
    const rootPlain = listLibrary(null, 10, 0)
    expect(rootPlain.items.map((i) => i.id)).toEqual([rootHigh, rootOther, rootLow])
    expect(rootPlain.total).toBe(3)
    expect(rootPlain.unfilteredTotal).toBe(3)
    expect(rootPlain.stacks.map((s) => s.id)).toEqual([stackB, stackA])

    // 2) 루트 필터 (searchAllStacks=false): 미분류 범위만, 스택 목록도 최신 상태로 유지
    const rootFiltered = listLibrary(null, 10, 0, { query: 'starlight' }, false)
    expect(rootFiltered.items.map((i) => i.id)).toEqual([rootHigh, rootLow])
    expect(rootFiltered.total).toBe(2)
    expect(rootFiltered.unfilteredTotal).toBe(3)
    expect(rootFiltered.stacks.map((s) => s.id)).toEqual([stackB, stackA])
    expect(rootFiltered.items[0].stackName).toBeUndefined()

    // 3) 루트 필터 (searchAllStacks=true): 전체 범위, sort_order DESC 페이징 + stackName 포함
    const allPage1 = listLibrary(null, 2, 0, { query: 'starlight' }, true)
    expect(allPage1.items.map((i) => i.id)).toEqual([inB, rootHigh])
    expect(allPage1.items.map((i) => i.stackName)).toEqual(['Landscapes', null])
    expect(allPage1.total).toBe(4)
    expect(allPage1.unfilteredTotal).toBe(6)
    expect(allPage1.stacks.map((s) => s.id)).toEqual([stackB, stackA])

    const allPage2 = listLibrary(null, 2, 2, { query: 'starlight' }, true)
    expect(allPage2.items.map((i) => i.id)).toEqual([inA, rootLow])
    expect(allPage2.items.map((i) => i.stackName)).toEqual(['Portraits', null])

    // 4) 스택 내부 필터 (searchAllStacks=false): 해당 스택만, unfilteredTotal은 스택 내 전체
    const stackFiltered = listLibrary(stackA, 10, 0, { query: 'starlight' }, false)
    expect(stackFiltered.items.map((i) => i.id)).toEqual([inA])
    expect(stackFiltered.total).toBe(1)
    expect(stackFiltered.unfilteredTotal).toBe(2)
    expect(stackFiltered.stacks).toEqual([])
    expect(inAOther).toBeGreaterThan(0)

    // 5) 스택 내부 필터 (searchAllStacks=true): 전체 범위 + 최신 stacks 반환
    const stackAll = listLibrary(stackA, 10, 0, { query: 'starlight' }, true)
    expect(stackAll.items.map((i) => i.id)).toEqual([inB, rootHigh, inA, rootLow])
    expect(stackAll.total).toBe(4)
    expect(stackAll.unfilteredTotal).toBe(6)
    expect(stackAll.stacks.map((s) => s.id)).toEqual([stackB, stackA])

    // 6) 필터링 중 새 스택을 만들면 다음 필터 조회에 새 스택이 바로 반영된다
    const stackC = createStack('Favorites', [rootLow])
    const afterCreate = listLibrary(null, 10, 0, { query: 'starlight' }, false)
    expect(afterCreate.stacks.map((s) => s.id)).toEqual([stackC, stackB, stackA])
    expect(afterCreate.items.map((i) => i.id)).toEqual([rootHigh])
  })
})
