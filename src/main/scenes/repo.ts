import { BrowserWindow } from 'electron'
import { showOpenDialog, showSaveDialog } from '../dialogs'
import { readFileSync, unlinkSync, writeFileSync } from 'fs'
import { extname, isAbsolute, relative } from 'path'
import { writeZipFile } from '../zip-writer'
import { planSceneReservations } from '../../shared/scene-request'
import type { GenerationQueue } from '../queue/generation-queue'
import type {
  IpcInvokeMap,
  QueueItem,
  Scene,
  SceneImage,
  ScenePreset,
  SceneReservation
} from '../../shared/types'
import { getDb } from '../db'
import { dropMemoryImage, isMemoryPath, libraryRoot, storedThumbnailUrl } from '../images/storage'
import { t } from '../i18n'
import { sceneEvents } from './events'
import { parseSceneImport } from './import-formats'

interface Row {
  id: number
  preset_id: number
  name: string
  prompt: string
  negative_prompt: string
  width: number
  height: number
  reserve_count: number
  reserve_json?: string | null
}

/** 출연별 예약 내역 파싱 (키 '' = 사이드바) */
function parseReserves(raw: string | null): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, number>
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && v > 0) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

/** 씬의 출연별 예약 내역 설정 — reserve_count(합계)도 함께 갱신 */
export function setSceneReserves(id: number, reserves: Record<string, number>): void {
  const clean: Record<string, number> = {}
  let total = 0
  for (const [k, v] of Object.entries(reserves)) {
    if (typeof v === 'number' && v > 0) {
      clean[k] = v
      total += v
    }
  }
  getDb()
    .prepare('UPDATE gen_scenes SET reserve_json = ?, reserve_count = ? WHERE id = ?')
    .run(total > 0 ? JSON.stringify(clean) : null, total, id)
}

function toScene(
  r: Row & {
    image_count: number
    thumb_id?: number | null
    thumb_created_at?: string | null
    thumb_size?: number | null
    thumb_path?: string | null
    has_favorite?: number
  }
): Scene {
  return {
    id: r.id,
    presetId: r.preset_id,
    name: r.name,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    width: r.width,
    height: r.height,
    reserveCount: r.reserve_count,
    reserves: parseReserves(r.reserve_json ?? null),
    thumbnailUrl: storedThumbnailUrl('image', r.thumb_id, r.thumb_created_at, r.thumb_size),
    thumbnailPath: r.thumb_path ?? '',
    imageCount: r.image_count,
    hasFavorite: r.has_favorite === 1
  }
}

// ── 프리셋 ──────────────────────────────────────────────
export function listPresets(): ScenePreset[] {
  const rows = getDb()
    .prepare(
      'SELECT id, name, default_width AS defaultWidth, default_height AS defaultHeight, character_ids FROM scene_presets ORDER BY sort_order, id'
    )
    .all() as (Omit<ScenePreset, 'characterIds'> & { character_ids: string | null })[]
  return rows.map(({ character_ids, ...r }) => {
    let characterIds: number[] | null = null
    try {
      characterIds = character_ids ? (JSON.parse(character_ids) as number[]) : null
    } catch {
      // 깨진 JSON은 바인드 없음으로
    }
    return { ...r, characterIds }
  })
}

/** 프리셋의 새 씬 기본 해상도 설정 */
export function setPresetDefaultResolution(id: number, width: number, height: number): void {
  getDb()
    .prepare('UPDATE scene_presets SET default_width = ?, default_height = ? WHERE id = ?')
    .run(width, height, id)
}

/** 프리셋 캐릭터 바인드 설정 (null = 해제) */
export function setPresetCharacters(id: number, characterIds: number[] | null): void {
  getDb()
    .prepare('UPDATE scene_presets SET character_ids = ? WHERE id = ?')
    .run(characterIds && characterIds.length > 0 ? JSON.stringify(characterIds) : null, id)
}

export function createPreset(name: string): number {
  const db = getDb()
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM scene_presets').get() as {
    m: number
  }
  return Number(
    db.prepare('INSERT INTO scene_presets (name, sort_order) VALUES (?, ?)').run(name, max.m + 1)
      .lastInsertRowid
  )
}

export function renamePreset(id: number, name: string): void {
  getDb().prepare('UPDATE scene_presets SET name = ? WHERE id = ?').run(name, id)
}

