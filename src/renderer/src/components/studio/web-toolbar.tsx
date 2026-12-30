import {
  Bookmark,
  Check,
  Ellipsis,
  Globe,
  Home,
  Images,
  Languages,
  Pencil,
  Plus,
  Sparkles,
  Star,
  Trash2,
  X
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useLanguageStore, useT } from '../../lib/i18n'
import { cn } from '../../lib/utils'
import { HOME_URL, localizeQuickLink } from '../../lib/websearch-url'
import { askText } from '../../stores/dialog-store'
import { useWebSearchStore } from '../../stores/websearch-store'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '../ui/context-menu'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { MenuAction } from './menu-action'

const control =
  'inline-flex h-[28px] shrink-0 items-center justify-center gap-1.5 rounded-md px-[7px] text-[12px] text-muted outline-none transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent data-[state=open]:bg-surface-2 disabled:opacity-50'

// Use the URL parser for display only. The input keeps the full address and any unfinished query.
function webAddress(raw: string): URL | null {
  try {
    const url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

function linkIcon(host: string | undefined): typeof Globe {
  if (host === 'novelai.app') return Sparkles
  if (host === 'translate.google.com') return Languages
  if (host?.endsWith('.donmai.us')) return Images
  return Bookmark
}

interface ToolbarProps {
  navigation: ReactNode
  address: ReactNode
  zoomControls: ReactNode
  displayUrl: string
  loading: boolean
  onNavigate: (url: string) => void
  onAdd: (url?: string) => Promise<void>
}

export function StudioWebToolbar({
  navigation,
  address,
  zoomControls,
  displayUrl,
  loading,
  onNavigate,
  onAdd
}: ToolbarProps): React.JSX.Element {
  const t = useT()
  const lang = useLanguageStore((s) => s.lang)
  const zoom = useWebSearchStore((s) => s.zoom)
  const stored = useWebSearchStore((s) => s.quickLinks)
  const remove = useWebSearchStore((s) => s.removeQuickLink)
  const [more, setMore] = useState(false)
  const [editing, setEditing] = useState(false)
  const page = webAddress(displayUrl)
  const links = stored.map((link) => localizeQuickLink(link, lang))
  const saved = page ? links.findIndex((link) => webAddress(link.url)?.href === page.href) : -1
  const starLabel = t(saved < 0 ? 'ui.addPageQuickLink' : 'ui.renameQuickLink')
  const zoomLabel = t('ui.webPageZoom', Math.round(zoom * 100))

  async function rename(index: number): Promise<void> {
    const name = await askText(t('ui.renameQuickLink'), links[index].name)
    const store = useWebSearchStore.getState()
    if (name?.trim() && store.quickLinks[index] === stored[index]) {
      store.renameQuickLink(index, name.trim())
    }
  }

  return (
    <div className="@container shrink-0 border-b border-line">
      <div className="flex h-[46px] items-center gap-[3px] px-[8px] pt-[4px]">
        <div className="flex shrink-0 [&>button]:size-[30px] @max-[380px]:[&>button]:w-[24px]">
          {navigation}
        </div>
        <div className="relative mx-[3px] flex h-[34px] min-w-0 flex-1 items-center gap-[7px] overflow-hidden rounded-full border border-line bg-paper pl-[11px] pr-[3px] focus-within:border-accent">
          <Globe size={14} className="shrink-0 text-muted @max-[380px]:hidden" aria-hidden />
          <div className="relative h-full min-w-0 flex-1">
            {address}
            {page && (
              <span
                aria-hidden
                dir="ltr"
                className="pointer-events-none absolute inset-0 flex items-center overflow-hidden bg-paper text-[13px] peer-focus:hidden"
              >
                <span className="truncate font-medium text-ink">
                  {page.protocol === 'http:' && 'http://'}
                  {page.host}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted">
                  {page.href.slice(page.origin.length)}
                </span>
              </span>
            )}
          </div>
          <button
            type="button"
            className={cn(control, 'size-[26px] rounded-full p-0', saved >= 0 && 'text-accent-ink')}
            aria-label={starLabel}
            title={starLabel}
            disabled={!page}
            onClick={() => (saved >= 0 ? void rename(saved) : void onAdd(displayUrl))}
          >
            <Star size={14} fill={saved >= 0 ? 'currentColor' : 'none'} aria-hidden />
          </button>
          {loading && (
            <span
              role="progressbar"
              aria-label={t('ui.loading')}
              className="absolute inset-x-0 bottom-0 h-[2px] overflow-hidden"
            >
              <span className="block h-full w-1/3 animate-[web-loading_1.2s_ease-in-out_infinite] bg-accent motion-reduce:w-full motion-reduce:animate-none" />
            </span>
          )}
        </div>
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                control,
                'tabular-nums',
                zoom !== 1 && 'bg-accent-soft text-accent-ink'
              )}
              title={zoomLabel}
              aria-label={zoomLabel}
            >
              {Math.round(zoom * 100)}%
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" aria-label={zoomLabel} className="p-1">
            {zoomControls}
          </PopoverContent>
        </Popover>
        <Popover open={more} onOpenChange={setMore}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={control}
              title={t('ui.studioMoreActions')}
              aria-label={t('ui.studioMoreActions')}
            >
              <Ellipsis size={16} aria-hidden />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="flex min-w-40 flex-col p-1"
            aria-label={t('ui.studioMoreActions')}
          >
            <MenuAction
              icon={Home}
              label={t('ui.homeDanbooru')}
              disabled={window.nais.runtime === 'browser'}
              onSelect={() => {
                setMore(false)
                onNavigate(HOME_URL)
              }}
            />
            <MenuAction
              icon={editing ? Check : Pencil}
              label={t(editing ? 'ui.done' : 'ui.editQuickLinks')}
              disabled={!links.length && !editing}
              onSelect={() => {
                setMore(false)
                setEditing(!editing)
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      <div className="flex h-[36px] items-center gap-[4px] px-[9px] pb-[4px]">
        <div className="no-scrollbar flex min-w-0 items-center gap-[3px] overflow-x-auto">
          {links.map((link, i) => {
            const Icon = editing ? Pencil : linkIcon(webAddress(link.url)?.hostname)
            return (
              <span key={`${link.url}-${i}`} className="flex shrink-0 items-center">
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      title={link.url}
                      aria-current={i === saved ? 'page' : undefined}
                      aria-label={editing ? `${t('ui.renameQuickLink')} ${link.name}` : link.name}
                      className={cn(
                        control,
                        'max-w-[200px]',
                        i === saved && 'bg-accent-soft text-accent-ink'
                      )}
                      onClick={() => (editing ? void rename(i) : onNavigate(link.url))}
                    >
                      <Icon size={13} className="shrink-0" aria-hidden />
                      <span className="truncate">{link.name}</span>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => void rename(i)}>
                      <Pencil size={14} />
                      {t('ui.rename')}
                    </ContextMenuItem>
                    <ContextMenuItem danger onSelect={() => remove(i)}>
                      <Trash2 size={14} />
                      {t('ui.delete')}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                {editing && (
                  <button
                    type="button"
                    className={cn(control, 'text-danger-ink')}
                    aria-label={`${t('ui.delete')} ${link.name}`}
                    onClick={() => remove(i)}
                  >
                    <X size={14} aria-hidden />
                  </button>
                )}
              </span>
            )
          })}
        </div>
        {editing ? (
          <button
            type="button"
            className={cn(control, 'text-accent-ink')}
            onClick={() => setEditing(false)}
          >
            <Check size={14} />
            {t('ui.done')}
          </button>
        ) : (
          <button
            type="button"
            className={control}
            title={t('ui.addQuickLink')}
            aria-label={t('ui.addQuickLink')}
            onClick={() => void onAdd()}
          >
            <Plus size={15} aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}
