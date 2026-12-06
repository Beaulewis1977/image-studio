// Batch from spreadsheet (Phase 15): jobs that make one image per recipe of a
// CSV with OpenAI's Batch API (half price, within 24 h). Each chunk shows its
// estimate and is sent only after your OK here (never from the phone).
// Nothing here goes into the chat list or the gallery.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FolderOpen,
  Layers,
  ListChecks,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import {
  BATCH_COLUMNS,
  BATCH_MODELS,
  MAX_CHUNK,
  ROW_PAGE,
  THUMB_PAGE,
  resendWarning,
  trashJobText,
  type BatchColumn,
  type BatchJob,
  type BatchQuality,
  type ChunkPlan,
  type ChunkRequest,
  type ChunkView,
  type ColumnMap,
  type CsvPick,
  type ImportProblem,
  type JobSummary,
  type PromptPreview,
  type RowFilter,
  type RowsPage,
  type ThumbPage
} from '@shared/batch'
import { formatRelative, formatUsd, plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Tooltip } from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { EmptyState, ScreenHeader } from '@/components/EmptyState'

const FILTERS: { value: RowFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'unsent', label: 'Not sent' },
  { value: 'sent', label: 'At OpenAI' },
  { value: 'done', label: 'Done' },
  { value: 'failed', label: 'Failed' },
  { value: 'unknown', label: 'Unknown (sent, no result)' },
  { value: 'changed', label: 'Changed since its image' },
  { value: 'missing', label: 'Not in the latest CSV' }
]

const STATUS_LABEL: Record<string, string> = {
  unsent: 'Not sent',
  sending: 'Sending',
  sent: 'At OpenAI',
  done: 'Done',
  failed: 'Failed',
  unknown: 'Unknown (sent, no result)'
}

/** A chunk still at OpenAI (or on its way): in a stopped or set-aside job, Resolve… is offered for it too. */
const OPEN_CHUNK: ReadonlySet<string> = new Set([
  'preparing',
  'uploaded',
  'submitted',
  'downloaded'
])

const STATE_LABEL: Record<string, string> = {
  preparing: 'Preparing',
  uploaded: 'Uploaded (finding its batch)',
  submitted: 'At OpenAI',
  downloaded: 'Saving results',
  done: 'Done',
  'not-sent': 'Never created at OpenAI (nothing charged)',
  unknown: 'Unknown: may be paid'
}

function chunkLine(c: ChunkView): string {
  const at = c.status ? ` · ${c.status.replace(/_/g, ' ')}` : ''
  const made =
    c.completed !== undefined && c.state === 'submitted' ? ` ${c.completed}/${c.count}` : ''
  return `${STATE_LABEL[c.state] ?? c.state}${at}${made}`
}

