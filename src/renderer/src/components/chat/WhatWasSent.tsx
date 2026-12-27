// "What was sent" (Phase 14a): for any image, exactly what produced it: the
// prompt, settings, images sent in order, the instructions, the skills (with
// the step each was read in), files and cost. Copy prompt, Reuse in Direct
// (fills the composer, sends nothing) and Copy details (plain text: never
// keys, never paths). Read-only on the phone. Images made before 1.5.0 show
// what their record has.

import { isCodeDrawing } from '@shared/chat'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Copy, Repeat } from 'lucide-react'
import type { Asset } from '@shared/entities'
import type { ReplySent } from '@shared/sent'
import { api, errorMessage } from '@/lib/api'
import { imageUrl } from '@/lib/image-url'
import { formatCost } from '@/lib/cost'
import { imageOptionsOf, reuseInComposer } from '@/lib/reuse'
import { roleOf } from '@/lib/attachments'
import { PURPOSE_LABEL } from '@shared/edits'
import {
  HOW,
  NOT_RECORDED,
  readWords,
  sentDetails,
  sentPrompt,
  sentSettings,
  sentUses,
  stepWord
} from '@/lib/sent'
import { openSession } from '@/lib/store'
import { Button } from '../ui/button'

function Section({
  title,
  children,
  onOpen
}: {
  title: string
  children: ReactNode
  onOpen?: () => void
}) {
  return (
    <details
      className="border-b border-border/60 py-1.5"
      onToggle={(e) => (e.currentTarget.open ? onOpen?.() : undefined)}
      data-sent-section={title}
    >
      <summary className="cursor-default text-[12px] font-medium">{title}</summary>
      <div className="mt-1.5 text-[12px]">{children}</div>
    </details>
  )
}

function Text({ sha }: { sha: string }) {
  const [text, setText] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    void api.sentText(sha).then(
      (t) => live && setText(t),
      () => live && setText(null)
    )
    return () => {
      live = false
    }
  }, [sha])
  if (text === undefined) return <span className="text-muted-foreground">Reading…</span>
  if (text === null) return <span className="text-muted-foreground">The text isn’t kept.</span>
  return (
    <pre className="max-h-[300px] overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-2 font-mono text-[11px]">
      {text}
    </pre>
  )
}

/**
 * What a reply sent (Phase 14a): its instructions and skills. In an image's
 * panel, and under a prompt helper's Prompt card (Phase 14b).
 */
