// A server-sent events (SSE) parser for streamed replies: bytes in any chunk
// sizes (a chunk may end mid-line or mid-character), LF or CRLF line ends,
// multi-line `data:`, `event:` and `id:` fields, and `:` comment lines
// (keep-alives) skipped. The whole stream is capped, so a runaway answer can't
// fill the memory. https://html.spec.whatwg.org/multipage/server-sent-events.html

export interface SseEvent {
  event?: string
  data: string
  id?: string
}

export class StreamTooLargeError extends Error {
  constructor() {
    super('The streamed answer was larger than expected, so it was stopped.')
    this.name = 'StreamTooLargeError'
  }
}

/** Parse an SSE byte stream into events. */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  maxBytes = 512 * 1024 * 1024
): AsyncGenerator<SseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let total = 0
  let data: string[] = []
  let event: string | undefined
  let id: string | undefined
  const take = (): SseEvent | null => {
    if (!data.length && event === undefined) return null
    const e: SseEvent = { data: data.join('\n') }
    if (event !== undefined) e.event = event
    if (id !== undefined) e.id = id
    data = []
    event = undefined
    return e
  }
  const line = (l: string): SseEvent | null => {
    if (l === '') return take()
    if (l.startsWith(':')) return null
    const i = l.indexOf(':')
    const field = i < 0 ? l : l.slice(0, i)
    let value = i < 0 ? '' : l.slice(i + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
    else if (field === 'id') id = value
    return null
  }
  // The current line's pieces: a long line (a base64 image can be tens of MB)
  // arrives over many chunks, and only each new chunk is scanned (never the
  // whole line again).
  let parts: string[] = []
  let pendingCR = false
  const lines = function* (t: string): Generator<SseEvent> {
    let start = 0
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i)
      if (i === 0 && pendingCR) {
        pendingCR = false
        if (c === 10) {
          start = 1
          continue
        }
      }
      if (c !== 10 && c !== 13) continue
      parts.push(t.slice(start, i))
      const l = parts.length === 1 ? parts[0] : parts.join('')
      parts = []
      if (c === 13) {
        if (i + 1 < t.length) {
          if (t.charCodeAt(i + 1) === 10) i++
        } else pendingCR = true
      }
      start = i + 1
      const e = line(l)
      if (e) yield e
    }
    if (start < t.length) parts.push(t.slice(start))
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new StreamTooLargeError()
      yield* lines(decoder.decode(value, { stream: true }))
    }
    yield* lines(decoder.decode())
    if (parts.length) {
      const e = line(parts.join(''))
      parts = []
      if (e) yield e
    }
    const last = take()
    if (last) yield last
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
