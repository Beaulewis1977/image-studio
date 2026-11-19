import type { ComponentProps } from 'react'
import { Slider as S } from 'radix-ui'
import { cn } from '@/lib/utils'

/** A slider (Radix: arrow keys, Page Up/Down, Home/End work from the keyboard). */
export function Slider({ className, ...props }: ComponentProps<typeof S.Root>) {
  return (
    <S.Root
      className={cn('relative flex h-5 w-full touch-none items-center select-none', className)}
      {...props}
    >
      <S.Track className="relative h-1 grow overflow-hidden rounded-full bg-secondary">
        <S.Range className="absolute h-full bg-primary" />
      </S.Track>
      <S.Thumb
        aria-label={props['aria-label']}
        className="block size-3.5 rounded-full border border-primary bg-background shadow focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      />
    </S.Root>
  )
}