function Section({
  title,
  children,
  action,
  id
}: {
  title: string
  children: React.ReactNode
  action?: React.ReactNode
  id: string
}) {
  return (
    <section
      className="rounded-xl border border-border bg-card p-4 shadow-card"
      aria-label={title}
      data-batch-section={id}
    >
      <div className="mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-[14px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** What the OK means for this kind of chunk: "never sent twice" only for Next chunk. */
function confirmText(plan: ChunkPlan): string {
  const head = 'This is paid: about the amount below, at most the second figure.'
  const warning = resendWarning(plan.kind)
  if (!warning) return `${head} A recipe is never sent twice.`
  const redo = plan.kind === 'redo' ? ' Their old images move to replaced.' : ''
  return `${head} ${warning}${redo}`
}

/** The estimate for a chunk, its budgets and problems, and the Send button. */
function Estimate({ plan, onSend, busy }: { plan: ChunkPlan; onSend: () => void; busy: boolean }) {
  const blocked = plan.check.blocks.length > 0 || plan.problems.length > 0
  return (
    <div
      className="mt-3 rounded-lg border border-border bg-secondary/40 p-3 text-[13px]"
      data-batch-estimate
    >
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{plural(plan.count, 'image')}</span>
        <span>
          About <strong data-batch-estimate-usd>{formatUsd(plan.estimateUsd)}</strong> at batch
          price
        </span>
        <span className="text-muted-foreground">at most {formatUsd(plan.boundUsd)}</span>
      </div>
      {plan.firstIds.length > 0 && (
        <div className="mt-1 text-2xs text-muted-foreground">
          {plan.firstIds.join(', ')}
          {plan.count > plan.firstIds.length
            ? ` and ${plan.count - plan.firstIds.length} more`
            : ''}
        </div>
      )}
      {resendWarning(plan.kind) && (
        <p className="mt-2 text-warning" data-batch-again-warning>
          <TriangleAlert className="mr-1 inline size-3.5" />
          {resendWarning(plan.kind)}
        </p>
      )}
      {plan.check.card.cardUsd > 0 && (
        <p className="mt-2 text-warning" data-batch-card>
          About {formatUsd(plan.check.card.cardUsd)} of this is treated as billed to your card.
        </p>
      )}
      {plan.check.card.notes.map((n) => (
        <p key={n} className="mt-1 text-muted-foreground">
          {n}
        </p>
      ))}
      {plan.check.warnings.map((w) => (
        <p key={w} className="mt-1 text-warning" data-batch-warning>
          {w}
        </p>
      ))}
      {plan.check.blocks.map((b) => (
        <p key={b.scope} className="mt-2 text-destructive" data-batch-blocked={b.scope}>
          <TriangleAlert className="mr-1 inline size-3.5" />
          {b.label} budget: {b.message}
        </p>
      ))}
      {plan.problems.map((p) => (
        <p key={p} className="mt-2 text-destructive" data-batch-problem>
          {p}
        </p>
      ))}
      <div className="mt-3 flex items-center gap-2">
        <Button size="sm" disabled={blocked || busy} onClick={onSend} data-batch-send>
          <Send /> Send {plural(plan.count, 'image')}…
        </Button>
        <span className="text-2xs text-muted-foreground">
          OpenAI finishes a batch within 24 hours. You can close the app meanwhile.
        </span>
      </div>
    </div>
  )
}

function ImportPanel({ job, onDone }: { job: BatchJob; onDone: () => void }) {
  const [pick, setPick] = useState<CsvPick | null>(null)
  const [map, setMap] = useState<Partial<ColumnMap>>({})
  const [problems, setProblems] = useState<{ list: ImportProblem[]; total: number } | null>(null)
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)

  const choose = async (): Promise<void> => {
    try {
      const p = await api.batchPickCsv()
      if (!p) return
      setPick(p)
      setMap(p.suggested)
      setProblems(null)
    } catch (e) {
      toast.error('Couldn’t read the CSV', { description: errorMessage(e) })
    }
  }
  const ready = pick && BATCH_COLUMNS.every((c) => !!map[c])
  const run = async (): Promise<void> => {
    if (!pick || !ready) return
    setBusy(true)
    try {
      const r = await api.batchImport(job.id, pick.path, map as ColumnMap)
      if (r.ok) {
        const notes = [
          r.emptyLines ? `${plural(r.emptyLines, 'empty line')} ignored.` : '',
          r.changed
            ? `${plural(r.changed, 'recipe')} changed since its image: nothing is sent for them until you choose Redo selected.`
            : ''
        ].filter(Boolean)
        toast.success(`Imported ${plural(r.rows, 'recipe')}`, {
          description: notes.length ? notes.join(' ') : undefined
        })
        setPick(null)
        onDone()
      } else if (r.message) toast.error('Not imported', { description: r.message })
      else {
        setProblems({ list: r.problems, total: r.total })
        setPage(0)
      }
    } catch (e) {
      toast.error('Not imported', { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  const shown = problems?.list.slice(page * 50, page * 50 + 50) ?? []
  return (
    <div data-batch-import>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <Button size="sm" variant="outline" onClick={() => void choose()} data-batch-pick-csv>
          <FileSpreadsheet /> Import CSV…
        </Button>
        <span className="text-muted-foreground">
          {job.csv
            ? `${job.csv.name}: ${plural(job.csv.rows, 'recipe')}, imported ${formatRelative(job.csv.importedAt)}`
            : 'UTF-8 CSV, one row per recipe.'}
        </span>
      </div>
      {pick && (
        <div
          className="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-[13px]"
          data-batch-mapping
        >
          {BATCH_COLUMNS.map((col: BatchColumn) => (
            <div key={col} className="contents">
              <label className="text-muted-foreground" htmlFor={`col-${col}`}>
                {col}
              </label>
              <Select
                value={map[col] ?? ''}
                onValueChange={(v) => setMap((m) => ({ ...m, [col]: v }))}
              >
                <SelectTrigger
                  id={`col-${col}`}
                  className="h-8 w-64"
                  aria-label={`Column for ${col}`}
                >
                  <SelectValue placeholder="Choose a column" />
                </SelectTrigger>
                <SelectContent>
                  {pick.headers
                    .filter((h) => h)
                    .map((h) => (
                      <SelectItem key={h} value={h}>
                        {h}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          ))}
          <div />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!ready || busy}
              onClick={() => void run()}
              data-batch-import-run
            >
              Import {pick.name}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPick(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {problems && (
        <div
          className="mt-3 rounded-lg border border-destructive/40 p-3 text-[13px]"
          data-batch-problems
        >
          <p className="font-medium text-destructive">
            Not imported: {plural(problems.total, 'row')} to fix in the CSV. Nothing changed.
          </p>
          <ul className="mt-2 space-y-0.5">
            {shown.map((p) => (
              <li key={`${p.row}-${p.id}`} data-batch-problem-row={p.row}>
                Row {p.row}
                {p.id ? ` (${p.id})` : ''}: {p.problem}
              </li>
            ))}
          </ul>
          {problems.list.length > 50 && (
            <div className="mt-2 flex items-center gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft /> Previous
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={(page + 1) * 50 >= problems.list.length}
                onClick={() => setPage(page + 1)}
              >
                Next <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function StylePanel({ job, onChange }: { job: BatchJob; onChange: () => void }) {
  const presets = useApp((s) => s.presets)
  const [template, setTemplate] = useState(job.template)
  const [preview, setPreview] = useState<PromptPreview[] | null>(null)
  const update = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
      setPreview(null)
      onChange()
    } catch (e) {
      toast.error('Not changed', { description: errorMessage(e) })
    }
  }
  const locked = job.locked
  return (
    <div className="space-y-3 text-[13px]">
      {locked && (
        <p className="text-muted-foreground" data-batch-locked>
          Fixed after the first chunk (so every image has the same style). Make a new job to change
          them.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="w-28 text-muted-foreground">Style preset</label>
        <Select
          value={job.presetId ?? 'none'}
          disabled={locked}
          onValueChange={(v) =>
            void update(() => api.batchUsePreset(job.id, v === 'none' ? null : v))
          }
        >
          <SelectTrigger className="h-8 w-64" aria-label="Style preset">
            <SelectValue placeholder="None" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            {job.presetId && !presets.some((p) => p.id === job.presetId) && (
              <SelectItem value={job.presetId}>{job.presetName ?? 'Removed preset'}</SelectItem>
            )}
            {presets.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {job.style && (
        <p className="text-2xs text-muted-foreground" data-batch-style>
          {job.style}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="w-28 text-muted-foreground">Model</label>
        <Select
          value={job.model}
          disabled={locked}
          onValueChange={(v) =>
            void update(() => api.batchUpdate(job.id, { model: v as BatchJob['model'] }))
          }
        >
          <SelectTrigger className="h-8 w-80" aria-label="Model">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BATCH_MODELS.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="w-28 text-muted-foreground">Quality</label>
        <Segmented<BatchQuality>
          ariaLabel="Quality"
          value={job.quality}
          onChange={(v) => !locked && void update(() => api.batchUpdate(job.id, { quality: v }))}
          options={[
            { value: 'low', label: 'Low', disabled: locked && job.quality !== 'low' },
            { value: 'medium', label: 'Medium', disabled: locked && job.quality !== 'medium' }
          ]}
        />
        <span className="text-2xs text-muted-foreground">1600 × 1200 JPEG, every image</span>
      </div>
      <div>
        <label className="mb-1 block text-muted-foreground" htmlFor="batch-template">
          Prompt template: {'{title}'}, {'{visual_description}'}, {'{ingredient_names}'},{' '}
          {'{style}'}
        </label>
        <Textarea
          id="batch-template"
          value={template}
          disabled={locked}
          rows={4}
          onChange={(e) => setTemplate(e.target.value)}
          data-batch-template
        />
        {!locked && template !== job.template && (
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              onClick={() => void update(() => api.batchUpdate(job.id, { template }))}
            >
              Save template
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setTemplate(job.template)}>
              Undo
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={job.webp}
            onCheckedChange={(v) =>
              void update(() =>
                api.batchUpdate(job.id, { webp: !!v, webpLarge: !!v && job.webpLarge })
              )
            }
            aria-label="WebP copies"
          />
          WebP copies (web\, 1200 × 900, quality 86, with the app’s ffmpeg)
        </label>
        {job.webp && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={job.webpLarge}
              onCheckedChange={(v) =>
                void update(() => api.batchUpdate(job.id, { webpLarge: !!v }))
              }
              aria-label="Large WebP copies"
            />
            Also 1600 × 1200 (web-large\)
          </label>
        )}
      </div>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={!job.csv}
          onClick={() =>
            void api
              .batchPreview(job.id)
              .then(setPreview)
              .catch((e: unknown) => toast.error('No preview', { description: errorMessage(e) }))
          }
          data-batch-preview-button
        >
          Show the first 3 requests
        </Button>
        {preview && (
          <ol className="mt-2 space-y-2" data-batch-preview>
            {preview.map((p) => (
              <li key={p.id} className="rounded-lg border border-border p-2">
                <div className="text-2xs font-medium text-muted-foreground">
                  {p.id} · {p.title}
                </div>
                <p className="mt-1 whitespace-pre-wrap" data-batch-preview-prompt>
                  {p.prompt}
                </p>
                <details className="mt-1">
                  <summary className="cursor-default text-2xs text-muted-foreground">
                    The exact request
                  </summary>
                  <pre className="mt-1 overflow-x-auto rounded bg-secondary p-2 text-2xs">
                    {JSON.stringify(p.request, null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

export function BatchView() {
  const set = useApp((s) => s.set)
  const folder = useApp((s) => s.settings.batch?.folder ?? null)
  const [jobs, setJobs] = useState<JobSummary[] | null>(null)
  /** The job list itself can't be used (jobs.json damaged): why. */
  const [jobsProblem, setJobsProblem] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [newName, setNewName] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reloadJobs = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let alive = true
    void api.batchJobs().then(
      (list) => {
        if (!alive) return
        setJobs(list)
        setJobsProblem(null)
      },
      (e: unknown) => {
        if (alive) setJobsProblem(errorMessage(e))
      }
    )
    return () => {
      alive = false
    }
  }, [tick])
  useEffect(() => api.onBatchChanged?.(() => setTick((t) => t + 1)), [])

  const current = useMemo(
    () => jobs?.find((j) => j.job.id === selected) ?? jobs?.[0] ?? null,
    [jobs, selected]
  )

  const create = async (): Promise<void> => {
    if (!newName) return
    try {
      const job = await api.batchCreate(newName.trim())
      setNewName(null)
      setSelected(job.id)
      reloadJobs()
    } catch (e) {
      toast.error('No job made', { description: errorMessage(e) })
    }
  }

  if (!folder)
    return (
      <main aria-label="Batch" className="flex h-full flex-col bg-background">
        <ScreenHeader
          title="Batch"
          subtitle="One image per row of a spreadsheet, at batch price."
        />
        <EmptyState icon={<Layers />} title="Choose the main folder first">
          Every job gets its own folder inside it.{' '}
          <Button
            size="sm"
            variant="outline"
            onClick={() => set({ view: 'settings', settingsSection: 'batch.folder' })}
            data-batch-to-settings
          >
            Settings → Batch
          </Button>
        </EmptyState>
      </main>
    )

  return (
    <main aria-label="Batch" className="flex h-full flex-col bg-background">
      <ScreenHeader
        title="Batch"
        subtitle="One image per row of a CSV with OpenAI’s Batch API: half price, finished within 24 hours. Nothing here goes into your chats or the gallery."
        actions={
          <Button size="sm" variant="outline" onClick={() => setNewName('')} data-batch-new>
            <Plus /> New job
          </Button>
        }
      />
      {jobsProblem && (
        <p
          className="mx-6 mt-3 rounded-lg border border-destructive p-2 text-[13px] text-destructive"
          data-batch-jobs-problem
        >
          {jobsProblem}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Batch jobs"
          className="w-60 shrink-0 overflow-y-auto border-r border-border p-2"
        >
          {newName !== null && (
            <form
              className="mb-2 space-y-2 rounded-lg border border-border p-2"
              onSubmit={(e) => {
                e.preventDefault()
                void create()
              }}
            >
              <Input
                autoFocus
                value={newName}
                placeholder="Recipe test A"
                aria-label="Job name"
                onChange={(e) => setNewName(e.target.value)}
                data-batch-new-name
              />
              <div className="flex gap-2">
                <Button size="xs" type="submit" disabled={!newName.trim()} data-batch-create>
                  Create
                </Button>
                <Button size="xs" variant="ghost" type="button" onClick={() => setNewName(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {jobs?.length === 0 && newName === null && (
            <p className="p-2 text-2xs text-muted-foreground">No jobs yet: New job makes one.</p>
          )}
          {jobs?.map((s) => (
            <button
              key={s.job.id}
              type="button"
              onClick={() => setSelected(s.job.id)}
              className={cn(
                'mb-1 w-full rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover',
                s.job.id === current?.job.id && 'bg-accent-soft'
              )}
              data-batch-job={s.job.name}
            >
              <div className="truncate font-medium">{s.job.name}</div>
              <div className="text-2xs text-muted-foreground">
                {s.counts.done} of {s.counts.all} done
                {s.open ? ' · at OpenAI' : ''}
                {s.counts.failed ? ` · ${s.counts.failed} failed` : ''}
                {s.counts.unknown ? ` · ${s.counts.unknown} unknown` : ''}
              </div>
            </button>
          ))}
        </nav>
        {current ? (
          <JobPanel key={current.job.id} current={current} reloadJobs={reloadJobs} />
        ) : (
          jobs && (
            <EmptyState icon={<Layers />} title="No batch job yet">
              Make one with New job, import a CSV, pick a style and send a small chunk first.
            </EmptyState>
          )
        )}
      </div>
    </main>
  )
}

/** One job: its CSV, style, chunks, recipes and results (its own state, per job). */
function JobPanel({ current, reloadJobs }: { current: JobSummary; reloadJobs: () => void }) {
  const job = current.job
  const jobId = job.id
  const open = current.open
  const counts = current.counts
  const [chunks, setChunks] = useState<ChunkView[]>([])
  const [size, setSize] = useState('20')
  const [plan, setPlan] = useState<{ req: ChunkRequest; plan: ChunkPlan } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [cancelling, setCancelling] = useState<ChunkView | null>(null)
  const [resolving, setResolving] = useState<ChunkView | null>(null)
  const [settingAside, setSettingAside] = useState(false)
  const [trashing, setTrashing] = useState(false)
  // A final check or a results.csv write started here and not finished: the
  // main process refuses Move to Trash meanwhile, so the button says so too.
  const [writing, setWriting] = useState(0)
  const whileWriting = <T,>(p: Promise<T>): Promise<T> => {
    setWriting((n) => n + 1)
    return p.finally(() => setWriting((n) => n - 1))
  }
  const trashBlock =
    current.trashBlock ??
    (writing > 0
      ? 'Its results.csv or check report is being written: try again in a moment.'
      : null)
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<RowFilter>('all')
  const [rowPage, setRowPage] = useState(0)
  const [rows, setRows] = useState<RowsPage | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [thumbPage, setThumbPage] = useState(0)
  const [thumbs, setThumbs] = useState<ThumbPage | null>(null)
  const [tick, setTick] = useState(0)
  const loadJob = useCallback(() => setTick((t) => t + 1), [])
  // Moved to the Trash from here: never asked for again (its change event
  // arrives before the move's answer).
  const trashed = useRef(false)

  useEffect(() => {
    if (trashed.current) return
    let alive = true
    void Promise.all([
      api.batchChunks(jobId),
      api.batchRows(jobId, filter, rowPage),
      api.batchThumbs(jobId, thumbPage)
    ]).then(([c, r, t]) => {
      if (!alive) return
      setChunks(c)
      setRows(r)
      setThumbs(t)
    })
    return () => {
      alive = false
    }
  }, [jobId, filter, rowPage, thumbPage, tick])
  useEffect(() => api.onBatchChanged?.(() => setTick((t) => t + 1)), [])

  const loadJobs = async (): Promise<void> => reloadJobs()

  const estimate = async (req: ChunkRequest): Promise<void> => {
    try {
      setPlan({ req, plan: await api.batchPlan(jobId, req) })
    } catch (e) {
      toast.error('No estimate', { description: errorMessage(e) })
    }
  }

  const send = async (): Promise<void> => {
    if (!plan) return
    setBusy(true)
    try {
      const c = await api.batchSend(jobId, plan.req, plan.plan.token)
      toast.success(`Chunk ${c.seq} sent: ${plural(c.count, 'image')}`, {
        description:
          c.state === 'submitted'
            ? 'OpenAI has it. Results are saved here as they come (within 24 hours).'
            : 'Uploaded; the app is checking that OpenAI made the batch.'
      })
      setPlan(null)
      setPicked(new Set())
      reloadJobs()
      loadJob()
    } catch (e) {
      toast.error('Not sent', { description: errorMessage(e) })
      setPlan(null)
    } finally {
      setBusy(false)
    }
  }

  const resolve = async (): Promise<void> => {
    if (!resolving) return
    try {
      await api.batchResolve(jobId, resolving.id)
      loadJob()
      reloadJobs()
    } catch (e) {
      toast.error('Not resolved', { description: errorMessage(e) })
    }
  }

  const cancel = async (): Promise<void> => {
    if (!cancelling) return
    try {
      await api.batchCancel(jobId, cancelling.id)
      toast('Cancelling at OpenAI', {
        description: 'Images already made are still charged and are saved when it stops.'
      })
      loadJob()
    } catch (e) {
      toast.error('Not cancelled', { description: errorMessage(e) })
    }
  }

  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4" data-nav-scroll="main">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex-1 truncate text-[16px] font-semibold" data-batch-title>
            {job.name}
          </h2>
          <Button size="sm" variant="outline" onClick={() => void api.batchOpenFolder(job.id)}>
            <FolderOpen /> Open folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void whileWriting(api.batchCheck(job.id))
                .then((c) =>
                  toast(
                    c.problems
                      ? `Final check: ${plural(c.problems, 'problem')}`
                      : 'Final check: all good',
                    {
                      description: `${plural(c.checked, 'image')} checked. See ${c.report} in the job’s folder.`
                    }
                  )
                )
                .then(loadJobs)
                .catch((e: unknown) => toast.error('No check', { description: errorMessage(e) }))
            }
            data-batch-check
          >
            <ListChecks /> Run final check
          </Button>
          {/* Move job to Trash (1.8.1): only with nothing open; otherwise disabled, saying why. */}
          <Tooltip content={trashBlock ?? 'Hide this job; restore it from the Trash'}>
            <span tabIndex={trashBlock ? 0 : -1} data-batch-trash-wrap>
              <Button
                size="sm"
                variant="outline"
                disabled={!!trashBlock}
                aria-describedby={trashBlock ? `trash-block-${jobId}` : undefined}
                onClick={() => setTrashing(true)}
                data-batch-trash
              >
                <Trash2 /> Move job to Trash
              </Button>
            </span>
          </Tooltip>
          {trashBlock && (
            <span id={`trash-block-${jobId}`} className="sr-only" data-batch-trash-block>
              {trashBlock}
            </span>
          )}
        </div>
        {current?.stopped && (
          <p
            className="rounded-lg border border-destructive p-2 text-[13px] text-destructive"
            data-batch-stopped
          >
            {current.stopped}{' '}
            {job.setAside ? (
              <span className="block pt-1" data-batch-set-aside>
                Set aside {new Date(job.setAside).toLocaleDateString()}: read-only, it never sends,
                imports or redoes again. The other jobs send as usual.
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="mt-1"
                onClick={() => setSettingAside(true)}
                data-batch-set-aside-button
              >
                Set this job aside…
              </Button>
            )}
          </p>
        )}
        {current?.csvProblem && (
          <p className="rounded-lg border border-warning p-2 text-[13px]" data-batch-csv-problem>
            {current.csvProblem}{' '}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void whileWriting(api.batchWriteCsv(job.id)).then(loadJobs)}
            >
              Write results.csv
            </Button>
          </p>
        )}
        {current?.check && (
          <p className="text-2xs text-muted-foreground" data-batch-last-check>
            Last check {formatRelative(current.check.at)}:{' '}
            {plural(current.check.problems, 'problem')} in {plural(current.check.checked, 'image')}{' '}
            ({current.check.report}).
          </p>
        )}

        <Section title="Recipes CSV" id="csv">
          <ImportPanel
            job={job}
            onDone={() => {
              reloadJobs()
              loadJob()
            }}
          />
        </Section>

        <Section title="Style and prompt" id="style">
          <StylePanel key={job.template} job={job} onChange={reloadJobs} />
        </Section>

        <Section title="Send" id="send">
          {current.stopped ? (
            <p className="text-[13px] text-muted-foreground">Nothing can be sent for this job.</p>
          ) : open ? (
            <div
              className="flex flex-wrap items-center gap-3 text-[13px]"
              data-batch-open={open.state}
            >
              <span className="font-medium">
                Chunk {open.seq}: {plural(open.count, 'image')}
              </span>
              <span>{chunkLine(open)}</span>
              <span className="text-muted-foreground">about {formatUsd(open.estimate)}</span>
              {open.problem && <span className="text-warning">{open.problem}</span>}
              {open.state === 'submitted' && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setCancelling(open)}
                  data-batch-cancel
                >
                  <Square /> Cancel…
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <label htmlFor="batch-size" className="text-muted-foreground">
                Next chunk
              </label>
              <Input
                id="batch-size"
                className="h-8 w-28"
                inputMode="numeric"
                value={size}
                onChange={(e) => setSize(e.target.value.replace(/[^\d]/g, ''))}
                data-batch-size
              />
              <span className="text-muted-foreground">
                of {plural(counts.unsent, 'recipe')} not sent
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={!counts.unsent || !Number(size)}
                onClick={() =>
                  void estimate({ kind: 'next', size: Math.min(MAX_CHUNK, Number(size)) })
                }
                data-batch-estimate-next
              >
                Estimate
              </Button>
              {counts.failed > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void estimate({ kind: 'retry' })}
                  data-batch-retry
                >
                  <RotateCcw /> Retry failed ({counts.failed})
                </Button>
              )}
              {counts.unknown > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void estimate({ kind: 'again' })}
                  data-batch-again
                >
                  <TriangleAlert /> Send these again ({counts.unknown})…
                </Button>
              )}
            </div>
          )}
          {plan && !open && (
            <Estimate plan={plan.plan} busy={busy} onSend={() => setConfirm(true)} />
          )}
          {chunks.length > 0 && (
            <ul className="mt-3 divide-y divide-border text-[12.5px]" data-batch-chunks>
              {chunks.map((c) => (
                <li key={c.id} className="flex flex-wrap gap-x-3 py-1.5" data-batch-chunk={c.seq}>
                  <span className="w-20 font-medium">Chunk {c.seq}</span>
                  <span className="w-24">{plural(c.count, 'image')}</span>
                  <span className="flex-1">{chunkLine(c)}</span>
                  <span>
                    {c.cost !== undefined ? formatUsd(c.cost) : `about ${formatUsd(c.estimate)}`}
                  </span>
                  {c.error && <span className="w-full text-muted-foreground">{c.error}</span>}
                  {(c.state === 'unknown' ||
                    ((current.stopped || job.setAside) && OPEN_CHUNK.has(c.state))) && (
                    <span className="flex w-full items-center gap-2 text-muted-foreground">
                      {c.resolvedAt
                        ? `Resolved ${new Date(c.resolvedAt).toLocaleDateString()}: its most-it-can-cost isn’t held any more.`
                        : `Its most-it-can-cost (${formatUsd(c.bound)}) stays held in every month until you resolve it.`}
                      {!c.resolvedAt && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setResolving(c)}
                          data-batch-resolve={c.seq}
                        >
                          Resolve…
                        </Button>
                      )}
                    </span>
                  )}
                  {c.state !== 'done' &&
                    c.state !== 'not-sent' &&
                    c.state !== 'unknown' &&
                    c.resultsExpireAt && (
                      <span className="w-full text-muted-foreground">
                        OpenAI keeps the results until{' '}
                        {new Date(c.resultsExpireAt).toLocaleDateString()}.
                      </span>
                    )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          title="Recipes"
          id="recipes"
          action={
            picked.size > 0 && !open ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void estimate({ kind: 'redo', ids: [...picked] })}
                data-batch-redo
              >
                <RotateCcw /> Redo selected ({picked.size})
              </Button>
            ) : undefined
          }
        >
          <div className="mb-2 flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <Button
                key={f.value}
                size="xs"
                variant={filter === f.value ? 'secondary' : 'ghost'}
                onClick={() => {
                  setFilter(f.value)
                  setRowPage(0)
                }}
                data-batch-filter={f.value}
              >
                {f.label} ({rows?.counts[f.value] ?? counts[f.value]})
              </Button>
            ))}
          </div>
          <table className="w-full text-[12.5px]" data-batch-rows>
            <thead className="text-left text-2xs text-muted-foreground">
              <tr>
                <th className="w-8" />
                <th className="py-1">Recipe ID</th>
                <th>Title</th>
                <th>Status</th>
                <th className="text-right">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows?.rows.map((r) => (
                <tr key={r.id} className="border-t border-border" data-batch-row={r.id}>
                  <td>
                    <Checkbox
                      checked={picked.has(r.id)}
                      disabled={r.status !== 'done' && r.status !== 'unknown'}
                      onCheckedChange={(v) =>
                        setPicked((p) => {
                          const n = new Set(p)
                          if (v) n.add(r.id)
                          else n.delete(r.id)
                          return n
                        })
                      }
                      aria-label={`Select ${r.id}`}
                    />
                  </td>
                  <td className="py-1 font-mono">{r.id}</td>
                  <td className="max-w-72 truncate">{r.title}</td>
                  <td>
                    {STATUS_LABEL[r.status]}
                    {r.changed && <span className="text-warning"> · changed since its image</span>}
                    {r.missing && (
                      <span className="text-muted-foreground"> · not in the latest CSV</span>
                    )}
                    {r.error && <div className="text-2xs text-muted-foreground">{r.error}</div>}
                  </td>
                  <td className="text-right">{r.cost !== undefined ? formatUsd(r.cost) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows && rows.total > ROW_PAGE && (
            <div className="mt-2 flex items-center gap-2 text-2xs text-muted-foreground">
              <Button
                size="xs"
                variant="ghost"
                disabled={rowPage === 0}
                onClick={() => setRowPage(rowPage - 1)}
              >
                <ChevronLeft /> Previous
              </Button>
              Page {rowPage + 1} of {Math.ceil(rows.total / ROW_PAGE)}
              <Button
                size="xs"
                variant="ghost"
                disabled={(rowPage + 1) * ROW_PAGE >= rows.total}
                onClick={() => setRowPage(rowPage + 1)}
                data-batch-rows-next
              >
                Next <ChevronRight />
              </Button>
            </div>
          )}
        </Section>

        <Section title="Results" id="results">
          {thumbs && thumbs.total === 0 && (
            <p className="text-[13px] text-muted-foreground">No images yet.</p>
          )}
          <div
            className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3"
            data-batch-thumbs
          >
            {thumbs?.items.map((t) => (
              <figure
                key={t.id}
                className="overflow-hidden rounded-lg border border-border"
                data-batch-thumb={t.id}
              >
                <img
                  src={t.url}
                  alt={t.id}
                  loading="lazy"
                  decoding="async"
                  className="aspect-[4/3] w-full object-cover"
                />
                <figcaption className="truncate px-2 py-1 font-mono text-2xs">{t.id}</figcaption>
              </figure>
            ))}
          </div>
          {thumbs && thumbs.total > THUMB_PAGE && (
            <div className="mt-2 flex items-center gap-2 text-2xs text-muted-foreground">
              <Button
                size="xs"
                variant="ghost"
                disabled={thumbPage === 0}
                onClick={() => setThumbPage(thumbPage - 1)}
              >
                <ChevronLeft /> Previous
              </Button>
              Page {thumbPage + 1} of {Math.ceil(thumbs.total / THUMB_PAGE)}
              <Button
                size="xs"
                variant="ghost"
                disabled={(thumbPage + 1) * THUMB_PAGE >= thumbs.total}
                onClick={() => setThumbPage(thumbPage + 1)}
              >
                Next <ChevronRight />
              </Button>
            </div>
          )}
        </Section>
      </div>
      <ConfirmDialog
        open={confirm && !!plan}
        onOpenChange={(o) => !o && setConfirm(false)}
        title={plan ? `Send ${plural(plan.plan.count, 'image')} to OpenAI?` : 'Send?'}
        description={plan ? confirmText(plan.plan) : ''}
        confirmLabel={plan ? `Send (about ${formatUsd(plan.plan.estimateUsd)})` : 'Send'}
        onConfirm={send}
      >
        {plan && (
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground" data-batch-confirm>
            <li>{plural(plan.plan.count, 'image')} at batch price</li>
            <li>
              About {formatUsd(plan.plan.estimateUsd)}, at most {formatUsd(plan.plan.boundUsd)}
            </li>
            {plan.plan.check.card.cardUsd > 0 && (
              <li>
                About {formatUsd(plan.plan.check.card.cardUsd)} treated as billed to your card
              </li>
            )}
          </ul>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={trashing}
        onOpenChange={(o) => !o && setTrashing(false)}
        icon={<Trash2 className="size-4" />}
        title={`Move “${job.name}” to the Trash?`}
        description={trashJobText(job.name)}
        confirmLabel="Move to Trash"
        onConfirm={async () => {
          try {
            trashed.current = true
            await api.batchTrash(jobId)
            toast(`Moved “${job.name}” to the Trash`, {
              description: 'Its folder is unchanged. Restore it from the Trash.'
            })
            reloadJobs()
          } catch (e) {
            trashed.current = false
            toast.error('Not moved to the Trash', { description: errorMessage(e) })
            reloadJobs()
            loadJob()
          }
        }}
      />
      <ConfirmDialog
        open={settingAside}
        onOpenChange={(o) => !o && setSettingAside(false)}
        icon={<TriangleAlert className="size-4 text-destructive" />}
        title="Set this job aside?"
        description="This job will never send again. Any of its batches already at OpenAI may still finish and be charged: check OpenAI's Batches page. Its folder and files stay exactly as they are, and the other jobs can send again."
        confirmLabel="Set aside"
        destructive
        onConfirm={async () => {
          try {
            await api.batchSetAside(jobId)
            reloadJobs()
            loadJob()
          } catch (e) {
            toast.error('Not set aside', { description: errorMessage(e) })
          }
        }}
      />
      <ConfirmDialog
        open={!!resolving}
        onOpenChange={(o) => !o && setResolving(null)}
        icon={<TriangleAlert className="size-4 text-destructive" />}
        title={resolving ? `Resolve chunk ${resolving.seq}?` : 'Resolve?'}
        description="First check OpenAI’s Batches page for this batch (and your spending there). Resolve only once you know what happened: its most-it-can-cost is then no longer held against your budgets. Its recipes stay Unknown: they go again only with Send these again or Redo selected."
        confirmLabel="Resolve"
        destructive
        onConfirm={resolve}
      />
      <ConfirmDialog
        open={!!cancelling}
        onOpenChange={(o) => !o && setCancelling(null)}
        icon={<TriangleAlert className="size-4 text-destructive" />}
        title={cancelling ? `Cancel chunk ${cancelling.seq}?` : 'Cancel?'}
        description="Images OpenAI has already made are still charged (they’re saved here). Stopping can take up to 10 minutes; the rest come back as cancelled, for Retry failed."
        confirmLabel="Cancel the chunk"
        destructive
        onConfirm={cancel}
      />
    </>
  )
}
