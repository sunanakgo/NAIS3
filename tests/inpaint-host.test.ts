// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { InpaintHost } from '../src/renderer/src/components/inpaint-host'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { useGenerationStore } from '../src/renderer/src/stores/generation-store'

vi.mock('../src/renderer/src/components/mask-workspace', () => ({
  MaskWorkspace: () => h('div', null, h('button', null, '100%'))
}))

const initialGeneration = useGenerationStore.getState()
let cleanup = async (): Promise<void> => {}
afterEach(async () => {
  await cleanup()
  useGenerationStore.setState(initialGeneration, true)
  vi.unstubAllGlobals()
})

// 첫 버튼(줌 100%)에 포커스가 가 있으면 Space로 화면을 끌고 손을 뗄 때 그 버튼이 눌린다
it('focuses the dialog itself rather than its first button when it opens', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'en' })
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  cleanup = async () => {
    await act(async () => root.unmount())
    div.remove()
  }
  await act(async () => root.render(h(InpaintHost)))
  await act(async () =>
    useGenerationStore.setState({ inpaintTarget: { base64: 'AAAA', width: 64, height: 64 } })
  )
  const content = document.querySelector('[role="dialog"][data-app-modal]')
  expect(content).toBeTruthy()
  expect(document.activeElement).toBe(content)
})
