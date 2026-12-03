// Convert / Edit (Phase 7b; replaces 7a's Convert dialog): what to make from
// the images picked (convert, extract stills, an animation from stills, join,
// side by side, draw an SVG), with grouped operations, a live estimate of the
// size and length, a quick preview, presets, progress and Stop. Free, on this
// PC: nothing is sent anywhere. The window only builds a recipe (data); the
// main process checks it again and builds ffmpeg's arguments itself. The
// result is always a new image; the originals never change.

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  ChevronRight,
  Eye,
  Film,
  Loader2,
  Music,
  Trash2,
  X
} from 'lucide-react'
import type { Asset, RecipePreset } from '@shared/entities'
import { audioProblem, hasFilter } from '@shared/ffmpeg'
import {
  ASPECTS,
  audioNeedOf,
  checkRecipe,
  DEFAULT_ANIMATION,
  DITHERS,
  FONTS,
  LIMITS,
  OUTPUTS,
  POSITIONS,
  RecipeError,
  type AnimationSettings,
  type ConvertJob,
  type Recipe
} from '@shared/recipe'
import {
  describePlan,
  estimateBytes,
  filtersNeeded,
  planInputOf,
  planOf,
  previewRecipe,
  type Plan
} from '@shared/recipe-plan'
import {
  ANIMATED_FORMATS,
  applyRecipe,
  makesStill,
  MODE_LABEL,
  modesFor,
  NO_EXTRAS,
  NO_LOOK,
  panelRecipe,
  presetRecipe,
  STILL_FORMATS,
  type PanelExtras,
  type PanelMode
} from '@shared/convert-panel'
import { api, errorMessage } from '@/lib/api'
import { formatProblem } from '@/lib/convert'
import { useFfmpeg } from '@/lib/ffmpeg'
import { revealImage } from '@/lib/gallery'
import { imageUrl } from '@/lib/image-url'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Segmented } from '../ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/checkbox'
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

