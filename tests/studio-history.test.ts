// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { StudioHistory } from '../src/renderer/src/components/studio/studio-history'
import { useGenerationStore } from '../src/renderer/src/stores/generation-store'

it('opens the shared history menu for the targeted tile without changing the viewed image', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const invoke = vi.fn().mockResolvedValue({ error: 'no metadata' })
  window.nais = { invoke, on: () => () => {} } as NaisApi
  const history = [7, 3].map((id) => ({
    id,
    filePath: `image-${id}.png`,
    thumbnailUrl: '',
    kind: 'generated',
    seed: id,
    createdAt: '2026-12-01T12:00:00Z'
  }))
  useGenerationStore.setState({
    history,
    historyTotal: history.length,
    historyUnfilteredTotal: history.length,
    viewingFilePath: history[0].filePath
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(StudioHistory)))
    expect(invoke).not.toHaveBeenCalledWith('images:readMetadata', expect.anything())
    for (const item of [history[1], history[0]]) {
      const tile = host.querySelector(`[data-history-id="${item.id}"]`)!
      await act(async () => {
        tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      })
      expect(invoke).toHaveBeenLastCalledWith('images:readMetadata', { filePath: item.filePath })
      expect(useGenerationStore.getState().viewingFilePath).toBe(history[0].filePath)
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(document.querySelector('[role="menu"]')).toBeNull()
    }
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
