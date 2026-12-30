import { useEffect, useState, type RefObject } from 'react'

export interface ElementSize {
  width: number
  height: number
}

/** 요소의 안쪽 크기(px). 창이 아니라 놓인 칸의 크기에 따라 내용을 바꿔야 할 때 쓴다. 재기 전엔 null */
export function useElementSize(ref: RefObject<HTMLElement | null>): ElementSize | null {
  const [size, setSize] = useState<ElementSize | null>(null)
  useElementResize(ref, setSize)
  return size
}

export function useElementResize(
  ref: RefObject<HTMLElement | null>,
  onResize: (size: ElementSize) => void
): void {
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let last: ElementSize | undefined
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      const height = Math.round(entry.contentRect.height)
      if (last?.width === width && last.height === height) return
      last = { width, height }
      onResize(last)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, onResize])
}
