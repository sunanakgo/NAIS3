import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { basename, extname, join } from 'path'
import { BrowserWindow } from 'electron'
import { showOpenDialog } from '../dialogs'
import sharp from '../sharp'
import { compileSearchFilter } from '../../shared/search-query'
import type { ImageSearchFilter, LibraryImage, LibraryStack } from '../../shared/types'
import { getDb } from '../db'
import { t } from '../i18n'
import { libraryRoot, storedThumbnailUrl } from '../images/storage'
import { indexLibraryImage, isSearchAvailable } from '../search/indexer'
import { buildSearchWhere, LIBRARY_SCOPE } from '../search/query'

/**
 * 라이브러리 — 사용자가 직접 모아두는 큐레이션 컬렉션 (NAIS2 라이브러리 이식).
 * 파일은 항상 curated/ 아래 복사본 (libraryRoot 하위라 nais-image 프로토콜·
 * 저장/복사/메타데이터 IPC의 isUnderImagesRoot 게이트를 자동 통과).
 */

function curatedDir(): string {
  const dir = join(libraryRoot(), 'curated')
  mkdirSync(dir, { recursive: true })
  return dir
}

interface ImageRow {
  id: number
  name: string
  file_path: string
  thumb_size: number | null
  width: number | null
  height: number | null
  stack_id: number | null
  created_at: string
  stack_name?: string | null
}

function toImage(r: ImageRow): LibraryImage {
  return {
    id: r.id,
    name: r.name,
    filePath: r.file_path,
    thumbnailUrl: storedThumbnailUrl('library', r.id, r.created_at, r.thumb_size),
    width: r.width,
    height: r.height,
    stackId: r.stack_id,
    ...(r.stack_name !== undefined ? { stackName: r.stack_name } : {})
  }
}

const LIBRARY_COLUMNS =
  'l.id, l.name, l.file_path, length(l.thumbnail) AS thumb_size, l.width, l.height, l.stack_id, l.created_at'

function listStacks(db: Database.Database): LibraryStack[] {
  return (
    db
      .prepare(
        `SELECT s.id, s.name,
           (SELECT COUNT(*) FROM library_images i WHERE i.stack_id = s.id) AS count,
           cover.id AS cover_id, cover.created_at AS cover_created_at,
           length(cover.thumbnail) AS cover_size
         FROM library_stacks s
         LEFT JOIN library_images cover ON cover.id = (
           SELECT id FROM library_images i WHERE i.stack_id = s.id ORDER BY i.id DESC LIMIT 1
         )
         ORDER BY s.id DESC`
      )
      .all() as {
      id: number
      name: string
      count: number
      cover_id: number | null
      cover_created_at: string | null
      cover_size: number | null
    }[]
  ).map((s) => ({
    id: s.id,
    name: s.name,
    count: s.count,
    coverUrl: storedThumbnailUrl('library', s.cover_id, s.cover_created_at, s.cover_size)
  }))
}

/**
 * stackId 미지정/null = 루트(스택 목록 + 미분류 이미지), 지정 = 해당 스택 내부.
 * 필터가 있으면 검색 색인으로 고른다 — searchAllStacks면 스택 구분 없이 전체에서 찾고 각 이미지에
 * 스택 이름을 붙인다. 필터 중에도 루트·전체 검색에서는 컨텍스트 메뉴("스택에 추가")가 최신 스택을
 * 볼 수 있게 스택 목록을 돌려준다. 정렬은 언제나 배치 순서(sort_order) 그대로.
 */
