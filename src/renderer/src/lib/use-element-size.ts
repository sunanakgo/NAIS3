import { useEffect, useState, type RefObject } from 'react'

export interface ElementSize {
  width: number
  height: number
}

/** 요소의 안쪽 크기(px). 창이 아니라 놓인 칸의 크기에 따라 내용을 바꿔야 할 때 쓴다. 재기 전엔 null */
export function useElementSize(ref: RefObject<HTMLElement | null>): ElementSize | null {
  const [size, setSize] = useState<ElementSize | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height)
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return size
}
