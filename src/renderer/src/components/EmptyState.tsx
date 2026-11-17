import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A friendly empty screen: an icon, a title, a line of text and an optional action. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className
}: {
  icon: ReactNode
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn('flex flex-col items-center justify-center px-6 py-16 text-center', className)}
      data-empty-state
    >
      <div className="mb-4 flex size-12 items-center justify-center rounded-2xl border border-border bg-surface text-muted-foreground shadow-card [&_svg]:size-5">
        {icon}
      </div>
      <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
      {children && (
        <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-muted-foreground">
          {children}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

/** A screen's header: title, a line under it, and actions on the right. */
export function ScreenHeader({
  title,
  subtitle,
  actions,
  icon
}: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  icon?: ReactNode
}) {
  return (
    <header className="flex items-start gap-3 border-b border-border px-8 pt-6 pb-4">
      {icon && <div className="mt-1 shrink-0">{icon}</div>}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[18px] font-semibold tracking-[-0.015em]">{title}</h1>
        {subtitle && <div className="mt-0.5 text-[13px] text-muted-foreground">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  )
}
