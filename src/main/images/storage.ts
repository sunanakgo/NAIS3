import { randomUUID } from 'crypto'
import { app } from 'electron'
import { mkdirSync, readdirSync, writeFileSync } from 'fs'
import { isAbsolute, join, relative } from 'path'
import sharp from '../sharp'
import {
  isThumbnailSource,
  STORED_THUMBNAIL_MAX_EDGE,
  thumbnailUrl,
  type ThumbnailSource
} from '../../shared/thumbnail-url'
import type {
  DirectorMethod,
  HistoryItem,
  ImageMetadata,
  ImageSearchFilter,
  LocalEditKind
} from '../../shared/types'
import { getDb } from '../db'
import { getSetting } from '../db/settings'
import { indexImage, isSearchAvailable } from '../search/indexer'
import { buildSearchWhere, HISTORY_SCOPE } from '../search/query'
import { compileSearchFilter } from '../../shared/search-query'

/**
 * 생성 이미지 저장 규칙 (P3의 핵심):
 * - 원본 PNG는 디스크 파일로만. base64를 어디에도 상주시키지 않는다.
 * - DB에는 경로·시드·전송 payload 원본·소형 썸네일(webp BLOB)만.
 */

export interface SavedImage {
  id: number
  filePath: string
  /** Scene the row was actually linked to (absent when none, or when the scene was gone) */
  sceneId?: number
}

/** 기본 저장 폴더 (설정 미지정 시) */
export function defaultImagesRoot(): string {
  return join(app.getPath('pictures'), 'NAIS3')
}

/**
 * 메인 모드 저장 폴더.
 * - 미지정: 기본폴더/NAIS3_output
 * - 지정(save_dir): 그 폴더에 바로 쌓임 (하위 폴더 자동 생성 없음 — 유저가 고른 곳 그대로)
 */
export function imagesRoot(): string {
  const custom = getSetting('save_dir')
  return custom && custom.trim() ? custom : join(defaultImagesRoot(), 'NAIS3_output')
}

/** 씬 모드 저장 루트 — 미지정이면 기본폴더/NAIS3_scene, 지정(scene_save_dir)이면 그 폴더 */
export function scenesRoot(): string {
  const custom = getSetting('scene_save_dir')
  return custom && custom.trim() ? custom : join(defaultImagesRoot(), 'NAIS3_scene')
}

/** 앱 내부 라이브러리 폴더 — 자동 저장 OFF일 때 저장 위치 (히스토리엔 남지만 저장 폴더엔 안 감) */
export function libraryRoot(): string {
  return join(app.getPath('userData'), 'library')
}

