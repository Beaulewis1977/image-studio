// A list of style presets with Edit and Move to Trash, and New preset: the
// global ones in Settings → Style presets, a project's on its page.

import { useMemo } from 'react'
import { toast } from 'sonner'
import { Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { editPreset, trashPreset } from '@/lib/presets'
import { reloadLists, useApp } from '@/lib/store'
import { Button } from './ui/button'

/** Settings → Style presets → Add starter presets (Phase 14b): only when you press it. */
function addStarters(): void {
  api.addStarterPresets().then(
    (r) => {
      void reloadLists()
      if (r.added.length)
        toast.success(`Added ${r.added.join(', ')}`, {
          description: r.skipped.length
            ? `Not added: ${r.skipped.join(', ')} (the name is in use, or your models can’t use it).`
            : 'Change or remove them like any preset.'
        })
      else toast('Nothing to add', { description: 'You already have presets with those names.' })
    },
    (e: unknown) => toast.error('Not added', { description: errorMessage(e) })
  )
}

export function PresetList({ projectId }: { projectId: string | null }) {
  const all = useApp((s) => s.presets)
  const presets = useMemo(
    () => all.filter((p) => p.projectId === projectId).sort((a, b) => a.order - b.order),
    [all, projectId]
  )
  return (
    <div data-preset-list={projectId ?? 'global'}>
      {presets.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          No presets yet. Make one here, or with Style → Save current as preset… in the composer.
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border">
          {presets.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2" data-preset={p.id}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{p.name}</div>
                <div className="truncate text-2xs text-muted-foreground">
                  {p.text
                    ? `${p.position === 'before' ? 'Before' : 'After'}: ${p.text}`
                    : 'No text'}
                  {p.options ? ' · sets options' : ''}
                  {p.references?.length
                    ? ` · ${p.references.length} image${p.references.length === 1 ? '' : 's'}`
                    : ''}
                  {p.options?.skills?.length ? ` · pins ${p.options.skills.join(', ')}` : ''}
                </div>
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Edit ${p.name}`}
                onClick={() =>
                  editPreset({
                    id: p.id,
                    name: p.name,
                    text: p.text,
                    position: p.position,
                    projectId: p.projectId,
                    ...(p.options ? { options: p.options } : {}),
                    ...(p.references ? { references: p.references } : {}),
                    ...(p.template ? { template: p.template } : {})
                  })
                }
              >
                <Pencil />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Move ${p.name} to Trash`}
                onClick={() => trashPreset(p)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => editPreset({ name: '', text: '', position: 'after', projectId })}
        >
          <Plus /> New preset
        </Button>
        {projectId === null && (
          <Button
            size="sm"
            variant="ghost"
            onClick={addStarters}
            title="Draft, Final, Text-heavy, Cutout and Small edit, fitted to your models. Only names you don't use yet; yours are never changed."
            data-add-starters
          >
            <Sparkles /> Add starter presets
          </Button>
        )}
      </div>
    </div>
  )
}