export function ReplySections({ reply, step }: { reply: ReplySent; step?: number }) {
  const loaded = reply.loaded ?? []
  return (
    <>
      <Section title="Instructions">
        <Text sha={reply.instructions} />
      </Section>
      <Section title="Skills">
        {reply.skills.length + loaded.length === 0 ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <ul className="space-y-1" data-sent-skills>
            {[...reply.skills.filter((k) => k.how !== 'listed'), ...loaded].map((k, i) => (
              <li key={`${k.name}-${k.how}-${i}`} data-sent-skill={`${k.how}:${k.name}`}>
                <span className="font-medium">{k.name}</span>{' '}
                <span className="text-muted-foreground">
                  {HOW[k.how]}
                  {k.rule ? ` (${k.rule})` : ''}
                  {k.how === 'loaded' && k.step !== undefined
                    ? ` in ${stepWord(k.step)}${step !== undefined ? (k.step === step ? ', the same step as the image (too late for it)' : `; image in ${stepWord(step)}`) : ''}`
                    : ''}
                  {k.version ? ` · v${k.version}` : ''}
                </span>
                <details className="ml-2">
                  <summary className="cursor-default text-2xs text-muted-foreground">Text</summary>
                  <Text sha={k.sha256} />
                </details>
              </li>
            ))}
            {reply.skills.some((k) => k.how === 'listed') && (
              <li className="text-2xs text-muted-foreground">
                Listed (name and description only):{' '}
                {reply.skills
                  .filter((k) => k.how === 'listed')
                  .map((k) => k.name)
                  .join(', ')}
              </li>
            )}
          </ul>
        )}
        {reply.reads?.length ? (
          <div className="mt-2" data-sent-reads>
            <div className="text-2xs font-medium">Read from your folders</div>
            <ul className="text-2xs text-muted-foreground">
              {reply.reads.map((r, i) => (
                <li key={`${r.sha256}-${i}`}>{readWords(r)}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {reply.files?.length ? (
          <div className="mt-2" data-sent-files>
            <div className="text-2xs font-medium">Files</div>
            <ul className="text-2xs text-muted-foreground">
              {reply.files.map((f) => (
                <li key={`${f.name}-${f.sha256 ?? f.bytes}`}>
                  {f.name} · {f.kind.toUpperCase()} · {f.bytes.toLocaleString('en-US')} bytes
                  {f.sha256 ? ` · SHA-256 ${f.sha256.slice(0, 12)}…` : ''}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>
    </>
  )
}

type PanelProps = {
  asset: Asset
  readOnly?: boolean
  /** After Reuse in Direct (a dialog closes, so the composer can be used). */
  onReused?: () => void
}

/** Said first on a kept version (Phase 14c): it was made here, from the model's result. */
export const KEPT_NOTE = 'Made on this PC by Keep outside the mask (free, nothing sent)'

export function WhatWasSent(props: PanelProps) {
  // A kept version sent nothing: its keep lineage names the model's result
  // and the file it was composited onto, not images that went.
  return props.asset.lineage?.kind === 'keep' ? <KeptSent {...props} /> : <SentPanel {...props} />
}

/** A kept version: the note, then its model result's panel exactly as that shows it. */
function KeptSent({ asset: a, ...rest }: PanelProps) {
  const parentId = a.lineage?.parentId ?? null
  const [parent, setParent] = useState<Asset | null | undefined>(parentId ? undefined : null)
  useEffect(() => {
    if (!parentId) return
    let live = true
    void api.getAsset(parentId).then(
      (p) => live && setParent(p),
      () => live && setParent(null)
    )
    return () => {
      live = false
    }
  }, [parentId])
  return (
    <div data-sent-kept>
      <p className="mb-2 text-2xs" data-sent-kept-note>
        {KEPT_NOTE}.{parent ? ` What was sent for the model’s result (${parent.name}):` : ''}
      </p>
      {parent === undefined ? (
        <span className="text-2xs text-muted-foreground">Reading…</span>
      ) : parent ? (
        <SentPanel asset={parent} {...rest} />
      ) : (
        <span className="text-2xs text-muted-foreground">
          The model’s result isn’t in the gallery any more.
        </span>
      )}
    </div>
  )
}

function SentPanel({ asset: a, readOnly, onReused }: PanelProps) {
  const s = a.sent
  const p = sentPrompt(a)
  const uses = sentUses(a)
  const copy = (text: string, what: string): void =>
    void api.copyText(text).then(
      () => toast.success(`${what} copied`),
      (e: unknown) => toast.error('Couldn’t copy', { description: errorMessage(e) })
    )
  const reuse = (): void => {
    if (!a.sessionId || !p.text) return
    const ids = a.lineage?.inputIds ?? []
    const editKinds = new Set(['edit', 'mask', 'markup'])
    reuseInComposer(a.sessionId, {
      prompt: p.text,
      ...(a.imageRef ? { imageModel: a.imageRef } : {}),
      image: imageOptionsOf(a.options),
      inputs: ids.map((id, i) => ({
        assetId: id,
        role: i === 0 && a.lineage && editKinds.has(a.lineage.kind) ? 'edit' : 'reference',
        // The copy that actually went (sentIds), when it wasn't the image itself.
        ...(a.lineage?.sentIds?.[i] && a.lineage.sentIds[i] !== id
          ? { sendAssetId: a.lineage.sentIds[i] }
          : {}),
        ...(i === 0 && a.lineage?.maskId ? { maskId: a.lineage.maskId } : {}),
        ...(i === 0 && a.lineage?.markupId ? { markupId: a.lineage.markupId } : {}),
        // The use and note you gave it (Phase 14b).
        ...roleOf(s?.refs?.find((r) => r.assetId === id))
      }))
    })
    onReused?.()
    openSession(a.sessionId)
    toast('In the composer (Direct mode): nothing is sent until you press Send')
  }
  return (
    <div data-what-was-sent>
      {!s && <p className="mb-2 text-2xs text-muted-foreground">{NOT_RECORDED}.</p>}
      <Section title="Prompt">
        <div className="mb-1 text-2xs text-muted-foreground" data-sent-prompt-from>
          {p.from}
          {s?.helper && a.sessionId && (
            <>
              {' '}
              <button
                type="button"
                className="underline hover:text-foreground"
                onClick={() => {
                  onReused?.()
                  openSession(a.sessionId!, s.helper!.messageId)
                }}
                data-sent-helper-link
              >
                Show the helper’s reply
              </button>
            </>
          )}
        </div>
        <p className="whitespace-pre-wrap" data-sent-prompt>
          {p.text ?? '—'}
        </p>
      </Section>
      <Section title="Settings">
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
          {a.imageRef && (
            <>
              <dt className="text-muted-foreground">
                {isCodeDrawing(a) ? 'Drawn by' : 'Image model'}
              </dt>
              <dd>{a.imageRef.model}</dd>
            </>
          )}
          {a.chatRef && (
            <>
              <dt className="text-muted-foreground">Chat model</dt>
              <dd>{a.chatRef.model}</dd>
            </>
          )}
          {sentSettings(a).map(([k, v]) => (
            <span key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </span>
          ))}
        </dl>
        {s?.preset && (
          <div className="mt-1 text-2xs" data-sent-preset>
            Style preset: {s.preset.name}
          </div>
        )}
        {s?.notes?.length ? (
          <ul className="mt-1 list-disc pl-4 text-2xs text-muted-foreground">
            {s.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      <Section title="Images sent">
        {a.lineage?.inputIds.length ? (
          <div className="flex flex-wrap gap-2" data-sent-inputs>
            {a.lineage.inputIds.map((id, i) => (
              <figure key={`${id}-${i}`} className="w-[72px] text-center text-2xs">
                <img
                  src={imageUrl(a.lineage!.sentIds?.[i] ?? id, 'thumb-256')}
                  alt=""
                  className="h-[72px] w-[72px] rounded border border-border object-cover"
                />
                <figcaption className="text-muted-foreground">
                  {i + 1}
                  {i === 0 && a.lineage?.maskId ? ' · mask' : ''}
                  {i === 0 && a.lineage?.markupId ? ' · markup' : ''}
                  {a.lineage?.sentIds?.[i] && a.lineage.sentIds[i] !== id ? ' · copy' : ''}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
        {uses.length ? (
          <ul className="mt-1.5 space-y-0.5 text-2xs" data-sent-refs>
            {uses.map((r) => (
              <li key={`${r.assetId}-${r.n}`}>
                Image {r.n}
                {r.purpose ? `: ${PURPOSE_LABEL[r.purpose]}` : ''}
                {r.note ? <span className="text-muted-foreground"> · note: {r.note}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
      {s?.reply && <ReplySections reply={s.reply} step={s.step} />}
      <Section title="Cost">
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Estimate</dt>
          <dd>{s?.estimate ? formatCost(s.estimate) : s ? '—' : NOT_RECORDED}</dd>
          <dt className="text-muted-foreground">Cost</dt>
          <dd>{a.cost ? formatCost(a.cost) : '—'}</dd>
          {s?.name && (
            <>
              <dt className="text-muted-foreground">File name</dt>
              <dd>
                {s.name.from === 'fallback'
                  ? 'The usual naming'
                  : `${s.name.value} (${s.name.from === 'box' ? 'Name box' : 'chat model'})`}
              </dd>
            </>
          )}
        </dl>
      </Section>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {p.text && (
          <Button size="sm" variant="outline" onClick={() => copy(p.text!, 'Prompt')}>
            <Copy /> Copy prompt
          </Button>
        )}
        {!readOnly && a.sessionId && !isCodeDrawing(a) && (
          <Button
            size="sm"
            variant="outline"
            onClick={reuse}
            disabled={!p.text}
            title={
              p.text
                ? 'Fill the composer in Direct mode (nothing is sent)'
                : 'OpenAI didn’t return this prompt'
            }
            data-reuse-direct
          >
            <Repeat /> Reuse in Direct
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => copy(sentDetails(a), 'Details')}>
          <Copy /> Copy details
        </Button>
      </div>
    </div>
  )
}