/** 씬 이미지 폴더 경로 — 씬루트/<프리셋>/<씬 이름>/ (저장·폴더 열기 공용) */
export function sceneDir(presetName: string | null, sceneName: string, sceneId?: number): string {
  const safe = (s: string): string => s.replace(/[/\\:*?"<>|]/g, '_').trim()
  return join(scenesRoot(), safe(presetName ?? '') || '기본', safe(sceneName) || `씬-${sceneId}`)
}

/**
 * 프로토콜/파일 접근 허용 판정. 저장 폴더를 바꿔도 예전 이미지가 계속 보이도록
 * 현재/기본 저장 폴더와 내부 라이브러리 폴더를 모두 허용한다.
 */
/** parent 디렉터리 안의 경로인지 — path.relative 기반 (Windows 대소문자·구분자·접두 충돌 안전) */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function isUnderImagesRoot(filePath: string): boolean {
  return (
    isInside(imagesRoot(), filePath) ||
    isInside(scenesRoot(), filePath) ||
    isInside(defaultImagesRoot(), filePath) ||
    isInside(libraryRoot(), filePath)
  )
}

// ── 자동저장 OFF 임시 이미지 (NAIS2 방식) ──────────────────────
// 원본은 디스크에 안 쓰고 메모리 링버퍼(최근 N장)에만 보관. DB에는 썸네일 행만 남아
// 히스토리에 보이고, 경로는 memory:// 마커. 재시작하면 원본은 사라지고 썸네일로 폴백.

export const MEMORY_PREFIX = 'memory://'
const EPHEMERAL_KEEP = 20
const memoryImages = new Map<string, Buffer>()

export function isMemoryPath(filePath: string): boolean {
  return filePath.startsWith(MEMORY_PREFIX)
}

export function getMemoryImage(filePath: string): Buffer | null {
  return memoryImages.get(filePath) ?? null
}

export function dropMemoryImage(filePath: string): void {
  memoryImages.delete(filePath)
}

/** 원본이 만료됐을 때의 표시 폴백 — DB 썸네일(webp) */
export function thumbnailByPath(filePath: string): Buffer | null {
  const row = getDb().prepare('SELECT thumbnail FROM images WHERE file_path = ?').get(filePath) as
    { thumbnail: Buffer | null } | undefined
  return row?.thumbnail ?? null
}

const THUMBNAIL_TABLES: Record<ThumbnailSource, string> = {
  image: 'images',
  library: 'library_images'
}

/** Resolves a `thumbnailUrl()` request to its stored bytes (null for bad params or no thumbnail) */
export function thumbnailForUrl(url: URL): Buffer | null {
  const source = url.searchParams.get('thumb')
  const id = Number(url.searchParams.get('id'))
  if (!isThumbnailSource(source) || !Number.isInteger(id)) return null
  const row = getDb()
    .prepare(`SELECT thumbnail FROM ${THUMBNAIL_TABLES[source]} WHERE id = ?`)
    .get(id) as { thumbnail: Buffer | null } | undefined
  return row?.thumbnail ?? null
}

/** Protocol URL for a row's stored thumbnail, or '' when it has none (callers fall back to the original) */
export function storedThumbnailUrl(
  source: ThumbnailSource,
  id: number | null | undefined,
  createdAt: string | null | undefined,
  thumbSize: number | null | undefined
): string {
  return id != null && createdAt && thumbSize ? thumbnailUrl(source, id, createdAt, thumbSize) : ''
}

/** 자동저장 OFF 메인 생성 저장 — 파일 없이 메모리 + 썸네일 행. 최근 N장 초과분은 행·버퍼 정리 */
export async function saveEphemeralImage(input: {
  png: Buffer
  sentPayload: string
  seed: number
  kind: 't2i' | 'i2i' | 'inpaint'
  format?: 'png' | 'webp'
  localMetadata?: Pick<ImageMetadata, 'promptParts'>
  /** 켜진 캐릭터 카드 이름 — payload_json의 nais3에만 남긴다 (검색용, PNG에는 넣지 않음) */
  characterNames?: string[]
}): Promise<SavedImage> {
  const ext = input.format ?? 'png'
  const filePath = `${MEMORY_PREFIX}${randomUUID()}.${ext}`
  // 메타데이터 주입본을 캐시에 — "다른 이름으로 저장" 구제 시 파일 저장본과 동일해지게
  const buffer =
    ext === 'png' && input.localMetadata
      ? injectNais3Params(input.png, input.localMetadata)
      : input.png
  memoryImages.set(filePath, buffer)

  const thumbnail = await sharp(input.png)
    .resize(STORED_THUMBNAIL_MAX_EDGE, STORED_THUMBNAIL_MAX_EDGE, { fit: 'inside' })
    .webp({ quality: 90 })
    .toBuffer()
  const db = getDb()
  const result = db
    .prepare(
      'INSERT INTO images (file_path, thumbnail, kind, seed, payload_json, scene_id) VALUES (?, ?, ?, ?, ?, NULL)'
    )
    .run(
      filePath,
      thumbnail,
      input.kind,
      input.seed,
      payloadWithLocalMetadata(input.sentPayload, input.localMetadata, input.characterNames)
    )
  indexImage(Number(result.lastInsertRowid))

  // GLOB(대소문자 구분)이라야 idx_images_file_path 범위 탐색을 탄다 — LIKE는 전체 스캔
  const stale = db
    .prepare(
      `SELECT id, file_path FROM images WHERE file_path GLOB '${MEMORY_PREFIX}*'
       ORDER BY id DESC LIMIT -1 OFFSET ?`
    )
    .all(EPHEMERAL_KEEP) as { id: number; file_path: string }[]
  if (stale.length > 0) {
    for (const s of stale) memoryImages.delete(s.file_path)
    db.prepare(`DELETE FROM images WHERE id IN (${stale.map(() => '?').join(',')})`).run(
      ...stale.map((s) => s.id)
    )
  }
  return { id: Number(result.lastInsertRowid), filePath }
}

export async function saveGeneratedImage(input: {
  png: Buffer
  sentPayload: string
  seed: number
  // 디렉터 결과는 개별 req_type(bg-removal 등)을 kind로 저장 → 히스토리 뱃지가 툴별로 표시
  kind:
    't2i' | 'i2i' | 'inpaint' | 'scene' | 'upscale' | 'director' | LocalEditKind | DirectorMethod
  sceneId?: number
  /**
   * Scene to link, read right before the INSERT. The thumbnail is made in between, and a scene
   * deleted then (its ID possibly reused by a restore) must not get this image.
   */
  resolveSceneId?: () => number | undefined
  /** 저장 파일 확장자 (NAI가 반환한 실제 포맷). 기본 png */
  format?: 'png' | 'webp'
  /** 씬 생성이면 씬 이름 — 씬루트/<프리셋>/<씬 이름>/ 아래에 저장 (NAIS2 구조와 동일 계층) */
  sceneName?: string
  /** 씬이 속한 프리셋 이름 (프리셋 간 동명 씬 충돌 방지) */
  scenePresetName?: string
  /** 전송 payload에는 없는 NAIS3 전용 왕복 메타데이터 */
  localMetadata?: Pick<ImageMetadata, 'promptParts'>
  /** 켜진 캐릭터 카드 이름 — payload_json의 nais3에만 남긴다 (검색용, PNG에는 넣지 않음) */
  characterNames?: string[]
}): Promise<SavedImage> {
  const now = new Date()
  // 여기 오면 항상 실제 폴더에 저장한다. 자동저장 OFF의 "저장 안 함" 판정은
  // 생성 큐 콜백(index.ts)에서 메인 생성만 걸러서 처리 — 씬·디렉터 툴은 항상 저장.
  // 구조: 메인 = 메인폴더/[YYYY-MM/] (날짜 폴더는 설정으로 on/off),
  //       씬 = 씬루트/<프리셋>/<씬 이름>/
  let monthDir: string
  if (input.sceneName) {
    monthDir = sceneDir(input.scenePresetName ?? null, input.sceneName, input.sceneId)
  } else {
    const out = imagesRoot()
    monthDir =
      getSetting('date_folders') !== '0'
        ? join(out, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
        : out
  }
  mkdirSync(monthDir, { recursive: true })

  const ext = input.format ?? 'png'
  const fileBuffer =
    ext === 'png' && input.localMetadata
      ? injectNais3Params(input.png, input.localMetadata)
      : input.png
  let filePath: string
  if (input.sceneName) {
    // 씬 이미지는 첫 장은 씬 이름 그대로, 중복부터 씬 이름_2, _3 ...
    const safeName = input.sceneName.replace(/[/\\:*?"<>|]/g, '_').trim() || `씬-${input.sceneId}`
    let max = 0
    const escaped = safeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const firstRe = new RegExp(`^${escaped}\\.`)
    const numberedRe = new RegExp(`^${escaped}_(\\d+)\\.`)
    for (const f of readdirSync(monthDir)) {
      if (firstRe.test(f)) max = Math.max(max, 1)
      const m = numberedRe.exec(f)
      if (m) max = Math.max(max, Number(m[1]))
    }
    filePath = writeNewFile(monthDir, safeName, ext, fileBuffer, max + 1)
  } else {
    // 시각은 초 단위이고 업스케일·디렉터·로컬 편집은 seed가 늘 0 → 같은 초 저장은 _2, _3 ...
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
    filePath = writeNewFile(monthDir, `NAIS3_${stamp}_${input.seed}`, ext, fileBuffer)
  }

  try {
    // 썸네일: 카드가 커질 수 있어 640px로 (화질 열화 방지). webp q90
    const thumbnail = await sharp(input.png)
      .resize(STORED_THUMBNAIL_MAX_EDGE, STORED_THUMBNAIL_MAX_EDGE, { fit: 'inside' })
      .webp({ quality: 90 })
      .toBuffer()

    // The scene can be deleted while the thumbnail is made. Linking only a scene that still
    // exists keeps the INSERT from failing on images.scene_id's foreign key.
    const row = getDb()
      .prepare(
        `INSERT INTO images (file_path, thumbnail, kind, seed, payload_json, scene_id)
         VALUES (?, ?, ?, ?, ?, (SELECT id FROM gen_scenes WHERE id = ?))
         RETURNING id, scene_id`
      )
      .get(
        filePath,
        thumbnail,
        input.kind,
        input.seed,
        payloadWithLocalMetadata(input.sentPayload, input.localMetadata, input.characterNames),
        (input.resolveSceneId ? input.resolveSceneId() : input.sceneId) ?? null
      ) as { id: number; scene_id: number | null }
    indexImage(Number(row.id))

    return {
      id: Number(row.id),
      filePath,
      ...(row.scene_id !== null ? { sceneId: row.scene_id } : {})
    }
  } catch (error) {
    // Keep the file: it is the only copy of an image the Anlas were already spent on.
    // An orphan in the save folder is better than losing it.
    console.error('Failed to record a saved image in history:', filePath, error)
    throw error
  }
}

/**
 * 새 파일로만 쓴다 — name.ext(start가 2 이상이면 name_start.ext)부터 시도하고,
 * 이미 있으면 다음 번호로. 'wx'로 쓰므로 어떤 경우에도 기존 파일을 덮어쓰지 않는다.
 */
function writeNewFile(dir: string, name: string, ext: string, data: Buffer, start = 1): string {
  for (let n = start; ; n++) {
    const filePath = join(dir, n <= 1 ? `${name}.${ext}` : `${name}_${n}.${ext}`)
    try {
      writeFileSync(filePath, data, { flag: 'wx' })
      return filePath
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

function payloadWithLocalMetadata(
  sentPayload: string,
  localMetadata?: Pick<ImageMetadata, 'promptParts'>,
  characterNames?: string[]
): string {
  const names = (characterNames ?? []).map((n) => n.trim()).filter(Boolean)
  if (!localMetadata && names.length === 0) return sentPayload
  const nais3 = { ...localMetadata, ...(names.length > 0 ? { characterNames: names } : {}) }
  try {
    return JSON.stringify({ ...JSON.parse(sentPayload), nais3 })
  } catch {
    return sentPayload
  }
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const NAIS3_KEYWORD = 'nais3-params'
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function textChunk(keyword: string, value: string): Buffer {
  const data = Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0]),
    Buffer.from(value, 'latin1')
  ])
  const type = Buffer.from('tEXt', 'ascii')
  const out = Buffer.alloc(4 + 4 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  type.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length)
  return out
}

function injectNais3Params(png: Buffer, meta: Pick<ImageMetadata, 'promptParts'>): Buffer {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIG)) return png
  const value = Buffer.from(JSON.stringify({ version: 1, ...meta }), 'utf8').toString('base64')
  const chunk = textChunk(NAIS3_KEYWORD, value)
  const ihdrEnd = 33
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)])
}

