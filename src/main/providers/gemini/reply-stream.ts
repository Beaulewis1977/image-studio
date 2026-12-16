// Google answers that carry pictures or clips, read as they arrive.
//
// ClipBytes (Phase 9b, moved here in 1.10.0): base64 decoded into bytes as it
// comes, so the text is never held, joined and decoded again.
//
// readDecoding (1.10.0): a whole JSON answer (an image interaction) read from
// its body as it arrives. The value of every "data" key in it (an image's
// bytes, as base64; JSON whitespace allowed around its colon) is decoded on
// the way, strictly (Base64Strict), and only the rest of the answer (its
// steps, text and usage: a few KB) is kept as text and parsed. So an 8K image
// is never held as a reply's text or inside a parsed object: the main process
// holds about its decoded size (measured: see the 1.10.0 pull request). In the
// parsed answer each value it decoded reads "@part:N", the N-th decoded part.
// It's only a memory saver (round 1 of the review): a value it didn't decode
// (a key written with escapes, say) is still in the parsed answer as base64,
// and the image reader takes both (interactions.ts, answerImage).

import { BodyTooLargeError } from '../../net/http'
import { ProviderError } from '../types'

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

/**
 * Google made an answer, but it can't be read (not JSON, an image that isn't
 * strict base64, or one that's missing): nothing in it is saved, and it may
 * have been charged.
 */
export function unreadableAnswer(
  message = 'Google’s answer couldn’t be read, so nothing in it was saved.'
): ProviderError {
  return new ProviderError(
    { kind: 'unknown', title: 'Unexpected answer', message, retryable: false },
    'maybe'
  )
}

