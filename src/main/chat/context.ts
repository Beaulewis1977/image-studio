// Rebuilding a conversation from the app's own copy (no provider state
// needed): the session's messages up to a point → the provider interface's
// ContextItems, with every image the chat has made or been given named by a
// short handle (img_1, img_2 …) so the chat model can say which one to edit.

import type { Message } from '@shared/chat'
import type { FileCardInfo } from '@shared/file-tools'
import type { MessageFile } from '@shared/documents'
import type { Asset } from '@shared/entities'
import type { ContextFile, ContextImage, ContextItem } from '../providers/types'
import { FileUnavailable } from '../providers/context-files'
import { imageUnavailable } from '../providers/context-images'
import { meantWithoutLocation, sentWithoutLocation } from '../edits/inputs'
import { cleanNote, describeInput, inputOrder } from '@shared/edits'

/** A cancelled file request's words in the app's copy (the real-data check of 1.12.0). */
const CANCELLED_WORDS: Record<FileCardInfo['tool'], string> = {
  read: 'File read',
  list: 'Folder listing',
  search: 'File search'
}

export interface ImageLoader {
  /** An image's bytes, to send it as an image (never a mask or markup layer: null then). */
  bytesOf(assetId: string): Promise<{ bytes: Uint8Array; mime: string } | null>
  /** A mask or markup layer's bytes, only when the asset is a layer of that kind (absent: none load). */
  layerBytesOf?(
    assetId: string,
    kind: 'mask' | 'markup'
  ): Promise<{ bytes: Uint8Array; mime: string } | null>
  mimeOf(assetId: string): string | undefined
  /** What the chat model is told about it (imageFacts), when its record is known. */
  factsOf?(assetId: string): string | undefined
  /** Over 40 MP (1.10.0): it goes to a chat model as its text line only. */
  largeOf?(assetId: string): boolean
  /** A file you attached to discuss (Phase 11): its bytes, from the app's uploads only ('changed': not the bytes it was attached with). */
  documentOf?(assetId: string): Promise<Uint8Array | 'changed' | null>
}

/** The files you attached in a chat (Phase 11), in order: every one goes with every message. */
export function chatFiles(messages: Message[], upTo?: string): MessageFile[] {
  const out: MessageFile[] = []
  for (const m of messages) {
    if (m.role !== 'user') continue
    if ((m.status === 'queued' || m.status === 'waiting') && m.id !== upTo) continue
    out.push(...(m.files ?? []))
    if (m.id === upTo) break
  }
  return out
}

function contextFile(f: MessageFile, loader: ImageLoader): ContextFile {
  return {
    assetId: f.assetId,
    name: f.name,
    kind: f.kind,
    mime: f.kind === 'pdf' ? 'application/pdf' : 'text/plain',
    bytes: f.bytes,
    ...(f.chars !== undefined ? { chars: f.chars } : {}),
    load: async () => {
      const b = await loader.documentOf?.(f.assetId)
      if (b === 'changed') throw new FileUnavailable('changed')
      if (!b) throw new FileUnavailable('missing')
      return b
    }
  }
}

const FORMAT_LABEL: Record<string, string> = {
  gif: 'GIF',
  png: 'PNG',
  jpg: 'JPEG',
  jpeg: 'JPEG',
  webp: 'WebP',
  avif: 'AVIF',
  svg: 'SVG',
  mp4: 'MP4',
  webm: 'WebM'
}

/**
 * An image's facts for the chat model, from its record: animated or still
 * (or a video), its format, frames, length, frame rate and size ("animated
 * GIF, 3 frames, 0.6 s, 1024×640"). The model sees only one picture of an
 * animation, so without this it took a 3-frame GIF for a still (real-data
 * check of PR #20).
 */
