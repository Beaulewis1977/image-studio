// Which of a conversation's images go to a provider as pixels, and the text
// line that stands for an image. Shared by every provider, so the privacy
// rules can't differ between them: a photo sent once as a copy without
// location never goes again as the original, and a copy that should have no
// location but has some never goes as pixels at all.

import { ProviderError, type ChatEvent, type ContextImage, type ContextItem } from './types'

/**
 * An SVG (one a reply made: an attached one goes as a PNG copy). No chat model
 * takes it as a picture (1.14.0; none of the providers' docs lists it).
 */
const isSvg = (img: ContextImage): boolean => /^image\/svg\+xml\b/i.test(img.mime)

/** An image that never goes as pixels, whoever asks for it: its text line does. */
export const lineOnly = (img: ContextImage): boolean => !!img.tooLarge || isSvg(img)

/** The note on a reply when its message's images didn't go to the model. */
export const IMAGE_NOT_SENT = 'Image not sent: this model can’t read images.'

/**
 * A model that can't read images (a new chat model without "Sees images",
 * 1.9.0): the reply says the message's own images didn't reach it, with or
 * without tools (round 1 of review, P3 #14).
 */
export function noteImagesNotSent(
  req: { textOnly?: boolean; tools: unknown[]; context: ContextItem[] },
  emit: (e: ChatEvent) => void
): void {
  if (!req.textOnly) return
  const asked = req.context.findLast((it) => it.role === 'user')
  if (asked?.role === 'user' && asked.images.length) emit({ type: 'notice', text: IMAGE_NOT_SENT })
}

/**
 * An image that can't be read to send it (in the Trash, or gone). Every
 * request is built whole before it's sent, so this ends it with nothing sent:
 * "not charged", and nothing stays held against the daily cap.
 */
export function imageUnavailable(handle: string): ProviderError {
  return new ProviderError(
    {
      kind: 'bad_request',
      title: 'An image isn’t available',
      message: `${handle ? `Image ${handle}` : 'An image'} can’t be sent: it’s in the Trash or gone. Restore it, or start a new chat.`,
      retryable: false
    },
    'no'
  )
}

/** "[Image img_2 that you made (animated GIF, 3 frames, 0.6 s, 1024×640): “prompt”]" */
export function imageLine(img: ContextImage, who: 'you' | 'the user'): string {
  // Read from your folders by read_file (Phase 12b): where it's from, never "made".
  if (img.fromFile) return `[Image from the user’s file ${img.fromFile}]`
  const facts = [img.facts, img.tooLarge ? 'too large to send as a picture' : '']
    .filter(Boolean)
    .join('; ')
  return `[Image ${img.handle}${who === 'you' ? ' that you made' : ''}${facts ? ` (${facts})` : ''}${img.prompt ? `: “${img.prompt.slice(0, 300)}”` : ''}]`
}

/**
 * The images to send as pixels: the newest `newest` of them, and always the
 * ones you attached to the message being answered. Chosen by occurrence
 * (each one loads the file that went that time: a copy without location,
 * say), never by image id, so today's attachment can't pull an earlier
 * occurrence of the same photo into the request. `skip`: items whose images
 * aren't sent again (the provider already has them).
 */
export function pixelsToSend(
  items: ContextItem[],
  newest: number,
  skip: (item: ContextItem) => boolean = () => false
): Set<ContextImage> {
  const all = items.flatMap((i) => (skip(i) ? [] : i.images)).filter((i) => !isSvg(i))
  const pixels = new Set<ContextImage>(all.slice(-newest))
  const lastUser = [...items].reverse().find((i) => i.role === 'user')
  const current = new Set(lastUser?.images.filter((i) => !isSvg(i)) ?? [])
  for (const img of current) pixels.add(img)
  // A photo you've sent as a copy without location: its earlier occurrences
  // (the original, sent before) go as a text line only, never as pixels. The
  // message being answered is never changed: it goes as you attached it (an
  // original you chose to send with its location stays in).
  const clean = new Set(all.filter((i) => i.locationFree).map((i) => i.assetId))
  for (const img of [...pixels])
    if (!current.has(img) && clean.has(img.assetId) && !img.locationFree) pixels.delete(img)
  // A copy that should have had no location but has some: never as pixels.
  for (const img of [...pixels]) if (img.withheld) pixels.delete(img)
  // Over 40 MP (1.10.0): never as pixels, even one you attached to this message.
  for (const img of [...pixels]) if (img.tooLarge) pixels.delete(img)
  return pixels
}
