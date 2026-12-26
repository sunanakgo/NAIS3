import { useEffect, useState, type RefObject } from 'react'

/** 요소의 안쪽 폭(px). 창이 아니라 놓인 칸의 폭에 따라 내용을 바꿔야 할 때 쓴다. 재기 전엔 null */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.round(entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}
