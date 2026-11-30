// Checks for files attached to discuss (Phase 11), from their bytes:
//  - a PDF starts with "%PDF-";
//  - a text file has a text extension and its bytes read as text (UTF-8, or
//    UTF-16 with a byte-order mark), with no NUL characters.
// Anything else isn't a document (the image checks run as before).
//
// A PDF's pages are counted only when that needs no decompressing (approved
// 2026-11-30): its page objects are plain text in the file, and there are no
// compressed object streams (/ObjStm), which could hold more. Otherwise the
// count is unknown, and the estimate shows the request's bound instead.

import { extname } from 'node:path'
import { MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES, TEXT_TYPES, type DocFacts } from '@shared/documents'
import { UploadError } from './uploads'

const mb = (n: number): string => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`

/** Starts with "%PDF-" (the PDF header). */
export function isPdf(b: Uint8Array): boolean {
  return (
    b.length >= 5 &&
    b[0] === 0x25 &&
    b[1] === 0x50 &&
    b[2] === 0x44 &&
    b[3] === 0x46 &&
    b[4] === 0x2d
  )
}

/** Pages, when every page object can be read as is; null otherwise. */
export function pdfPages(b: Uint8Array): number | null {
  const s = Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1')
  if (/\/Type\s*\/ObjStm\b/.test(s)) return null
  const n = s.match(/\/Type\s*\/Page(?![A-Za-z0-9])/g)?.length ?? 0
  return n > 0 ? n : null
}

/** The file's text (throws an UploadError when it isn't text the app can read). */
export function decodeText(b: Uint8Array): string {
  let text: string
  try {
    if (b[0] === 0xff && b[1] === 0xfe)
      text = new TextDecoder('utf-16le', { fatal: true }).decode(b.subarray(2))
    else if (b[0] === 0xfe && b[1] === 0xff) {
      const swapped = Buffer.from(b.subarray(2))
      swapped.swap16()
      text = new TextDecoder('utf-16le', { fatal: true }).decode(swapped)
    } else text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(b)
  } catch {
    throw new UploadError('This file isn’t text the app can read (UTF-8 or UTF-16).')
  }
  if (text.includes('\u0000')) throw new UploadError('This file isn’t text (it has binary data).')
  return text
}

/**
 * A document's facts, or null when the bytes aren't a document (an image,
 * say). Throws an UploadError when it is one the app can't take.
 */
export function sniffDocument(b: Uint8Array, name: string | undefined): DocFacts | null {
  if (isPdf(b)) {
    if (b.byteLength > MAX_PDF_BYTES)
      throw new UploadError(
        `The PDF is too large (${mb(b.byteLength)}; at most ${mb(MAX_PDF_BYTES)}).`
      )
    const pages = pdfPages(b)
    return {
      kind: 'pdf',
      mime: 'application/pdf',
      bytes: b.byteLength,
      ...(pages ? { pages } : {})
    }
  }
  const ext = extname(String(name ?? ''))
    .slice(1)
    .toLowerCase()
  const mime = TEXT_TYPES[ext]
  if (!mime) return null
  if (b.byteLength > MAX_TEXT_FILE_BYTES)
    throw new UploadError(
      `The text file is too large (${mb(b.byteLength)}; at most ${mb(MAX_TEXT_FILE_BYTES)}).`
    )
  const text = decodeText(b)
  return { kind: 'text', mime, bytes: b.byteLength, chars: text.length }
}
