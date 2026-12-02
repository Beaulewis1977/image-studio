// The prompt helper's reply (Phase 14b): the prompt in a box, any
// "Settings:" line as a note under it (shown, never applied), and
//  - Use in Direct: the prompt into the composer in Direct mode, with the
//    request's images, uses, notes, mask and settings (nothing is sent until
//    you press Send; the image records that the helper wrote it);
//  - Edit: your rough request and its images back in the composer, to change
//    and write again;
//  - Try again: the same request again, as a new helper message (through the
//    gate like any message). Neither sends anything to the image model.

import { toast } from 'sonner'
import { Pencil, RotateCcw, SquareArrowOutUpRight } from 'lucide-react'
import type { Message } from '@shared/chat'
import { splitHelperReply } from '@shared/prompt-helper'
import { api, errorMessage } from '@/lib/api'
import { roleOf } from '@/lib/attachments'
import { reuseInComposer, type ReusePick } from '@/lib/reuse'
import { modelInfo, useCatalog } from '@/lib/models'
import { Button } from '../ui/button'

/** The request's images as the composer takes them back. */
function inputsOf(asked: Message): ReusePick['inputs'] {
  return (asked.attachments ?? []).map((a) => ({
    assetId: a.assetId,
    role: a.role,
    ...(a.sendAssetId ? { sendAssetId: a.sendAssetId } : {}),
    ...(a.maskId ? { maskId: a.maskId } : {}),
    ...(a.markupId ? { markupId: a.markupId } : {}),
    ...roleOf(a)
  }))
}

export function PromptCard({ m, asked }: { m: Message; asked?: Message }) {
  const catalog = useCatalog()
  const { prompt, settings } = splitHelperReply(m.text)
  const done = m.status === 'done' && !!prompt
  const send = asked?.send
  const label = send ? (modelInfo(catalog, send.imageModel)?.label ?? send.imageModel.model) : ''
  const fill = (pick: ReusePick, what: string): void => {
    reuseInComposer(m.sessionId, pick)
    toast(`${what} (Direct mode): nothing is sent until you press Send`)
  }
  const useIt = (): void => {
    if (!asked || !send) return
    fill(
      {
        prompt,
        promptBy: m.id,
        imageModel: send.imageModel,
        image: send.image,
        inputs: inputsOf(asked)
      },
      'The prompt is in the composer'
    )
  }
  const edit = (): void => {
    if (!asked || !send) return
    fill(
      {
        prompt: asked.text,
        imageModel: send.imageModel,
        image: send.image,
        inputs: inputsOf(asked)
      },
      'Your request is back in the composer'
    )
  }
  const again = (): void => {
    if (!asked || !send) return
    api
      .send(m.sessionId, {
        ...send,
        mode: 'general',
        helper: true,
        text: asked.text,
        ...(asked.attachments?.length ? { attachments: asked.attachments } : {}),
        ...(asked.preset ? { preset: asked.preset } : {})
      })
      .catch((e: unknown) => toast.error('Not sent', { description: errorMessage(e) }))
  }
  return (
    <div className="rounded-xl border border-border bg-card p-3" data-prompt-card>
      <div className="mb-1.5 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
        Prompt{label ? ` for ${label}` : ''}
      </div>
      <p className="selectable text-[14px] leading-[1.6] whitespace-pre-wrap" data-helper-prompt>
        {prompt}
      </p>
      {settings && (
        <p className="mt-2 text-2xs text-warning" data-helper-settings>
          Suggested settings (change them yourself; nothing is changed): {settings}
        </p>
      )}
      {done && asked && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" onClick={useIt} data-use-in-direct>
            <SquareArrowOutUpRight /> Use in Direct
          </Button>
          <Button size="sm" variant="outline" onClick={edit} data-helper-edit>
            <Pencil /> Edit
          </Button>
          <Button size="sm" variant="outline" onClick={again} data-helper-again>
            <RotateCcw /> Try again
          </Button>
        </div>
      )}
    </div>
  )
}
