// Convert… (Phase 7): an animation → GIF, animated WebP, MP4 or WebM, or
// stills (in order) → an animation. Free, on this PC: nothing is sent and no
// budget is used. Options start from Settings → Video & animation; the result
// is a new image (lineage "convert"), never a change to the source.

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Film, Loader2, X } from 'lucide-react'
import type { Asset } from '@shared/entities'
import {
  checkRecipe,
  DEFAULT_ANIMATION,
  RecipeError,
  type AnimationSettings,
  type ConvertJob
} from '@shared/recipe'
import { api, errorMessage } from '@/lib/api'
import { formatProblem, recipeOf } from '@/lib/convert'
import { useFfmpeg } from '@/lib/ffmpeg'
import { revealImage } from '@/lib/gallery'
import { imageUrl } from '@/lib/image-url'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { ConvertControls } from './ConvertControls'

function Row({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <div className="min-w-0">
        <div className="text-[13px]">{label}</div>
        {hint && <div className="text-2xs text-muted-foreground">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`

/** Convert… for these images (loaded by id): one animation, or 2+ stills in this order. */
export function ConvertDialog({
  ids,
  open,
  onOpenChange
}: {
  ids: string[]
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [assets, setAssets] = useState<Asset[] | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all(ids.map((id) => api.getAsset(id))).then(
      (list) => live && setAssets(list.filter((a): a is Asset => !!a)),
      () => live && setAssets([])
    )
    return () => {
      live = false
    }
  }, [ids])
  if (!assets) return null
  return <ConvertForm assets={assets} open={open} onOpenChange={onOpenChange} />
}

function ConvertForm({
  assets,
  open,
  onOpenChange
}: {
  assets: Asset[]
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [ffmpeg] = useFfmpeg()
  const [opts, setOpts] = useState<AnimationSettings>({ ...DEFAULT_ANIMATION })
  const [order, setOrder] = useState(() => assets.map((a) => a.id))
  const [job, setJob] = useState<ConvertJob | null>(null)
  const frames = assets.length > 1
  const one = assets[0]
  const length = one?.durationMs ?? 0
  const [trim, setTrim] = useState<{ startMs: number; endMs: number } | null>(null)

  useEffect(() => {
    let live = true
    void api.getSettings().then((s) => live && setOpts({ ...DEFAULT_ANIMATION, ...s.animation }))
    return () => {
      live = false
    }
  }, [])
  useEffect(
    () =>
      api.onConvertChanged((j) => {
        setJob((cur) => (cur && cur.id === j.id ? j : cur))
        if (j.state === 'done' && j.assetId)
          toast.success('Saved as a new image', {
            description: `${j.label}, made on this PC.`,
            action: {
              label: 'Show',
              onClick: () => {
                revealImage(j.assetId!)
                useApp.getState().set({ view: 'gallery' })
              }
            }
          })
      }),
    []
  )

  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets])
  // The same check the main process makes (e.g. frames too short for the rate).
  const recipeProblem = ((): string | null => {
    try {
      checkRecipe(recipeOf(frames ? order : [one.id], opts, trim))
      return null
    } catch (e) {
      return e instanceof RecipeError ? e.message : errorMessage(e)
    }
  })()
  const problem = !ffmpeg
    ? 'Checking ffmpeg…'
    : ffmpeg.state !== 'ready'
      ? 'Set up ffmpeg first: Settings → Video & animation → ffmpeg.'
      : (formatProblem(opts.format, ffmpeg.encoders) ?? recipeProblem)
  const running = job?.state === 'running'
  const start = async (): Promise<void> => {
    try {
      const r = recipeOf(frames ? order : [one.id], opts, trim)
      setJob(await api.convertStart(r))
    } catch (e) {
      toast.error('Couldn’t convert', { description: errorMessage(e) })
    }
  }
  const move = (i: number, d: -1 | 1): void =>
    setOrder((o) => {
      const n = [...o]
      const j = i + d
      if (j < 0 || j >= n.length) return o
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent className="max-w-lg" data-convert-dialog>
        <DialogHeader
          icon={<Film />}
          title={frames ? 'Make an animation' : 'Convert'}
          description={
            frames
              ? `${assets.length} images become the frames, in this order.`
              : `${one?.name ?? ''}${length ? ` · ${seconds(length)}` : ''}${one?.frames ? ` · ${one.frames} frames` : ''}`
          }
        />
        <div className="max-h-[60vh] space-y-1 overflow-y-auto px-5 py-2">
          {frames && (
            <ol className="mb-2 flex gap-1.5 overflow-x-auto pb-1" data-convert-frames>
              {order.map((id, i) => (
                <li key={`${id}-${i}`} className="relative shrink-0" data-frame={id}>
                  <img
                    src={imageUrl(id, 'thumb-256')}
                    alt={byId.get(id)?.name ?? ''}
                    className="checkerboard size-16 rounded border border-border object-cover"
                  />
                  <span className="absolute top-0.5 left-0.5 rounded bg-popover/90 px-1 text-2xs tabular-nums">
                    {i + 1}
                  </span>
                  <div className="mt-0.5 flex justify-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`Move frame ${i + 1} earlier`}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                      className="rounded p-0.5 hover:bg-secondary disabled:opacity-30"
                    >
                      <ArrowUp className="size-3 -rotate-90" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move frame ${i + 1} later`}
                      disabled={i === order.length - 1}
                      onClick={() => move(i, 1)}
                      className="rounded p-0.5 hover:bg-secondary disabled:opacity-30"
                    >
                      <ArrowDown className="size-3 -rotate-90" />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <ConvertControls
            value={opts}
            onChange={(p) => setOpts((o) => ({ ...o, ...p }))}
            {...(ffmpeg?.encoders ? { encoders: ffmpeg.encoders } : {})}
            {...(!frames && one?.width ? { maxWidth: one.width } : {})}
            frames={frames}
            row={(label, control, hint) => (
              <Row key={label} label={label} {...(hint ? { hint } : {})}>
                {control}
              </Row>
            )}
          />
          {!frames && length > 0 && (
            <Row label="Trim" hint="Keep only part of it (seconds).">
              <div className="flex items-center gap-1.5 text-xs" data-convert-trim>
                <input
                  type="number"
                  aria-label="Start (s)"
                  min={0}
                  step={0.1}
                  value={((trim?.startMs ?? 0) / 1000).toFixed(1)}
                  onChange={(e) => {
                    const s = Math.max(0, Math.round(Number(e.target.value) * 1000))
                    setTrim((t) => ({ startMs: s, endMs: Math.max(s + 10, t?.endMs ?? length) }))
                  }}
                  className="w-16 rounded-md border border-border bg-background px-2 py-1 text-right tabular-nums"
                />
                to
                <input
                  type="number"
                  aria-label="End (s)"
                  min={0.1}
                  step={0.1}
                  value={((trim?.endMs ?? length) / 1000).toFixed(1)}
                  onChange={(e) => {
                    const end = Math.min(length, Math.round(Number(e.target.value) * 1000))
                    setTrim((t) => ({ startMs: Math.min(t?.startMs ?? 0, end - 10), endMs: end }))
                  }}
                  className="w-16 rounded-md border border-border bg-background px-2 py-1 text-right tabular-nums"
                />
                {trim && (
                  <button
                    type="button"
                    aria-label="Don’t trim"
                    onClick={() => setTrim(null)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-secondary"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            </Row>
          )}
          <p className="pt-2 text-2xs text-muted-foreground" data-convert-free>
            Free: it runs on this PC with ffmpeg, and nothing is sent anywhere. The result is a new
            image; {frames ? 'your images stay' : 'the original stays'} as{' '}
            {frames ? 'they are' : 'it is'}.
          </p>
          {problem && (
            <p className="text-2xs text-warning" role="alert" data-convert-problem>
              {problem}
            </p>
          )}
          {job && job.state !== 'running' && job.state !== 'done' && (
            <p className="text-2xs text-destructive" role="alert" data-convert-error>
              {job.state === 'cancelled' ? 'Stopped. Nothing was kept.' : job.error}
            </p>
          )}
          {running && (
            <div className="pt-1" data-convert-progress>
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full bg-primary transition-[width]"
                  style={{ width: `${Math.round((job?.progress ?? 0) * 100)}%` }}
                />
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          {running ? (
            <Button variant="outline" size="sm" onClick={() => void api.convertCancel(job!.id)}>
              Stop
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {job?.state === 'done' ? 'Close' : 'Cancel'}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={!!problem || running}
            onClick={() => void start()}
            data-convert-run
          >
            {running ? <Loader2 className="animate-spin" /> : null}
            {frames ? 'Make it' : 'Convert'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
