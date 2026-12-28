import type Database from 'better-sqlite3'

/**
 * 히스토리·라이브러리 검색 색인. 원본 테이블(images, library_images)과 백업 형식은 건드리지 않고,
 * 파생 테이블만 둔다 — 지워도 백필이 다시 만든다. 그래서 스키마 버전을 올리지 않고 매 실행
 * IF NOT EXISTS로 보장한다 (마이그레이션 워커·업그레이드 백업이 필요 없다).
 *
 * - *_search_meta: 필터 열(kind·모델·시드·시각) + 정규화 텍스트. images의 thumbnail BLOB 뒤에 있는
 *   열을 훑으면 오버플로 페이지까지 읽게 되므로 따로 둔다.
 * - *_search_fts: meta를 content로 쓰는 FTS5 (트리거로 동기화).
 * - 원본 행이 지워지면 트리거가 meta를 지운다. 원본에 FK를 걸지 않는 이유: 백업 복원이
 *   원본을 통째로 DELETE·INSERT하는데, 그 사이 FK 동작에 끼어들지 않게.
 */
const SEARCH_TABLES = `
CREATE TABLE IF NOT EXISTS image_search_meta (
  image_id INTEGER PRIMARY KEY,
  kind TEXT,
  model_id TEXT,
  seed INTEGER,
  created_at TEXT NOT NULL DEFAULT '',
  prompt_text TEXT NOT NULL DEFAULT '',
  artist_text TEXT NOT NULL DEFAULT '',
  character_text TEXT NOT NULL DEFAULT ''
);
-- 단일 열로 둔다: image_id(rowid)를 명시하면 키가 (열, image_id, rowid)가 되어, IN 조건이 둘 이상일 때
-- SQLite가 두 목록을 image_id=?·rowid=?에 따로 걸어 곱집합만큼 탐색한다 (2만 장에서 100배 이상 느림).
-- 예전 이름의 (열, image_id) 인덱스는 IF NOT EXISTS로는 바뀌지 않으니 지운다.
DROP INDEX IF EXISTS idx_image_search_kind;
DROP INDEX IF EXISTS idx_image_search_model;
CREATE INDEX IF NOT EXISTS idx_image_search_meta_kind ON image_search_meta(kind);
CREATE INDEX IF NOT EXISTS idx_image_search_meta_model ON image_search_meta(model_id);
CREATE INDEX IF NOT EXISTS idx_image_search_seed ON image_search_meta(seed);
CREATE INDEX IF NOT EXISTS idx_image_search_created ON image_search_meta(created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS image_search_fts USING fts5(
  prompt_text, artist_text, character_text,
  content='image_search_meta', content_rowid='image_id'
);

CREATE TABLE IF NOT EXISTS library_search_meta (
  library_image_id INTEGER PRIMARY KEY,
  kind TEXT,
  model_id TEXT,
  seed INTEGER,
  created_at TEXT NOT NULL DEFAULT '',
  name_text TEXT NOT NULL DEFAULT '',
  prompt_text TEXT NOT NULL DEFAULT '',
  artist_text TEXT NOT NULL DEFAULT '',
  character_text TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_library_search_model ON library_search_meta(model_id);
CREATE INDEX IF NOT EXISTS idx_library_search_seed ON library_search_meta(seed);

CREATE VIRTUAL TABLE IF NOT EXISTS library_search_fts USING fts5(
  name_text, prompt_text, artist_text, character_text,
  content='library_search_meta', content_rowid='library_image_id'
);

CREATE TABLE IF NOT EXISTS search_index_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

const DROP_SEARCH_TRIGGERS = `
DROP TRIGGER IF EXISTS trg_image_search_meta_ai;
DROP TRIGGER IF EXISTS trg_image_search_meta_ad;
DROP TRIGGER IF EXISTS trg_image_search_meta_au;
DROP TRIGGER IF EXISTS trg_images_ad_search;
DROP TRIGGER IF EXISTS trg_library_search_meta_ai;
DROP TRIGGER IF EXISTS trg_library_search_meta_ad;
DROP TRIGGER IF EXISTS trg_library_search_meta_au;
DROP TRIGGER IF EXISTS trg_library_images_ad_search;
`

const SEARCH_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS trg_image_search_meta_ai AFTER INSERT ON image_search_meta BEGIN
  INSERT INTO image_search_fts(rowid, prompt_text, artist_text, character_text)
  VALUES (new.image_id, new.prompt_text, new.artist_text, new.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_image_search_meta_ad AFTER DELETE ON image_search_meta BEGIN
  INSERT INTO image_search_fts(image_search_fts, rowid, prompt_text, artist_text, character_text)
  VALUES ('delete', old.image_id, old.prompt_text, old.artist_text, old.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_image_search_meta_au AFTER UPDATE ON image_search_meta BEGIN
  INSERT INTO image_search_fts(image_search_fts, rowid, prompt_text, artist_text, character_text)
  VALUES ('delete', old.image_id, old.prompt_text, old.artist_text, old.character_text);
  INSERT INTO image_search_fts(rowid, prompt_text, artist_text, character_text)
  VALUES (new.image_id, new.prompt_text, new.artist_text, new.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_images_ad_search AFTER DELETE ON images BEGIN
  DELETE FROM image_search_meta WHERE image_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_search_meta_ai AFTER INSERT ON library_search_meta BEGIN
  INSERT INTO library_search_fts(rowid, name_text, prompt_text, artist_text, character_text)
  VALUES (new.library_image_id, new.name_text, new.prompt_text, new.artist_text, new.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_library_search_meta_ad AFTER DELETE ON library_search_meta BEGIN
  INSERT INTO library_search_fts(library_search_fts, rowid, name_text, prompt_text, artist_text, character_text)
  VALUES ('delete', old.library_image_id, old.name_text, old.prompt_text, old.artist_text, old.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_library_search_meta_au AFTER UPDATE ON library_search_meta BEGIN
  INSERT INTO library_search_fts(library_search_fts, rowid, name_text, prompt_text, artist_text, character_text)
  VALUES ('delete', old.library_image_id, old.name_text, old.prompt_text, old.artist_text, old.character_text);
  INSERT INTO library_search_fts(rowid, name_text, prompt_text, artist_text, character_text)
  VALUES (new.library_image_id, new.name_text, new.prompt_text, new.artist_text, new.character_text);
END;
CREATE TRIGGER IF NOT EXISTS trg_library_images_ad_search AFTER DELETE ON library_images BEGIN
  DELETE FROM library_search_meta WHERE library_image_id = old.id;
END;
`

