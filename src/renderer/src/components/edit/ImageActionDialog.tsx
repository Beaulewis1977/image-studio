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
import { copyWords, makeCopy } from '@/lib/attachments'
import { modelLabel, useCatalog } from '@/lib/models'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

const TITLE: Record<ImageAction['kind'], string> = {
  variation: 'Variations',
  regenerate: 'Regenerate',
  background: 'Remove background'
}

const WHAT: Record<ImageAction['kind'], string> = {
  variation:
    'New versions of this image that keep its subject, style and composition. Each one is billed, and the image goes in as input.',
  regenerate:
    'The same request again: an edit repeats the same edit (same images, mask and prompt); a new image repeats its prompt.',
  background:
    'An AI edit to a transparent background (PNG). The model redraws the image, so small details may change.'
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
  const [est, setEst] = useState<Estimate | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** A copy of the image you OK'd here (PNG or smaller), when the model can't take it as it is. */
  const [copyId, setCopyId] = useState<string | undefined>(undefined)
  const action: ImageAction = { kind, sourceId: asset.id }
  const extra = {
    ...(kind === 'variation' ? { count } : {}),
    ...(note.trim() ? { note } : {}),
    ...(copyId ? { copyId } : {})
  }
  const needs = est?.inputs?.find((p) => p.assetId === asset.id && p.needs.length)

  useEffect(() => {
    if (!open) return
    let live = true
    void api.sendDefaults(sessionId).then((b) => live && setBase(b))
    return () => {
      live = false
    }
  }, [open, sessionId])

  useEffect(() => {
    if (!base) return
    let live = true
    const t = window.setTimeout(() => {
      api.estimateImageAction(sessionId, base, action, extra).then(
        (e) => {
          if (!live) return
          setEst(e)
          // A copy the model needs is offered below (not a problem you can't fix here).
          const fixable = e.inputs?.some((p) => p.needs.length)
          setProblem(fixable ? null : (e.inputProblem ?? null))
        },
        (e) => {
          if (!live) return
          setEst(null)
          setProblem(errorMessage(e))
        }
      )
    }, 200)
    return () => {
      live = false
      window.clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, count, note, kind, asset.id, sessionId, copyId])

  const run = async (): Promise<void> => {
    if (!base) return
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

  /** Make the copy the model needs (after you click: never by itself). */
  const approveCopy = async (): Promise<void> => {
    if (!needs) return
    setBusy(true)
    try {
      const it = await makeCopy(
        {
          assetId: asset.id,
          role: 'edit',
          name: asset.name,
          ...(needs.send.assetId !== asset.id ? { sendAssetId: needs.send.assetId } : {})
        },
        needs
      )
      setCopyId(it.sendAssetId)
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
          <div className="text-2xs text-muted-foreground">
            Direct with {base ? modelLabel(catalog, base.imageModel) : '…'}
            {kind === 'regenerate' && asset.imageRef
              ? ` (it was made with ${modelLabel(catalog, asset.imageRef)})`
              : ''}
          </div>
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
          {kind !== 'regenerate' && (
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
            {!est && !problem ? <Loader2 className="size-3.5 animate-spin" /> : null}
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
          {needs && (
            <div className="rounded-md bg-warning-soft px-2.5 py-2 text-2xs" data-action-needs>
              <p>
                {base ? modelLabel(catalog, base.imageModel) : 'The model'} can’t take this image as
                it is: it needs {copyWords(needs)}. {needs.needs.map((n) => n.why).join(' ')} Your
                image stays as it is.
              </p>
              <Button
                size="xs"
                variant="secondary"
                className="mt-1.5"
                disabled={busy}
                onClick={() => void approveCopy()}
                data-action-make-copy
              >
                Make the copy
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
            disabled={busy || !est || !!problem || !!needs || !!est.confirm?.blocked}
            onClick={() => void run()}
            data-action-run
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {kind === 'variation' ? `Make ${count}` : TITLE[kind]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
