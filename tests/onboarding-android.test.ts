// @vitest-environment happy-dom
import { MotionGlobalConfig } from 'motion/react'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import type { NotifyPermission } from '../src/shared/types'
import { Onboarding } from '../src/renderer/src/components/onboarding'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'

vi.mock('../src/renderer/src/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/lib/platform')>()),
  isAndroid: true
}))

let root: Root
let container: HTMLDivElement
let settings: Record<string, string>
let permission: NotifyPermission
let answer: NotifyPermission
const invoke = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  MotionGlobalConfig.skipAnimations = true
  settings = {}
  permission = 'prompt'
  answer = 'granted'
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string, request?: Record<string, string>) => {
    if (channel === 'settings:get') return { value: settings[request!.key] ?? null }
    if (channel === 'settings:set') {
      settings[request!.key] = request!.value
      return undefined
    }
    if (channel === 'settings:getSaveDir') return { dir: 'Pictures/NAIS3', isDefault: true }
    if (channel === 'nai:listAccounts') return { accounts: [] }
    if (channel === 'notify:permission') return { state: permission }
    if (channel === 'notify:requestPermission') {
      permission = answer
      return { state: permission }
    }
    return undefined
  })
  window.nais = { invoke, on: () => () => {}, runtime: 'browser' } as NaisApi
  useLanguageStore.setState({ lang: 'ko' })
  useLayoutStore.setState({ onboardingOpen: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  MotionGlobalConfig.skipAnimations = false
  vi.unstubAllGlobals()
})

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text
  )
  if (!found) throw new Error(`button "${text}" not found`)
  return found
}

async function click(text: string): Promise<void> {
  await act(async () => button(text).click())
}

/** Welcome → language → appearance → prompt → storage → notifications */
async function openNotificationsStep(): Promise<void> {
  await act(async () => root.render(h(Onboarding)))
  await click('시작하기')
  for (let i = 0; i < 4; i++) await click('다음')
}

describe('Android onboarding', () => {
  it('keeps the storage step and adds the notification step', async () => {
    await act(async () => root.render(h(Onboarding)))
    expect(container.querySelectorAll('ol[aria-label] > li')).toHaveLength(9)
  })

  it('asks for the notification permission and turns on the done notification', async () => {
    await openNotificationsStep()
    expect(container.textContent).toContain('알림 허용')
    expect(button('다음').disabled).toBe(true)

    await click('알림 허용')
    expect(invoke).toHaveBeenCalledWith('notify:requestPermission', undefined)
    expect(container.textContent).toContain('알림이 켜졌습니다.')
    expect(document.activeElement?.textContent).toBe('알림이 켜졌습니다.')
    expect(settings.alert_native).toBe('1')
    expect(button('다음').disabled).toBe(false)
  })

  it('opens the system settings when notifications are blocked', async () => {
    permission = 'denied'
    await openNotificationsStep()
    expect(container.textContent).not.toContain('알림 허용')

    await click('설정 열기')
    expect(invoke).toHaveBeenCalledWith('notify:openSettings', undefined)
    // Still blocked: the step can only be skipped
    expect(button('다음').disabled).toBe(true)
    expect(settings.alert_native).toBeUndefined()

    // Allowed in the system settings, then back to the app
    permission = 'granted'
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(container.textContent).toContain('알림이 켜졌습니다.')
    expect(settings.alert_native).toBe('1')
  })
})