export function listLibrary(
  stackId: number | null | undefined,
  limit: number,
  offset: number,
  filter?: ImageSearchFilter,
  searchAllStacks = false
): { items: LibraryImage[]; stacks: LibraryStack[]; total: number; unfilteredTotal: number } {
  const db = getDb()
  const inStack = stackId != null
  const scopeWhere = inStack ? 'l.stack_id = ?' : 'l.stack_id IS NULL'
  const scopeParams = inStack ? [stackId] : []
  const search = isSearchAvailable() ? compileSearchFilter(filter) : null
  const allStacks = search !== null && searchAllStacks === true
  const unfilteredTotal = db
    .prepare(`SELECT COUNT(*) FROM library_images l WHERE ${allStacks ? '1' : scopeWhere}`)
    .pluck()
    .get(...(allStacks ? [] : scopeParams)) as number
  const stacks = !inStack || allStacks ? listStacks(db) : []

  if (search) {
    const where = buildSearchWhere(db, LIBRARY_SCOPE, search)
    const scope = allStacks ? '1' : scopeWhere
    const params = [...(allStacks ? [] : scopeParams), ...where.params]
    const matched = `l.id IN (SELECT m.library_image_id FROM library_search_meta m WHERE ${where.sql})`
    const total = db
      .prepare(`SELECT COUNT(*) FROM library_images l WHERE ${scope} AND ${matched}`)
      .pluck()
      .get(...params) as number
    const rows = db
      .prepare(
        `SELECT ${LIBRARY_COLUMNS}${allStacks ? ', s.name AS stack_name' : ''}
         FROM library_images l
         ${allStacks ? 'LEFT JOIN library_stacks s ON s.id = l.stack_id' : ''}
         WHERE ${scope} AND ${matched}
         ORDER BY l.sort_order DESC, l.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as ImageRow[]
    return { items: rows.map(toImage), stacks, total, unfilteredTotal }
  }

  const rows = db
    .prepare(
      `SELECT ${LIBRARY_COLUMNS} FROM library_images l WHERE ${scopeWhere}
       ORDER BY l.sort_order DESC, l.id DESC LIMIT ? OFFSET ?`
    )
    .all(...scopeParams, limit, offset) as ImageRow[]
  const total = unfilteredTotal

  return { items: rows.map(toImage), stacks, total, unfilteredTotal }
}

/** 원본 버퍼 → curated/ 저장 + 640 webp 썸네일 + 행 삽입 (refs addRefImages 패턴) */
async function insertImage(
  buf: Buffer,
  name: string,
  ext: string,
  stackId: number | null,
  /** 히스토리에서 가져온 원본 경로 — 그 기록의 payload로 검색 색인을 만든다 */
  sourcePath?: string
): Promise<void> {
  const dest = join(curatedDir(), `${randomUUID()}${ext || '.png'}`)
  writeFileSync(dest, buf)
  const meta = await sharp(buf).metadata()
  const thumbnail = await sharp(buf)
    .resize(640, 640, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 90 })
    .toBuffer()
  const result = getDb()
    .prepare(
      `INSERT INTO library_images (name, file_path, thumbnail, width, height, stack_id, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM library_images))`
    )
    .run(name, dest, thumbnail, meta.width ?? null, meta.height ?? null, stackId)
  indexLibraryImage(Number(result.lastInsertRowid), { buffer: buf, name, sourcePath })
}

/**
 * 드래그 정렬 — 화면에 로드된 ids(전역 정렬의 연속 구간)의 새 순서를 반영.
 * 이 ids가 원래 갖고 있던 sort_order 슬롯들을 새 순서대로 재배분하므로,
 * 아직 로드되지 않은 아래쪽 이미지들과의 상대 순서는 변하지 않는다.
 */
export function reorderImages(ids: number[]): void {
  if (ids.length < 2) return
  const db = getDb()
  const q = ids.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT sort_order FROM library_images WHERE id IN (${q})`)
    .all(...ids) as { sort_order: number }[]
  const slots = rows.map((r) => r.sort_order).sort((a, b) => b - a) // 큰 값 = 앞
  const upd = db.prepare('UPDATE library_images SET sort_order = ? WHERE id = ?')
  db.transaction(() => {
    ids.forEach((id, i) => upd.run(slots[i], id))
  })()
}

