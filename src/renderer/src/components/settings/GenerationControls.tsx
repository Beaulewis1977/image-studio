// Controls for the generation options, limited to what the chosen model
// supports (its capability map, whatever its provider): options it doesn't
// have are disabled, with the reason as their tooltip. Used by Settings →
// Generation defaults and the composer's options popover.

import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import {
  alphaFormats,
  canPreview,
  coerceExtra,
  extraApplies,
  optionLabel,
  sizeIsExperimental,
  sizeProblem,
  type ImageOptionValues
} from '@shared/options'
import type { ImageCaps, OptionSpec, OptionValue, ProviderId } from '@shared/providers/types'
import { modelLabel, useCatalog } from '@/lib/models'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Segmented } from '../ui/segmented'
import { Switch } from '../ui/checkbox'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '../ui/select'

const QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']

export function QualityControl({
  value,
  caps,
  label,
  onChange
}: {
  value: string
  caps: ImageCaps
  label: string
  onChange: (q: string) => void
}) {
  if (!caps.qualities.length)
    return <span className="text-[13px] text-muted-foreground">Not used by {label}</span>
  const list = [...QUALITIES, ...caps.qualities.filter((q) => !QUALITIES.includes(q))]
  return (
    <Segmented
      ariaLabel="Quality"
      value={value}
      onChange={onChange}
      options={list.map((q) => ({
        value: q,
        label: optionLabel(q),
        disabled: !caps.qualities.includes(q),
        title: caps.qualities.includes(q)
          ? undefined
          : `${label} goes up to ${optionLabel(caps.qualities[caps.qualities.length - 1])}`
      }))}
    />
  )
}

const SIZE_NAMES: Record<string, string> = {
  auto: 'Auto (the model picks)',
  '1024x1024': 'Square · 1024 × 1024',
  '1536x1024': 'Landscape 3:2 · 1536 × 1024',
  '1024x1536': 'Portrait 2:3 · 1024 × 1536',
  '1536x864': 'Wide 16:9 · 1536 × 864',
  '864x1536': 'Tall 9:16 · 864 × 1536',
  '2048x2048': 'Square 2K · 2048 × 2048',
  '2560x1440': 'QHD 16:9 · 2560 × 1440',
  '3840x2160': '4K 16:9 · 3840 × 2160',
  '1:1': 'Square 1:1',
  '16:9': 'Wide 16:9',
  '9:16': 'Tall 9:16',
  '4:3': 'Landscape 4:3',
  '3:4': 'Portrait 3:4'
}

const sizeName = (s: string): string =>
  SIZE_NAMES[s] ?? (/^\d+x\d+$/.test(s) ? `Custom · ${s.replace('x', ' × ')}` : s)

export function SizeControl({
  value,
  caps,
  label,
  onChange,
  width = 250
}: {
  value: string
  caps: ImageCaps
  label: string
  onChange: (size: string) => void
  width?: number
}) {
  const rules = caps.sizes
  const isCustom = !rules.presets.includes(value)
  const [custom, setCustom] = useState(isCustom ? value : '')
  const [editing, setEditing] = useState(isCustom)
  const problem = custom ? sizeProblem(custom, rules, label) : null
  const standard = rules.presets.filter(
    (s) => ['auto', '1024x1024', '1536x1024', '1024x1536'].includes(s) || /:/.test(s)
  )
  const extra = rules.presets.filter((s) => !standard.includes(s))
  return (
    <div className="flex flex-col items-end gap-1.5">
      <Select
        value={isCustom || editing ? 'custom' : value}
        onValueChange={(v) => {
          if (v === 'custom') {
            setEditing(true)
            return
          }
          setEditing(false)
          onChange(v)
        }}
      >
        <SelectTrigger aria-label="Size" style={{ width }}>
          <SelectValue>
            {isCustom ? sizeName(value) : editing ? 'Custom…' : sizeName(value)}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>{label}</SelectLabel>
            {standard.map((s) => (
              <SelectItem key={s} value={s}>
                {sizeName(s)}
              </SelectItem>
            ))}
          </SelectGroup>
          {(extra.length > 0 || rules.custom) && (
            <SelectGroup>
              <SelectLabel>Larger and custom</SelectLabel>
              {extra.map((s) => (
                <SelectItem
                  key={s}
                  value={s}
                  hint={sizeIsExperimental(s, rules) ? 'Experimental on this model' : undefined}
                >
                  {sizeName(s)}
                </SelectItem>
              ))}
              {rules.custom && <SelectItem value="custom">Custom…</SelectItem>}
            </SelectGroup>
          )}
        </SelectContent>
      </Select>
      {(editing || isCustom) && rules.custom && (
        <form
          className="flex items-start gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (custom && !problem) onChange(custom.trim())
          }}
        >
          <Input
            value={custom}
            onChange={(e) =>
              setCustom(e.target.value.replace(/\s|×/g, (m) => (m === '×' ? 'x' : '')))
            }
            placeholder="1920x1088"
            aria-label="Custom size"
            aria-invalid={!!problem}
            className="h-7 w-[130px] font-mono text-xs"
          />
          <Button type="submit" size="sm" variant="outline" disabled={!custom || !!problem}>
            Use size
          </Button>
        </form>
      )}
      {(editing || isCustom) && problem && (
        <div className="max-w-[300px] text-right text-2xs text-destructive">{problem}</div>
      )}
      {sizeIsExperimental(value, rules) && (
        <div className="text-2xs text-warning">This size is experimental on {label}.</div>
      )}
    </div>
  )
}

