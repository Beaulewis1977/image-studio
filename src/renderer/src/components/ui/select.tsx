// A Radix Select in the app's style (shadcn-like), with rich items: a label,
// a hint line and a trailing badge.

import type { ComponentProps, ReactNode } from 'react'
import { Select as S } from 'radix-ui'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export const Select = S.Root
export const SelectGroup = S.Group
export const SelectValue = S.Value

export function SelectTrigger({ className, children, ...props }: ComponentProps<typeof S.Trigger>) {
  return (
    <S.Trigger
      className={cn(
        'inline-flex h-8 min-w-[180px] items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-left text-[13px] text-foreground shadow-xs outline-none transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-50 data-[placeholder]:text-subtle-foreground [&>span]:min-w-0 [&>span]:truncate',
        className
      )}
      {...props}
    >
      {children}
      <S.Icon asChild>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </S.Icon>
    </S.Trigger>
  )
}

export function SelectContent({
  className,
  children,
  position = 'popper',
  ...props
}: ComponentProps<typeof S.Content>) {
  return (
    <S.Portal>
      <S.Content
        position={position}
        sideOffset={6}
        collisionPadding={8}
        className={cn(
          'z-50 max-h-[min(420px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-xl data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          className
        )}
        {...props}
      >
        <S.Viewport className="p-1">{children}</S.Viewport>
      </S.Content>
    </S.Portal>
  )
}

export function SelectLabel({ children }: { children: ReactNode }) {
  return (
    <S.Label className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
      {children}
    </S.Label>
  )
}

export function SelectSeparator() {
  return <S.Separator className="-mx-1 my-1 h-px bg-border" />
}

export function SelectItem({
  className,
  children,
  hint,
  badge,
  ...props
}: ComponentProps<typeof S.Item> & { hint?: ReactNode; badge?: ReactNode }) {
  return (
    <S.Item
      className={cn(
        'relative flex min-h-8 items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-[13px] outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-hover',
        className
      )}
      {...props}
    >
      <span className="min-w-0 flex-1">
        <S.ItemText>{children}</S.ItemText>
        {hint && <span className="block truncate text-2xs text-muted-foreground">{hint}</span>}
      </span>
      {badge}
      <S.ItemIndicator className="absolute right-2 inline-flex">
        <Check className="size-3.5" />
      </S.ItemIndicator>
    </S.Item>
  )
}
