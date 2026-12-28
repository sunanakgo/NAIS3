import type SharpModule from 'sharp'
import { expandMaskBlocks, maskBlockGrid } from '../../shared/inpaint-mask'

type Sharp = typeof SharpModule

/**
 * NAI 인페인트 마스크 정규화 (NAIS2 검증):
 * 원본(소스 이미지) 해상도로 순수 이진화(흰=재생성). 서버가 이 마스크로 깨끗이 합성한다.
 * 클라이언트 합성/erode/blur 불필요 — 오히려 경계 심을 만든다.
 * sharp 모듈을 받아 Electron과 브라우저 개발 게이트웨이가 같은 구현을 쓴다.
 */
export async function normalizeInpaintMask(
  sharp: Sharp,
  maskBase64: string,
  width: number,
  height: number
): Promise<string> {
  const grid = maskBlockGrid(width, height)
  // 원본 마스크를 검정 위에 펴고 → 1/8 평균 축소
  const small = await sharp(Buffer.from(maskBase64.replace(/^data:[^,]+,/, ''), 'base64'))
    .flatten({ background: '#000000' })
    .greyscale()
    .resize(grid.width, grid.height, { fit: 'fill' })
    .raw()
    .toBuffer()

  // NAI는 RGB 마스크를 기대한다
  const rgb = expandMaskBlocks(small, 1, width, height, 3)
  const png = await sharp(Buffer.from(rgb), { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer()
  return png.toString('base64')
}
