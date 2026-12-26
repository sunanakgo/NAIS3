import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'
import { useSlidingIndicator } from '../../lib/use-sliding-indicator'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

/**
 * 알약 세그먼트의 공통 겉모습 — 바닥은 파인 홈(그림자 없음), 선택된 칸만 도톰하게 올라온다.
 * 그림자는 팝오버·대화상자처럼 실제로 내용 위에 뜨는 것에만 쓴다.
 * 어두운 테마의 paper는 홈보다 어두워 눌려 보이므로, 그때는 ink를 옅게 얹어 밝힌다.
 */
export const SEGMENT_TRACK = 'relative rounded-full bg-surface-2'
export const SEGMENT_THUMB =
  'pointer-events-none absolute left-0 rounded-full bg-paper shadow-[0_1px_2px_rgba(0,0,0,0.14)] opacity-0 will-change-transform dark:bg-ink/[0.15] dark:shadow-none'

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  /** 아이콘·숫자만 보이는 칸의 이름 — 툴팁과 접근성 이름으로 쓴다 */
  name?: string
}

/** 몇 개 중 하나를 고르는 컨트롤. 페이지 네비게이션과 같은 알약과 미끄러지는 선택 표시를 쓴다 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  title,
  className,
  itemClassName
}: {
  value: T
  options: readonly SegmentedOption<T>[]
  onChange: (value: T) => void
  label: string
  title?: string
  className?: string
  itemClassName?: string
}): React.JSX.Element {
  const { trackRef, indicatorRef, setItem } = useSlidingIndicator<HTMLDivElement>(
    value,
    options.map((option) => option.value).join(',')
  )
  return (
    <ToggleGroup
      ref={trackRef}
      type="single"
      value={value}
      // 같은 칸을 다시 누르면 Radix가 빈 값을 준다 — 항상 하나는 골라져 있어야 한다
      onValueChange={(next) => {
        if (next) onChange(next as T)
      }}
      aria-label={label}
      title={title}
      className={cn(SEGMENT_TRACK, 'inline-flex p-0.5', className)}
    >
      <div
        ref={indicatorRef}
        aria-hidden
        className={cn(SEGMENT_THUMB, 'inset-y-0.5')}
        style={{ transformOrigin: '0 0' }}
      />
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          ref={(element) => {
            setItem(option.value, element)
          }}
          value={option.value}
          aria-label={option.name}
          title={option.name}
          className={cn(
            'relative z-10 grid h-6 place-items-center rounded-full text-[12px] font-medium text-muted hover:text-ink data-[state=on]:bg-transparent',
            itemClassName
          )}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