/**
 * 색인 내용을 만드는 규칙(search-extract — 모델 Source 표, 라이브러리 PNG의 히스토리 짝짓기 등)이나
 * 트리거 본문이 바뀌면 올린다. 저장된 값과 다르면 트리거를 다시 만들고 색인을 비워 백필이 새 규칙으로
 * 채우게 한다. 이미 색인된 행은 백필이 다시 보지 않기 때문이다.
 */
export const SEARCH_INDEX_REVISION = 3

/** 검색 색인 테이블·트리거 보장 (멱등). 마이그레이션이 끝난 연결에서 부른다 */
export function ensureSearchSchema(db: Database.Database): void {
  db.exec(SEARCH_TABLES)
  const revision = db
    .prepare("SELECT value FROM search_index_state WHERE key = 'revision'")
    .pluck()
    .get() as string | undefined
  if (revision === String(SEARCH_INDEX_REVISION)) {
    db.exec(SEARCH_TRIGGERS)
    return
  }
  db.transaction(() => {
    db.exec(DROP_SEARCH_TRIGGERS)
    db.exec(SEARCH_TRIGGERS)
    resetSearchIndex(db)
    db.prepare(
      `INSERT INTO search_index_state (key, value) VALUES ('revision', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(String(SEARCH_INDEX_REVISION))
  })()
}

/** 색인을 비운다 — 다음 백필이 처음부터 다시 만든다 (테스트·복구용) */
export function resetSearchIndex(db: Database.Database): void {
  db.transaction(() => {
    db.prepare('DELETE FROM image_search_meta').run()
    db.prepare('DELETE FROM library_search_meta').run()
    db.prepare("INSERT INTO image_search_fts(image_search_fts) VALUES ('rebuild')").run()
    db.prepare("INSERT INTO library_search_fts(library_search_fts) VALUES ('rebuild')").run()
  })()
}
