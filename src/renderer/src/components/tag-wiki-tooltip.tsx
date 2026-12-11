import { ExternalLink, Languages, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../lib/utils'
import { useT } from '../lib/i18n'
import type { MessageId } from '@shared/i18n'
import type { DanbooruErrorCode, DanbooruWikiResult } from '@shared/danbooru-wiki'

/**
 * 프롬프트 태그 위에 마우스를 올리면 뜨는 단부루 위키 요약.
 * 요청·캐시·간격 조절은 메인 프로세스(danbooru.ts)가 맡는다.
 */

const TYPE_COLORS: Record<string, string> = {
  artist: 'text-tag-artist',
  character: 'text-tag-character',
  copyright: 'text-tag-copyright',
  meta: 'text-tag-meta'
}

const ERROR_MESSAGES: Record<DanbooruErrorCode, MessageId> = {
  noAccount: 'ui.danbooruWikiErrorNoAccount',
  userNotFound: 'ui.danbooruConnectErrorUserNotFound',
  unauthorized: 'ui.danbooruWikiErrorUnauthorized',
  challenge: 'ui.danbooruWikiErrorChallenge',
  rateLimited: 'ui.danbooruWikiErrorRateLimited',
  network: 'ui.danbooruWikiErrorNetwork',
  http: 'ui.danbooruWikiErrorHttp'
}

const WIDTH = 340
const MARGIN = 8

function formatCount(count: number): string {
  return count.toLocaleString()
}

export function TagWikiTooltip({
  tag,
  anchor,
  onPointerEnter,
  onPointerLeave
}: {
  tag: string
  /** 마우스 위치 (화면 좌표) — 그 아래에 띄우고, 자리가 없으면 위로 */
  anchor: { x: number; y: number }
  onPointerEnter: () => void
  onPointerLeave: () => void
}): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [loadedResult, setLoadedResult] = useState<{
    reload: number
    result: DanbooruWikiResult
  } | null>(null)
  const [showOriginal, setShowOriginal] = useState(false)
  const [reload, setReload] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  // 다시 불러오는 동안은 이전 결과 대신 로딩을 보인다 (태그가 바뀌면 부모가 key로 새로 만든다)
  const result = loadedResult?.reload === reload ? loadedResult.result : null

  useEffect(() => {
    let alive = true
    window.nais
      .invoke('danbooru:wiki', { tag, refresh: reload > 0 })
      .then((next) => {
        if (alive) setLoadedResult({ reload, result: next })
      })
      .catch(() => {
        if (alive) setLoadedResult({ reload, result: { error: 'network' } })
      })
    return () => {
      alive = false
    }
  }, [tag, reload])

  // 내용 높이가 정해진 뒤 화면 안으로 들인다
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 0
    const left = Math.max(MARGIN, Math.min(anchor.x - 24, window.innerWidth - WIDTH - MARGIN))
    const below = anchor.y + 18
    const top =
      below + height + MARGIN > window.innerHeight
        ? Math.max(MARGIN, anchor.y - 10 - height)
        : below
    setPos({ left, top })
  }, [anchor.x, anchor.y, result, showOriginal])

  if (result && 'unknown' in result) return <></>

  const info = result && 'info' in result ? result.info : null
  const error = result && 'error' in result ? result : null
  const text = info ? (!showOriginal && info.translated) || info.summary : ''

  return createPortal(
    <div
      ref={ref}
      data-tag-wiki-tooltip
      role="tooltip"
      className="fixed z-50 overflow-hidden rounded-md border border-line bg-surface text-[12px] text-ink shadow-xl"
      style={{
        width: WIDTH,
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        pointerEvents: 'auto'
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="flex items-center gap-2 border-b border-line px-2.5 py-1.5">
        <span
          className={cn(
            'min-w-0 flex-1 truncate font-mono font-medium',
            info?.category ? TYPE_COLORS[info.category] : undefined
          )}
          title={info?.tag ?? tag}
        >
          {(info?.tag ?? tag).replace(/_/g, ' ')}
        </span>
        {info?.postCount != null && (
          <span className="shrink-0 font-mono text-[10.5px] text-faint">
            {formatCount(info.postCount)}
          </span>
        )}
        {info?.translated && (
          <button
            className={cn(
              'grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink',
              showOriginal && 'bg-surface-2 text-ink'
            )}
            title={t('ui.danbooruWikiShowOriginal')}
            aria-pressed={showOriginal}
            onClick={() => setShowOriginal((value) => !value)}
          >
            <Languages size={12} />
          </button>
        )}
        <button
          className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink disabled:opacity-40"
          title={t('ui.danbooruWikiRefresh')}
          disabled={!result}
          onClick={() => setReload((value) => value + 1)}
        >
          <RefreshCw size={12} />
        </button>
        <a
          className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-ink"
          href={info?.url ?? `https://danbooru.donmai.us/wiki_pages/${encodeURIComponent(tag)}`}
          target="_blank"
          rel="noreferrer"
          title={t('ui.danbooruWikiOpen')}
        >
          <ExternalLink size={12} />
        </a>
      </div>

      <div className="max-h-64 overflow-y-auto px-2.5 py-2 leading-relaxed">
        {!result && (
          <div className="flex items-center gap-1.5 text-muted">
            <Loader2 size={12} className="animate-spin" />
            {t('ui.danbooruWikiLoading')}
          </div>
        )}
        {info?.aliasedFrom && (
          <div className="mb-1 font-mono text-[11px] text-faint">
            {t('ui.danbooruWikiAliasedFrom', info.aliasedFrom.replace(/_/g, ' '))}
          </div>
        )}
        {info &&
          (text ? (
            <p className="whitespace-pre-line break-words">{text}</p>
          ) : (
            <p className="text-muted">{t('ui.danbooruWikiEmpty')}</p>
          ))}
        {info?.translationFailed && (
          <p className="mt-1 text-[11px] text-faint">{t('ui.danbooruWikiTranslateFailed')}</p>
        )}
        {info && info.otherNames.length > 0 && (
          <p className="mt-1.5 truncate text-[11px] text-faint" title={info.otherNames.join(', ')}>
            {info.otherNames.join(', ')}
          </p>
        )}
        {error && (
          <p className="text-danger-ink">
            {error.error === 'http'
              ? t('ui.danbooruWikiErrorHttp', error.status ?? '?')
              : t(ERROR_MESSAGES[error.error])}
          </p>
        )}
        {error?.message && (
          <p className="mt-0.5 break-words font-mono text-[11px] text-faint">{error.message}</p>
        )}
      </div>
    </div>,
    document.body
  )
}
