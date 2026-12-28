/**
 * Stored webp thumbnails are served by the nais-image protocol instead of being shipped
 * through IPC as base64, so list responses stay small and Chromium decodes images lazily.
 */
export const THUMBNAIL_SOURCES = ['image', 'library'] as const

/** Stored thumbnails fit inside this many pixels on their longer edge. */
export const STORED_THUMBNAIL_MAX_EDGE = 640
export type ThumbnailSource = (typeof THUMBNAIL_SOURCES)[number]

export function isThumbnailSource(value: string | null): value is ThumbnailSource {
  return (THUMBNAIL_SOURCES as readonly string[]).includes(value ?? '')
}

/**
 * The `v` param must change whenever a row id could point at different content. INTEGER PRIMARY
 * KEY ids are reused after the newest row is deleted, and created_at only has second precision,
 * so the version combines the row's created_at with its thumbnail byte length.
 */
export function thumbnailUrl(
  source: ThumbnailSource,
  id: number,
  createdAt: string,
  size: number
): string {
  const version = encodeURIComponent(`${createdAt}~${size}`)
  return `nais-image://local/?thumb=${source}&id=${id}&v=${version}`
}
