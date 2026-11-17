// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The left sidebar's slot: the normal sidebar and, while Settings is open,
// the Settings menu. Both stay mounted side by side and slide, so leaving
// Settings shows the sidebar exactly as it was. The one out of view is inert.
// Collapsible (Ctrl+B) and resizable: drag its right edge, double-click to
// reset; the width is remembered on this PC.

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Sidebar } from './Sidebar'
import { SettingsMenu } from './settings/SettingsMenu'

const SIDEBAR_DEFAULT = 252
const SIDEBAR_MIN = 208
const SIDEBAR_MAX = 380
const WIDTH_KEY = 'studio.sidebarWidth'

function clampWidth(w: number): number {
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)))
}

function readWidth(): number {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY))
    return Number.isFinite(v) && v > 0 ? clampWidth(v) : SIDEBAR_DEFAULT
  } catch {
    return SIDEBAR_DEFAULT
  }
}

export function SidebarSlot() {
  const settings = useApp((s) => s.view === 'settings')
  const open = useApp((s) => s.sidebarOpen)
  const [width, setWidth] = useState(readWidth)
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ x: number; w: number } | null>(null)

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      // per-viewer convenience only
    }
  }, [width])

  const onDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = { x: e.clientX, w: width }
      setDragging(true)
    },
    [width]
  )
  const onMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return
    setWidth(clampWidth(start.current.w + e.clientX - start.current.x))
  }, [])
  const onUp = useCallback(() => {
    start.current = null
    setDragging(false)
  }, [])

  return (
    <div
      className={cn(
        'relative shrink-0 overflow-hidden border-r border-border',
        !dragging && 'transition-[width] duration-200 ease-out motion-reduce:transition-none',
        !open && 'border-r-0'
      )}
      style={{ width: open ? width : 0 }}
      data-sidebar-slot={settings ? 'settings' : 'main'}
    >
      <div
        className="flex h-full transition-transform duration-200 ease-out motion-reduce:transition-none"
        style={{ width: width * 2, transform: settings ? `translateX(-${width}px)` : undefined }}
      >
        <div
          className="h-full shrink-0"
          style={{ width }}
          inert={settings || !open}
          data-main-sidebar
        >
          <Sidebar />
        </div>
        <div
          className="h-full shrink-0"
          style={{ width }}
          inert={!settings || !open}
          data-settings-sidebar
        >
          <SettingsMenu />
        </div>
      </div>
      {open && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the sidebar"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') setWidth((w) => clampWidth(w - 16))
            else if (e.key === 'ArrowRight') setWidth((w) => clampWidth(w + 16))
            else return
            e.preventDefault()
          }}
          className={cn(
            'absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize transition-colors hover:bg-primary/25 focus-visible:bg-primary/30 focus-visible:outline-none',
            dragging && 'bg-primary/30'
          )}
          data-sidebar-resize
        />
      )}
    </div>
  )
}
