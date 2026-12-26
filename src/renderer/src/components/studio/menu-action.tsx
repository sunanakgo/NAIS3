import type { LucideIcon } from 'lucide-react'
import { cn } from '../../lib/utils'

/** ⋯ 메뉴의 한 줄. 되돌릴 수 없는 동작(danger)은 선을 그어 나머지와 떼어 둔다 */
export function MenuAction({
  icon: Icon,
  label,
  danger,
  disabled,
  onSelect
}: {
  icon: LucideIcon
  label: string
  danger?: boolean
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex min-h-8 items-center gap-2 rounded px-2 text-left text-[12.5px] outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none disabled:opacity-50',
        danger ? 'mt-1 border-t border-line text-danger-ink' : 'text-ink'
      )}
    >
      <Icon size={14} aria-hidden className={cn('shrink-0', !danger && 'text-muted')} />
      {label}
    </button>
  )
}
