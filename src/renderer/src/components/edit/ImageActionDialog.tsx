// Variations, Regenerate and Remove background, from an image card: each is
// a Direct message (your words, not a chat model's) with the image, so it
// goes through the queue, the spending gate and the daily cap like any other.
// The estimate shows first; it includes the image going in (input tokens).
//  - Variations: an edit asking for a variation (OpenAI retired its
//    variations endpoint and says to use edits).
//  - Regenerate: the same request again (an edit repeats the same edit).
//  - Remove background: an AI edit to a transparent PNG (not pixel-exact).

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, TriangleAlert } from 'lucide-react'
import type { Estimate, ImageAction, SendOptions } from '@shared/chat'
import type { Asset } from '@shared/entities'
import { api, errorMessage } from '@/lib/api'
import { formatCost } from '@/lib/cost'
import { copyWords, imageUrl, makeCopy } from '@/lib/attachments'
import { modelLabel, useCatalog } from '@/lib/models'
import { unusableNote } from '@shared/model-choice'
import type { ModelRef } from '@shared/providers/types'
import { ModelPicker } from '../models/ModelPicker'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import {
  sizeLabel,
  twoKTier,
  UPSCALE_MODEL,
  UPSCALE_TARGETS,
  type UpscaleTarget
} from '@shared/upscale'

const TITLE: Record<ImageAction['kind'], string> = {
  variation: 'Variations',
  regenerate: 'Regenerate',
  background: 'Remove background',
  upscale: 'Upscale'
}

const WHAT: Record<ImageAction['kind'], string> = {
  variation:
    'New versions of this image that keep its subject, style and composition. Each one is billed, and the image goes in as input.',
  regenerate:
    'The same request again: an edit repeats the same edit (same images, mask and prompt); a new image repeats its prompt.',
  background:
    'An AI edit to a transparent background (PNG). The model redraws the image, so small details may change.',
  upscale:
    'Google enlarges this image with Nano Banana 3: upscaling, with no prompt, so it adds detail of its own. You get a new PNG; this image stays exactly as it is.'
}

