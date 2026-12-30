import type { MessageId } from '@shared/i18n'
import type { ImageMetadata } from '@shared/types'

export interface ImageDiffRow {
  key: string
  /** 번역 id 또는 그대로 쓰는 고유 이름(CFG, Rescale) */
  label: MessageId | { text: string }
  a: string
  b: string
}

export interface ImageDiff {
  rows: ImageDiffRow[]
  /** a에는 없고 b에만 있는 태그 */
  added: string[]
  /** a에만 있는 태그 */
  removed: string[]
}

const show = (value: unknown): string => (value === undefined || value === '' ? '—' : String(value))

const FIELDS: { key: string; label: ImageDiffRow['label']; get: (m: ImageMetadata) => unknown }[] =
  [
    { key: 'model', label: 'ui.model', get: (m) => m.modelId ?? m.model },
    {
      key: 'resolution',
      label: 'ui.resolution',
      get: (m) => (m.width && m.height ? `${m.width}×${m.height}` : undefined)
    },
    { key: 'seed', label: 'ui.seed', get: (m) => m.seed },
    { key: 'steps', label: 'ui.steps', get: (m) => m.steps },
    { key: 'cfgScale', label: { text: 'CFG' }, get: (m) => m.cfgScale },
    { key: 'cfgRescale', label: { text: 'Rescale' }, get: (m) => m.cfgRescale },
    { key: 'sampler', label: 'ui.sampler', get: (m) => m.sampler },
    { key: 'noiseSchedule', label: 'ui.noiseSchedule', get: (m) => m.noiseSchedule }
  ]

/** 쉼표·줄바꿈으로 나눈 태그. 순서가 바뀐 것만으로는 다르다고 보지 않는다 */
function promptTags(meta: ImageMetadata): string[] {
  return [meta.prompt, ...(meta.characterPrompts ?? []).map((c) => c.prompt)]
    .join('\n')
    .split(/[,\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean)
}

/** 두 이미지의 설정·프롬프트에서 다른 것만 뽑는다 (같은 값은 화면에 늘어놓지 않는다) */
export function diffImageMetadata(a: ImageMetadata, b: ImageMetadata): ImageDiff {
  const rows = FIELDS.flatMap(({ key, label, get }): ImageDiffRow[] => {
    const left = show(get(a))
    const right = show(get(b))
    return left === right ? [] : [{ key, label, a: left, b: right }]
  })
  const tagsA = new Set(promptTags(a))
  const tagsB = new Set(promptTags(b))
  return {
    rows,
    added: [...tagsB].filter((tag) => !tagsA.has(tag)),
    removed: [...tagsA].filter((tag) => !tagsB.has(tag))
  }
}
