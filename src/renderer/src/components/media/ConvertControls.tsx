// The conversion options (Phase 7), shared by the Convert dialog and
// Settings → Video & animation → Conversion defaults: output format (those
// ffmpeg can't make are off, with why), frames per second, width, loop /
// repeat, and WebP's quality.

import type { FfmpegEncoders } from '@shared/ffmpeg'
import { OUTPUTS, type AnimationSettings, type OutputFormat } from '@shared/recipe'
import { Segmented } from '../ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/checkbox'
import { FORMAT_ORDER, formatProblem } from '@/lib/convert'

const FPS = [0, 10, 12, 15, 24, 30, 50, 60]
const WIDTHS = [0, 256, 384, 512, 768, 1024, 1536, 2048]
const PLAYS = [0, 1, 2, 3, 5, 10]

function Choice({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: number
  options: { value: number; label: string }[]
  onChange: (n: number) => void
}) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger aria-label={label} className="w-[150px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={String(o.value)}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ConvertControls({
  value,
  onChange,
  encoders,
  maxWidth,
  frames,
  formats = FORMAT_ORDER,
  noWidth,
  row
}: {
  value: AnimationSettings
  onChange: (patch: Partial<AnimationSettings>) => void
  encoders?: FfmpegEncoders
  /** The source's width (wider isn't offered). */
  maxWidth?: number
  /** From stills: show the frame length. */
  frames?: boolean
  /** The formats offered (default: the animation formats of Settings). */
  formats?: OutputFormat[]
  /** Hide the width (an SVG is drawn at its own width). */
  noWidth?: boolean
  row: (label: string, control: React.ReactNode, hint?: string) => React.ReactNode
}) {
  const spec = OUTPUTS[value.format]
  return (
    <>
      {row(
        'Format',
        <Segmented
          ariaLabel="Output format"
          value={value.format}
          onChange={(format) => onChange({ format })}
          options={formats.map((f) => ({
            value: f,
            label: OUTPUTS[f].label.replace(' (H.264)', ''),
            disabled: !!formatProblem(f, encoders),
            title: formatProblem(f, encoders) ?? OUTPUTS[f].label
          }))}
        />
      )}
      {frames &&
        row(
          'Frame length',
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="number"
              aria-label="Frame length (ms)"
              min={20}
              max={10000}
              step={10}
              value={value.frameMs}
              onChange={(e) => onChange({ frameMs: Math.max(20, Number(e.target.value) || 200) })}
              className="w-20 rounded-md border border-border bg-background px-2 py-1 text-right tabular-nums"
            />
            ms each
          </label>
        )}
      {!spec.still &&
        row(
          'Frames per second',
          <Choice
            label="Frames per second"
            value={value.fps}
            onChange={(fps) => onChange({ fps })}
            options={FPS.map((n) => ({ value: n, label: n === 0 ? 'Keep' : `${n} fps` }))}
          />
        )}
      {!noWidth &&
        row(
          'Width',
          <Choice
            label="Width"
            value={value.width}
            onChange={(width) => onChange({ width })}
            options={WIDTHS.filter((w) => !maxWidth || w === 0 || w <= maxWidth).map((w) => ({
              value: w,
              label: w === 0 ? 'Keep' : `${w} px`
            }))}
          />,
          'The height follows (the shape is kept).'
        )}
      {spec.still
        ? null
        : spec.loops
          ? row(
              'Loop',
              <Choice
                label="Loop"
                value={value.plays}
                onChange={(plays) => onChange({ plays })}
                options={PLAYS.map((n) => ({
                  value: n,
                  label: n === 0 ? 'Forever' : n === 1 ? 'Play once' : `Play ${n} times`
                }))}
              />
            )
          : row(
              'Repeat',
              <Choice
                label="Repeat"
                value={value.repeat}
                onChange={(repeat) => onChange({ repeat })}
                options={[1, 2, 3, 5, 10].map((n) => ({
                  value: n,
                  label: n === 1 ? 'Once (players loop it)' : `${n} times in the file`
                }))}
              />,
              'Videos can’t loop by themselves: the app’s player loops them.'
            )}
      {spec.quality &&
        row(
          'WebP quality',
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={value.webpQuality}
                disabled={value.webpLossless}
                onChange={(e) => onChange({ webpQuality: Number(e.target.value) })}
                className="w-28 accent-[var(--primary)]"
                aria-label="WebP quality"
              />
              <span className="w-7 text-right tabular-nums">{value.webpQuality}</span>
            </label>
            <label className="flex items-center gap-1.5 text-xs">
              <Switch
                checked={value.webpLossless}
                onCheckedChange={(on) => onChange({ webpLossless: on })}
                aria-label="Lossless"
              />
              Lossless
            </label>
          </div>
        )}
    </>
  )
}
