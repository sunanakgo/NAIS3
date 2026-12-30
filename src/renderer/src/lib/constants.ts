import type { UcPresetIndex } from '@shared/types'
import type { MessageId } from '@shared/i18n'
import { STORED_THUMBNAIL_MAX_EDGE } from '@shared/thumbnail-url'

export const SAMPLERS = [
  { value: 'k_euler_ancestral', label: 'Euler Ancestral' },
  { value: 'k_euler', label: 'Euler' },
  { value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral' },
  { value: 'k_dpmpp_2m_sde', label: 'DPM++ 2M SDE' },
  { value: 'k_dpmpp_2m', label: 'DPM++ 2M' },
  { value: 'k_dpmpp_sde', label: 'DPM++ SDE' },
  { value: 'ddim_v3', label: 'DDIM' }
] as const

export const NOISE_SCHEDULES = [
  { value: 'karras', label: 'Karras' },
  { value: 'native', label: 'Native' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'polyexponential', label: 'Polyexponential' }
] as const

export const RESOLUTIONS: readonly { label: MessageId; width: number; height: number }[] = [
  { label: 'ui.portrait8321216', width: 832, height: 1216 },
  { label: 'ui.landscape1216832', width: 1216, height: 832 },
  { label: 'ui.square10241024', width: 1024, height: 1024 },
  { label: 'ui.largePortrait10241536', width: 1024, height: 1536 },
  { label: 'ui.largeLandscape15361024', width: 1536, height: 1024 },
  { label: 'ui.largeSquare14721472', width: 1472, height: 1472 },
  { label: 'ui.portraitWallpaper10881920', width: 1088, height: 1920 },
  { label: 'ui.landscapeWallpaper19201088', width: 1920, height: 1088 },
  { label: 'ui.smallPortrait512768', width: 512, height: 768 },
  { label: 'ui.smallLandscape768512', width: 768, height: 512 },
  { label: 'ui.smallSquare640640', width: 640, height: 640 }
]

/** 실캡처 확정 매핑 — 2는 미사용이라 UI에 노출하지 않는다 */
export const UC_PRESET_OPTIONS: { value: UcPresetIndex; label: string }[] = [
  { value: 0, label: 'Heavy' },
  { value: 1, label: 'Light' },
  { value: 3, label: 'Human Focus' },
  { value: 4, label: 'None' }
]

export function imageUrl(filePath: string): string {
  // The browser runtime stores URLs: data: URLs, or files the Android app serves over https
  if (/^(data|blob|https?):/.test(filePath)) return filePath
  return `nais-image://local/?path=${encodeURIComponent(filePath)}`
}

/**
 * 저장 썸네일과 원본을 함께 내주는 srcset. 카드가 (화면 배율까지 곱해) 썸네일보다 크게 그려지면
 * 브라우저가 원본을 골라 흐려지지 않고, 작은 카드는 가벼운 썸네일을 그대로 쓴다.
 * 썸네일이 없거나 원본과 같거나 data URL이거나 원본보다 작지 않으면 srcset 없이 src만 쓴다.
 */
export function thumbnailSrcSet(
  thumbnailUrl: string,
  filePath: string,
  width: number,
  height: number
): string | undefined {
  if (!thumbnailUrl || !filePath || width <= 0 || height <= 0) return undefined
  const original = imageUrl(filePath)
  if (thumbnailUrl === original) return undefined
  if (thumbnailUrl.startsWith('data:') || original.startsWith('data:')) return undefined
  const scale = Math.min(1, STORED_THUMBNAIL_MAX_EDGE / Math.max(width, height))
  const thumbWidth = Math.round(width * scale)
  if (thumbWidth >= width) return undefined
  return `${thumbnailUrl} ${thumbWidth}w, ${original} ${width}w`
}

/**
 * 목록 썸네일 <img> 실패 대비 — 목록 수신 후 행이 지워져 썸네일 URL이 404면 원본으로 1회 교체,
 * 원본도 없거나 실패하면 숨긴다. 새 src가 로드되면 다시 보이게 한다.
 * srcset(thumbnailSrcSet)이 있으면 실패한 후보의 반대쪽으로 한 번 더 시도한다:
 * 썸네일이 실패하면 원본, 원본 파일이 사라졌으면 썸네일(재실패 시 이미 죽은 원본을 다시 요청하지 않는다).
 */
export function thumbnailFallback(fallbackPath: string | null | undefined): {
  onError: (e: { currentTarget: HTMLImageElement }) => void
  onLoad: (e: { currentTarget: HTMLImageElement }) => void
} {
  return {
    onError: ({ currentTarget: img }) => {
      const fallback = fallbackPath ? imageUrl(fallbackPath) : ''
      if (img.hasAttribute('srcset')) {
        // srcset이 남아 있으면 src를 바꿔도 브라우저가 srcset 후보를 계속 고르므로 먼저 떼어 낸다
        img.removeAttribute('srcset')
        const srcAttr = img.getAttribute('src') ?? ''
        if (fallback && img.currentSrc === fallback && srcAttr && srcAttr !== fallback) {
          // 원본이 실패 → 썸네일이 이어서 실패해도 원본을 다시 요청하지 않도록 표시한 뒤 썸네일로 재시도
          img.dataset.origFailed = '1'
          img.setAttribute('src', srcAttr)
          return
        }
      }
      if (fallback && !img.dataset.origFailed && img.getAttribute('src') !== fallback) {
        img.src = fallback
      } else {
        img.style.visibility = 'hidden'
      }
    },
    onLoad: ({ currentTarget: img }) => {
      delete img.dataset.origFailed
      img.style.visibility = ''
    }
  }
}

/** 화면에 보이는 모델 이름 (제품명이라 번역하지 않는다) */
export const MODEL_OPTIONS: { value: string; label: string }[] = [
  { value: 'nai-diffusion-5-curated', label: 'V5 Curated' },
  { value: 'nai-diffusion-5-full', label: 'V5 Full' },
  { value: 'nai-diffusion-4-5-full', label: 'V4.5 Full' },
  { value: 'nai-diffusion-4-5-curated', label: 'V4.5 Curated' }
]
