/**
 * 미러 div(textarea와 같은 타이포로 같은 글을 그리는 겹)에서 화면 좌표 → 글자 위치.
 * textarea 안의 글자 좌표는 DOM으로 얻을 수 없어서, 글자 배치가 똑같은 미러의
 * 텍스트 노드를 Range 이분 탐색으로 재어 찾는다. 글자 위가 아니면 null.
 */
export function textOffsetAtPoint(container: HTMLElement, x: number, y: number): number | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let base = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0
    if (length === 0) continue
    range.selectNodeContents(node)
    if (containsPoint(range.getClientRects(), x, y)) {
      let lo = 0
      let hi = length
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1
        range.setStart(node, lo)
        range.setEnd(node, mid)
        if (containsPoint(range.getClientRects(), x, y)) {
          hi = mid
        } else {
          lo = mid
        }
      }
      range.setStart(node, lo)
      range.setEnd(node, lo + 1)
      return containsPoint(range.getClientRects(), x, y) ? base + lo : null
    }
    base += length
  }
  return null
}

function containsPoint(rects: DOMRectList, x: number, y: number): boolean {
  for (const rect of rects) {
    if (rect.width === 0) continue
    if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return true
  }
  return false
}
