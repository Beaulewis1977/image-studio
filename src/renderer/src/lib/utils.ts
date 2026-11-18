// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

export const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
export const MOD = isMac ? '⌘' : 'Ctrl'

export function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
