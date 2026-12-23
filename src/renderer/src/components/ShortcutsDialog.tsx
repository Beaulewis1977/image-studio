// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { useApp } from '@/lib/store'
import { SHORTCUTS } from '@/lib/shortcuts'
import { Dialog, DialogContent, DialogHeader } from './ui/dialog'
import { Shortcut } from './ui/kbd'

export function ShortcutsDialog() {
  const open = useApp((s) => s.shortcutsOpen)
  const set = useApp((s) => s.set)
  return (
    <Dialog open={open} onOpenChange={(o) => set({ shortcutsOpen: o })}>
      {/* Never taller than the window: the list scrolls when it doesn't fit (1.12.1). */}
      <DialogContent
        className="flex max-h-[90vh] max-w-[620px] flex-col lg:max-w-[1080px]"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader
          title="Keyboard shortcuts"
          description="Everything can be done from the keyboard."
        />
        <div
          className="min-h-0 overflow-y-auto px-5 pt-3 pb-1"
          tabIndex={0}
          role="region"
          aria-label="All shortcuts"
          data-shortcuts
        >
          <div className="columns-2 gap-x-8 lg:columns-3">
            {SHORTCUTS.map((g) => (
              <div key={g.group} className="mb-5 break-inside-avoid">
                <div className="mb-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                  {g.group}
                </div>
                <div className="space-y-1.5">
                  {g.items.map(([keys, label]) => (
                    <div
                      key={label}
                      data-shortcut
                      className="flex items-center justify-between gap-3 text-[13px]"
                    >
                      <span className="text-foreground/85">{label}</span>
                      <Shortcut keys={keys} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