/** 파일 다이얼로그(다중 선택)로 가져오기 */
export async function importViaDialog(stackId: number | null): Promise<number> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showOpenDialog(win, {
    title: t('ui.addImagesToLibrary'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('ui.image'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  })
  if (result.canceled) return 0
  return importPaths(result.filePaths, stackId)
}

/** 경로 목록으로 가져오기 (히스토리 드래그 등 — 항상 복사) */
export async function importPaths(filePaths: string[], stackId: number | null): Promise<number> {
  let count = 0
  for (const src of filePaths) {
    if (!existsSync(src)) continue
    await insertImage(readFileSync(src), basename(src, extname(src)), extname(src), stackId, src)
    count++
  }
  return count
}

/** 외부 드롭(base64)으로 가져오기 */
export async function importBase64(
  images: { name: string; base64: string }[],
  stackId: number | null
): Promise<number> {
  for (const img of images) {
    const buf = Buffer.from(img.base64.replace(/^data:[^,]+,/, ''), 'base64')
    const ext = extname(img.name)
    await insertImage(buf, basename(img.name, ext), ext, stackId)
  }
  return images.length
}

/** 삭제 — 행 + curated 복사본 파일. 라이브러리 파일은 항상 우리가 만든 복사본이라 파일도 지운다 */
export function deleteImages(ids: number[]): void {
  if (ids.length === 0) return
  const db = getDb()
  const q = ids.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT file_path FROM library_images WHERE id IN (${q})`)
    .all(...ids) as { file_path: string }[]
  for (const r of rows) {
    try {
      if (existsSync(r.file_path)) unlinkSync(r.file_path)
    } catch {
      // 파일 삭제 실패해도 행은 지운다 (다음 스캔에서 고아 파일로 남을 뿐)
    }
  }
  db.prepare(`DELETE FROM library_images WHERE id IN (${q})`).run(...ids)
}

export function createStack(name: string, imageIds: number[]): number {
  const db = getDb()
  const id = db.prepare('INSERT INTO library_stacks (name) VALUES (?)').run(name)
    .lastInsertRowid as number
  if (imageIds.length > 0) setStack(imageIds, id)
  return id
}

export function renameStack(id: number, name: string): void {
  getDb().prepare('UPDATE library_stacks SET name = ? WHERE id = ?').run(name, id)
}

/** 스택 삭제 — 소속 이미지는 미분류로 되돌린다 (이미지 삭제 아님) */
export function deleteStack(id: number): void {
  const db = getDb()
  db.prepare('UPDATE library_images SET stack_id = NULL WHERE stack_id = ?').run(id)
  db.prepare('DELETE FROM library_stacks WHERE id = ?').run(id)
}

/**
 * 선택 이미지 일괄 내보내기 — 폴더를 고르면 라이브러리 배치 순서대로
 * 001, 002… 연번 파일명으로 복사한다 (연속 장면 연출용).
 * prefix가 있으면 "스택이름_001"처럼 머리에 붙여 같은 폴더에 여러 스택을 내보내도 섞이지 않는다.
 */
export async function exportImages(ids: number[], prefix?: string): Promise<number> {
  if (ids.length === 0) return 0
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showOpenDialog(win, {
    title: t('ui.chooseExportFolder'),
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || !result.filePaths[0]) return 0
  const dir = result.filePaths[0]

  const q = ids.map(() => '?').join(',')
  const rows = getDb()
    .prepare(
      `SELECT file_path FROM library_images WHERE id IN (${q}) ORDER BY sort_order DESC, id DESC`
    )
    .all(...ids) as { file_path: string }[]

  const head = safeFileName(prefix)
  const pad = Math.max(3, String(rows.length).length)
  let count = 0
  for (const r of rows) {
    if (!existsSync(r.file_path)) continue
    const ext = extname(r.file_path) || '.png'
    // 같은 이름이 이미 있으면 -2, -3… (기존 파일을 덮어쓰지 않음)
    const base = `${head ? `${head}_` : ''}${String(count + 1).padStart(pad, '0')}`
    let dest = join(dir, `${base}${ext}`)
    for (let k = 2; existsSync(dest); k++) dest = join(dir, `${base}-${k}${ext}`)
    copyFileSync(r.file_path, dest)
    count++
  }
  return count
}

/** 스택 전체 내보내기 — 파일명 머리에 스택 이름을 붙인다 (폴더 하나에 여러 스택을 모아도 안 섞임) */
export async function exportStack(stackId: number): Promise<number> {
  const db = getDb()
  const stack = db.prepare('SELECT name FROM library_stacks WHERE id = ?').get(stackId) as
    { name: string } | undefined
  if (!stack) return 0
  const ids = (
    db
      .prepare('SELECT id FROM library_images WHERE stack_id = ? ORDER BY sort_order DESC, id DESC')
      .all(stackId) as { id: number }[]
  ).map((r) => r.id)
  return exportImages(ids, stack.name)
}

/** 파일명으로 못 쓰는 문자 제거 — 비면 접두어 없이 내보낸다 */
function safeFileName(s: string | undefined): string {
  return (s ?? '').replace(/[/\\:*?"<>|]/g, '_').trim()
}

export function setStack(imageIds: number[], stackId: number | null): void {
  if (imageIds.length === 0) return
  const q = imageIds.map(() => '?').join(',')
  getDb()
    .prepare(`UPDATE library_images SET stack_id = ? WHERE id IN (${q})`)
    .run(stackId, ...imageIds)
}