/** Not base64 (or not JSON): the answer can't be read, so nothing in it is saved. */
const notBase64 = (): SyntaxError => new SyntaxError('An image in Google’s answer wasn’t base64.')

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** Only base64's characters (and its padding): no whitespace, no control characters. */
const B64_TEXT = /^[A-Za-z0-9+/=]*$/
/** The last group, padded: two characters and "==", or three and "=". */
const PADDED = /^(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/

/**
 * Strict base64 (RFC 4648; round 1 of the review), decoded as it comes: only
 * its alphabet, whole groups of four characters, and "=" padding only in the
 * last group (one or two, with the bits it leaves unused all zero). Anything
 * else throws SyntaxError, so a picture that can't be read exactly is never
 * saved as one.
 */
export class Base64Strict {
  /** An unfinished group (up to 3 characters), or the padded last one. */
  private carry = ''
  private parts: Buffer[] = []
  private size = 0
  /** "=" was seen: only "=" may follow, to finish the last group. */
  private padded = false

  push(s: string): void {
    if (!s) return
    if (!B64_TEXT.test(s)) throw notBase64()
    if (this.padded) {
      if (!/^=+$/.test(s) || this.carry.length + s.length > 4) throw notBase64()
      this.carry += s
      return
    }
    const t = this.carry + s
    const eq = t.indexOf('=')
    // Without padding: every whole group now, the rest waits.
    const whole = eq < 0 ? t.length - (t.length % 4) : eq - (eq % 4)
    // With it: it must be in the last group, after two or three characters,
    // with nothing but "=" after it.
    if (eq >= 0 && (eq % 4 < 2 || !/^=*$/.test(t.slice(eq + 1)) || t.length - whole > 4))
      throw notBase64()
    if (whole) {
      const b = Buffer.from(t.slice(0, whole), 'base64')
      this.parts.push(b)
      this.size += b.byteLength
    }
    this.carry = t.slice(whole)
    this.padded = eq >= 0
  }

  /** Its bytes, in one buffer of their own (throws if it ended in the middle of a group). */
  end(): Uint8Array {
    if (this.carry) {
      if (!this.padded || !PADDED.test(this.carry)) throw notBase64()
      // The bits the padding leaves unused are zero in base64 that was written right.
      const pad = this.carry.endsWith('==') ? 2 : 1
      const last = ALPHABET.indexOf(this.carry[3 - pad])
      if (last & (pad === 2 ? 0x0f : 0x03)) throw notBase64()
      const b = Buffer.from(this.carry, 'base64')
      this.parts.push(b)
      this.size += b.byteLength
      this.carry = ''
    }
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

/** A whole base64 string, decoded strictly (Base64Strict). */
export function decodeBase64Strict(s: string): Uint8Array {
  const d = new Base64Strict()
  d.push(s)
  return d.end()
}

/** What a data string reads as in the parsed answer: "@part:N". */
export const PART_PREFIX = '@part:'

const QUOTE = 0x22
const BACKSLASH = 0x5c
const COLON = 0x3a
/** JSON's whitespace. */
const SPACE = new Set([0x20, 0x09, 0x0a, 0x0d])
/** JSON escapes that can be a base64 character ("\/" is "/"; "A" and the like too). */
const ESCAPES: Record<string, string> = { '/': '/' }

export interface DecodedAnswer {
  /** The answer, parsed, with each data string it decoded as "@part:N". */
  json: unknown
  /** The decoded data strings, in the order they came. */
  parts: Uint8Array[]
}

/**
 * Read a JSON answer from `body`, decoding the value of each "data" key as
 * it comes. Over `max` bytes in all, it stops and throws BodyTooLargeError
 * (as readBounded does for an answer read whole). An answer that isn't JSON,
 * or a data value that isn't strict base64, throws SyntaxError. `signal`
 * (Stop and the request's timeout) ends the reading at once. However it ends
 * early, the rest of the body is cancelled, in one place (round 2 of the
 * review).
 */
export async function readDecoding(
  body: ReadableStream<Uint8Array> | null,
  max: number,
  signal?: AbortSignal
): Promise<DecodedAnswer> {
  const rest: Buffer[] = []
  const parts: Uint8Array[] = []
  let data: Base64Strict | null = null
  /** An escape inside a data string, split across reads ("\" and what follows). */
  let dataEsc = ''
  // The JSON outside data strings, followed just enough to know a key "data"
  // (a string with nothing escaped in it, then a colon, then a string) from
  // text that only looks like one.
  let inString = false
  let escaped = false
  /** The current string's first characters (up to 5), and whether it has an escape. */
  let word = ''
  let plain = true
  /** 1: right after the string "data"; 2: after its colon too. */
  let after = 0
  let size = 0
  const takeEscape = (): void => {
    // Complete: "\x" (one character) or "\uXXXX".
    if (dataEsc.length < 2 || (dataEsc[1] === 'u' && dataEsc.length < 6)) return
    const hex = dataEsc.slice(2, 6)
    const ch =
      dataEsc[1] === 'u'
        ? /^[0-9A-Fa-f]{4}$/.test(hex)
          ? String.fromCharCode(parseInt(hex, 16))
          : undefined
        : ESCAPES[dataEsc[1]]
    dataEsc = ''
    // Anything but base64 inside a data string: the answer is broken.
    if (ch === undefined || !/^[A-Za-z0-9+/=]$/.test(ch)) throw notBase64()
    data!.push(ch)
  }
  if (!body) return { json: null, parts }
  const reader = body.getReader()
  // Stop and the timeout end the reading at once, whatever the body does:
  // the read under way fails, and the body is cancelled below. Each read
  // has its own promise (never one raced against a promise that lives as
  // long as the answer, which would keep every chunk it read).
  const stopped = (): Error => new Error('Stopped while the answer was read.')
  let stop: ((err: Error) => void) | undefined
  const onAbort = (): void => stop?.(stopped())
  signal?.addEventListener('abort', onAbort, { once: true })
  const next = (): ReturnType<typeof reader.read> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(stopped())
      stop = reject
      reader.read().then(resolve, reject)
    })
  try {
    for (;;) {
      const { done, value } = await next()
      if (done) break
      size += value.byteLength
      if (size > max) throw new BodyTooLargeError()
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      let pos = 0
      while (pos < chunk.length) {
        if (data) {
          // An escape in progress: its characters, one at a time.
          if (dataEsc) {
            dataEsc += String.fromCharCode(chunk[pos++])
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
          if (chunk[stop] === QUOTE) {
            parts.push(data.end())
            data = null
            rest.push(Buffer.from(`${PART_PREFIX}${parts.length - 1}"`, 'latin1'))
          } else dataEsc = '\\'
          continue
        }
        // Outside a data string: copied as it is, until a "data" key's string value starts.
        const from = pos
        while (pos < chunk.length) {
          const c = chunk[pos++]
          if (inString) {
            if (escaped) escaped = false
            else if (c === BACKSLASH) {
              escaped = true
              plain = false
            } else if (c === QUOTE) {
              inString = false
              after = plain && word === 'data' ? 1 : 0
            } else if (word.length < 5) word += String.fromCharCode(c)
            continue
          }
          if (SPACE.has(c)) continue
          if (after === 1 && c === COLON) {
            after = 2
            continue
          }
          if (after === 2 && c === QUOTE) {
            after = 0
            data = new Base64Strict()
            break
          }
          after = 0
          if (c === QUOTE) {
            inString = true
            word = ''
            plain = true
          }
        }
        rest.push(Buffer.from(chunk.subarray(from, pos)))
      }
    }
    if (data || dataEsc) throw new SyntaxError('Google’s answer ended inside an image.')
    const text = Buffer.concat(rest).toString('utf8')
    return { json: text ? (JSON.parse(text) as unknown) : null, parts }
  } catch (err) {
    // Every way the reading ends early (data that isn't base64, an answer
    // that isn't JSON, too large, Stop, the timeout, any other error): the
    // rest of the body is cancelled here and only here, so no download or
    // connection is left open once the request has failed in the app.
    await reader.cancel().catch(() => undefined)
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
