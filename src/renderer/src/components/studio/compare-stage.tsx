import { X } from 'lucide-react'
import { useMemo } from 'react'
import { imageUrl } from '../../lib/constants'
import { useT } from '../../lib/i18n'
import { diffImageMetadata } from '../../lib/image-diff'
import { useImageMetadata } from '../../lib/use-image-metadata'
import { useStudioStore } from '../../stores/studio-store'
import { Button } from '../ui/button'

function CompareFigure({
  filePath,
  label
}: {
  filePath: string
  label: string
}): React.JSX.Element {
  return (
    <figure className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
      <figcaption className="text-center text-[12px] text-muted">{label}</figcaption>
      <img
        src={imageUrl(filePath)}
        alt={label}
        draggable={false}
        className="min-h-0 w-full flex-1 rounded-md object-contain"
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

/** 기준 이미지와 보고 있는 이미지를 나란히 두고, 서로 다른 설정과 태그만 아래에 적는다 */
export function CompareStage({
  basePath,
  currentPath
}: {
  basePath: string
  currentPath: string | null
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
      <div className="flex min-h-0 flex-1 gap-3">
        <CompareFigure filePath={basePath} label={t('ui.studioCompareBase')} />
        {other ? (
          <CompareFigure filePath={other} label={t('ui.studioCompareCurrent')} />
        ) : (
          <div className="mt-6 flex min-w-0 flex-1 items-center justify-center rounded-md border border-dashed border-line p-6 text-center text-[13px] text-muted">
            {t('ui.studioComparePickHint')}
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
