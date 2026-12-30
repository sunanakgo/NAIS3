import { useEffect, useState } from 'react'
import type { ImageMetadata } from '@shared/types'
import { readImageMetadata } from '../stores/regenerate'

/** undefined = 읽는 중, null = 메타데이터 없음 */
export function useImageMetadata(filePath: string | null): ImageMetadata | null | undefined {
  const [state, setState] = useState<{ filePath: string; meta: ImageMetadata | null } | null>(null)
  useEffect(() => {
    if (!filePath) return
    let alive = true
    readImageMetadata(filePath)
      .then((result) => {
        if (alive) setState({ filePath, meta: 'meta' in result ? result.meta : null })
      })
      .catch(() => {
        if (alive) setState({ filePath, meta: null })
      })
    return () => {
      alive = false
    }
  }, [filePath])
  return state && state.filePath === filePath ? state.meta : undefined
}