export function CountControl({
  value,
  max,
  onChange
}: {
  value: number
  max: number
  onChange: (n: number) => void
}) {
  return (
    <div
      className="inline-flex items-center rounded-md border border-border bg-background"
      role="group"
      aria-label="Images per message"
    >
      <button
        type="button"
        aria-label="Fewer"
        disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
        className="flex size-8 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
      >
        <Minus className="size-3.5" />
      </button>
      <span className="w-8 text-center text-[13px] tabular-nums" aria-live="polite" data-count>
        {value}
      </span>
      <button
        type="button"
        aria-label="More"
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="flex size-8 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  )
}

const FORMATS = ['png', 'webp', 'jpeg', 'gif', 'svg']

export function FormatControl({
  value,
  caps,
  label,
  onChange
}: {
  value: string
  caps: ImageCaps
  label: string
  onChange: (f: string) => void
}) {
  const list = [...new Set([...FORMATS, ...caps.formats])]
  return (
    <Segmented
      ariaLabel="File format"
      value={value}
      onChange={onChange}
      options={list.map((f) => ({
        value: f,
        label: optionLabel(f),
        disabled: !caps.formats.includes(f),
        title: caps.refusedFormats?.[f]
          ? `${optionLabel(f)} on ${label}: ${caps.refusedFormats[f]}`
          : caps.unconfirmedFormats?.includes(f)
            ? `${optionLabel(f)} on ${label}: not confirmed in the docs`
            : !caps.formats.includes(f)
              ? `${label} doesn’t make ${optionLabel(f)} files`
              : caps.previewFormats?.includes(f)
                ? `${optionLabel(f)} may need preview access on your account`
                : undefined
      }))}
    />
  )
}

/**
 * Under GIF options: how long one play is, and what GIF can't do (masks,
 * markup and previews), so the disabled controls make sense.
 */
export function GifNote({ values, caps }: { values: ImageOptionValues; caps: ImageCaps }) {
  if (values.format !== 'gif' || !caps.formats.includes('gif')) return null
  const count = caps.extras.find((x) => x.id === 'frameCount')
  const len = caps.extras.find((x) => x.id === 'frameDuration')
  const frames = count ? Number(coerceExtra(count, values.extras.frameCount)) : null
  const ms = len ? Number(coerceExtra(len, values.extras.frameDuration)) : null
  const total = frames !== null && ms !== null ? (frames * Math.round(ms / 10) * 10) / 1000 : null
  return (
    <p className="mt-1 text-2xs leading-relaxed text-muted-foreground" data-gif-note>
      {total !== null && (
        <>
          {frames} frames × {Math.round(ms! / 10) * 10} ms ={' '}
          <span className="tabular-nums">{Number(total.toFixed(2))} s</span> per loop.{' '}
        </>
      )}
      Each frame is estimated at 1.25× one image of its size (OpenAI doesn’t publish how frames
      count; a 3-frame GIF used about 1.2×). No masks, markup or previews with GIF.
      {caps.previewFormats?.includes('gif') && ' GIF is a preview: your account may need access.'}
    </p>
  )
}

const BACKGROUNDS = ['auto', 'opaque', 'transparent']

export function BackgroundControl({
  value,
  format,
  caps,
  label,
  onChange
}: {
  value: string
  format: string
  caps: ImageCaps
  label: string
  onChange: (b: string) => void
}) {
  const alpha = alphaFormats(caps).includes(format)
  return (
    <Segmented
      ariaLabel="Background"
      value={value}
      onChange={onChange}
      options={BACKGROUNDS.map((b) => {
        const unsupported = !caps.backgrounds.includes(b)
        const noAlpha = b === 'transparent' && !alpha
        return {
          value: b,
          label: optionLabel(b),
          disabled: unsupported || noAlpha,
          title: unsupported
            ? `${label} doesn’t support it`
            : noAlpha
              ? 'Transparent needs PNG or WebP'
              : undefined
        }
      })}
    />
  )
}

export function PartialsControl({
  value,
  caps,
  format,
  onChange
}: {
  value: number
  caps: ImageCaps
  format: string
  onChange: (n: number) => void
}) {
  const streams = canPreview(format, caps)
  return (
    <Segmented
      ariaLabel="Previews"
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      options={[0, 1, 2, 3].map((n) => ({
        value: String(n),
        label: n === 0 ? 'None' : String(n),
        disabled: n > caps.maxPartialImages || (!streams && n > 0),
        title: !streams
          ? caps.maxPartialImages === 0
            ? 'This model doesn’t send previews'
            : `${optionLabel(format)} output doesn’t stream previews`
          : undefined
      }))}
    />
  )
}

/** One extra option (a model's own: e.g. compression, moderation, complexity, style). */
export function ExtraControl({
  spec,
  value,
  onChange,
  provider
}: {
  spec: OptionSpec
  value: OptionValue | undefined
  onChange: (v: OptionValue) => void
  /** The image model's provider (names a model an option names: the SVG author). */
  provider?: ProviderId
}) {
  const catalog = useCatalog()
  const v = coerceExtra(spec, value)
  if (spec.kind === 'choice') {
    // A saved model this option no longer offers (1.9.0, round 4 of the
    // review): shown as itself, selected, until you pick another (Send
    // refuses it meanwhile), never as the default it would have become.
    const gone =
      spec.namesModel &&
      typeof value === 'string' &&
      value !== spec.default &&
      !spec.choices.some((c) => c.value === value)
        ? {
            value,
            label: `${provider ? modelLabel(catalog, { provider, model: value }) : value} (not available)`,
            hint: undefined
          }
        : null
    const choices = gone ? [gone, ...spec.choices] : spec.choices
    const shown = gone ? gone.value : String(v)
    return choices.length <= 4 ? (
      <Segmented
        ariaLabel={spec.label}
        value={shown}
        onChange={onChange}
        options={choices.map((c) => ({ value: c.value, label: c.label, title: c.hint }))}
      />
    ) : (
      <Select value={shown} onValueChange={onChange}>
        <SelectTrigger aria-label={spec.label} className="w-[200px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.value} value={c.value} hint={c.hint}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  if (spec.kind === 'number')
    return (
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="range"
          min={spec.min}
          max={spec.max}
          step={spec.step ?? 1}
          value={Number(v)}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-32 accent-[var(--primary)]"
          aria-label={spec.label}
        />
        <input
          type="number"
          min={spec.min}
          max={spec.max}
          step={spec.step ?? 1}
          value={Number(v)}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onChange(Math.min(spec.max, Math.max(spec.min, n)))
          }}
          aria-label={`${spec.label}, number`}
          className="w-16 rounded-md border border-border bg-background px-1.5 py-0.5 text-right tabular-nums text-foreground"
        />
      </label>
    )
  return (
    <Switch checked={v === true} onCheckedChange={(on) => onChange(on)} aria-label={spec.label} />
  )
}

/** Every extra option of a model that applies with these values. */
export function ExtrasControls({
  values,
  caps,
  onChange,
  row,
  provider
}: {
  values: ImageOptionValues
  caps: ImageCaps
  onChange: (id: string, v: OptionValue) => void
  row: (spec: OptionSpec, control: React.ReactNode) => React.ReactNode
  /** The image model's provider (labels a model an option names). */
  provider?: ProviderId
}) {
  return (
    <>
      {caps.extras
        .filter((s) => s.unavailable || extraApplies(s, values))
        .map((s) =>
          row(
            s,
            s.unavailable ? (
              <span className="text-2xs text-muted-foreground" data-option-unavailable={s.id}>
                Unavailable: {s.unavailable.charAt(0).toLowerCase() + s.unavailable.slice(1)}
              </span>
            ) : (
              <ExtraControl
                spec={s}
                value={values.extras[s.id]}
                onChange={(v) => onChange(s.id, v)}
                provider={provider}
              />
            )
          )
        )}
    </>
  )
}
