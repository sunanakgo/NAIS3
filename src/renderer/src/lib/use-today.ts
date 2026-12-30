import { useSyncExternalStore } from 'react'
import { startOfDay } from './history-groups'

const CHECK_MS = 60_000

function subscribe(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, CHECK_MS)
  return () => window.clearInterval(timer)
}

const today = (): number => startOfDay(Date.now())

/** 오늘의 로컬 자정(ms) — 앱을 켜 둔 채 날짜가 바뀌면 다시 그려 '오늘'이 어제에 머물지 않게 한다 */
export function useToday(): number {
  return useSyncExternalStore(subscribe, today)
}
