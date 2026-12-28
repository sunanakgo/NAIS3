import type { NaiAccountInfo, NaiTokenStoreLockReason } from '../../shared/types'
import {
  addNaiAccount,
  deleteNaiAccount,
  deleteNaiToken,
  getActiveNaiAccount,
  getNaiAccounts,
  getNaiAccountToken,
  getNaiToken,
  getNaiTokenInfo,
  getNaiTokenStoreLock,
  isNaiTokenEncryptionAvailable,
  setActiveNaiAccount,
  setNaiToken
} from '../db/settings'
import { anlasUsage, logBalance } from '../nai/anlas-log'
import { fetchAnlasBalance, verifyToken } from '../nai/client'
import {
  catchTokenStoreLock,
  lockedTokenStoreResult,
  tokenStoreLockedResult
} from '../nai/token-store-lock'
import { broadcast } from './broadcast'
import { handle } from './handle'

async function naiAccountInfos(): Promise<{
  accounts: NaiAccountInfo[]
  activeId: string | null
  locked: boolean
  lockReason: NaiTokenStoreLockReason | null
  plaintextStorage: boolean
}> {
  const lockReason = getNaiTokenStoreLock()
  const accounts = getNaiAccounts()
  const activeId = getActiveNaiAccount()?.id ?? null
  const infos = await Promise.all(
    accounts.map(async (account): Promise<NaiAccountInfo> => {
      const balance = await fetchAnlasBalance(account.token)
      return {
        id: account.id,
        label: account.label,
        prefix: account.token.slice(0, 4),
        suffix: account.token.slice(-4),
        length: account.token.length,
        active: account.id === activeId,
        tier: balance.tier,
        anlas: balance.anlas,
        ...(balance.usage ? { usage: balance.usage } : {})
      }
    })
  )
  return {
    accounts: infos,
    activeId,
    locked: lockReason !== null,
    lockReason,
    plaintextStorage: !isNaiTokenEncryptionAvailable()
  }
}

export function registerNaiHandlers(): void {
  handle('nai:verifyToken', ({ token }) => verifyToken(token))

  // 검증 성공 시에만 저장 — 잘못된 토큰이 조용히 저장되는 것 방지
  handle('nai:setToken', async ({ token }) => {
    const locked = lockedTokenStoreResult()
    if (locked) return locked
    const result = await verifyToken(token)
    if (!result.valid) return result
    return catchTokenStoreLock(() => {
      setNaiToken(token)
      return result
    }, tokenStoreLockedResult)
  })

  handle('nai:tokenStatus', () => ({
    ...getNaiTokenInfo(),
    plaintextStorage: !isNaiTokenEncryptionAvailable()
  }))
  handle('nai:revealToken', () => ({ token: getNaiToken() }))
  handle('nai:deleteToken', () => {
    deleteNaiToken()
  })
  handle('nai:listAccounts', () => naiAccountInfos())
  handle('nai:addAccount', async ({ token, label }) => {
    const locked = lockedTokenStoreResult()
    if (locked) return locked
    const result = await verifyToken(token)
    if (!result.valid) return result
    const account = catchTokenStoreLock(() => addNaiAccount(token, label), tokenStoreLockedResult)
    if (!('id' in account)) return account
    broadcast('nai:accountChanged', {
      accountId: account.id,
      reason: 'added',
      label: account.label
    })
    return { ...result, accountId: account.id, label: account.label }
  })
  handle('nai:setActiveAccount', async ({ id }) => {
    const active = catchTokenStoreLock(
      () => setActiveNaiAccount(id),
      () => false
    )
    const token = active ? getNaiAccountToken(id) : null
    if (!token) return { active: false, anlas: null, tier: null }
    const balance = await fetchAnlasBalance(token)
    const account = getNaiAccounts().find((item) => item.id === id)
    broadcast('nai:accountChanged', { accountId: id, reason: 'selected', label: account?.label })
    if (balance.anlas !== null) {
      logBalance(balance.anlas, id)
      broadcast('anlas:balance', {
        anlas: balance.anlas,
        tier: balance.tier,
        ...(balance.usage ? { usage: balance.usage } : {})
      })
    }
    return { active: true, ...balance }
  })
  handle('nai:revealAccountToken', ({ id }) => ({ token: getNaiAccountToken(id) }))
  handle('nai:deleteAccount', ({ id }) =>
    // 잠긴 동안은 계정 목록이 비어 있어 지울 대상도 없다 — 잠긴 값은 nai:deleteToken으로만 지운다.
    // "활성 계정 없음"과 구분되도록 locked로 알린다
    catchTokenStoreLock(
      () => {
        const activeId = deleteNaiAccount(id)
        broadcast('nai:accountChanged', { accountId: activeId, reason: 'deleted' })
        return { activeId, locked: false, lockReason: null }
      },
      (lockReason) => ({ activeId: null, locked: true, lockReason })
    )
  )
  handle('nai:balance', async () => {
    const token = getNaiToken()
    if (!token) return { anlas: null, tier: null }
    const { anlas, tier, usage } = await fetchAnlasBalance(token)
    if (anlas !== null) logBalance(anlas, getActiveNaiAccount()?.id)
    return { anlas, tier, ...(usage ? { usage } : {}) }
  })
  handle('nai:anlasUsage', () => anlasUsage())
}
