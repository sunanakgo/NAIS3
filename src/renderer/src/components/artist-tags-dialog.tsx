import { Copy, ImageOff, Loader2, Palette } from 'lucide-react'
import { useState } from 'react'
import type { ArtistTag } from '@shared/types'
import { useArtistTagsStore } from '../stores/artist-tags-store'
import { toast } from '../stores/toast-store'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'

/** 유사도 표시 — 10% 이상은 정수, 미만은 소수 한 자리 (낮은 점수끼리 구분되게) */
function formatScore(score: number): string {
  const pct = score * 100
  return pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`
}

function defaultExcluded(tags: ArtistTag[]): Set<string> {
  return new Set(tags.filter((tag) => tag.score <= 0.1).map((tag) => tag.label))
}

/**
 * 작가 태그 분석 팝업 — 좌: 이미지 / 우: artist: 태그 칩 목록(클릭 = 제외/포함).
 * 선택된 태그만 하단 텍스트로 모아 복사한다.
 */
export function ArtistTagsDialog(): React.JSX.Element {
  const t = useT()
  const open = useArtistTagsStore((s) => s.open)
  const loading = useArtistTagsStore((s) => s.loading)
  const tags = useArtistTagsStore((s) => s.tags)
  const error = useArtistTagsStore((s) => s.error)
  const imageSrc = useArtistTagsStore((s) => s.imageSrc)
  const close = useArtistTagsStore((s) => s.close)

  // 기본: 유사도 10% 초과만 선택 (tags 변경 시 동기 초기화해 1프레임 깜빡임 방지)
  const [prevTags, setPrevTags] = useState<ArtistTag[]>(tags)
  const [excluded, setExcluded] = useState<Set<string>>(() => defaultExcluded(tags))
  if (tags !== prevTags) {
    setPrevTags(tags)
    setExcluded(defaultExcluded(tags))
  }
  const toggle = (label: string): void =>
    setExcluded((prev) => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })

  const selectedText = tags
    .filter((tag) => !excluded.has(tag.label))
    .map((tag) => tag.label)
    .join(', ')

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[85vh] max-w-[680px] flex-col p-0"
      >
        <DialogTitle className="border-b border-line py-3.5 pl-5 pr-12 text-[15px]">
          {t('ui.artistTagAnalysis')}{' '}
          <span className="text-[12px] font-normal text-faint">
            {t('ui.artistsWithASimilarArtStyleKaloscope')}
          </span>
        </DialogTitle>

        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-muted">
            <Loader2 size={18} className="animate-spin motion-reduce:animate-none" />
            <p className="text-[13px]">{t('ui.analyzingStyleMayTakeAFewSeconds')}</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-14 text-danger-ink">
            <ImageOff size={30} strokeWidth={1.4} />
            <p className="max-w-[80%] text-center text-[13px]">{error}</p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 gap-4 overflow-y-auto p-5">
            {/* 좌: 이미지 */}
            <div className="flex w-[42%] shrink-0 flex-col gap-3">
              <div className="flex items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-2/40">
                {imageSrc ? (
                  <img src={imageSrc} className="max-h-[300px] w-full object-contain" alt="" />
                ) : (
                  <div className="flex h-40 items-center justify-center text-faint">
                    <ImageOff size={28} strokeWidth={1.3} />
                  </div>
                )}
              </div>
            </div>

            {/* 우: 태그 칩 + 선택 결과 */}
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {/* 한 줄에 하나씩 — 이름 길이와 무관하게 정렬이 흐트러지지 않게 */}
              <div className="flex min-h-0 flex-col gap-1 overflow-y-auto">
                {tags.length === 0 ? (
                  <p className="py-8 text-center text-[12.5px] text-muted">
                    {t('ui.noArtistTagsFound')}
                  </p>
                ) : (
                  tags.map((tag) => {
                    const off = excluded.has(tag.label)
                    return (
                      <button
                        key={tag.label}
                        type="button"
                        aria-pressed={!off}
                        onClick={() => toggle(tag.label)}
                        title={off ? t('ui.clickToInclude') : t('ui.clickToExclude')}
                        className={cn(
                          'flex w-full shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40',
                          off
                            ? 'border-line text-faint hover:text-muted'
                            : 'border-accent/50 bg-accent/10 text-ink'
                        )}
                      >
                        <Palette
                          size={11}
                          className={cn('shrink-0', off ? 'text-faint' : 'text-accent-ink')}
                        />
                        <span className="min-w-0 flex-1 truncate text-left">{tag.label}</span>
                        <span className="shrink-0 font-mono text-[10px] text-faint">
                          {formatScore(tag.score)}
                        </span>
                      </button>
                    )
                  })
                )}
              </div>
              <div className="flex min-h-0 flex-none flex-col">
                <p className="mb-1 text-[12px] font-medium text-muted">{t('ui.selectedTags')}</p>
                <textarea
                  readOnly
                  aria-label={t('ui.selectedTags')}
                  value={selectedText}
                  placeholder={t('ui.noTagsSelected')}
                  className="block h-24 w-full resize-none overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-2/40 p-2 font-mono text-[12px] leading-relaxed text-ink outline-none placeholder:font-sans placeholder:text-muted"
                />
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
          {!loading && !error && tags.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setExcluded(excluded.size === 0 ? new Set(tags.map((tag) => tag.label)) : new Set())
              }
            >
              {excluded.size === 0 ? t('ui.deselectAll') : t('ui.selectAll')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={close}>
              {t('ui.close')}
            </Button>
            <Button
              variant="accent"
              className="gap-1.5"
              disabled={!selectedText}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(selectedText)
                  toast(t('ui.artistTagsCopied'), 'success')
                } catch {
                  toast(t('ui.copyFailed'), 'error')
                }
              }}
            >
              <Copy size={13} /> {t('ui.copy')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
