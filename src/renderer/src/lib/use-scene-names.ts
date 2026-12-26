import { useEffect, useMemo, useState } from 'react'
import { useScenesStore } from '../stores/scenes-store'

/** 씬 id → 이름. 대기열에는 열어 두지 않은 프리셋의 씬도 섞이므로 목록에 없으면 따로 읽는다 */
export function useSceneNames(sceneIds: (number | undefined)[]): Map<number, string> {
  const scenes = useScenesStore((s) => s.scenes)
  const [fetched, setFetched] = useState<ReadonlyMap<number, string>>(new Map())
  const names = useMemo(
    () => new Map([...fetched, ...scenes.map((scene): [number, string] => [scene.id, scene.name])]),
    [fetched, scenes]
  )
  const missing = [...new Set(sceneIds)]
    .filter((id): id is number => id !== undefined && !names.has(id))
    .join(',')

  useEffect(() => {
    if (!missing) return
    let stale = false
    void Promise.all(
      missing.split(',').map(async (id): Promise<[number, string]> => {
        const { scene } = await window.nais.invoke('scenes:get', { id: Number(id) })
        return [Number(id), scene?.name ?? '']
      })
    ).then((entries) => {
      if (!stale) setFetched((prev) => new Map([...prev, ...entries]))
    })
    return () => {
      stale = true
    }
  }, [missing])

  return names
}
