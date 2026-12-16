// Google answers that carry pictures or clips, read as they arrive.
//
// ClipBytes (Phase 9b, moved here in 1.10.0): base64 decoded into bytes as it
// comes, so the text is never held, joined and decoded again.
//
// readDecoding (1.10.0): a whole JSON answer (an image interaction) read from
// its body as it arrives. Every `"data":"…"` string in it (an image's bytes)
// is decoded on the way with ClipBytes, and only the rest of the answer (its
// steps, text and usage: a few KB) is kept as text and parsed. So an 8K image
// is never held as a reply's text or inside a parsed object: the main process
// holds about its decoded size (measured: see the 1.10.0 pull request). In the
// parsed answer each data string reads "@part:N", the N-th decoded part.

import { BodyTooLargeError } from '../../net/http'

/**
 * A streamed clip's base64, decoded as it comes (Phase 9b): each delta is
 * turned into bytes at once and its text let go, so the answer is never held
 * as text, joined, and decoded again.
 */
export class ClipBytes {
  private carry = ''
  private parts: Buffer[] = []
  private size = 0
  mime = ''

  get empty(): boolean {
    return !this.size && !this.carry
  }

  push(b64: string, mime?: string): void {
    if (!this.mime && mime) this.mime = mime
    const t = this.carry + b64.replace(/\s+/g, '')
    const whole = t.length - (t.length % 4)
    if (whole) {
      const b = Buffer.from(t.slice(0, whole), 'base64')
      this.parts.push(b)
      this.size += b.byteLength
    }
    this.carry = t.slice(whole)
  }

  /** The clip's bytes, in one buffer of their own. */
  bytes(): Uint8Array {
    if (this.carry) this.push('====')
    const out = new Uint8Array(this.size)
    let at = 0
    for (const p of this.parts) {
      out.set(p, at)
      at += p.byteLength
    }
    this.parts = []
    return out
  }
}

/** What a data string reads as in the parsed answer: "@part:N". */
export const PART_PREFIX = '@part:'

/** `"data":"`, the start of an image's (or clip's) bytes in Google's JSON. */
const OPEN = Buffer.from('"data":"', 'latin1')
/** KMP fallback for OPEN: how much of it still matches after a mismatch. */
const FALLBACK = ((): number[] => {
  const f = new Array<number>(OPEN.length).fill(0)
  for (let i = 1, k = 0; i < OPEN.length; i++) {
    while (k && OPEN[i] !== OPEN[k]) k = f[k - 1]
    if (OPEN[i] === OPEN[k]) k++
    f[i] = k
  }
  return f
})()
const QUOTE = 0x22
const BACKSLASH = 0x5c
/** A JSON escape inside base64 (Google's encoder may write "/" as "\/", or "=" as "="). */
const ESCAPES: Record<string, string> = { '/': '/', '\\': '\\', '"': '"' }

export interface DecodedAnswer {
  /** The answer, parsed, with each data string as "@part:N". */
  json: unknown
  /** The decoded data strings, in the order they came. */
  parts: Uint8Array[]
}

/**
 * Read a JSON answer from `body`, decoding its data strings as they come.
 * Over `max` bytes in all, it stops and throws BodyTooLargeError (as
 * readBounded does for an answer read whole).
 */
export async function readDecoding(
  body: ReadableStream<Uint8Array> | null,
  max: number
): Promise<DecodedAnswer> {
  const rest: Buffer[] = []
  const parts: Uint8Array[] = []
  let matched = 0
  let data: ClipBytes | null = null
  /** An escape inside a data string, split across reads ("\" and what follows). */
  let esc = ''
  let size = 0
  const closeData = (): void => {
    parts.push(data!.bytes())
    data = null
    rest.push(Buffer.from(`${PART_PREFIX}${parts.length - 1}"`, 'latin1'))
  }
  const takeEscape = (): void => {
    // Complete: "\x" (one character) or "\uXXXX".
    if (esc.length < 2 || (esc[1] === 'u' && esc.length < 6)) return
    const ch = esc[1] === 'u' ? String.fromCharCode(parseInt(esc.slice(2, 6), 16)) : ESCAPES[esc[1]]
    esc = ''
    // Anything but base64 inside a data string: it isn't one (the answer is broken).
    if (ch === undefined || !/^[A-Za-z0-9+/=]$/.test(ch))
      throw new SyntaxError('An image in Google’s answer wasn’t base64.')
    data!.push(ch)
  }
  if (body) {
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => undefined)
        throw new BodyTooLargeError()
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      let pos = 0
      while (pos < chunk.length) {
        if (data) {
          // An escape in progress: its characters, one at a time.
          if (esc) {
            esc += String.fromCharCode(chunk[pos++])
            takeEscape()
            continue
          }
          const q = chunk.indexOf(QUOTE, pos)
          const b = chunk.indexOf(BACKSLASH, pos)
          const stop = q < 0 ? b : b < 0 ? q : Math.min(q, b)
          if (stop < 0) {
            data.push(chunk.toString('latin1', pos))
            break
          }
          if (stop > pos) data.push(chunk.toString('latin1', pos, stop))
          pos = stop + 1
          if (chunk[stop] === QUOTE) closeData()
          else esc = '\\'
          continue
        }
        // Outside a data string: copied as it is, until `"data":"` is found.
        const from = pos
        while (pos < chunk.length) {
          const c = chunk[pos++]
          while (matched && c !== OPEN[matched]) matched = FALLBACK[matched - 1]
          if (c === OPEN[matched]) matched++
          if (matched === OPEN.length) {
            matched = 0
            data = new ClipBytes()
            break
          }
        }
        rest.push(Buffer.from(chunk.subarray(from, pos)))
      }
    }
  }
  if (data || esc) throw new SyntaxError('Google’s answer ended inside an image.')
  const text = Buffer.concat(rest).toString('utf8')
  return { json: text ? (JSON.parse(text) as unknown) : null, parts }
}