export function ImageActionDialog({
  sessionId,
  asset,
  kind,
  open,
  onOpenChange
}: {
  sessionId: string
  asset: Asset
  kind: ImageAction['kind']
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const catalog = useCatalog()
  const defaultCount = useApp((s) => s.settings.edits.variationCount)
  const [base, setBase] = useState<SendOptions | null>(null)
  const [count, setCount] = useState(defaultCount)
  const [note, setNote] = useState('')
  /** Upscale (1.10.0): the size asked for. */
  const [target, setTarget] = useState<UpscaleTarget>('2K')
  /** 8K needs a 2K-tier image (Google's rule): otherwise it isn't offered. */
  const eightK =
    kind === 'upscale' &&
    asset.width &&
    asset.height &&
    !twoKTier(asset as { width: number; height: number })
      ? `${sizeLabel('8K')} needs an image of at least 2K (this one is ${asset.width}×${asset.height}): upscale it to 2K first, then that one to 8K.`
      : null
  const [est, setEst] = useState<Estimate | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Copies you OK'd here (PNG or smaller) for inputs the model can't take as they are, by input. */
  const [copies, setCopies] = useState<
    { assetId: string; copyId: string; maskId?: string; markupId?: string }[]
  >([])
  /** Regenerate of a built-in tool edit: you OK'd the image the app found as its source. */
  const inferred = kind === 'regenerate' && !!asset.lineage?.inferred
  const [confirmInferred, setConfirmInferred] = useState(false)
  /** The image the app found as that edit's source (shown, so you can check the guess). */
  const guessId = inferred ? (asset.lineage?.inputIds[0] ?? asset.lineage?.parentId) : undefined
  const [guess, setGuess] = useState<Asset | null | undefined>(undefined)
  const action: ImageAction = { kind, sourceId: asset.id }
  /**
   * Regenerate (1.9.0) always uses the model the image was made with; when
   * that one is hidden or not available, nothing runs until you pick another.
   */
  const [picked, setPicked] = useState<ModelRef | null>(null)
  const original =
    kind === 'regenerate' && asset.imageRef ? unusableNote(catalog, asset.imageRef, 'image') : null
  /**
   * The image model it runs with (round 2 of the 1.9.0 review, P2 #5):
   * Regenerate's own, or the one you picked; otherwise the composer's.
   */
  const runsWith =
    kind === 'upscale'
      ? UPSCALE_MODEL
      : kind === 'regenerate' && asset.imageRef
        ? (picked ?? asset.imageRef)
        : base?.imageModel
  const extra = {
    ...(picked ? { imageModel: picked } : {}),
    ...(kind === 'variation' ? { count } : {}),
    ...(kind === 'upscale' ? { target } : {}),
    ...(note.trim() ? { note } : {}),
    ...(copies.length ? { copies } : {}),
    ...(confirmInferred ? { confirmInferred: true } : {})
  }
  const needs = est?.inputs?.filter((p) => p.needs.length) ?? []
  /** The options the shown estimate is for: Run waits until it matches what you've picked. */
  const optionsKey = JSON.stringify([
    kind,
    asset.id,
    sessionId,
    count,
    note,
    copies,
    picked,
    target
  ])
  const [estFor, setEstFor] = useState<string | null>(null)
  const current = estFor === optionsKey

  useEffect(() => {
    if (!open) return
    let live = true
    void api.sendDefaults(sessionId).then((b) => live && setBase(b))
    return () => {
      live = false
    }
  }, [open, sessionId])

  useEffect(() => {
    if (!open || !guessId) return
    let live = true
    void api.getAsset(guessId).then(
      (a) => live && setGuess(a ?? null),
      () => live && setGuess(null)
    )
    return () => {
      live = false
    }
  }, [open, guessId])

  useEffect(() => {
    if (!base) return
    let live = true
    const t = window.setTimeout(() => {
      // The estimate is shown before you OK a guessed source (it sends nothing);
      // Regenerate itself waits for the OK.
      const forEstimate = inferred ? { ...extra, confirmInferred: true } : extra
      const key = optionsKey
      api.estimateImageAction(sessionId, base, action, forEstimate).then(
        (e) => {
          if (!live) return
          setEst(e)
          setEstFor(key)
          // A copy the model needs is offered below (not a problem you can't fix here).
          const fixable = e.inputs?.some((p) => p.needs.length)
          setProblem(fixable ? null : (e.inputProblem ?? null))
        },
        (e) => {
          if (!live) return
          setEst(null)
          setEstFor(key)
          setProblem(errorMessage(e))
        }
      )
    }, 200)
    return () => {
      live = false
      window.clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, count, note, kind, asset.id, sessionId, copies, picked, target])

  const run = async (): Promise<void> => {
    if (!base || !current) return
    setBusy(true)
    try {
      await api.runImageAction(sessionId, base, action, extra)
      onOpenChange(false)
    } catch (e) {
      toast.error(`${TITLE[kind]} wasn’t sent`, { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  /** Make the copies the model needs (after you click: never by itself); a mask is scaled with its image. */
  const approveCopies = async (): Promise<void> => {
    setBusy(true)
    try {
      let next = copies
      for (const p of needs) {
        const it = await makeCopy(
          {
            assetId: p.assetId,
            role: p.role,
            name: asset.name,
            ...(p.send.assetId !== p.assetId ? { sendAssetId: p.send.assetId } : {}),
            ...(p.layer?.kind === 'mask' ? { maskId: p.layer.assetId } : {}),
            ...(p.layer?.kind === 'markup' ? { markupId: p.layer.assetId } : {})
          },
          p
        )
        next = [
          ...next.filter((c) => c.assetId !== p.assetId),
          {
            assetId: p.assetId,
            copyId: it.sendAssetId!,
            ...(it.maskId && it.maskId !== p.layer?.assetId ? { maskId: it.maskId } : {}),
            ...(it.markupId && it.markupId !== p.layer?.assetId ? { markupId: it.markupId } : {})
          }
        ]
      }
      setCopies(next)
    } catch (e) {
      toast.error('The copy wasn’t made', { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-md" data-image-action={kind}>
        <DialogHeader title={TITLE[kind]} description={WHAT[kind]} />
        <div className="space-y-3 px-5 py-3 text-[13px]">
          <div className="text-2xs text-muted-foreground" data-action-model>
            Direct with {runsWith ? modelLabel(catalog, runsWith) : '…'}
            {kind === 'regenerate' && asset.imageRef && picked
              ? ` (it was made with ${modelLabel(catalog, asset.imageRef)})`
              : ''}
          </div>
          {original && (
            <div className="space-y-1.5" data-regenerate-model>
              <p className="text-xs text-warning">{original}</p>
              <ModelPicker
                kinds={['image']}
                value={{ image: picked ?? asset.imageRef }}
                onPick={(_, ref) => setPicked(ref)}
                ariaLabel="Image model for Regenerate"
              />
            </div>
          )}
          {kind === 'variation' && (
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="variation-count" className="text-[12.5px] text-muted-foreground">
                How many
              </label>
              <Select value={String(count)} onValueChange={(v) => setCount(Number(v))}>
                <SelectTrigger id="variation-count" aria-label="How many" className="w-[90px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {kind === 'upscale' && (
            <div className="space-y-1.5" data-upscale>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="upscale-to" className="text-[12.5px] text-muted-foreground">
                  Upscale to
                </label>
                <Select value={target} onValueChange={(v) => setTarget(v as UpscaleTarget)}>
                  <SelectTrigger id="upscale-to" aria-label="Upscale to" className="w-[210px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {UPSCALE_TARGETS.map((t) => (
                      <SelectItem key={t} value={t} disabled={t === '8K' && !!eightK}>
                        {sizeLabel(t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {eightK && (
                <p className="text-2xs text-muted-foreground" data-upscale-8k>
                  {eightK}
                </p>
              )}
              <p className="text-2xs text-muted-foreground">
                As a PNG. Google decides the exact size and keeps the image’s shape.
              </p>
            </div>
          )}
          {kind !== 'regenerate' && kind !== 'upscale' && (
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                kind === 'variation' ? 'What to vary (optional)' : 'Anything to keep (optional)'
              }
              aria-label={kind === 'variation' ? 'What to vary' : 'Anything to keep'}
              maxLength={2000}
            />
          )}
          <div className="flex items-center gap-1.5 text-[12.5px]" data-action-estimate>
            {(!est && !problem) || (est && !current) ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : null}
            {est && (
              <>
                <span className="font-medium tabular-nums">≈ {formatCost(est.cost)}</span>
                <span className="text-2xs text-muted-foreground">(with the image going in)</span>
              </>
            )}
          </div>
          {est?.confirm && (
            <p className="flex items-start gap-1.5 text-2xs text-warning">
              <TriangleAlert className="mt-px size-3 shrink-0" />
              {est.confirm.blocked
                ? est.confirm.message
                : `You’ll be asked first: ${est.confirm.message}`}
            </p>
          )}
          {inferred && (
            <div className="space-y-2 rounded-md border border-border px-2.5 py-2 text-2xs">
              <p>
                The chat’s image tool didn’t say which image it edited. The app found the newest
                image before it:
              </p>
              {guessId && guess !== null ? (
                <div className="flex items-center gap-2" data-action-guess={guessId}>
                  <img
                    src={imageUrl(guessId, 'thumb-256')}
                    alt=""
                    className="checkerboard size-12 shrink-0 rounded border border-border object-cover"
                  />
                  <span className="min-w-0 truncate">{guess?.name ?? '…'}</span>
                </div>
              ) : (
                <p className="text-destructive">That image isn’t there any more.</p>
              )}
              <label className="flex items-start gap-2" data-action-inferred>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={confirmInferred}
                  disabled={!guessId || guess === null}
                  onChange={(e) => setConfirmInferred(e.target.checked)}
                />
                <span>That’s the right image: regenerate from it.</span>
              </label>
            </div>
          )}
          {needs.length > 0 && (
            <div className="rounded-md bg-warning-soft px-2.5 py-2 text-2xs" data-action-needs>
              <p>
                {runsWith ? modelLabel(catalog, runsWith) : 'The model'} can’t take{' '}
                {needs.length === 1 ? 'an image' : `${needs.length} images`} as they are:{' '}
                {needs
                  .map((p) => `${copyWords(p)}. ${p.needs.map((n) => n.why).join(' ')}`)
                  .join(' ')}{' '}
                Your images stay as they are.
              </p>
              <Button
                size="xs"
                variant="secondary"
                className="mt-1.5"
                disabled={busy}
                onClick={() => void approveCopies()}
                data-action-make-copy
              >
                Make the {needs.length === 1 ? 'copy' : 'copies'}
              </Button>
            </div>
          )}
          {problem && (
            <p className="text-2xs text-destructive" role="alert" data-action-problem>
              {problem}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={
              busy ||
              !est ||
              !current ||
              !!problem ||
              needs.length > 0 ||
              !!est.confirm?.blocked ||
              (inferred && !confirmInferred)
            }
            onClick={() => void run()}
            data-action-run
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {kind === 'variation'
              ? `Make ${count}`
              : kind === 'upscale'
                ? `Upscale to ${sizeLabel(target)}`
                : TITLE[kind]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
