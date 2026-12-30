import { useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { DOCK_BOTTOM, DOCK_RIGHT, type ViewerDock } from './viewer-dock'

const DURATION = 140

/** 패널 폭이 변해 같은 그림의 막대가 모서리를 돌 때만 두 자리를 이어 준다. */
export function useDockTransition(
  edge: ViewerDock['edge'] | null,
  file: string | null,
  ratio: number,
  skipIcons: boolean
): {
  stageRef: RefObject<HTMLDivElement | null>
  barRef: RefObject<HTMLDivElement | null>
} {
  const stageRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  // 패널 이동이 먼저 끝나더라도 이미 시작한 막대 전환은 끝까지 이어 간다.
  const direct = useRef(skipIcons)
  useLayoutEffect(() => {
    direct.current = skipIcons
  }, [skipIcons])
  const previous = useRef<{
    edge: ViewerDock['edge'] | null
    file: string | null
    ratio: number
    elapsed: number
    reversed: boolean
  } | null>(null)
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const from = previous.current
    const current = { edge, file, ratio, elapsed: DURATION, reversed: false }
    previous.current = current
    const stage = stageRef.current
    const bar = barRef.current
    if (reduced || !stage?.animate || !bar || !edge || !from?.edge) return
    if (from.edge === edge || from.file !== file || from.ratio !== ratio) return

    // 이전 막대가 비운 공간을 서서히 풀고, 새 막대 쪽으로 밀린 중심을 함께 보정한다.
    const right = edge === 'right'
    const translate = right ? 'translateX' : 'translateY'
    const shift = `${translate}(var(--dock-shift))`
    const gap = right ? 'marginBottom' : 'marginRight'
    // 줄어드는 패널 폭에 연동하면 한 프레임에 오른쪽 여백이 통째로 사라질 수 있다.
    const space = `${right ? DOCK_BOTTOM : DOCK_RIGHT}px`
    // 도중에 방향을 바꾸면 진행했던 구간만큼 같은 곡선을 거꾸로 따라간다.
    current.reversed = from.elapsed < DURATION && !from.reversed
    const timing = {
      duration: DURATION,
      easing: current.reversed
        ? 'cubic-bezier(0.65, 0, 0.75, 0.35)'
        : 'cubic-bezier(0.25, 0.65, 0.35, 1)',
      delay: from.elapsed - DURATION
    }
    // 넓은 막대 옆에서는 그림이 이미 중앙에 있다. 아래 막대가 올라오는 만큼만 높이를 내준다.
    const move =
      direct.current && !right
        ? bar.animate([{ marginBottom: `-${DOCK_BOTTOM}px` }, { marginBottom: '0px' }], timing)
        : stage.animate(
            [
              { [gap]: space, transform: shift },
              { [gap]: '0px', transform: 'none' }
            ],
            timing
          )
    const enter = bar.animate([{ opacity: 0.4 }, { opacity: 1 }], timing)
    // 다음 프레임까지 이전 여백이 그대로 남으면 좁아지는 그림이 한 번 더 줄었다 커진다.
    const now = document.timeline?.currentTime
    if (now != null) {
      move.startTime = now
      enter.startTime = now
    }
    return () => {
      current.elapsed = Math.min(DURATION, Number(move.currentTime) - timing.delay)
      move.cancel()
      enter.cancel()
    }
  }, [edge, file, ratio, reduced])
  return { stageRef, barRef }
}
