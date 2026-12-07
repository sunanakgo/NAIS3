/**
 * NAI 인페인트 마스크 정규화의 공통 부분 (NAIS2 검증).
 * 마스크를 1/8로 줄인 뒤 블록마다 흑백으로 정해 8배로 되돌린다 — 8×8 잠재 블록에 맞춰야
 * latent 다운스케일 때 경계에 seam/노이즈가 생기지 않는다. 축소는 호스트(sharp, canvas)가 맡는다.
 */

/** 8×8 블록 하나가 축소 마스크의 한 픽셀이 된다 */
export function maskBlockGrid(width: number, height: number): { width: number; height: number } {
  return { width: Math.max(1, Math.round(width / 8)), height: Math.max(1, Math.round(height / 8)) }
}

/** 블록 평균이 이보다 밝으면 흰색(재생성) — 흰색이 조금이라도 있는 블록을 살린다 */
const WHITE_THRESHOLD = 25

/**
 * 축소 마스크(블록당 밝기 한 값, `stride` 바이트 간격)를 width×height 흑백으로 키운다.
 * `channels`는 결과 픽셀의 바이트 수: 3이면 RGB, 4면 불투명 RGBA.
 */
export function expandMaskBlocks(
  small: ArrayLike<number>,
  stride: number,
  width: number,
  height: number,
  channels: 3 | 4
): Uint8Array {
  const grid = maskBlockGrid(width, height)
  const out = new Uint8Array(width * height * channels)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(grid.height - 1, Math.floor(y / 8))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(grid.width - 1, Math.floor(x / 8))
      const v = small[(sy * grid.width + sx) * stride] > WHITE_THRESHOLD ? 255 : 0
      const dst = (y * width + x) * channels
      out[dst] = v
      out[dst + 1] = v
      out[dst + 2] = v
      if (channels === 4) out[dst + 3] = 255
    }
  }
  return out
}