export function imageFacts(
  a: Pick<Asset, 'format' | 'width' | 'height'> &
    Partial<Pick<Asset, 'media' | 'animated' | 'frames' | 'durationMs' | 'fps' | 'lineage'>>
): string {
  const fmt = FORMAT_LABEL[a.format.toLowerCase()] ?? a.format.toUpperCase()
  // (An SVG saved before 1.14.0 has only its lineage to say so.)
  const svgMoves = a.format.toLowerCase() === 'svg' && a.lineage?.kind === 'animate'
  const parts: string[] = []
  if (a.media === 'video') parts.push(`${fmt} video`)
  else if (a.animated || svgMoves) parts.push(`animated ${fmt}`)
  else parts.push(`still ${fmt}`)
  if (a.media !== 'video' && a.animated && a.frames) parts.push(`${a.frames} frames`)
  if ((a.media === 'video' || a.animated || svgMoves) && a.durationMs)
    parts.push(`${Math.round(a.durationMs / 100) / 10} s`)
  if (a.media === 'video' && a.fps) parts.push(`${Math.round(a.fps * 100) / 100} fps`)
  if (a.width && a.height) parts.push(`${a.width}×${a.height}`)
  return parts.join(', ')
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

/**
 * The images a message has, numbered in the order they're sent, with what
 * each is for and its note (Phase 14b), for the chat model:
 * "[Attached: Image 1 = img_4 (the image to edit, with a mask the user
 * painted), Image 2 = img_5 (a reference for its style; note: "…")]".
 */
export function attachmentLine(m: Message, handles: Map<string, string>): string {
  const parts = inputOrder(m.attachments ?? []).map((a, i) => {
    const h = handles.get(a.assetId) ?? 'img'
    const layer =
      a.role === 'edit' && a.maskId
        ? ', with a mask the user painted'
        : a.role === 'edit' && a.markupId
          ? ', with the user’s markup'
          : ''
    const note = cleanNote(a.note)
    return `Image ${i + 1} = ${h} (${describeInput(a)}${layer}${note ? `; note: "${note}"` : ''})`
  })
  return parts.length ? `[Attached: ${parts.join(', ')}]` : ''
}

/**
 * An image the conversation refers to (loaded only when it's sent): the one
 * place every image a chat model can be sent is built (round 1 of the 1.10.0
 * review): your attachments, replies' images and tool results. `sendId`: the
 * file that goes, when it isn't the image itself (a copy without location…).
 * One over 40 MP (that file's record) is marked tooLarge: its text line only.
 */
export function contextImage(
  assetId: string,
  handle: string,
  loader: ImageLoader,
  prompt?: string,
  nativeId?: { provider: string; id: string },
  sendId?: string
): ContextImage {
  const facts = loader.factsOf?.(assetId)
  const file = sendId ?? assetId
  return {
    assetId,
    handle,
    ...(sendId ? { sendId } : {}),
    mime: loader.mimeOf(file) ?? 'image/png',
    ...(facts ? { facts } : {}),
    ...(loader.largeOf?.(file) ? { tooLarge: true } : {}),
    load: async () => {
      const b = await loader.bytesOf(file)
      if (!b) throw imageUnavailable(handle)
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
      const images: ContextImage[] = (m.attachments ?? []).map((a) => ({
        ...contextImage(
          a.assetId,
          handles.get(a.assetId) ?? 'img',
          loader,
          undefined,
          undefined,
          a.sendAssetId ?? a.assetId
        ),
        // From the asset records and their copy history, not only the saved marker.
        ...(sentWithoutLocation(a, get) ? { locationFree: true } : {}),
        // A copy meant to have no location that's been found to have some.
        ...(get && meantWithoutLocation(a, get) && !sentWithoutLocation(a, get)
          ? { withheld: true }
          : {})
      }))
      const line = attachmentLine(m, handles)
      // A clip is never sent as an image: a short note names it instead.
      const clips = images.filter((i) => isVideo(loader, i.sendId ?? i.assetId))
      const notes = clips.map((i) => clipNote(i.handle, undefined))
      out.push({
        key: m.id,
        role: 'user',
        text: [m.text, line, ...notes].filter(Boolean).join('\n\n'),
        images: images.filter((i) => !clips.includes(i)),
        ...(m.files?.length ? { files: m.files.map((f) => contextFile(f, loader)) } : {})
      })
    } else {
      const images: ContextImage[] = []
      const notes: string[] = []
      for (const it of m.items ?? [])
        if (
          it.type === 'image' &&
          it.status === 'done' &&
          it.assetId &&
          isVideo(loader, it.assetId)
        )
          // A saved clip (Phase 9b) is never sent to a chat model as an image.
          notes.push(clipNote(handles.get(it.assetId) ?? 'img', it.prompt))
        else if (it.type === 'image' && it.status === 'done' && it.assetId)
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
      const said = m.text.trim() ? m.text + cut : m.text
      // What it read from your folders (Phase 12b): sent in that reply only,
      // never kept here; a line says what it was, so the model can ask again.
      const where = (f: FileCardInfo): string =>
        `${[f.folder, ...f.names].join('/')}${f.tool === 'read' ? '' : f.tool === 'search' ? ` (search “${f.query ?? ''}”)` : ' (listing)'}`
      const read = (m.items ?? []).flatMap((i) =>
        i.type === 'tool' && i.file?.sent ? [where(i.file)] : []
      )
      if (read.length)
        notes.push(
          `[Read from the user’s folders in this reply, not kept in the chat (read again if you need it): ${read.join(', ')}]`
        )
      // A file request you cancelled (the real-data check of 1.12.0): a line
      // says so, with the names its card showed (never content), so a later
      // answer knows it was you, not the model, who stopped it.
      for (const i of m.items ?? [])
        if (i.type === 'tool' && i.file?.cancelled && !i.file.sent)
          notes.push(
            `[${CANCELLED_WORDS[i.file.tool]} cancelled by the user: ${where(i.file)}; nothing was sent]`
          )
      // A reply that only called tools (no text, nothing made) stays too (round
      // 1 of the 1.9.2 review): a provider's own note keeps its calls and their
      // results under it (Gemini's), and every provider skips its empty text.
      const called = (m.items ?? []).some((i) => i.type === 'tool')
      if (m.text.trim() || images.length || notes.length || called)
        out.push({
          key: m.id,
          role: 'assistant',
          text: [said, ...notes].filter((t) => t.trim()).join('\n\n'),
          images,
          toolCalls: []
        })
    }
    if (m.id === upTo) break
  }
  return out
}

/** A video (a saved clip, or a conversion to MP4 or WebM). */
function isVideo(loader: ImageLoader, assetId: string): boolean {
  return loader.mimeOf(assetId)?.startsWith('video/') === true
}

/** What a chat model is told about a clip in the chat, in its place: "[video clip img_3: a paper boat]". */
export function clipNote(handle: string, prompt: string | undefined): string {
  const p = (prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  return `[video clip ${handle}${p ? `: ${p}` : ''}]`
}

/**
 * The attachment line a message being sent gets (Phase 14b), as the request
 * makes it (attachmentLine): for its estimate, before it's in the chat.
 */
export function draftLine(messages: Message[], attachments: Message['attachments']): string {
  if (!attachments?.length) return ''
  const m = { id: '(draft)', role: 'user', status: 'queued', attachments } as Message
  return attachmentLine(m, imageHandles([...messages, m], m.id))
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

/**
 * Characters and images in the context (for an estimate). `allImages`: count
 * every image (the prompt helper's estimate, Phase 14b), not at most three.
 * A message's text counts as it's sent: with its attachment line (each
 * image's number, use and note), made by the same attachmentLine.
 */
/** The chat has an earlier image (a clip doesn't count): one OpenAI's built-in tool may edit. */
export function hasEarlierImage(messages: Message[], loader: ImageLoader): boolean {
  return messages.some(
    (m) =>
      m.status !== 'queued' &&
      m.status !== 'waiting' &&
      [
        ...(m.items ?? []).flatMap((i) =>
          i.type === 'image' && i.status === 'done' && i.assetId ? [i.assetId] : []
        ),
        ...(m.attachments ?? []).map((a) => a.sendAssetId ?? a.assetId)
      ].some((id) => !isVideo(loader, id))
  )
}

export function contextSize(
  messages: Message[],
  allImages = false
): { chars: number; images: number } {
  let chars = 0
  let images = 0
  const handles = imageHandles(messages)
  for (const m of messages) {
    if (m.status === 'queued' || m.status === 'waiting') continue
    chars += m.text.length
    if (m.role === 'user') chars += attachmentLine(m, handles).length
    images += (m.items ?? []).filter((i) => i.type === 'image' && i.status === 'done').length
    images += m.attachments?.length ?? 0
  }
  return { chars, images: allImages ? images : Math.min(images, 3) }
}
