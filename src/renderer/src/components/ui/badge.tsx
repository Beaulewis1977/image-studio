// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import type { HTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex max-w-full items-center gap-1 rounded-[5px] border px-1.5 text-2xs font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'h-5 border-border bg-background text-muted-foreground',
        muted: 'h-5 border-transparent bg-secondary text-muted-foreground',
        warning: 'h-5 border-warning/25 bg-warning-soft text-warning',
        success: 'h-5 border-success/25 bg-success-soft text-success',
        accent: 'h-5 border-primary/25 bg-accent-soft text-accent-text',
        destructive: 'h-5 border-destructive/25 bg-destructive/10 text-destructive'
      }
    },
    defaultVariants: { variant: 'default' }
  }
)

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />
}
