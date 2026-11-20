// The style preset editor (one dialog for the whole window, opened with
// editPreset()): name, the snippet and where it goes, global or a project's,
// and, when made from the composer, whether to keep the current options.

import { useState } from 'react'
import type { PresetDraft } from '@/lib/presets'
import { savePreset, usePresetEditor } from '@/lib/presets'
import { useApp } from '@/lib/store'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from './ui/dialog'
import { Input, Textarea } from './ui/input'
import { Segmented } from './ui/segmented'

function Form({ draft }: { draft: PresetDraft }) {
  const projects = useApp((s) => s.projects)
  const [name, setName] = useState(draft.name)
  const [text, setText] = useState(draft.text)
  const [position, setPosition] = useState(draft.position)
  const [projectId, setProjectId] = useState<string | null>(draft.projectId)
  const [keepOptions, setKeepOptions] = useState(!!draft.options || !!draft.current)
  const [busy, setBusy] = useState(false)
  const project = projects.find((p) => p.id === (draft.projectId ?? projectId))
  const options = keepOptions ? (draft.current ?? draft.options) : undefined
  const close = (): void => usePresetEditor.setState({ draft: null })
  const ok = !!name.trim() && (!!text.trim() || !!options)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok || busy) return
        setBusy(true)
        void savePreset({
          ...(draft.id ? { id: draft.id } : {}),
          name,
          text,
          position,
          projectId,
          ...(options ? { options } : {})
        }).then((saved) => {
          setBusy(false)
          if (saved) close()
        })
      }}
    >
      <div className="space-y-3 px-5 py-3 text-[13px]">
        <label className="block">
          <span className="mb-1 block font-medium">Name</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="e.g. Product photo"
            autoFocus
            aria-label="Preset name"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Text added to your message</span>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={10_000}
            placeholder="e.g. studio lighting, white background, sharp focus"
            aria-label="Preset text"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium">Goes</span>
          <Segmented
            ariaLabel="Where the text goes"
            value={position}
            onChange={setPosition}
            options={[
              { value: 'before', label: 'Before your words' },
              { value: 'after', label: 'After your words' }
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium">For</span>
          <Segmented
            ariaLabel="Who can use it"
            value={projectId ? 'project' : 'global'}
            onChange={(v) => setProjectId(v === 'project' ? (project?.id ?? null) : null)}
            options={[
              { value: 'global', label: 'Every chat' },
              ...(project ? [{ value: 'project' as const, label: `“${project.name}” only` }] : [])
            ]}
          />
        </div>
        {(draft.current || draft.options) && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={keepOptions}
              onCheckedChange={(v) => setKeepOptions(v === true)}
              aria-label="Also set the options"
            />
            {draft.current
              ? 'Also set the current options (mode, models, size, quality, count…)'
              : 'Also set its saved options'}
          </label>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ok || busy}>
          {draft.id ? 'Save' : 'Make preset'}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function PresetEditorDialog() {
  const draft = usePresetEditor((s) => s.draft)
  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && usePresetEditor.setState({ draft: null })}>
      <DialogContent className="max-w-md" data-preset-editor>
        <DialogHeader
          title={draft?.id ? 'Edit preset' : 'New style preset'}
          description="A preset adds its text to your message and can set options. Pick it with Style in the composer."
        />
        {draft && <Form key={draft.id ?? 'new'} draft={draft} />}
      </DialogContent>
    </Dialog>
  )
}
