import type { TagEntry } from '../shared/tag-search'

export interface TagSearchRequest {
  id: number
  query: string
  limit?: number
  /** true면 이름이 정확히 같은 태그만 (items는 0개 또는 1개) */
  exact?: boolean
}

export type TagSearchResponse = { id: number; items: TagEntry[] } | { id: number; error: string }

export interface TagWorkerData {
  tagsPath: string
}
