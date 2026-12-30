import { create } from 'zustand'
import { defaultQuickLinks, HOME_URL, type QuickLink } from '../lib/websearch-url'

/** 웹 검색(인앱 브라우저) — 퀵링크/줌/마지막 URL persist */

// 모듈 초기화 때는 언어 설정이 아직 없다. 기본 링크 이름은
// 표시할 때 localizeQuickLink가 현재 언어로 바꾸므로 여기서는 고정해도 된다
function defaultLinks(): QuickLink[] {
  return defaultQuickLinks('ko')
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(3, Math.max(0.25, Math.round(value * 100) / 100))
}

function parseQuickLinks(raw: string | null): QuickLink[] {
  if (!raw) return defaultLinks()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return defaultLinks()
    const valid = parsed.filter(
      (item): item is QuickLink =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as QuickLink).name === 'string' &&
        typeof (item as QuickLink).url === 'string'
    )
    return valid
  } catch {
    return defaultLinks()
  }
}

interface WebSearchState {
  /** 마지막 URL — 탭 전환/재시작 후 복원 */
  url: string
  /** 줌 배율 0.25~3.0 */
  zoom: number
  quickLinks: QuickLink[]
  loaded: boolean
  setUrl: (url: string) => void
  setZoom: (zoom: number) => void
  addQuickLink: (link: QuickLink) => void
  renameQuickLink: (index: number, name: string) => void
  removeQuickLink: (index: number) => void
  hydrate: () => Promise<void>
}

export const useWebSearchStore = create<WebSearchState>((set, get) => {
  const saveLinks = (quickLinks: QuickLink[]): void => {
    set({ quickLinks })
    void window.nais.invoke('settings:set', {
      key: 'websearch_quicklinks',
      value: JSON.stringify(quickLinks)
    })
  }
  return {
    url: HOME_URL,
    zoom: 1,
    quickLinks: defaultLinks(),
    loaded: false,

    setUrl: (url) => {
      set({ url })
      void window.nais.invoke('settings:set', { key: 'websearch_last_url', value: url })
    },
    setZoom: (zoom) => {
      const clamped = clampZoom(zoom)
      set({ zoom: clamped })
      void window.nais.invoke('settings:set', { key: 'websearch_zoom', value: String(clamped) })
    },
    addQuickLink: (link) => saveLinks([...get().quickLinks, link]),
    renameQuickLink: (index, name) =>
      saveLinks(get().quickLinks.map((link, i) => (i === index ? { ...link, name } : link))),
    removeQuickLink: (index) => saveLinks(get().quickLinks.filter((_, i) => i !== index)),

    hydrate: async () => {
      try {
        const [url, zoom, links] = await Promise.all([
          window.nais.invoke('settings:get', { key: 'websearch_last_url' }),
          window.nais.invoke('settings:get', { key: 'websearch_zoom' }),
          window.nais.invoke('settings:get', { key: 'websearch_quicklinks' })
        ])
        set({
          url: url.value || HOME_URL,
          zoom: zoom.value ? clampZoom(Number(zoom.value)) : 1,
          quickLinks: parseQuickLinks(links.value),
          loaded: true
        })
      } catch {
        set({ loaded: true })
      }
    }
  }
})
