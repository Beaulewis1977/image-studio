// Settings → Skills (Phase 14a): the built-in image skills and yours. Turn any
// off, View one, Duplicate to edit (a built-in is turned off so there aren't
// two near-identical skills), write your own, Edit or Delete yours (to the
// Trash). Skills are text only: they can't change models, settings or budgets.

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { BookOpen, Copy, Eye, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  inputProblem,
  SKILL_BODY_MAX,
  SKILL_DESCRIPTION_MAX,
  type SkillInfo,
  type SkillInput,
  type SkillsList
} from '@shared/skills'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { Input, Textarea } from '../ui/input'

type Editing = { mode: 'new' | 'edit'; skill: SkillInput } | null

function SkillForm({
  editing,
  onClose,
  onSaved
}: {
  editing: NonNullable<Editing>
  onClose: () => void
  onSaved: () => void
}) {
  const [s, setS] = useState<SkillInput>(editing.skill)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = inputProblem(s)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (problem || busy) {
          setError(problem)
          return
        }
        setBusy(true)
        void api.saveSkill(s, editing.mode).then(
          () => {
            setBusy(false)
            toast.success(editing.mode === 'new' ? `Skill “${s.name}” added` : 'Skill saved')
            onSaved()
          },
          (err: unknown) => {
            setBusy(false)
            setError(errorMessage(err))
          }
        )
      }}
    >
      <div className="space-y-3 px-5 py-3 text-[13px]">
        <label className="block">
          <span className="mb-1 block font-medium">Name</span>
          <Input
            value={s.name}
            onChange={(e) => setS({ ...s, name: e.target.value.toLowerCase() })}
            maxLength={64}
            placeholder="e.g. my-card-style"
            disabled={editing.mode === 'edit'}
            aria-label="Skill name"
            autoFocus={editing.mode === 'new'}
          />
          <span className="mt-1 block text-2xs text-muted-foreground">
            Lowercase letters, digits and single hyphens. It can’t be changed later.
          </span>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Description</span>
          <Textarea
            value={s.description}
            onChange={(e) => setS({ ...s, description: e.target.value.replace(/[\r\n]+/g, ' ') })}
            maxLength={SKILL_DESCRIPTION_MAX}
            rows={2}
            placeholder="What it’s for and when to use it (the chat model reads this to decide)."
            aria-label="Skill description"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Version (optional)</span>
          <Input
            value={s.version ?? ''}
            onChange={(e) => setS({ ...s, version: e.target.value })}
            maxLength={20}
            placeholder="1.0"
            aria-label="Skill version"
            className="w-[120px]"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Instructions</span>
          <Textarea
            value={s.body}
            onChange={(e) => setS({ ...s, body: e.target.value })}
            maxLength={SKILL_BODY_MAX}
            rows={12}
            className="font-mono text-xs"
            placeholder={'# My card style\n\n- …'}
            aria-label="Skill instructions"
          />
          <span className="mt-1 block text-2xs text-muted-foreground">
            Markdown, at most {SKILL_BODY_MAX.toLocaleString('en-US')} characters (
            {s.body.length.toLocaleString('en-US')} now).
          </span>
        </label>
        {error && (
          <p role="alert" className="text-xs text-destructive" data-skill-error>
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}

export function SkillsSettings() {
  const [list, setList] = useState<SkillsList | null>(null)
  const [viewing, setViewing] = useState<SkillInfo | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const reload = useCallback(() => {
    void api
      .listSkills()
      .then(setList, (err: unknown) =>
        toast.error('Skills couldn’t be read', { description: errorMessage(err) })
      )
  }, [])
  // Read again when the turned-off list changes (a reset on this page too).
  const off = useApp((st) => st.settings?.skills?.off.join(',') ?? '')
  useEffect(reload, [reload, off])
  const act = (p: Promise<unknown>, done?: string): void => {
    void p.then(
      () => {
        if (done) toast.success(done)
        reload()
      },
      (err: unknown) => toast.error('That didn’t work', { description: errorMessage(err) })
    )
  }
  if (!list) return <p className="text-[13px] text-muted-foreground">Reading skills…</p>
  return (
    <div data-skills-settings>
      <ul className="divide-y divide-border/60 rounded-lg border border-border">
        {list.skills.map((s) => (
          <li key={s.name} className="flex items-start gap-3 px-3 py-2" data-skill={s.name}>
            <Checkbox
              className="mt-0.5"
              checked={s.enabled}
              onCheckedChange={(v) => act(api.setSkillEnabled(s.name, v === true))}
              aria-label={`Use ${s.name}`}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 text-2xs font-normal text-muted-foreground">
                  {s.builtin ? 'Built-in' : 'Yours'}
                  {s.version ? ` · v${s.version}` : ''}
                </span>
              </div>
              <div className="line-clamp-2 text-2xs text-muted-foreground">{s.description}</div>
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`View ${s.name}`}
              onClick={() => setViewing(s)}
            >
              <Eye />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Duplicate ${s.name}`}
              title={s.builtin ? 'Duplicate to edit (turns the built-in off)' : 'Duplicate'}
              onClick={() =>
                act(
                  api.duplicateSkill(s.name),
                  s.builtin ? `Copied as yours; ${s.name} is turned off` : 'Copied'
                )
              }
            >
              <Copy />
            </Button>
            {!s.builtin && (
              <>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Edit ${s.name}`}
                  onClick={() =>
                    setEditing({
                      mode: 'edit',
                      skill: {
                        name: s.name,
                        description: s.description,
                        ...(s.version ? { version: s.version } : {}),
                        body: s.body
                      }
                    })
                  }
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Move ${s.name} to Trash`}
                  onClick={() => act(api.trashSkill(s.name), `${s.name} moved to the Trash`)}
                >
                  <Trash2 />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {list.problems.length > 0 && (
        <ul
          className="mt-2 space-y-1 text-2xs text-amber-600 dark:text-amber-400"
          data-skill-problems
        >
          {list.problems.map((p) => (
            <li key={p.name}>
              {p.name}: {p.problem} (not used)
            </li>
          ))}
        </ul>
      )}
      <Button
        size="sm"
        variant="secondary"
        className="mt-2"
        onClick={() =>
          setEditing({
            mode: 'new',
            skill: { name: '', description: '', version: '1.0', body: '' }
          })
        }
      >
        <Plus /> New skill
      </Button>
      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        {viewing && (
          <DialogContent className="max-w-2xl" aria-label={`Skill ${viewing.name}`}>
            <DialogHeader
              title={
                <span className="flex items-center gap-2">
                  <BookOpen className="size-4" /> {viewing.name}
                </span>
              }
              description={viewing.description}
            />
            <pre
              className="max-h-[60vh] overflow-auto whitespace-pre-wrap px-5 py-3 font-mono text-xs"
              data-skill-body
            >
              {viewing.body}
            </pre>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setViewing(null)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {editing && (
          <DialogContent className="max-w-2xl" aria-label="Skill editor">
            <DialogHeader
              title={editing.mode === 'new' ? 'New skill' : `Edit ${editing.skill.name}`}
            />
            <SkillForm
              editing={editing}
              onClose={() => setEditing(null)}
              onSaved={() => {
                setEditing(null)
                reload()
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}

/** Settings → Chat model → Preview instructions (free; nothing is sent). */
export function PreviewInstructions({ projects }: { projects: { id: string; name: string }[] }) {
  const [projectId, setProjectId] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  return (
    <div data-preview-instructions>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 rounded-md border border-border bg-background px-2 text-[13px]"
          value={projectId ?? ''}
          onChange={(e) => setProjectId(e.target.value || null)}
          aria-label="Preview for project"
        >
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void api
              .previewInstructions(projectId)
              .then(setText, (err: unknown) =>
                toast.error('The preview couldn’t be made', { description: errorMessage(err) })
              )
          }
        >
          <Eye /> Preview instructions
        </Button>
      </div>
      {text !== null && (
        <pre
          className="mt-2 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border p-3 font-mono text-xs"
          data-preview-text
        >
          {text || '(Nothing: no instructions would be sent.)'}
        </pre>
      )}
    </div>
  )
}
