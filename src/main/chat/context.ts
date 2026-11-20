// Rebuilding a conversation from the app's own copy (no provider state
// needed): the session's messages up to a point → the provider interface's
// ContextItems, with every image the chat has made or been given named by a
// short handle (img_1, img_2 …) so the chat model can say which one to edit.

import type { Message } from '@shared/chat'
import type { Asset } from '@shared/entities'
import type { ContextImage, ContextItem } from '../providers/types'
import { meantWithoutLocation, sentWithoutLocation } from '../edits/inputs'

export interface ImageLoader {
  bytesOf(assetId: string): Promise<{ bytes: Uint8Array; mime: string } | null>
  mimeOf(assetId: string): string | undefined
}

/** Messages that are in the conversation (queued and waiting ones aren't yet). */
const inChat = (m: Message): boolean => m.status !== 'queued' && m.status !== 'waiting'

/**
 * Every image in the chat, in order, with its handle: images you attached
 * (sent messages only) and finished images in replies. `upTo`: a queued
 * message being sent counts too.
 */
export function imageHandles(messages: Message[], upTo?: string): Map<string, string> {
  const out = new Map<string, string>()
  let n = 0
  for (const m of messages) {
    if (m.role === 'user' && (inChat(m) || m.id === upTo))
      for (const a of m.attachments ?? []) if (!out.has(a.assetId)) out.set(a.assetId, `img_${++n}`)
    for (const it of m.items ?? [])
      if (it.type === 'image' && it.status === 'done' && it.assetId && !out.has(it.assetId))
        out.set(it.assetId, `img_${++n}`)
  }
  return out
}

/** "[Attached: img_4 (to edit, with a mask), img_5 (reference)]" for the chat model. */
export function attachmentLine(m: Message, handles: Map<string, string>): string {
  const parts = (m.attachments ?? []).map((a) => {
    const h = handles.get(a.assetId) ?? 'img'
    const what =
      a.role === 'edit'
        ? `to edit${a.maskId ? ', with a mask the user painted' : a.markupId ? ', with the user’s markup' : ''}`
        : 'reference'
    return `${h} (${what})`
  })
  return parts.length ? `[Attached: ${parts.join(', ')}]` : ''
}

/** An image the conversation refers to (loaded only when it's sent). */
export function contextImage(
  assetId: string,
  handle: string,
  loader: ImageLoader,
  prompt?: string,
  nativeId?: { provider: string; id: string }
): ContextImage {
  return {
    assetId,
    handle,
    mime: loader.mimeOf(assetId) ?? 'image/png',
    load: async () => {
      const b = await loader.bytesOf(assetId)
      if (!b) throw new Error(`Image ${handle} isn’t available any more.`)
      return b.bytes
    },
    ...(prompt ? { prompt } : {}),
    ...(nativeId ? { nativeId } : {})
  }
}

/**
 * The context for a turn: every message before `upTo` (inclusive), skipping
 * queued and waiting ones and replies with nothing in them. App tool calls
 * from earlier turns are folded into the reply (its images, named): the
 * conversation then reads the same to any provider.
 */
export function buildContext(
  messages: Message[],
  upTo: string,
  loader: ImageLoader,
  get?: (id: string) => Asset | undefined
): ContextItem[] {
  const handles = imageHandles(messages, upTo)
  const out: ContextItem[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      if (m.status === 'queued' || m.status === 'waiting') {
        if (m.id !== upTo) continue
      }
      // Images you attached: named, and sent as the file that goes (a copy
      // without location, a PNG copy…), never the original when there's a copy.
      const images: ContextImage[] = (m.attachments ?? []).map((a) => {
        const sendId = a.sendAssetId ?? a.assetId
        return {
          assetId: a.assetId,
          handle: handles.get(a.assetId) ?? 'img',
          sendId,
          // From the asset records and their copy history, not only the saved marker.
          ...(sentWithoutLocation(a, get) ? { locationFree: true } : {}),
          // A copy meant to have no location that's been found to have some.
          ...(get && meantWithoutLocation(a, get) && !sentWithoutLocation(a, get)
            ? { withheld: true }
            : {}),
          mime: loader.mimeOf(sendId) ?? 'image/png',
          load: async () => {
            const b = await loader.bytesOf(sendId)
            if (!b)
              throw new Error(`Image ${handles.get(a.assetId) ?? ''} isn’t available any more.`)
            return b.bytes
          }
        }
      })
      const line = attachmentLine(m, handles)
      out.push({
        key: m.id,
        role: 'user',
        text: line ? [m.text, line].join('\n\n') : m.text,
        images
      })
    } else {
      const images: ContextImage[] = []
      for (const it of m.items ?? [])
        if (it.type === 'image' && it.status === 'done' && it.assetId)
          images.push(
            contextImage(
              it.assetId,
              handles.get(it.assetId) ?? 'img',
              loader,
              it.revisedPrompt ?? it.prompt,
              it.model && !it.callId ? { provider: it.model.provider, id: it.key } : undefined
            )
          )
      // A reply that was stopped (or cut off) keeps what it said, marked, so the
      // next answer knows what was already said.
      const cut =
        m.status === 'stopped'
          ? '\n\n[This reply was stopped before it finished.]'
          : m.status === 'interrupted'
            ? '\n\n[This reply was cut off before it finished.]'
            : ''
      if (m.text.trim() || images.length)
        out.push({
          key: m.id,
          role: 'assistant',
          text: m.text.trim() ? m.text + cut : m.text,
          images,
          toolCalls: []
        })
    }
    if (m.id === upTo) break
  }
  return out
}

/** Find an image by its handle (img_3) or asset id. */
export function resolveImage(
  messages: Message[],
  ref: string,
  upTo?: string
): { assetId: string; handle: string } | null {
  const handles = imageHandles(messages, upTo)
  for (const [assetId, handle] of handles)
    if (handle === ref.trim() || assetId === ref.trim()) return { assetId, handle }
  return null
}

/** Characters and images in the context (for an estimate). */
export function contextSize(messages: Message[]): { chars: number; images: number } {
  let chars = 0
  let images = 0
  for (const m of messages) {
    if (m.status === 'queued' || m.status === 'waiting') continue
    chars += m.text.length
    images += (m.items ?? []).filter((i) => i.type === 'image' && i.status === 'done').length
    images += m.attachments?.length ?? 0
  }
  return { chars, images: Math.min(images, 3) }
}