interface HistoryRow {
  id: number
  file_path: string
  thumb_size: number | null
  kind: string
  seed: number | null
  created_at: string
}

const HISTORY_COLUMNS =
  'i.id, i.file_path, length(i.thumbnail) AS thumb_size, i.kind, i.seed, i.created_at'

function toHistoryItem(r: HistoryRow): HistoryItem {
  return {
    id: r.id,
    filePath: r.file_path,
    thumbnailUrl: storedThumbnailUrl('image', r.id, r.created_at, r.thumb_size),
    kind: r.kind,
    seed: r.seed,
    createdAt: r.created_at
  }
}

/**
 * 히스토리 목록. 필터가 없으면 예전 그대로 images만 읽는다. 필터가 있으면 검색 색인에서 id를 먼저
 * 고르고(조건·정렬·페이지 모두 meta에서) 그 행들만 images에서 읽는다 — 아직 색인되지 않은 행은
 * 필터 결과에 나오지 않는다 (색인 중 배지가 그걸 알린다).
 */
export function listImages(
  limit: number,
  offset: number,
  filter?: ImageSearchFilter
): { items: HistoryItem[]; total: number; unfilteredTotal: number } {
  const db = getDb()
  const unfilteredTotal = (db.prepare('SELECT COUNT(*) AS c FROM images').get() as { c: number }).c
  const search = isSearchAvailable() ? compileSearchFilter(filter) : null
  if (!search) {
    const rows = db
      .prepare(`SELECT ${HISTORY_COLUMNS} FROM images i ORDER BY i.id DESC LIMIT ? OFFSET ?`)
      .all(limit, offset) as HistoryRow[]
    return { total: unfilteredTotal, unfilteredTotal, items: rows.map(toHistoryItem) }
  }

  const where = buildSearchWhere(db, HISTORY_SCOPE, search)
  const total = db
    .prepare(`SELECT COUNT(*) FROM image_search_meta m WHERE ${where.sql}`)
    .pluck()
    .get(...where.params) as number
  const rows = db
    .prepare(
      `SELECT ${HISTORY_COLUMNS} FROM images i
       WHERE i.id IN (
         SELECT m.image_id FROM image_search_meta m WHERE ${where.sql}
         ORDER BY m.image_id DESC LIMIT ? OFFSET ?
       )
       ORDER BY i.id DESC`
    )
    .all(...where.params, limit, offset) as HistoryRow[]
  return { total, unfilteredTotal, items: rows.map(toHistoryItem) }
}

export function getImagePayload(id: number): string | null {
  const row = getDb().prepare('SELECT payload_json FROM images WHERE id = ?').get(id) as
    { payload_json: string } | undefined
  return row?.payload_json ?? null
}
