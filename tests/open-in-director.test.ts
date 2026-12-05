// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.stubGlobal('nais', {
    invoke: vi.fn(async (channel: string) =>
      channel === 'images:readForSource' ? { base64: 'AAAA' } : { value: null }
    )
  })
})

it('shows the director pane on phones even when the director page is already open', async () => {
  const { useLayoutStore } = await import('../src/renderer/src/stores/layout-store')
  const { openInDirector, useDirectorStore } =
    await import('../src/renderer/src/stores/director-store')
  useLayoutStore.setState({ centerMode: 'director', compactPane: 'history' })
  await openInDirector('/images/a.png')
  expect(useDirectorStore.getState().stack).toEqual(['AAAA'])
  expect(useLayoutStore.getState()).toMatchObject({ centerMode: 'director', compactPane: 'view' })
})
