import { useEffect } from 'react'
import { create } from 'zustand'
import {
  DANBOORU_WIKI_LANGUAGE_KEY,
  parseWikiLanguageChoice,
  type DanbooruAccountInfo,
  type WikiLanguageChoice
} from '@shared/danbooru-wiki'

/**
 * 단부루 태그 위키 툴팁 상태 — 설정 창과 모든 프롬프트 에디터가 같은 값을 본다.
 * 계정이 연결되고 켜져 있을 때만 툴팁이 뜬다 (계정 없이는 단부루에 묻지 않는다).
 */

const ENABLED_KEY = 'danbooru_wiki_tooltip'

interface DanbooruState {
  loaded: boolean
  account: DanbooruAccountInfo | null
  enabled: boolean
  /** 번역 언어: 앱 언어 따르기 / 번역 안 함 / 특정 언어 */
  language: WikiLanguageChoice
  load: () => Promise<void>
  setAccount: (account: DanbooruAccountInfo | null) => void
  setEnabled: (enabled: boolean) => void
  setLanguage: (language: WikiLanguageChoice) => void
}

let loading: Promise<void> | null = null

export const useDanbooruStore = create<DanbooruState>((set) => ({
  loaded: false,
  account: null,
  enabled: true,
  language: 'app',
  load: () => {
    loading ??= Promise.all([
      window.nais.invoke('danbooru:getAccount', undefined),
      window.nais.invoke('settings:get', { key: ENABLED_KEY }),
      window.nais.invoke('settings:get', { key: DANBOORU_WIKI_LANGUAGE_KEY })
    ])
      .then(([{ account }, enabled, language]) =>
        set({
          loaded: true,
          account,
          enabled: enabled.value !== '0',
          language: parseWikiLanguageChoice(language.value)
        })
      )
      .catch(() => {
        loading = null
      })
    return loading
  },
  setAccount: (account) => set({ account }),
  setEnabled: (enabled) => {
    set({ enabled })
    void window.nais.invoke('settings:set', { key: ENABLED_KEY, value: enabled ? '1' : '0' })
  },
  setLanguage: (language) => {
    set({ language })
    void window.nais.invoke('settings:set', { key: DANBOORU_WIKI_LANGUAGE_KEY, value: language })
  }
}))

/** 툴팁을 띄워도 되는가 (처음 부를 때 상태를 읽어 온다) */
export function useDanbooruTooltipActive(): boolean {
  const loaded = useDanbooruStore((s) => s.loaded)
  const connected = useDanbooruStore((s) => s.account !== null)
  const enabled = useDanbooruStore((s) => s.enabled)
  useEffect(() => {
    if (!loaded) void useDanbooruStore.getState().load()
  }, [loaded])
  return loaded && enabled && connected
}
