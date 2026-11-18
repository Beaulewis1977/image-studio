// Controls for the generation options, limited to what the chosen model
// supports: options it doesn't have are disabled, with the reason as their
// tooltip. Reused by the composer's options popover in Phase 2.

import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import {
  STANDARD_SIZES,
  sizeIsExperimental,
  sizeProblem,
  type ImageCapabilities
} from '@shared/openai/capabilities'
import { ALPHA_FORMATS, canStream, optionLabel } from '@shared/openai/options'
import type {
  ImageBackground,
  ImageComplexity,
  ImageFormat,
  ImageModeration,
  ImageQuality
} from '@shared/types'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Segmented } from '../ui/segmented'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '../ui/select'

const QUALITIES: ImageQuality[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']
const FORMATS: ImageFormat[] = ['png', 'webp', 'jpeg', 'gif', 'svg']
const BACKGROUNDS: ImageBackground[] = ['auto', 'opaque', 'transparent']

export function QualityControl({
  value,
  caps,
  onChange
}: {
  value: ImageQuality
  caps: ImageCapabilities
  onChange: (q: ImageQuality) => void
}) {
  return (
    <Segmented
      ariaLabel="Quality"
      value={value}
      onChange={onChange}
      options={QUALITIES.map((q) => ({
        value: q,
        label: optionLabel(q),
        disabled: !caps.qualities.includes(q),
        title: caps.qualities.includes(q)
          ? undefined
          : `${caps.label} goes up to ${optionLabel(caps.qualities[caps.qualities.length - 1])}`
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
  '3840x2160': '4K 16:9 · 3840 × 2160'
}
const CUSTOM_PRESETS = ['1536x864', '864x1536', '2048x2048', '2560x1440', '3840x2160']

export function SizeControl({
  value,
  caps,
  onChange
}: {
  value: string
  caps: ImageCapabilities
  onChange: (size: string) => void
}) {
  const known = ['auto', ...STANDARD_SIZES, ...(caps.customSize ? CUSTOM_PRESETS : [])]
  const isCustom = !known.includes(value)
  const [custom, setCustom] = useState(isCustom ? value : '')
  const [editing, setEditing] = useState(isCustom)
  const problem = custom ? sizeProblem(custom, caps) : null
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
        <SelectTrigger aria-label="Size" className="w-[250px]">
          <SelectValue>
            {isCustom
              ? `Custom · ${value.replace('x', ' × ')}`
              : editing
                ? 'Custom…'
                : SIZE_NAMES[value]}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>Every model</SelectLabel>
            {['auto', ...STANDARD_SIZES].map((s) => (
              <SelectItem key={s} value={s}>
                {SIZE_NAMES[s]}
              </SelectItem>
            ))}
          </SelectGroup>
          {caps.customSize && (
            <SelectGroup>
              <SelectLabel>{caps.label}</SelectLabel>
              {CUSTOM_PRESETS.map((s) => (
                <SelectItem
                  key={s}
                  value={s}
                  hint={sizeIsExperimental(s, caps) ? 'Experimental on this model' : undefined}
                >
                  {SIZE_NAMES[s]}
                </SelectItem>
              ))}
              <SelectItem value="custom">Custom…</SelectItem>
            </SelectGroup>
          )}
        </SelectContent>
      </Select>
      {(editing || isCustom) && caps.customSize && (
        <form
          className="flex items-start gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (custom && !problem) onChange(custom.trim())
          }}
        >
          <div>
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
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={!custom || !!problem}>
            Use size
          </Button>
        </form>
      )}
      {(editing || isCustom) && problem && (
        <div className="max-w-[300px] text-right text-2xs text-destructive">{problem}</div>
      )}
      {sizeIsExperimental(value, caps) && (
        <div className="text-2xs text-warning">
          Sizes above 2560 × 1440 are experimental on {caps.label}.
        </div>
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

export function FormatControl({
  value,
  caps,
  onChange
}: {
  value: ImageFormat
  caps: ImageCapabilities
  onChange: (f: ImageFormat) => void
}) {
  return (
    <Segmented
      ariaLabel="File format"
      value={value}
      onChange={onChange}
      options={FORMATS.map((f) => ({
        value: f,
        label: optionLabel(f),
        disabled: !caps.formats.includes(f),
        title: !caps.formats.includes(f)
          ? `${caps.label} doesn’t make ${optionLabel(f)} files`
          : caps.previewFormats?.includes(f)
            ? `${optionLabel(f)} may need preview access on your OpenAI account`
            : undefined
      }))}
    />
  )
}

export function BackgroundControl({
  value,
  format,
  caps,
  onChange
}: {
  value: ImageBackground
  format: ImageFormat
  caps: ImageCapabilities
  onChange: (b: ImageBackground) => void
}) {
  const alpha = (ALPHA_FORMATS as readonly string[]).includes(format)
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
            ? `${caps.label} doesn’t support it`
            : noAlpha
              ? 'Transparent needs PNG or WebP'
              : b === 'transparent' && caps.transparentPreview
                ? `A preview feature on ${caps.label}`
                : undefined
        }
      })}
    />
  )
}

export function ComplexityControl({
  value,
  caps,
  onChange
}: {
  value: ImageComplexity
  caps: ImageCapabilities
  onChange: (c: ImageComplexity) => void
}) {
  const levels: ImageComplexity[] = ['low', 'medium', 'high']
  return (
    <Segmented
      ariaLabel="Complexity"
      value={value}
      onChange={onChange}
      options={levels.map((c) => ({
        value: c,
        label: optionLabel(c),
        disabled: !caps.complexity?.includes(c),
        title: caps.complexity ? undefined : `Not used by ${caps.label}`
      }))}
    />
  )
}

export function ModerationControl({
  value,
  onChange
}: {
  value: ImageModeration
  onChange: (m: ImageModeration) => void
}) {
  return (
    <Segmented
      ariaLabel="Moderation"
      value={value}
      onChange={onChange}
      options={[
        { value: 'auto', label: 'Auto' },
        { value: 'low', label: 'Low' }
      ]}
    />
  )
}

export function PartialsControl({
  value,
  max,
  format,
  onChange
}: {
  value: number
  max: number
  format: ImageFormat
  onChange: (n: number) => void
}) {
  const streams = canStream(format)
  return (
    <Segmented
      ariaLabel="Previews"
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      options={[0, 1, 2, 3].map((n) => ({
        value: String(n),
        label: n === 0 ? 'None' : String(n),
        disabled: n > max || (!streams && n > 0),
        title: !streams ? `${optionLabel(format)} output doesn’t stream previews` : undefined
      }))}
    />
  )
}