/** 프리셋 삭제 — 마지막 하나는 못 지움. 안의 씬도 함께 삭제(이미지는 scene_id만 끊김) */
export function deletePreset(id: number): void {
  const db = getDb()
  const count = (db.prepare('SELECT COUNT(*) AS c FROM scene_presets').get() as { c: number }).c
  if (count <= 1) return
  const scenes = db.prepare('SELECT id FROM gen_scenes WHERE preset_id = ?').all(id) as {
    id: number
  }[]
  db.transaction(() => {
    db.prepare('DELETE FROM gen_scenes WHERE preset_id = ?').run(id)
    db.prepare('DELETE FROM scene_presets WHERE id = ?').run(id)
  })()
  sceneEvents.emit(
    'deleted',
    scenes.map((scene) => scene.id)
  )
}

// ── 씬 ──────────────────────────────────────────────────
/** 프리셋별 목록 (썸네일은 씬당 1장만 조인 — 수만 장이어도 가벼움) */
export function listScenes(presetId: number): Scene[] {
  // 카드 썸네일: 즐겨찾기가 있으면 최상단(최신) 즐겨찾기, 없으면 최신 이미지 (NAIS2 방식)
  // The cover row is looked up once and joined. Because favorites sort first, the cover
  // is a favorite exactly when the scene has one, so it also answers has_favorite.
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.preset_id, s.name, s.prompt, s.negative_prompt, s.width, s.height, s.reserve_count, s.reserve_json,
              (SELECT COUNT(*) FROM images WHERE scene_id = s.id) AS image_count,
              cover.id AS thumb_id,
              cover.created_at AS thumb_created_at,
              length(cover.thumbnail) AS thumb_size,
              cover.file_path AS thumb_path,
              COALESCE(cover.favorite, 0) AS has_favorite
       FROM gen_scenes s
       LEFT JOIN images cover ON cover.id = (
         SELECT id FROM images WHERE scene_id = s.id ORDER BY favorite DESC, id DESC LIMIT 1
       )
       WHERE s.preset_id = ? ORDER BY s.sort_order, s.id`
    )
    .all(presetId) as (Row & {
    image_count: number
    thumb_id: number | null
    thumb_created_at: string | null
    thumb_size: number | null
    thumb_path: string | null
    has_favorite: number
  })[]
  return rows.map(toScene)
}

/** 씬 프리셋 순서 변경 */
export function reorderPresets(ids: number[]): void {
  const db = getDb()
  const stmt = db.prepare('UPDATE scene_presets SET sort_order = ? WHERE id = ?')
  db.transaction(() => {
    ids.forEach((id, i) => stmt.run(i, id))
  })()
}

/** 씬 저장 폴더 계층용 프리셋 이름 */
export function getPresetName(id: number): string | null {
  const r = getDb().prepare('SELECT name FROM scene_presets WHERE id = ?').get(id) as
    { name: string } | undefined
  return r?.name ?? null
}

export function getScene(id: number): Scene | null {
  const r = getDb()
    .prepare(
      `SELECT id, preset_id, name, prompt, negative_prompt, width, height, reserve_count, reserve_json,
              (SELECT COUNT(*) FROM images WHERE scene_id = ?) AS image_count
       FROM gen_scenes WHERE id = ?`
    )
    .get(id, id) as (Row & { image_count: number }) | undefined
  return r ? toScene(r) : null
}

export function createScene(presetId: number, name: string): number {
  const db = getDb()
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(presetId) as { m: number }
  // 프리셋 기본 해상도 적용 (미설정 시 832×1216)
  const preset = db
    .prepare('SELECT default_width AS w, default_height AS h FROM scene_presets WHERE id = ?')
    .get(presetId) as { w: number | null; h: number | null } | undefined
  return Number(
    db
      .prepare(
        'INSERT INTO gen_scenes (preset_id, name, width, height, sort_order) VALUES (?, ?, ?, ?, ?)'
      )
      .run(presetId, name, preset?.w ?? 832, preset?.h ?? 1216, max.m + 1).lastInsertRowid
  )
}

export function duplicateScene(id: number): number {
  const db = getDb()
  const s = db.prepare('SELECT * FROM gen_scenes WHERE id = ?').get(id) as Row | undefined
  if (!s) return 0
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(s.preset_id) as { m: number }
  return Number(
    db
      .prepare(
        `INSERT INTO gen_scenes (preset_id, name, prompt, negative_prompt, width, height, sort_order, reserve_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(
        s.preset_id,
        t('ui.valueCopy', s.name),
        s.prompt,
        s.negative_prompt,
        s.width,
        s.height,
        max.m + 1
      ).lastInsertRowid
  )
}

