// A small CSV reader (RFC 4180) for the Batch page's imports (Phase 15): UTF-8
// with or without a BOM, quoted fields with "" for a quote, commas and line
// breaks inside quotes, CRLF or LF. Read from a stream a piece at a time, so a
// 100,000-row file never sits in memory as one string; the app stays
// responsive (it waits for the event loop between pieces). No dependency.

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

export class CsvError extends Error {}

/** The most a CSV may be (bytes), a row's fields, and one field's characters. */
export const CSV_LIMITS = { bytes: 512 * 1024 * 1024, fields: 200, fieldChars: 100_000 }

/**
 * Turns text, fed in pieces, into rows. `onRow(fields, line)`: `line` is the
 * 1-based line the row starts on.
 */
export class CsvParser {
  private field = ''
  private row: string[] = []
  private quoted = false
  /** Just read a quote inside a quoted field (the next char decides: "" or the end). */
  private quoteSeen = false
  /** The last char was a CR (a following LF belongs to it). */
  private cr = false
  private started = false
  private line = 1
  private rowLine = 1
  private any = false
  /** Completely empty lines skipped (nothing, or only empty cells: ",,,"). */
  empty = 0

  constructor(private readonly onRow: (fields: string[], line: number) => void) {}

  push(text: string): void {
    let i = 0
    if (!this.started) {
      this.started = true
      if (text.charCodeAt(0) === 0xfeff) i = 1
    }
    for (; i < text.length; i++) {
      const c = text[i]
      if (this.cr) {
        this.cr = false
        if (c === '\n') continue
      }
      if (this.quoted) {
        if (this.quoteSeen) {
          this.quoteSeen = false
          if (c === '"') {
            this.add('"')
            continue
          }
          this.quoted = false
          // falls through: the char after a closing quote
        } else if (c === '"') {
          this.quoteSeen = true
          continue
        } else {
          if (c === '\n') this.line++
          this.add(c)
          continue
        }
      }
      if (c === '"' && this.field === '') {
        this.quoted = true
        this.any = true
        continue
      }
      // A quote inside a field that didn't start with one is kept as written
      // (lenient: `5" pan`).
      if (c === ',') {
        this.endField()
        continue
      }
      if (c === '\n' || c === '\r') {
        this.endRow()
        this.line++
        this.rowLine = this.line
        if (c === '\r') this.cr = true
        continue
      }
      this.add(c)
      this.any = true
    }
  }

  /** The end of the text: a last row without a line break is a row too. */
  end(): void {
    if (this.quoted && !this.quoteSeen)
      throw new CsvError(`Line ${this.rowLine}: a quoted field is never closed.`)
    if (this.quoteSeen) this.quoted = false
    if (this.any || this.field !== '' || this.row.length) this.endRow()
  }

  private add(s: string): void {
    this.field += s
    if (this.field.length > CSV_LIMITS.fieldChars)
      throw new CsvError(
        `Line ${this.rowLine}: a field longer than ${CSV_LIMITS.fieldChars.toLocaleString('en-US')} characters.`
      )
  }

  private endField(): void {
    this.row.push(this.field)
    this.field = ''
    this.any = true
    if (this.row.length > CSV_LIMITS.fields)
      throw new CsvError(`Line ${this.rowLine}: more than ${CSV_LIMITS.fields} columns.`)
  }

  private endRow(): void {
    if (!this.any && this.field === '' && this.row.length === 0) {
      this.empty++ // a blank line
      return
    }
    this.endField()
    const row = this.row
    this.row = []
    this.any = false
    // A row of only empty cells (",,,") is an empty line too: skipped, and counted.
    if (row.some((f) => f.trim() !== '')) this.onRow(row, this.rowLine)
    else this.empty++
  }
}

/**
 * Read a CSV file a piece at a time. Invalid UTF-8 is refused (Excel: save as
 * "CSV UTF-8"). `onRow` may return false to stop early (only the header).
 * Resolves with the number of completely empty lines skipped.
 */
export async function readCsv(
  path: string,
  onRow: (fields: string[], line: number) => boolean | void
): Promise<{ empty: number }> {
  const st = await stat(path)
  if (!st.isFile()) throw new CsvError('That isn’t a file.')
  if (st.size > CSV_LIMITS.bytes) throw new CsvError('The CSV is larger than 512 MB.')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let stop = false
  const parser = new CsvParser((fields, line) => {
    if (stop) return
    if (onRow(fields, line) === false) stop = true
  })
  const stream = createReadStream(path, { highWaterMark: 256 * 1024 })
  try {
    for await (const chunk of stream) {
      let text: string
      try {
        text = decoder.decode(chunk as Buffer, { stream: true })
      } catch {
        throw new CsvError('The file isn’t UTF-8 text. In Excel, save it as “CSV UTF-8”.')
      }
      parser.push(text)
      if (stop) return { empty: parser.empty }
      // Let the app breathe between pieces (a big import never freezes it).
      await new Promise<void>((r) => setImmediate(r))
    }
    try {
      parser.push(decoder.decode())
    } catch {
      throw new CsvError('The file isn’t UTF-8 text. In Excel, save it as “CSV UTF-8”.')
    }
    parser.end()
    return { empty: parser.empty }
  } finally {
    stream.destroy()
  }
}
