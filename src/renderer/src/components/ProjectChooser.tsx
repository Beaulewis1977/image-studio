// "Move to project…" (a chat) and "Add to a project's images…" (an image):
// one small dialog that lists the projects, opened from any menu with
// chooseProject() (lib/project-chooser.ts). Archived projects come last.

import { FolderMinus } from 'lucide-react'
import { useChooser } from '@/lib/project-chooser'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { ProjectDot } from './brand'
import { Dialog, DialogContent, DialogHeader } from './ui/dialog'

export function ProjectChooserDialog() {
  const c = useChooser()
  const projects = useApp((s) => s.projects)
  const list = [...projects].sort(
    (a, b) => Number(!!a.archived) - Number(!!b.archived) || a.order - b.order
  )
  const pick = (id: string | null): void => {
    useChooser.setState({ open: false })
    if (id !== c.current) c.onPick(id)
  }
  return (
    <Dialog open={c.open} onOpenChange={(open) => useChooser.setState({ open })}>
      <DialogContent className="max-w-sm" data-project-chooser>
        <DialogHeader title={c.title} description={c.description} />
        <ul className="max-h-[50vh] space-y-px overflow-y-auto px-3 pt-2 pb-3">
          {list.length === 0 && (
            <li className="px-2 py-2 text-[13px] text-muted-foreground">
              No projects yet. Make one with + next to Projects in the sidebar.
            </li>
          )}
          {list.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => pick(p.id)}
                aria-current={p.id === c.current ? 'true' : undefined}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
                  p.id === c.current && 'bg-selected font-medium'
                )}
              >
                <ProjectDot color={p.color} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.archived && <span className="text-2xs text-subtle-foreground">archived</span>}
                {p.id === c.current && (
                  <span className="text-2xs text-subtle-foreground">current</span>
                )}
              </button>
            </li>
          ))}
          {c.allowNone && (
            <li className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                onClick={() => pick(null)}
                disabled={c.current === null}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted-foreground hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none disabled:opacity-50"
              >
                <FolderMinus className="size-3.5" /> No project
              </button>
            </li>
          )}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