const FIELDS: Record<string, string> = {
  name: 'name',
  prompt: 'prompt',
  negativePrompt: 'negative_prompt',
  width: 'width',
  height: 'height',
  reserveCount: 'reserve_count'
}

export function updateScene(id: number, patch: Record<string, unknown>): void {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, col] of Object.entries(FIELDS)) {
    if (patch[key] === undefined) continue
    sets.push(`${col} = ?`)
    values.push(patch[key])
  }
  if (sets.length === 0) return
  sets.push(`updated_at = datetime('now')`)
  getDb()
    .prepare(`UPDATE gen_scenes SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values, id)
}

export function deleteScene(id: number): void {
  getDb().prepare('DELETE FROM gen_scenes WHERE id = ?').run(id)
  sceneEvents.emit('deleted', [id])
}

export function reorderScenes(ids: number[]): void {
  const db = getDb()
  const stmt = db.prepare('UPDATE gen_scenes SET sort_order = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => stmt.run(i, id)))()
}

/** 프리셋 내 전체 씬 예약 수를 count로 설정 (전체 취소 0 등) */
export function setReserveAll(presetId: number, count: number): void {
  // 절대값 설정은 전체 취소(0) 용도 — 출연 내역도 함께 초기화
  getDb()
    .prepare('UPDATE gen_scenes SET reserve_count = ?, reserve_json = NULL WHERE preset_id = ?')
    .run(count, presetId)
}

/** 예약된 씬을 큐 요청으로 펼친다 — DB는 바꾸지 않는다 (예약 전 Anlas 가드 확인에도 쓴다) */
export function planReservedScenes({
  casts,
  seedLocked
}: IpcInvokeMap['scenes:enqueueReserved']['req']): ReturnType<typeof planSceneReservations> {
  const rows = getDb()
    .prepare(
      `
    SELECT s.* FROM gen_scenes s
    JOIN scene_presets p ON p.id = s.preset_id
    WHERE s.reserve_count > 0
    ORDER BY p.sort_order, p.id, s.sort_order, s.id
  `
    )
    .all() as Row[]
  const scenes = rows.map((row) => toScene({ ...row, image_count: 0 }))
  return planSceneReservations(scenes, casts, seedLocked, () =>
    Math.floor(Math.random() * 4294967295)
  )
}

/** No asynchronous boundary may separate the reservation snapshot and queue commit. */
export function enqueueReservedScenes(
  queue: GenerationQueue,
  request: IpcInvokeMap['scenes:enqueueReserved']['req']
): string[] {
  const db = getDb()
  const { requests, reservations, remaining } = planReservedScenes(request)
  return queue.enqueueRequests(
    requests,
    db.transaction(() => {
      for (const [id, reserves] of remaining) setSceneReserves(id, reserves)
    }),
    reservations
  )
}

/** Add cancelled reservations back to their scenes; scenes deleted meanwhile are skipped. */
function restoreReservations(reservations: SceneReservation[]): boolean {
  const db = getDb()
  return db.transaction(() => {
    const byScene = new Map<number, Record<string, number>>()
    for (const { sceneId, castId } of reservations) {
      let reserves = byScene.get(sceneId)
      if (!reserves) {
        const row = db.prepare('SELECT reserve_json FROM gen_scenes WHERE id = ?').get(sceneId) as
          { reserve_json: string | null } | undefined
        if (!row) continue // Deleting a scene while generating must not recreate it.
        reserves = parseReserves(row.reserve_json)
        byScene.set(sceneId, reserves)
      }
      reserves[castId] = (reserves[castId] ?? 0) + 1
    }
    for (const [id, reserves] of byScene) setSceneReserves(id, reserves)
    return byScene.size > 0
  })()
}

/** Return only cancelled handoff items to their original scene/cast, preserving new reservations. */
export function bindSceneReservationRecovery(
  queue: GenerationQueue,
  onRestored: () => void
): () => void {
  const restore = (items: QueueItem[]): void => {
    const reservations = items.flatMap((item) => (item.reservation ? [item.reservation] : []))
    if (reservations.length === 0) return
    // The queue emits from inside cancel() and its run loop, so a DB error here must not escape.
    let restored: boolean
    try {
      restored = restoreReservations(reservations)
    } catch (error) {
      console.error('Failed to restore cancelled scene reservations:', error)
      return
    }
    if (restored) onRestored()
  }
  queue.on('cancelled', restore)
  const forget = (ids: number[]): void => queue.detachDeletedScenes(ids)
  sceneEvents.on('deleted', forget)
  return () => {
    queue.off('cancelled', restore)
    sceneEvents.off('deleted', forget)
  }
}

/** 모든 프리셋의 예약 총합 */
export function reservedTotal(): number {
  const row = getDb()
    .prepare('SELECT COALESCE(SUM(reserve_count), 0) AS t FROM gen_scenes')
    .get() as { t: number }
  return row.t
}

/** 프리셋 내 전체 씬 예약 수를 delta만큼 증감 (최소 0) */
export function adjustReserveAll(presetId: number, castId: string, delta: number): void {
  const db = getDb()
  const rows = db
    .prepare('SELECT id, reserve_json FROM gen_scenes WHERE preset_id = ?')
    .all(presetId) as { id: number; reserve_json: string | null }[]
  const tx = db.transaction(() => {
    for (const row of rows) {
      const reserves = parseReserves(row.reserve_json)
      reserves[castId] = Math.max(0, (reserves[castId] ?? 0) + delta)
      setSceneReserves(row.id, reserves)
    }
  })
  tx()
}

// ── 편집 모드 일괄 작업 ──────────────────────────────────
function placeholders(n: number): string {
  return Array(n).fill('?').join(',')
}

export function bulkMove(ids: number[], presetId: number): void {
  if (ids.length === 0) return
  getDb()
    .prepare(`UPDATE gen_scenes SET preset_id = ? WHERE id IN (${placeholders(ids.length)})`)
    .run(presetId, ...ids)
}

export function bulkDelete(ids: number[]): void {
  if (ids.length === 0) return
  getDb()
    .prepare(`DELETE FROM gen_scenes WHERE id IN (${placeholders(ids.length)})`)
    .run(...ids)
  sceneEvents.emit('deleted', ids)
}

export function bulkSetResolution(ids: number[], width: number, height: number): void {
  if (ids.length === 0) return
  getDb()
    .prepare(
      `UPDATE gen_scenes SET width = ?, height = ? WHERE id IN (${placeholders(ids.length)})`
    )
    .run(width, height, ...ids)
}

/** 선택 씬들의 해당 출연 예약을 delta만큼 증감 (최소 0) */
export function bulkAdjustReserve(ids: number[], castId: string, delta: number): void {
  if (ids.length === 0) return
  const db = getDb()
  const rows = db
    .prepare(`SELECT id, reserve_json FROM gen_scenes WHERE id IN (${placeholders(ids.length)})`)
    .all(...ids) as { id: number; reserve_json: string | null }[]
  db.transaction(() => {
    for (const row of rows) {
      const reserves = parseReserves(row.reserve_json)
      reserves[castId] = Math.max(0, (reserves[castId] ?? 0) + delta)
      setSceneReserves(row.id, reserves)
    }
  })()
}

export function bulkClearFavorites(ids: number[]): void {
  if (ids.length === 0) return
  getDb()
    .prepare(`UPDATE images SET favorite = 0 WHERE scene_id IN (${placeholders(ids.length)})`)
    .run(...ids)
}

/** 선택 씬들의 생성 이미지를 전부 삭제 (DB 행 + 파일). 대량이라 파일은 best-effort */
export function bulkClearImages(ids: number[]): number {
  if (ids.length === 0) return 0
  const db = getDb()
  const rows = db
    .prepare(`SELECT file_path FROM images WHERE scene_id IN (${placeholders(ids.length)})`)
    .all(...ids) as { file_path: string }[]
  db.prepare(`DELETE FROM images WHERE scene_id IN (${placeholders(ids.length)})`).run(...ids)
  for (const r of rows) {
    try {
      unlinkSync(r.file_path)
    } catch {
      // 파일이 이미 없으면 무시
    }
  }
  return rows.length
}

// ── 씬 상세 이미지 (페이지네이션) ────────────────────────
export function sceneImages(
  sceneId: number,
  limit: number,
  offset: number,
  favoritesOnly?: boolean
): { items: SceneImage[]; total: number } {
  const db = getDb()
  const fav = favoritesOnly ? ' AND favorite = 1' : ''
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM images WHERE scene_id = ?${fav}`).get(sceneId) as {
      c: number
    }
  ).c
  const rows = db
    .prepare(
      `SELECT id, file_path, seed, favorite, created_at, length(thumbnail) AS thumb_size FROM images
       WHERE scene_id = ?${fav} ORDER BY id DESC LIMIT ? OFFSET ?`
    )
    .all(sceneId, limit, offset) as {
    id: number
    file_path: string
    seed: number | null
    favorite: number
    created_at: string
    thumb_size: number | null
  }[]
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      filePath: r.file_path,
      thumbnailUrl: storedThumbnailUrl('image', r.id, r.created_at, r.thumb_size),
      seed: r.seed,
      favorite: r.favorite === 1
    }))
  }
}

