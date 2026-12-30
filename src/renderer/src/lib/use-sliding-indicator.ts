import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * 감쇠비 0.8 스프링(살짝 튕기는 정도)을 CSS `linear()` 이징으로 샘플링한다 —
 * JS 스프링과 달리 WAAPI 이징으로 넘기면 컴포지터가 혼자 끝까지 재생한다.
 */
export const SLIDE_DURATION_MS = 500
const SLIDE_EASING = ((): string => {
  const zeta = 0.8
  const omega = 6.9 / (zeta * (SLIDE_DURATION_MS / 1000)) // 끝에서 오차 0.1% 이하로 수렴
  const omegaD = omega * Math.sqrt(1 - zeta * zeta)
  const points: string[] = []
  const steps = 40
  for (let i = 0; i <= steps; i++) {
    const t = ((SLIDE_DURATION_MS / 1000) * i) / steps
    const x =
      i === steps
        ? 1
        : 1 -
          Math.exp(-zeta * omega * t) *
            (Math.cos(omegaD * t) + ((zeta * omega) / omegaD) * Math.sin(omegaD * t))
    points.push(x.toFixed(4))
  }
  return `linear(${points.join(', ')})`
})()

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 선택된 항목 뒤에서 미끄러지는 pill. 위치·폭은 즉시 목표값으로 두고 직전 모습에서 출발하는
 * transform만 WAAPI로 재생한다(FLIP) — 시작만 되면 메인 스레드가 막혀도 끊기지 않는다.
 *
 * @param selected 선택된 항목의 키
 * @param itemsKey 항목 구성이 바뀌면 달라지는 문자열 — 바뀌면 관찰 대상을 다시 잡는다
 */
export function useSlidingIndicator<
  Track extends HTMLElement,
  Item extends HTMLElement = HTMLButtonElement
>(
  selected: string,
  itemsKey: string
): {
  trackRef: RefObject<Track | null>
  indicatorRef: RefObject<HTMLDivElement | null>
  setItem: (key: string, element: Item | null) => void
} {
  const trackRef = useRef<Track>(null)
  const indicatorRef = useRef<HTMLDivElement>(null)
  const items = useRef(new Map<string, Item>())

  const place = (animate: boolean): void => {
    const track = trackRef.current
    const indicator = indicatorRef.current
    if (!track || !indicator) return
    const item = items.current.get(selected)
    if (!item) {
      indicator.style.opacity = '0'
      return
    }
    // 애니메이션 도중이면 지금 화면에 보이는 위치(transform 포함)에서 이어서 출발
    const trackBox = track.getBoundingClientRect()
    const before = indicator.getBoundingClientRect()
    const wasVisible = indicator.style.opacity === '1'
    for (const running of indicator.getAnimations()) running.cancel()

    const left = item.offsetLeft
    const width = item.offsetWidth
    indicator.style.transform = `translateX(${left}px)`
    indicator.style.width = `${width}px`
    indicator.style.opacity = '1'

    if (!animate || !wasVisible || before.width === 0 || prefersReducedMotion()) return
    const fromX = before.left - trackBox.left - track.clientLeft
    const scale = before.width / width
    if (Math.abs(fromX - left) < 0.5 && Math.abs(scale - 1) < 0.005) return
    indicator.animate(
      [
        { transform: `translateX(${fromX}px) scaleX(${scale})` },
        { transform: `translateX(${left}px)` }
      ],
      { duration: SLIDE_DURATION_MS, easing: SLIDE_EASING }
    )
  }
  const placeRef = useRef(place)
  useLayoutEffect(() => {
    placeRef.current = place
  })

  useLayoutEffect(() => {
    placeRef.current(true)
  }, [selected, itemsKey])

  // 언어 변경·폰트 로딩 등으로 항목 폭이 바뀌면 애니메이션 없이 다시 맞춘다.
  // (관찰 시작 직후의 첫 콜백이 진행 중인 애니메이션을 끊지 않도록 선택 전환 effect와 분리)
  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const observer = new ResizeObserver(() => placeRef.current(false))
    observer.observe(track)
    for (const item of items.current.values()) observer.observe(item)
    return () => observer.disconnect()
  }, [itemsKey])

  const setItem = useCallback((key: string, element: Item | null): void => {
    if (element) items.current.set(key, element)
    else items.current.delete(key)
  }, [])

  return { trackRef, indicatorRef, setItem }
}
