// Settings → Video & animation → Google video (Phase 9b): the video options
// (length, resolution, aspect ratio) the composer starts with, the chosen
// video model and its price, and what Google keeps. Only values the model's
// capability map lists are offered.

import type { ModelInfo, VideoCaps } from '@shared/providers/types'
import { videoResolutionLabel } from '@shared/options'
import { coerceVideoOptions, OMNI_VIDEO_FALLBACK, videoDurations } from '@shared/video-options'
import type { VideoOptionValues } from '@shared/types'
import { Segmented } from '@/components/ui/segmented'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

/** Omni's lengths and options, for when no video model is chosen yet. */
const FALLBACK: VideoCaps = OMNI_VIDEO_FALLBACK

/**
 * The resolutions Google upscales, as the notes name them ("1080p and 4K"),
 * and the longest length offered at each: the ones with a shorter longest
 * length, from the data (1.10.1's real-data check timed a 3 s clip at each;
 * longer lengths are estimated from it).
 */
const UPSCALED = (() => {
  const longest = Object.entries(FALLBACK.longest ?? {})
  const name = (r: string): string => (r === '4k' ? '4K' : r)
  return {
    names: longest.map(([r]) => name(r)).join(' and '),
    lengths: longest.map(([r, s]) => `${s} s at ${name(r)}`).join(' and '),
    many: longest.length > 1
  }
})()

const RATIO_LABEL: Record<string, string> = { '16:9': 'Landscape 16:9', '9:16': 'Portrait 9:16' }

export function VideoOptionsFields({
  value,
  model,
  offer,
  onChange
}: {
  value: VideoOptionValues | undefined
  /** The chosen video model (absent: none chosen). */
  model: ModelInfo | undefined
  /** With none chosen: the video model that's offered, for its price. */
  offer?: ModelInfo
  onChange: (v: VideoOptionValues) => void
}) {
  const caps = model?.video ?? FALLBACK
  const v = coerceVideoOptions(value, caps)
  // Only the lengths this resolution allows (1.10.1: 1080p and 4K can be shorter).
  const durations = videoDurations(caps, v.resolution)
  const shorter = durations.length < caps.durations.length
  const resolutions = caps.resolutions
  const ratios = caps.aspectRatios
  return (
    <div className="space-y-2" data-video-options>
      <div className="text-[13px]">
        {model ? (
          <>
            Video model: <span className="font-medium">{model.label}</span>
            {model.priceHint && <span className="text-muted-foreground"> · {model.priceHint}</span>}
          </>
        ) : (
          <span className="text-muted-foreground">
            No video model is chosen: pick one under Generation defaults → Image and video model, or
            in the composer’s Create picker (Video tab).
            {offer?.priceHint && (
              <span data-video-price>
                {' '}
                {offer.label}: {offer.priceHint}.
              </span>
            )}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13px]">Length</div>
          <div className="text-2xs text-muted-foreground">
            Always sent, so the estimate is the price (a length in the prompt doesn’t change it).
            {shorter && (
              <span data-video-longest>
                {' '}
                At {videoResolutionLabel(v.resolution)}, up to {durations[durations.length - 1]} s:
                a clip has to come back within the app’s time limit.
              </span>
            )}
          </div>
        </div>
        <Select
          value={String(v.duration)}
          onValueChange={(d) => onChange({ ...v, duration: Number(d) })}
        >
          <SelectTrigger aria-label="Video length" className="w-[110px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {durations.map((d) => (
              <SelectItem key={d} value={String(d)}>
                {d} s
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="text-[13px]">Resolution</div>
        <Segmented
          ariaLabel="Video resolution"
          value={v.resolution}
          onChange={(resolution) => onChange({ ...v, resolution })}
          options={resolutions.map((r) => ({ value: r, label: videoResolutionLabel(r) }))}
        />
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="text-[13px]">Aspect ratio</div>
        <Segmented
          ariaLabel="Video aspect ratio"
          value={v.aspectRatio}
          onChange={(aspectRatio) => onChange({ ...v, aspectRatio })}
          options={ratios.map((r) => ({ value: r, label: RATIO_LABEL[r] ?? r }))}
        />
      </div>
    </div>
  )
}

/** What Google keeps, and the rest you should know about Google video. */
export function GoogleVideoNotes() {
  return (
    <ul className="list-disc space-y-1 pl-4 text-2xs text-muted-foreground" data-video-notes>
      <li>
        Every clip asks first and shows its price (and the most it can cost), even under your
        budgets. The OK is always given on this PC.
      </li>
      <li>
        One clip at a time. It’s made in the background: you can keep chatting, and it appears in
        its card when it’s done. Stop on the card ends it (Google can’t cancel a clip, so it may
        still be charged).
      </li>
      <li>
        Sound is always made: describe the sound, music or dialogue you want in the prompt (or “no
        dialogue”).
      </li>
      <li>
        A clip is sent with store: false, as chat and images are: Google doesn’t keep it as a stored
        request, so nothing can be checked or picked up later. Google still keeps abuse-monitoring
        logs of prompts and responses (55 days on the paid tier), whatever the app sends. A clip is
        one request while the app runs: if the app closes while it’s being made, it’s lost and may
        still be charged (the app asks before quitting).
      </li>
      <li data-video-upscaled>
        {UPSCALED.names} {UPSCALED.many ? 'are' : 'is'} made with an upscaling step at Google, so{' '}
        {UPSCALED.many ? 'they read' : 'it reads'} “upscaled by Google”. A real 3 s clip was timed
        {UPSCALED.many ? ' at each' : ''}; longer lengths are estimated from it, so{' '}
        {UPSCALED.many ? 'they’re' : 'it’s'} offered up to {UPSCALED.lengths}. Google answers in
        about 15 s but sends the clip only once it’s done, and the app waits up to 290 s for it.
      </li>
      <li>Every Gemini Omni video carries Google’s invisible SynthID watermark.</li>
      <li>
        No Veo: Google shut down every Veo model in the Gemini API (October 2026). OpenAI shut down
        its video API in September 2026.
      </li>
    </ul>
  )
}