/** 씬의 즐겨찾기 제외 전체 삭제 (파일 포함) — 반환: 삭제 수 (N5) */
export function deleteNonFavorites(sceneId: number): number {
  const db = getDb()
  const rows = db
    .prepare('SELECT id, file_path FROM images WHERE scene_id = ? AND favorite = 0')
    .all(sceneId) as { id: number; file_path: string }[]
  db.prepare('DELETE FROM images WHERE scene_id = ? AND favorite = 0').run(sceneId)
  for (const r of rows) {
    try {
      unlinkSync(r.file_path)
    } catch {
      // 무시
    }
  }
  return rows.length
}

export function setImageFavorite(id: number, favorite: boolean): void {
  getDb()
    .prepare('UPDATE images SET favorite = ? WHERE id = ?')
    .run(favorite ? 1 : 0, id)
}

/** 히스토리 전체 비우기 — 모든 이미지 레코드+원본 파일 삭제 (씬 이미지 포함) */
/** 앱 내부 라이브러리(자동 저장 OFF 보관소) 파일만 실제 삭제 — 유저 저장 폴더 파일은 보존 */
function unlinkIfInternal(filePath: string): void {
  const rel = relative(libraryRoot(), filePath)
  if (rel.startsWith('..') || isAbsolute(rel)) return // 저장 폴더 파일 → 보존
  try {
    unlinkSync(filePath)
  } catch {
    // 무시
  }
}

