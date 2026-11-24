// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { ArrowLeft, ArrowRight, PanelLeft, Search } from 'lucide-react'
import type { ReactNode } from 'react'
import { navigate, useNavTargets } from '@/lib/navigation'
import { useApp } from '@/lib/store'
import { cn, MOD } from '@/lib/utils'
import { StudioMark } from './brand'
import { Kbd } from './ui/kbd'
import { Tooltip } from './ui/tooltip'

/** Back or Forward: disabled when there's nowhere to go; the tooltip says where it leads. */
function NavButton({ dir, target, icon }: { dir: -1 | 1; target: string | null; icon: ReactNode }) {
  const name = dir === -1 ? 'Back' : 'Forward'
  return (
    <Tooltip
      content={target ? `${name} to ${target}` : `${name} (nowhere to go)`}
      shortcut={dir === -1 ? 'Alt+←' : 'Alt+→'}
    >
      <span className="no-drag inline-flex">
        <button
          type="button"
          onClick={() => navigate(dir)}
          disabled={!target}
          aria-label={name}
          data-nav-target={target ?? undefined}
          className={cn(
            'rounded-md p-1.5 text-muted-foreground transition-colors',
            target ? 'hover:bg-hover hover:text-foreground' : 'pointer-events-none opacity-40'
          )}
        >
          {icon}
        </button>
      </span>
    </Tooltip>
  )
}

export function TitleBar() {
  const nav = useNavTargets()
  const set = useApp((s) => s.set)
  const sidebarOpen = useApp((s) => s.sidebarOpen)
  const info = useApp((s) => s.info)
  return (
    <header className="titlebar drag relative flex h-11 shrink-0 items-center gap-2 border-b border-border bg-chrome pl-3">
      <div className="flex items-center gap-2">
        <StudioMark className="size-5" />
        <span className="text-[13px] font-semibold tracking-[-0.01em]">Image Studio</span>
        {info?.fixtures && (
          <Tooltip content="Sample data and a fake OpenAI server: nothing is real and nothing is charged.">
            <span className="no-drag rounded bg-accent-soft px-1.5 py-px text-[10px] font-medium text-accent-text">
              fixtures
            </span>
          </Tooltip>
        )}
      </div>
      <Tooltip content={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} shortcut={`${MOD}+B`}>
        <button
          type="button"
          onClick={() => set({ sidebarOpen: !sidebarOpen })}
          aria-label="Toggle sidebar"
          aria-pressed={sidebarOpen}
          className="no-drag ml-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
        >
          <PanelLeft className="size-4" />
        </button>
      </Tooltip>
      <div className="-ml-1 flex items-center">
        <NavButton dir={-1} target={nav.back} icon={<ArrowLeft className="size-4" />} />
        <NavButton dir={1} target={nav.forward} icon={<ArrowRight className="size-4" />} />
      </div>

      {/* Centred on its own: a full-width wrapper would inherit the drag region. */}
      <button
        type="button"
        onClick={() => set({ paletteOpen: true })}
        className="no-drag absolute inset-x-0 mx-auto flex h-7 w-[min(440px,40vw)] items-center gap-2 rounded-md border border-border bg-background/70 px-2.5 text-[12.5px] text-subtle-foreground shadow-xs transition-colors hover:border-border-strong hover:text-muted-foreground"
        data-palette-trigger
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-left">Search chats, projects and actions…</span>
        <Kbd>{MOD}</Kbd>
        <Kbd className="-ml-1">K</Kbd>
      </button>
    </header>
  )
}
