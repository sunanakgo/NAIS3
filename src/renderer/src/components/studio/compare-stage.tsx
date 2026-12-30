import { X } from 'lucide-react'
import { useMemo } from 'react'
import { imageUrl } from '../../lib/constants'
import { useT } from '../../lib/i18n'
import { diffImageMetadata } from '../../lib/image-diff'
import { useImageMetadata } from '../../lib/use-image-metadata'
import type { ImageZoom } from '../../lib/use-image-zoom'
import { useStudioStore } from '../../stores/studio-store'
import { Button } from '../ui/button'
import { ZoomableImage } from './zoomable-image'

function CompareFigure({
  filePath,
  label,
  zoom,
  primary
}: {
  filePath: string
  label: string
  zoom: ImageZoom
  primary: boolean
}): React.JSX.Element {
  return (
    <figure className="flex min-h-0 min-w-0 flex-col gap-1.5">
      <figcaption className="text-center text-[12px] text-muted">{label}</figcaption>
      <ZoomableImage
        src={imageUrl(filePath)}
        alt={label}
        zoom={zoom}
        primary={primary}
        className="w-full flex-1 overflow-hidden rounded-md"
      />
    </figure>
  )
}

function TagList({
  label,
  tags,
  sign
}: {
  label: string
  tags: string[]
  sign: '+' | '−'
}): React.JSX.Element | null {
  if (tags.length === 0) return null
  return (
    <div className="flex min-w-0 gap-2">
      <dt className="w-24 shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-wrap gap-1">
        {tags.map((tag) => (
          <span
            key={tag}
            className={
              sign === '+'
                ? 'rounded bg-accent-soft px-1.5 text-accent-ink'
                : 'rounded bg-surface-2 px-1.5 text-muted'
            }
          >
            {sign}
            {tag}
          </span>
        ))}
      </dd>
    </div>
  )
}

/** 기준 이미지와 보고 있는 이미지를 나란히 두고, 서로 다른 설정과 태그만 아래에 적는다. 확대는 둘이 함께 */
export function CompareStage({
  basePath,
  currentPath,
  zoom
}: {
  basePath: string
  currentPath: string | null
  zoom: ImageZoom
}): React.JSX.Element {
  const t = useT()
  const setComparePath = useStudioStore((s) => s.setComparePath)
  const other = currentPath && currentPath !== basePath ? currentPath : null
  const metaA = useImageMetadata(basePath)
  const metaB = useImageMetadata(other)
  const diff = useMemo(
    () => (metaA && metaB ? diffImageMetadata(metaA, metaB) : null),
    [metaA, metaB]
  )
  const same = diff && diff.rows.length + diff.added.length + diff.removed.length === 0

  return (
    <div className="flex h-full w-full flex-col gap-2 pt-1">
      <div className="grid min-h-0 flex-1 grid-cols-[1fr_auto_1fr] grid-rows-1 gap-x-1.5">
        <CompareFigure
          filePath={basePath}
          label={t('ui.studioCompareBase')}
          zoom={zoom}
          primary={!other}
        />
        <div role="separator" aria-orientation="vertical" className="w-px bg-line" />
        {other ? (
          <CompareFigure
            filePath={other}
            label={t('ui.studioCompareCurrent')}
            zoom={zoom}
            primary
          />
        ) : (
          <div className="flex min-w-0 overflow-y-auto px-3 text-center text-[13px] text-muted">
            <p className="m-auto wrap-anywhere">{t('ui.studioComparePickHint')}</p>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-start gap-2 rounded-md bg-paper p-2.5 text-[12px]">
        <div role="status" className="max-h-28 min-w-0 flex-1 overflow-y-auto">
          {!other ? (
            <p className="text-muted">{t('ui.studioComparePickHint')}</p>
          ) : metaA === null || metaB === null ? (
            <p className="text-muted">{t('ui.studioCompareNoMetadata')}</p>
          ) : same ? (
            <p className="text-muted">{t('ui.studioCompareSame')}</p>
          ) : (
            diff && (
              <dl className="flex flex-col gap-1">
                {diff.rows.map((row) => (
                  <div key={row.key} className="flex min-w-0 gap-2">
                    <dt className="w-24 shrink-0 text-muted">
                      {typeof row.label === 'string' ? t(row.label) : row.label.text}
                    </dt>
                    <dd className="min-w-0 break-words tabular-nums">
                      {row.a} → <strong className="font-medium">{row.b}</strong>
                    </dd>
                  </div>
                ))}
                <TagList label={t('ui.studioCompareAdded')} tags={diff.added} sign="+" />
                <TagList label={t('ui.studioCompareRemoved')} tags={diff.removed} sign="−" />
              </dl>
            )
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0 px-2 text-[12px]"
          onClick={() => setComparePath(null)}
        >
          <X size={13} aria-hidden /> {t('ui.studioCompareEnd')}
        </Button>
      </div>
    </div>
  )
}