/** A group of settings that folds away (Output starts open). */
function Group({
  title,
  children,
  open,
  changed,
  name
}: {
  title: string
  children: React.ReactNode
  open?: boolean
  changed?: boolean
  name: string
}) {
  return (
    <details open={open} className="group border-b border-border py-1" data-convert-group={name}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 text-[13px] font-medium select-none [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        {title}
        {changed && (
          <span className="size-1.5 rounded-full bg-primary" aria-label="changed" title="Changed" />
        )}
      </summary>
      <div className="pb-2">{children}</div>
    </details>
  )
}

function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
  width = 'w-[150px]'
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  width?: string
}) {
  return (
    <Select
      value={String(value)}
      onValueChange={(v) => {
        const o = options.find((x) => String(x.value) === v)
        if (o) onChange(o.value)
      }}
    >
      <SelectTrigger aria-label={label} className={width}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={String(o.value)} value={String(o.value)}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Range({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format = (n) => String(n)
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (n: number) => void
  format?: (n: number) => string
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-28 accent-[var(--primary)]"
        aria-label={label}
      />
      <span className="w-10 text-right tabular-nums">{format(value)}</span>
    </label>
  )
}

function NumberBox({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  suffix
}: {
  label: string
  value: number | ''
  min: number
  max: number
  step?: number
  onChange: (n: number | null) => void
  suffix?: string
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <input
        type="number"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) =>
          onChange(
            e.target.value === '' ? null : Math.min(max, Math.max(min, Number(e.target.value)))
          )
        }
        className="w-20 rounded-md border border-border bg-background px-2 py-1 text-right tabular-nums"
      />
      {suffix}
    </label>
  )
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`
const NONE = 'none'
const POSITION_LABEL = (p: string): string =>
  p.replace('-', ' ').replace(/^./, (c) => c.toUpperCase())

/** Convert / Edit… for these images (loaded by id). */
export function ConvertPanel({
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
    // An older video's size and length are read first, so the checks use them.
    void api.convertPrepare(ids).then(
      (list) => live && setAssets(list),
      () => live && setAssets([])
    )
    return () => {
      live = false
    }
  }, [ids])
  if (!assets?.length) return null
  return <PanelBody assets={assets} open={open} onOpenChange={onOpenChange} />
}

function PanelBody({
  assets,
  open,
  onOpenChange
}: {
  assets: Asset[]
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [ffmpeg] = useFfmpeg()
  const modes = useMemo(() => modesFor(assets), [assets])
  const [mode, setMode] = useState<PanelMode>(modes[0])
  const [opts, setOpts] = useState<AnimationSettings>({ ...DEFAULT_ANIMATION })
  const [x, setX] = useState<PanelExtras>(NO_EXTRAS)
  const [order, setOrder] = useState(() => assets.map((a) => a.id))
  const [trim, setTrim] = useState<{ startMs: number; endMs: number } | null>(null)
  const [job, setJob] = useState<ConvertJob | null>(null)
  const panelId = useId().replace(/[^\w-]/g, '')
  const one = assets[0]
  const length = one.durationMs ?? 0
  const anyMoving = assets.some((a) => a.media === 'video' || a.animated)
  const still = makesStill(mode, anyMoving, x.svg.durationMs)
  const formats = still ? STILL_FORMATS : ANIMATED_FORMATS
  const patch = (p: Partial<PanelExtras>): void => setX((v) => ({ ...v, ...p }))

  // Defaults from Settings → Video & animation; an SVG starts at its own width.
  useEffect(() => {
    let live = true
    void api.getSettings().then((s) => live && setOpts({ ...DEFAULT_ANIMATION, ...s.animation }))
    if (one.width && one.mime?.includes('svg'))
      setX((v) => ({ ...v, svg: { ...v.svg, width: Math.min(LIMITS.svgWidth.max, one.width!) } }))
    return () => {
      live = false
    }
  }, [one])
  // A format the mode doesn't make: its first one.
  useEffect(() => {
    if (!formats.includes(opts.format)) setOpts((o) => ({ ...o, format: formats[0] }))
  }, [formats, opts.format])

  useEffect(
    () =>
      api.onConvertChanged((j) => {
        setJob((cur) => (cur && cur.id === j.id ? j : cur))
      }),
    []
  )
  const announced = useRef<string | null>(null)
  useEffect(() => {
    if (job?.state !== 'done' || !job.assetId || announced.current === job.id) return
    announced.current = job.id
    const n = job.assetIds?.length ?? 1
    toast.success(n > 1 ? `Saved as ${n} new images` : 'Saved as a new image', {
      description: `${job.label}, made on this PC.`,
      action: {
        label: 'Show',
        onClick: () => {
          revealImage(job.assetId!)
          useApp.getState().set({ view: 'gallery' })
        }
      }
    })
  }, [job])

  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets])
  const ids = mode === 'frames' ? order : assets.map((a) => a.id)
  const recipe = useMemo(
    () => panelRecipe(mode, ids, opts, trim, x),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, ids.join(), opts, trim, x]
  )
  const inputsFor = (r: Recipe) => r.inputs.map((id) => planInputOf(byId.get(id) ?? one))
  // The same checks the main process makes, and what it will make.
  const checked = ((): { plan: Plan | null; problem: string | null } => {
    try {
      const r = checkRecipe(recipe)
      return { plan: planOf(r, inputsFor(r)), problem: null }
    } catch (e) {
      return { plan: null, problem: e instanceof RecipeError ? e.message : errorMessage(e) }
    }
  })()
  const plan = checked.plan
  const direct =
    mode === 'svg' &&
    (opts.format === 'png' || opts.format === 'jpeg') &&
    !recipe.steps.length &&
    !recipe.output.maxMb &&
    !recipe.svg?.durationMs
  const missingFilter = filtersNeeded(recipe).find((f) => !hasFilter(ffmpeg?.filters, f))
  const problem = direct
    ? checked.problem
    : !ffmpeg
      ? 'Checking ffmpeg…'
      : ffmpeg.state !== 'ready'
        ? 'Set up ffmpeg first: Settings → Video & animation → ffmpeg.'
        : (formatProblem(opts.format, ffmpeg.encoders) ??
          checked.problem ??
          audioProblem(
            ffmpeg.encoders,
            plan && plan.sound !== 'none' ? audioNeedOf(opts.format) : null
          ) ??
          (missingFilter
            ? `This ffmpeg has no “${missingFilter}” filter, so that can’t be used.`
            : null))
  const running = job?.state === 'running'

  // ─── Preview ───
  const [preview, setPreview] = useState<{ url: string; bytes: number; key: string } | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const key = JSON.stringify(recipe)
  useEffect(() => () => void api.convertCancelPreview(panelId), [panelId])
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url)
    },
    [preview]
  )
  const runPreview = async (): Promise<void> => {
    setPreviewing(true)
    try {
      const p = await api.convertPreview(recipe, panelId)
      setPreview({
        url: URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime })),
        bytes: p.bytes.byteLength,
        key
      })
    } catch (e) {
      if (!/Stopped/.test(errorMessage(e)))
        toast.error('Couldn’t make a preview', { description: errorMessage(e) })
    } finally {
      setPreviewing(false)
    }
  }
  // The estimate: from the plan; after a preview of the same settings (an
  // image format), scaled up from the preview's real size.
  const estimate = ((): string | null => {
    if (!plan) return null
    let bytes = estimateBytes(plan, recipe.output)
    let from = ''
    if (preview?.key === key && OUTPUTS[recipe.output.format].media === 'image') {
      try {
        const small = previewRecipe(recipe, plan).recipe
        const sp = planOf(checkRecipe(small), inputsFor(small))
        const ratio =
          (plan.width * plan.height * plan.frames) / Math.max(1, sp.width * sp.height * sp.frames)
        bytes = Math.round(preview.bytes * ratio * plan.files)
        from = ' (from the preview)'
      } catch {
        // The plan's estimate stays.
      }
    }
    return describePlan(plan, bytes) + from
  })()

  // ─── Presets ───
  const [presets, setPresets] = useState<RecipePreset[]>([])
  const [presetName, setPresetName] = useState('')
  const loadPresets = (): void => void api.convertPresets().then(setPresets, () => setPresets([]))
  useEffect(loadPresets, [])
  const applyPreset = (p: RecipePreset): void => {
    const next = applyRecipe(p.recipe, opts, x)
    if (!formats.includes(next.opts.format)) next.opts.format = opts.format
    setOpts(next.opts)
    setX(next.x)
    toast(`Preset “${p.name}” applied`)
  }
  const savePreset = async (): Promise<void> => {
    try {
      await api.saveConvertPreset({ name: presetName, recipe: presetRecipe(recipe) })
      setPresetName('')
      loadPresets()
      toast.success('Preset saved')
    } catch (e) {
      toast.error('Couldn’t save the preset', { description: errorMessage(e) })
    }
  }
  const trashPreset = async (p: RecipePreset): Promise<void> => {
    try {
      await api.trashConvertPreset(p.id)
      loadPresets()
      toast(`Preset “${p.name}” moved to the Trash`)
    } catch (e) {
      toast.error('Couldn’t move it to the Trash', { description: errorMessage(e) })
    }
  }

  // ─── Watermark choices: recent stills ───
  const [stills, setStills] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let live = true
    void api.queryGallery({}).then(
      (r) =>
        live &&
        setStills(
          r.cards
            .filter((c) => c.media === 'image' && !c.animated && c.format !== 'svg')
            .slice(0, 40)
            .map((c) => ({ id: c.id, name: c.name }))
        ),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])

  // ─── Sound (Phase 9b): audio files you added (Uploads), newest first ───
  const [audioFiles, setAudioFiles] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let live = true
    void api.queryGallery({ filters: { origins: ['upload'], media: ['audio'] } }).then(
      (r) => live && setAudioFiles(r.cards.map((c) => ({ id: c.id, name: c.name }))),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])
  const pickTrack = (assetId: string): void =>
    patch({
      mute: false,
      volumeDb: 0,
      track: { startMs: 0, fadeInMs: 0, fadeOutMs: 0, db: 0, ...x.track, assetId }
    })
  const addAudio = async (): Promise<void> => {
    try {
      const a = await api.convertAddAudio()
      if (!a) return
      setAudioFiles((l) => [{ id: a.id, name: a.name }, ...l.filter((f) => f.id !== a.id)])
      pickTrack(a.id)
      toast.success('Audio file added', { description: `${a.name}, kept under Uploads.` })
    } catch (e) {
      toast.error('Couldn’t add the audio file', { description: errorMessage(e) })
    }
  }

  const start = async (): Promise<void> => {
    try {
      setJob(await api.convertStart(recipe))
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

  const frames = mode === 'frames'
  const moving = !still
  const timingOk = moving && mode !== 'svg' && !(mode === 'convert' && !anyMoving)
  const fmt = OUTPUTS[opts.format]
  // A caption is a picture the app draws, laid over the frames by ffmpeg.
  const captionOk = hasFilter(ffmpeg?.filters, 'overlay')
  // Sound: MP4 and WebM only; a clip's own when it has one (convert).
  const soundOk = !!audioNeedOf(opts.format)
  const clipSound = mode === 'convert' && one.media === 'video' && !!one.audio
  const soundMode = x.track ? 'track' : x.mute ? 'mute' : 'keep'
  const description =
    mode === 'frames'
      ? `${assets.length} images become the frames, in this order.`
      : mode === 'join'
        ? `${assets.length} clips, one after the other.`
        : mode === 'stack'
          ? `${assets.length} images, side by side.`
          : `${one.name}${length ? ` · ${seconds(length)}` : ''}${one.frames ? ` · ${one.frames} frames` : ''}`

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent className="max-w-4xl" data-convert-dialog data-convert-panel>
        <DialogHeader
          icon={<Film />}
          title={frames ? 'Make an animation' : 'Convert / Edit'}
          description={description}
        />
        <div className="grid max-h-[70vh] gap-4 overflow-y-auto px-5 py-2 md:grid-cols-[260px_1fr]">
          <div className="space-y-2">
            <div
              className="checkerboard flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-border"
              data-convert-preview-area
            >
              {preview ? (
                <img
                  src={preview.url}
                  alt="Preview"
                  className="max-h-full max-w-full object-contain"
                  data-convert-preview={preview.key === key ? 'current' : 'old'}
                />
              ) : (
                <img
                  src={imageUrl(one.id, 'thumb-256')}
                  alt={one.name}
                  className="max-h-full max-w-full object-contain"
                />
              )}
            </div>
            {preview && preview.key !== key && (
              <p className="text-2xs text-muted-foreground">
                The preview is of earlier settings: make it again to see these.
              </p>
            )}
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              disabled={!!problem || previewing || running}
              onClick={() => void runPreview()}
              data-convert-preview-run
            >
              {previewing ? <Loader2 className="animate-spin" /> : <Eye />}
              {previewing ? 'Making a preview…' : 'Preview (small, first 3 s)'}
            </Button>
            {previewing && (
              <Button
                size="sm"
                variant="ghost"
                className="w-full"
                onClick={() => void api.convertCancelPreview(panelId)}
              >
                Stop the preview
              </Button>
            )}
            <p className="text-xs tabular-nums" data-convert-estimate>
              {estimate ?? '—'}
            </p>
          </div>
          <div className="min-w-0">
            {modes.length > 1 && (
              <div className="mb-2">
                <Segmented
                  ariaLabel="What to make"
                  value={mode}
                  onChange={(m) => setMode(m)}
                  options={modes.map((m) => ({ value: m, label: MODE_LABEL[m] }))}
                />
              </div>
            )}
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

            <Group title="Output" name="format" open>
              {mode === 'svg' && (
                <>
                  <Row label="Width" hint="Drawn sharp at any size (the height follows).">
                    <NumberBox
                      label="SVG width (px)"
                      value={x.svg.width}
                      min={LIMITS.svgWidth.min}
                      max={LIMITS.svgWidth.max}
                      onChange={(n) => patch({ svg: { ...x.svg, width: n ?? 1024 } })}
                      suffix="px"
                    />
                  </Row>
                  <Row
                    label="Animation"
                    hint="0: a still. Else how much of its animation to record."
                  >
                    <NumberBox
                      label="Animation length (s)"
                      value={x.svg.durationMs / 1000}
                      min={0}
                      max={LIMITS.svgDurationMs.max / 1000}
                      step={0.5}
                      onChange={(n) =>
                        patch({ svg: { ...x.svg, durationMs: Math.round((n ?? 0) * 1000) } })
                      }
                      suffix="s"
                    />
                  </Row>
                  {x.svg.durationMs > 0 && (
                    <Row label="Frames per second">
                      <Choice
                        label="SVG frames per second"
                        value={x.svg.fps}
                        options={[10, 12, 15, 24, 30].map((n) => ({ value: n, label: `${n} fps` }))}
                        onChange={(fps) => patch({ svg: { ...x.svg, fps } })}
                      />
                    </Row>
                  )}
                </>
              )}
              <ConvertControls
                value={opts}
                onChange={(p) => setOpts((o) => ({ ...o, ...p }))}
                {...(ffmpeg?.encoders ? { encoders: ffmpeg.encoders } : {})}
                {...(mode === 'convert' && one.width ? { maxWidth: one.width } : {})}
                frames={frames}
                formats={formats}
                noWidth={mode === 'svg'}
                row={(label, control, hint) => (
                  <Row key={label} label={label} {...(hint ? { hint } : {})}>
                    {control}
                  </Row>
                )}
              />
              {(fmt.lossy === 'default' || fmt.lossy === 'optional') && (
                <Row
                  label="Quality"
                  hint={fmt.lossy === 'optional' ? 'Off: the usual quality.' : undefined}
                >
                  <div className="flex items-center gap-2">
                    {fmt.lossy === 'optional' && (
                      <Switch
                        checked={x.quality !== null}
                        onCheckedChange={(on) => patch({ quality: on ? 62 : null })}
                        aria-label="Set a quality"
                      />
                    )}
                    {(x.quality !== null || fmt.lossy === 'default') && (
                      <Range
                        label="Quality"
                        value={x.quality ?? (opts.format === 'avif' ? 60 : 85)}
                        min={0}
                        max={100}
                        step={5}
                        onChange={(q) => patch({ quality: q })}
                      />
                    )}
                  </div>
                </Row>
              )}
              {mode === 'extract' && (
                <>
                  <Row label="Take">
                    <Segmented
                      ariaLabel="Which frames"
                      value={x.pick.mode}
                      onChange={(m) =>
                        patch({
                          pick:
                            m === 'at'
                              ? { mode: 'at', atMs: 0 }
                              : m === 'frames'
                                ? { mode: 'frames', count: 10 }
                                : { mode: 'sheet', cols: 4, rows: 3 }
                        })
                      }
                      options={[
                        { value: 'at', label: 'One frame' },
                        { value: 'frames', label: 'Frames' },
                        { value: 'sheet', label: 'Contact sheet' }
                      ]}
                    />
                  </Row>
                  {x.pick.mode === 'at' && (
                    <Row label="At" hint="Poster frame: seconds from the start.">
                      <NumberBox
                        label="Frame at (s)"
                        value={x.pick.atMs / 1000}
                        min={0}
                        max={Math.max(0, length / 1000)}
                        step={0.1}
                        onChange={(n) =>
                          patch({ pick: { mode: 'at', atMs: Math.round((n ?? 0) * 1000) } })
                        }
                        suffix="s"
                      />
                    </Row>
                  )}
                  {x.pick.mode === 'frames' && (
                    <Row label="How many" hint="Evenly spread; each a new image.">
                      <NumberBox
                        label="Frames to keep"
                        value={x.pick.count}
                        min={LIMITS.extract.min}
                        max={LIMITS.extract.max}
                        onChange={(n) => patch({ pick: { mode: 'frames', count: n ?? 10 } })}
                      />
                    </Row>
                  )}
                  {x.pick.mode === 'sheet' && (
                    <Row label="Grid">
                      <div className="flex items-center gap-1 text-xs">
                        <NumberBox
                          label="Columns"
                          value={x.pick.cols}
                          min={1}
                          max={8}
                          onChange={(n) =>
                            x.pick.mode === 'sheet' && patch({ pick: { ...x.pick, cols: n ?? 4 } })
                          }
                        />
                        ×
                        <NumberBox
                          label="Rows"
                          value={x.pick.rows}
                          min={1}
                          max={8}
                          onChange={(n) =>
                            x.pick.mode === 'sheet' && patch({ pick: { ...x.pick, rows: n ?? 3 } })
                          }
                        />
                      </div>
                    </Row>
                  )}
                </>
              )}
              {frames && (
                <Row label="Cross-fade" hint="A slideshow: each frame fades into the next.">
                  <NumberBox
                    label="Cross-fade (ms)"
                    value={x.crossfadeMs}
                    min={0}
                    max={LIMITS.crossfadeMs.max}
                    step={50}
                    onChange={(n) => patch({ crossfadeMs: n ?? 0 })}
                    suffix="ms"
                  />
                </Row>
              )}
              {mode === 'stack' && (
                <Row label="Layout">
                  <Segmented
                    ariaLabel="Layout"
                    value={x.layout}
                    onChange={(layout) => patch({ layout })}
                    options={[
                      { value: 'row', label: 'Side by side' },
                      { value: 'column', label: 'One above the other' },
                      ...(assets.length >= 3 ? [{ value: 'grid' as const, label: 'Grid' }] : [])
                    ]}
                  />
                </Row>
              )}
            </Group>

            <Group
              title="Size & shape"
              name="shape"
              changed={!!(x.crop || x.rotate || x.flipH || x.flipV || x.letterbox)}
            >
              <Row label="Crop" hint="The largest centred part of that shape.">
                <Choice
                  label="Crop"
                  value={x.crop ?? NONE}
                  options={[
                    { value: NONE, label: 'None' },
                    ...ASPECTS.map((a) => ({ value: a, label: a }))
                  ]}
                  onChange={(v) => patch({ crop: v === NONE ? null : (v as PanelExtras['crop']) })}
                />
              </Row>
              <Row label="Rotate">
                <Choice
                  label="Rotate"
                  value={x.rotate}
                  options={[
                    { value: 0, label: 'None' },
                    { value: 90, label: '90° right' },
                    { value: 180, label: '180°' },
                    { value: 270, label: '90° left' }
                  ]}
                  onChange={(rotate) => patch({ rotate })}
                />
              </Row>
              <Row label="Flip">
                <div className="flex gap-3 text-xs">
                  <label className="flex items-center gap-1.5">
                    <Switch
                      checked={x.flipH}
                      onCheckedChange={(flipH) => patch({ flipH })}
                      aria-label="Flip left to right"
                    />
                    Left ↔ right
                  </label>
                  <label className="flex items-center gap-1.5">
                    <Switch
                      checked={x.flipV}
                      onCheckedChange={(flipV) => patch({ flipV })}
                      aria-label="Flip upside down"
                    />
                    Upside down
                  </label>
                </div>
              </Row>
              <Row label="Letterbox" hint="Bars to that shape (nothing is cut).">
                <div className="flex items-center gap-2">
                  <Choice
                    label="Letterbox"
                    value={x.letterbox ?? NONE}
                    options={[
                      { value: NONE, label: 'None' },
                      ...ASPECTS.map((a) => ({ value: a, label: a }))
                    ]}
                    onChange={(v) =>
                      patch({ letterbox: v === NONE ? null : (v as PanelExtras['letterbox']) })
                    }
                    width="w-[110px]"
                  />
                  {x.letterbox && (
                    <input
                      type="color"
                      aria-label="Bars colour"
                      value={x.letterboxColor}
                      onChange={(e) => patch({ letterboxColor: e.target.value })}
                      className="h-7 w-9 rounded border border-border"
                    />
                  )}
                </div>
              </Row>
            </Group>

            <Group title="Colour to transparent" name="colorkey" changed={!!x.colorkey}>
              <Row
                label="Colour to transparent"
                hint="Every pixel of that colour (within the tolerance) becomes transparent, everywhere in the picture. PNG, APNG, WebP or GIF."
              >
                <Switch
                  checked={!!x.colorkey}
                  onCheckedChange={(on) =>
                    patch({
                      colorkey: on ? { color: '#00ff00', similarity: 10, blend: 0 } : null
                    })
                  }
                  aria-label="Colour to transparent"
                />
              </Row>
              {x.colorkey && (
                <>
                  <Row label="Colour">
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        aria-label="Colour to make transparent"
                        value={x.colorkey.color}
                        onChange={(e) =>
                          patch({
                            colorkey: { ...x.colorkey!, color: e.target.value.toLowerCase() }
                          })
                        }
                        className="h-7 w-9 rounded border border-border"
                      />
                      <span className="font-mono text-xs" data-colorkey-hex>
                        {x.colorkey.color}
                      </span>
                      {'EyeDropper' in window && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const Picker = (
                              window as unknown as {
                                EyeDropper: new () => { open(): Promise<{ sRGBHex: string }> }
                              }
                            ).EyeDropper
                            void new Picker()
                              .open()
                              .then((r) => {
                                const hex = r.sRGBHex.toLowerCase()
                                if (/^#[0-9a-f]{6}$/.test(hex))
                                  patch({ colorkey: { ...x.colorkey!, color: hex } })
                              })
                              .catch(() => undefined)
                          }}
                        >
                          Pick from the picture
                        </Button>
                      )}
                    </div>
                  </Row>
                  <Row label="Tolerance" hint="How close a colour must be to go too.">
                    <Range
                      label="Tolerance"
                      value={x.colorkey.similarity}
                      min={1}
                      max={100}
                      step={1}
                      onChange={(similarity) => patch({ colorkey: { ...x.colorkey!, similarity } })}
                      format={(n) => `${n}%`}
                    />
                  </Row>
                  <Row label="Edge softness" hint="Colours just outside become partly transparent.">
                    <Range
                      label="Edge softness"
                      value={x.colorkey.blend}
                      min={0}
                      max={100}
                      step={1}
                      onChange={(blend) => patch({ colorkey: { ...x.colorkey!, blend } })}
                      format={(n) => `${n}%`}
                    />
                  </Row>
                </>
              )}
            </Group>

            {timingOk && (
              <Group
                title="Timing"
                name="timing"
                changed={
                  !!(
                    trim ||
                    x.speed !== 1 ||
                    x.direction !== 'forward' ||
                    x.smoothFps ||
                    x.fadeInMs ||
                    x.fadeOutMs
                  )
                }
              >
                {mode === 'convert' && length > 0 && (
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
                          setTrim((t) => ({
                            startMs: s,
                            endMs: Math.max(s + 10, t?.endMs ?? length)
                          }))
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
                          setTrim((t) => ({
                            startMs: Math.min(t?.startMs ?? 0, end - 10),
                            endMs: end
                          }))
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
                <Row label="Speed">
                  <Choice
                    label="Speed"
                    value={x.speed}
                    options={[0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4].map((n) => ({
                      value: n,
                      label: n === 1 ? 'Normal' : `${n}×`
                    }))}
                    onChange={(speed) => patch({ speed })}
                  />
                </Row>
                <Row
                  label="Direction"
                  hint={
                    x.direction !== 'forward' ? `At most ${LIMITS.reverseMs / 1000} s.` : undefined
                  }
                >
                  <Segmented
                    ariaLabel="Direction"
                    value={x.direction}
                    onChange={(direction) => patch({ direction })}
                    options={[
                      { value: 'forward', label: 'Forward' },
                      { value: 'reverse', label: 'Reverse' },
                      { value: 'boomerang', label: 'Boomerang' }
                    ]}
                  />
                </Row>
                <Row
                  label="Smooth"
                  hint="In-between frames up to this rate (motion: slower, smoother)."
                >
                  <div className="flex items-center gap-2">
                    <Choice
                      label="Smooth to"
                      value={x.smoothFps}
                      options={[0, 24, 30, 50, 60].map((n) => ({
                        value: n,
                        label: n ? `${n} fps` : 'Off'
                      }))}
                      onChange={(smoothFps) => patch({ smoothFps })}
                      width="w-[100px]"
                    />
                    {x.smoothFps > 0 && (
                      <Segmented
                        ariaLabel="Smoothing"
                        value={x.smoothMode}
                        onChange={(smoothMode) => patch({ smoothMode })}
                        options={[
                          { value: 'blend', label: 'Blend' },
                          { value: 'motion', label: 'Motion' }
                        ]}
                      />
                    )}
                  </div>
                </Row>
                <Row label="Fade" hint="From and to black.">
                  <div className="flex items-center gap-2">
                    <NumberBox
                      label="Fade in (ms)"
                      value={x.fadeInMs}
                      min={0}
                      max={LIMITS.fadeMs.max}
                      step={100}
                      onChange={(n) => patch({ fadeInMs: n ?? 0 })}
                      suffix="in"
                    />
                    <NumberBox
                      label="Fade out (ms)"
                      value={x.fadeOutMs}
                      min={0}
                      max={LIMITS.fadeMs.max}
                      step={100}
                      onChange={(n) => patch({ fadeOutMs: n ?? 0 })}
                      suffix="out"
                    />
                  </div>
                </Row>
              </Group>
            )}

            {soundOk && (
              <Group title="Sound" name="sound" changed={!!(x.mute || x.volumeDb || x.track)}>
                {plan?.soundNote && (
                  <p className="text-[11.5px] text-amber-600 dark:text-amber-400" data-sound-note>
                    {plan.soundNote}
                  </p>
                )}
                <Row
                  label="Sound"
                  hint={
                    clipSound
                      ? 'Kept through trim and fade.'
                      : 'This has no sound of its own: add an audio file.'
                  }
                >
                  <Segmented
                    ariaLabel="Sound"
                    value={soundMode}
                    onChange={(v) => {
                      if (v === 'track') {
                        if (audioFiles[0]) pickTrack(x.track?.assetId ?? audioFiles[0].id)
                        else void addAudio()
                      } else patch({ track: null, mute: v === 'mute', volumeDb: 0 })
                    }}
                    options={[
                      { value: 'keep', label: clipSound ? 'Its own' : 'None' },
                      ...(clipSound ? [{ value: 'mute' as const, label: 'Mute' }] : []),
                      { value: 'track', label: 'Audio file' }
                    ]}
                  />
                </Row>
                {soundMode === 'keep' && clipSound && (
                  <Row label="Volume">
                    <Range
                      label="Volume"
                      value={x.volumeDb}
                      min={LIMITS.volumeDb.min}
                      max={LIMITS.volumeDb.max}
                      step={1}
                      onChange={(volumeDb) => patch({ volumeDb })}
                      format={(n) => `${n > 0 ? '+' : ''}${n} dB`}
                    />
                  </Row>
                )}
                {x.track && (
                  <>
                    <Row
                      label="Audio file"
                      hint="It replaces the clip’s sound, cut or padded to the video’s length."
                    >
                      <div className="flex items-center gap-2">
                        <Choice
                          label="Audio file"
                          value={x.track.assetId}
                          options={audioFiles.map((f) => ({
                            value: f.id,
                            label: f.name.slice(0, 40)
                          }))}
                          onChange={pickTrack}
                          width="w-[180px]"
                        />
                        <Button size="sm" variant="outline" onClick={() => void addAudio()}>
                          <Music /> Add audio file…
                        </Button>
                      </div>
                    </Row>
                    <Row label="Start at" hint="Where in the audio file it starts (seconds).">
                      <NumberBox
                        label="Start at (s)"
                        value={x.track.startMs / 1000}
                        min={0}
                        max={LIMITS.audioStartMs.max / 1000}
                        step={0.5}
                        onChange={(n) =>
                          x.track &&
                          patch({ track: { ...x.track, startMs: Math.round((n ?? 0) * 1000) } })
                        }
                        suffix="s"
                      />
                    </Row>
                    <Row label="Fade" hint="0–5 s each.">
                      <div className="flex items-center gap-2">
                        <NumberBox
                          label="Sound fade in (ms)"
                          value={x.track.fadeInMs}
                          min={0}
                          max={LIMITS.audioFadeMs.max}
                          step={100}
                          onChange={(n) =>
                            x.track && patch({ track: { ...x.track, fadeInMs: n ?? 0 } })
                          }
                          suffix="in"
                        />
                        <NumberBox
                          label="Sound fade out (ms)"
                          value={x.track.fadeOutMs}
                          min={0}
                          max={LIMITS.audioFadeMs.max}
                          step={100}
                          onChange={(n) =>
                            x.track && patch({ track: { ...x.track, fadeOutMs: n ?? 0 } })
                          }
                          suffix="out"
                        />
                      </div>
                    </Row>
                    <Row label="Volume">
                      <Range
                        label="Audio file volume"
                        value={x.track.db}
                        min={LIMITS.volumeDb.min}
                        max={LIMITS.volumeDb.max}
                        step={1}
                        onChange={(db) => x.track && patch({ track: { ...x.track, db } })}
                        format={(n) => `${n > 0 ? '+' : ''}${n} dB`}
                      />
                    </Row>
                  </>
                )}
              </Group>
            )}

            <Group
              title="Look"
              name="look"
              changed={JSON.stringify(x.look) !== JSON.stringify(NO_LOOK)}
            >
              <Row label="Brightness">
                <Range
                  label="Brightness"
                  value={x.look.brightness}
                  min={-1}
                  max={1}
                  step={0.05}
                  onChange={(brightness) => patch({ look: { ...x.look, brightness } })}
                  format={(n) => n.toFixed(2)}
                />
              </Row>
              <Row label="Contrast">
                <Range
                  label="Contrast"
                  value={x.look.contrast}
                  min={0}
                  max={2}
                  step={0.05}
                  onChange={(contrast) => patch({ look: { ...x.look, contrast } })}
                  format={(n) => n.toFixed(2)}
                />
              </Row>
              <Row label="Saturation">
                <Range
                  label="Saturation"
                  value={x.look.saturation}
                  min={0}
                  max={3}
                  step={0.05}
                  onChange={(saturation) => patch({ look: { ...x.look, saturation } })}
                  format={(n) => n.toFixed(2)}
                />
              </Row>
              <Row label="Black and white">
                <Switch
                  checked={x.look.grayscale}
                  onCheckedChange={(grayscale) => patch({ look: { ...x.look, grayscale } })}
                  aria-label="Black and white"
                />
              </Row>
              <Row label="Sharpen">
                <Range
                  label="Sharpen"
                  value={x.look.sharpen}
                  min={0}
                  max={2}
                  step={0.1}
                  onChange={(sharpen) => patch({ look: { ...x.look, sharpen } })}
                  format={(n) => n.toFixed(1)}
                />
              </Row>
              <Row label="Blur">
                <Range
                  label="Blur"
                  value={x.look.blur}
                  min={0}
                  max={20}
                  step={0.5}
                  onChange={(blur) => patch({ look: { ...x.look, blur } })}
                  format={(n) => n.toFixed(1)}
                />
              </Row>
              {JSON.stringify(x.look) !== JSON.stringify(NO_LOOK) && (
                <Button size="xs" variant="ghost" onClick={() => patch({ look: NO_LOOK })}>
                  Reset the look
                </Button>
              )}
            </Group>

            <Group
              title="Text & watermark"
              name="overlays"
              changed={!!(x.caption.text.trim() || x.watermark)}
            >
              <Row
                label="Caption"
                hint={
                  captionOk
                    ? `At most ${LIMITS.captionChars} characters, 3 lines.`
                    : 'This ffmpeg can’t draw text.'
                }
              >
                <textarea
                  aria-label="Caption"
                  rows={2}
                  maxLength={LIMITS.captionChars}
                  disabled={!captionOk}
                  value={x.caption.text}
                  onChange={(e) => patch({ caption: { ...x.caption, text: e.target.value } })}
                  className="w-56 resize-none rounded-md border border-border bg-background px-2 py-1 text-xs"
                />
              </Row>
              {x.caption.text.trim() && (
                <>
                  <Row label="Font">
                    <Choice
                      label="Font"
                      value={x.caption.font}
                      options={Object.entries(FONTS).map(([id, f]) => ({
                        value: id as typeof x.caption.font,
                        label: f.label
                      }))}
                      onChange={(font) => patch({ caption: { ...x.caption, font } })}
                    />
                  </Row>
                  <Row label="Size" hint="Of the picture’s height.">
                    <Range
                      label="Text size"
                      value={x.caption.sizePct}
                      min={LIMITS.sizePct.min}
                      max={LIMITS.sizePct.max}
                      step={1}
                      onChange={(sizePct) => patch({ caption: { ...x.caption, sizePct } })}
                      format={(n) => `${n} %`}
                    />
                  </Row>
                  <Row label="Colour and place">
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        aria-label="Text colour"
                        value={x.caption.color}
                        onChange={(e) =>
                          patch({ caption: { ...x.caption, color: e.target.value } })
                        }
                        className="h-7 w-9 rounded border border-border"
                      />
                      <Choice
                        label="Text position"
                        value={x.caption.position}
                        options={POSITIONS.map((p) => ({ value: p, label: POSITION_LABEL(p) }))}
                        onChange={(position) => patch({ caption: { ...x.caption, position } })}
                        width="w-[130px]"
                      />
                    </div>
                  </Row>
                  <Row label="Band behind it">
                    <Switch
                      checked={x.caption.box}
                      onCheckedChange={(box) => patch({ caption: { ...x.caption, box } })}
                      aria-label="Band behind the text"
                    />
                  </Row>
                </>
              )}
              <Row label="Watermark" hint="A still from the gallery.">
                <Choice
                  label="Watermark"
                  value={x.watermark?.assetId ?? NONE}
                  options={[
                    { value: NONE, label: 'None' },
                    ...stills
                      .filter((s) => !ids.includes(s.id))
                      .map((s) => ({ value: s.id, label: s.name.slice(0, 40) }))
                  ]}
                  onChange={(v) =>
                    patch({
                      watermark:
                        v === NONE
                          ? null
                          : {
                              assetId: v,
                              position: x.watermark?.position ?? 'bottom-right',
                              widthPct: x.watermark?.widthPct ?? 20,
                              opacity: x.watermark?.opacity ?? 1
                            }
                    })
                  }
                  width="w-[200px]"
                />
              </Row>
              {x.watermark && (
                <>
                  <Row label="Place">
                    <Choice
                      label="Watermark position"
                      value={x.watermark.position}
                      options={POSITIONS.map((p) => ({ value: p, label: POSITION_LABEL(p) }))}
                      onChange={(position) =>
                        x.watermark && patch({ watermark: { ...x.watermark, position } })
                      }
                      width="w-[130px]"
                    />
                  </Row>
                  <Row label="Size" hint="Of the picture’s width.">
                    <Range
                      label="Watermark size"
                      value={x.watermark.widthPct}
                      min={LIMITS.widthPct.min}
                      max={LIMITS.widthPct.max}
                      step={1}
                      onChange={(widthPct) =>
                        x.watermark && patch({ watermark: { ...x.watermark, widthPct } })
                      }
                      format={(n) => `${n} %`}
                    />
                  </Row>
                  <Row label="Opacity">
                    <Range
                      label="Watermark opacity"
                      value={x.watermark.opacity}
                      min={0.1}
                      max={1}
                      step={0.05}
                      onChange={(opacity) =>
                        x.watermark && patch({ watermark: { ...x.watermark, opacity } })
                      }
                      format={(n) => `${Math.round(n * 100)} %`}
                    />
                  </Row>
                </>
              )}
            </Group>

            <Group
              title="Optimize"
              name="optimize"
              changed={
                !!(x.maxMb || x.compression !== null || x.colors !== 256 || x.dither !== 'bayer')
              }
            >
              {opts.format === 'gif' && (
                <>
                  <Row label="Colours" hint="Fewer: a smaller GIF.">
                    <Choice
                      label="GIF colours"
                      value={x.colors}
                      options={[256, 128, 64, 32, 16].map((n) => ({
                        value: n,
                        label: `${n} colours`
                      }))}
                      onChange={(colors) => patch({ colors })}
                    />
                  </Row>
                  <Row label="Dithering" hint="How missing colours are mixed.">
                    <Choice
                      label="Dithering"
                      value={x.dither}
                      options={DITHERS.map((d) => ({
                        value: d,
                        label:
                          d === 'none'
                            ? 'None'
                            : d === 'bayer'
                              ? 'Pattern (default)'
                              : d === 'floyd_steinberg'
                                ? 'Floyd–Steinberg'
                                : 'Sierra'
                      }))}
                      onChange={(dither) => patch({ dither })}
                    />
                  </Row>
                </>
              )}
              {fmt.compression && (
                <Row label="Compression" hint="Higher: smaller, slower.">
                  <Choice
                    label="Compression"
                    value={x.compression ?? -1}
                    options={[
                      { value: -1, label: 'Usual' },
                      ...[0, 2, 4, 6].map((n) => ({ value: n, label: String(n) }))
                    ]}
                    onChange={(n) => patch({ compression: n < 0 ? null : n })}
                  />
                </Row>
              )}
              <Row label="Fit under" hint="Tries up to 3 times with less quality, colours or size.">
                <NumberBox
                  label="Fit under (MB)"
                  value={x.maxMb ?? ''}
                  min={LIMITS.maxMb.min}
                  max={LIMITS.maxMb.max}
                  step={0.5}
                  onChange={(maxMb) => patch({ maxMb })}
                  suffix="MB"
                />
              </Row>
            </Group>

            <p className="pt-2 text-2xs text-muted-foreground" data-convert-free>
              Free: it runs on this PC with ffmpeg, and nothing is sent anywhere. The result is a
              new image; {assets.length > 1 ? 'your images stay' : 'the original stays'} as{' '}
              {assets.length > 1 ? 'they are' : 'it is'}.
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
                {job.queued && (
                  <p className="text-2xs text-muted-foreground">Waiting for another conversion…</p>
                )}
                <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-primary transition-[width]"
                    style={{ width: `${Math.round((job?.progress ?? 0) * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm" className="mr-auto" data-convert-presets>
                <Bookmark /> Presets
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-2" align="start">
              {presets.length ? (
                <ul className="mb-2 max-h-48 overflow-y-auto" data-convert-preset-list>
                  {presets.map((p) => (
                    <li key={p.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-xs hover:bg-secondary"
                        onClick={() => applyPreset(p)}
                        data-convert-preset={p.name}
                      >
                        {p.name}
                        <span className="ml-1 text-muted-foreground">
                          ({OUTPUTS[p.recipe.output.format].label})
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Move “${p.name}” to the Trash`}
                        className="rounded p-1 text-muted-foreground hover:bg-secondary"
                        onClick={() => void trashPreset(p)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mb-2 px-2 text-2xs text-muted-foreground">No presets yet.</p>
              )}
              <form
                className="flex gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (presetName.trim()) void savePreset()
                }}
              >
                <input
                  aria-label="Preset name"
                  placeholder="Save these settings as…"
                  value={presetName}
                  maxLength={80}
                  onChange={(e) => setPresetName(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
                />
                <Button size="xs" type="submit" disabled={!presetName.trim() || !!checked.problem}>
                  Save
                </Button>
              </form>
            </PopoverContent>
          </Popover>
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