/** 히스토리 전체 비우기 — 기록만 삭제, 파일 보존 (내부 라이브러리 파일은 정리) */
export function clearAllImages(): number {
  const db = getDb()
  const rows = db.prepare('SELECT file_path FROM images').all() as { file_path: string }[]
  db.prepare('DELETE FROM images').run()
  for (const r of rows) unlinkIfInternal(r.file_path)
  return rows.length
}

/**
 * 이미지 삭제.
 * - deleteFile=true: 파일까지 삭제 (씬 상세의 명시적 삭제)
 * - deleteFile=false: 기록만 삭제, 파일 보존 (히스토리 삭제 — 내부 라이브러리 파일만 정리)
 */
export function deleteImage(id: number, deleteFile: boolean): void {
  const db = getDb()
  const r = db.prepare('SELECT file_path FROM images WHERE id = ?').get(id) as
    { file_path: string } | undefined
  db.prepare('DELETE FROM images WHERE id = ?').run(id)
  if (!r) return
  if (isMemoryPath(r.file_path)) {
    dropMemoryImage(r.file_path)
    return
  }
  if (deleteFile) {
    try {
      unlinkSync(r.file_path)
    } catch {
      // 무시
    }
  } else {
    unlinkIfInternal(r.file_path)
  }
}

// ── JSON / ZIP ──────────────────────────────────────────
export async function exportScenesJson(presetId: number): Promise<boolean> {
  const scenes = getDb()
    .prepare(
      'SELECT name, prompt, negative_prompt, width, height FROM gen_scenes WHERE preset_id = ? ORDER BY sort_order, id'
    )
    .all(presetId) as Row[]
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showSaveDialog(win, {
    title: t('ui.exportScenes'),
    defaultPath: 'nais3-scenes.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePath) return false
  const data = scenes.map((s) => ({
    name: s.name,
    prompt: s.prompt,
    negativePrompt: s.negative_prompt,
    width: s.width,
    height: s.height
  }))
  writeFileSync(result.filePath, JSON.stringify({ version: 1, scenes: data }, null, 2), 'utf-8')
  return true
}

export async function importScenesJson(
  presetId: number
): Promise<IpcInvokeMap['scenes:importJson']['res']> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showOpenDialog(win, {
    title: t('ui.importScenes'),
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || result.filePaths.length === 0) return { count: 0, canceled: true }
  const scenes = parseSceneImport(readFileSync(result.filePaths[0], 'utf-8'))
  if (!scenes) return { count: 0, unrecognized: true }
  const db = getDb()
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(presetId) as { m: number }
  let order = max.m
  const stmt = db.prepare(
    'INSERT INTO gen_scenes (preset_id, name, prompt, negative_prompt, width, height, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  db.transaction(() => {
    for (const s of scenes) {
      stmt.run(
        presetId,
        s.name ?? t('ui.scene'),
        s.prompt,
        s.negativePrompt ?? '',
        s.width ?? 832,
        s.height ?? 1216,
        ++order
      )
    }
  })()
  return { count: scenes.length }
}

type ZipEntry = { file_path: string; name: string }

async function zipFiles(entries: ZipEntry[], defaultName: string): Promise<number> {
  if (entries.length === 0) return 0
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showSaveDialog(win, {
    title: t('ui.exportZip'),
    defaultPath: defaultName,
    filters: [{ name: 'ZIP', extensions: ['zip'] }]
  })
  if (result.canceled || !result.filePath) return 0
  // Streamed one file at a time; a file deleted since the rows were read is skipped
  return writeZipFile(result.filePath, async (zip) => {
    const used = new Set<string>()
    for (const e of entries) {
      let name = e.name
      while (used.has(name)) name = `_${name}` // 동명 씬 충돌 폴백
      if (await zip.addFile(name, e.file_path, { compress: false })) used.add(name)
    }
    return used.size
  })
}

/**
 * 씬별 내보낼 이미지 선정 + 이름 (NAIS2 ExportDialog와 동일):
 * 즐겨찾기가 있으면 즐겨찾기 전부, 없으면 최상단(썸네일=최신) 1장.
 * 이름은 씬 이름 그대로 — 한 씬에서 여러 장(즐겨찾기 다수)일 때만 _1, _2 접미사.
 */
function zipEntriesForScenes(sceneIds: number[]): ZipEntry[] {
  const db = getDb()
  const entries: ZipEntry[] = []
  for (const sceneId of sceneIds) {
    const scene = db.prepare('SELECT name FROM gen_scenes WHERE id = ?').get(sceneId) as
      { name: string } | undefined
    if (!scene) continue
    const favorites = db
      .prepare('SELECT file_path FROM images WHERE scene_id = ? AND favorite = 1 ORDER BY id DESC')
      .all(sceneId) as { file_path: string }[]
    const picks =
      favorites.length > 0
        ? favorites
        : (db
            .prepare('SELECT file_path FROM images WHERE scene_id = ? ORDER BY id DESC LIMIT 1')
            .all(sceneId) as { file_path: string }[])
    const safe = scene.name.replace(/[/\\:*?"<>|]/g, '_').trim() || `씬-${sceneId}`
    picks.forEach((p, i) => {
      const suffix = picks.length > 1 ? `_${i + 1}` : ''
      entries.push({
        file_path: p.file_path,
        name: `${safe}${suffix}${extname(p.file_path) || '.png'}`
      })
    })
  }
  return entries
}

/** 활성 프리셋의 씬들을 ZIP으로 (NAIS2 방식 — 즐겨찾기 우선, 없으면 최상단 1장) */
export async function exportZip(presetId: number): Promise<number> {
  const sceneIds = (
    getDb()
      .prepare('SELECT id FROM gen_scenes WHERE preset_id = ? ORDER BY sort_order, id')
      .all(presetId) as { id: number }[]
  ).map((r) => r.id)
  const presetName = (getPresetName(presetId) ?? '씬').replace(/[/\\:*?"<>|]/g, '_')
  return zipFiles(zipEntriesForScenes(sceneIds), `${presetName}_${Date.now()}.zip`)
}

/** 선택한 씬들을 ZIP으로 — 선정/이름 규칙은 전체 내보내기와 동일 */
export async function bulkExportZip(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0
  return zipFiles(zipEntriesForScenes(ids), `scenes_${Date.now()}.zip`)
}
