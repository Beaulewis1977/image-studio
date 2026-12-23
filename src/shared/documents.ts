// Files you attach to discuss (Phase 11): text (code, CSV, Markdown…) and
// PDFs. Text goes to the chat model as text the app reads itself (the same for
// every provider); a PDF goes as each provider's documented file block
// (OpenAI `input_file`, Gemini `document`). Office files aren't taken in 1.3.
// Checked 2026-11-30:
//   https://developers.openai.com/api/docs/guides/file-inputs
//   https://aistudio.google.com/docs/document-processing

import { MAX_UPLOAD_BYTES } from './edits'

export type DocKind = 'text' | 'pdf'

/** What the app found in an attached file (from its bytes). */
export interface DocFacts {
  kind: DocKind
  mime: string
  bytes: number
  /** Text: characters, as read. */
  chars?: number
}

/** A file attached to a message (a snapshot for showing it; the asset is the file). */
export interface MessageFile {
  assetId: string
  name: string
  kind: DocKind
  bytes: number
  /** Text: characters. */
  chars?: number
}

/**
 * What a chat's files add to a request (Phase 11): text characters, and how
 * many PDFs (a request with one is estimated and bounded at its bound).
 */
export interface FileSize {
  chars: number
  pdfs: number
}

export function fileSize(
  files: readonly Pick<MessageFile, 'kind' | 'bytes' | 'chars'>[]
): FileSize {
  const out: FileSize = { chars: 0, pdfs: 0 }
  for (const f of files)
    if (f.kind === 'text') out.chars += f.chars ?? f.bytes
    else out.pdfs++
  return out
}

/** Limits (approved 2026-11-30): text 1 MB, a PDF 10 MB, 10 files per message. */
export const MAX_TEXT_FILE_BYTES = 1024 * 1024
export const MAX_PDF_BYTES = 10 * 1024 * 1024
export const MAX_FILES_PER_MESSAGE = 10

/** Text files the app reads (by extension; the bytes must be text too), with the type it records. */
export const TEXT_TYPES: Record<string, string> = {
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  ndjson: 'application/x-ndjson',
  xml: 'text/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/x-typescript',
  tsx: 'text/tsx',
  jsx: 'text/jsx',
  py: 'text/x-python',
  c: 'text/x-c',
  h: 'text/x-c',
  cpp: 'text/x-c++',
  cc: 'text/x-c++',
  hpp: 'text/x-c++',
  cs: 'text/x-csharp',
  java: 'text/x-java',
  kt: 'text/x-kotlin',
  go: 'text/x-go',
  rs: 'text/x-rust',
  rb: 'text/x-ruby',
  php: 'text/x-php',
  swift: 'text/x-swift',
  sh: 'text/x-sh',
  ps1: 'text/plain',
  bat: 'text/plain',
  sql: 'text/x-sql',
  yaml: 'text/x-yaml',
  yml: 'text/x-yaml',
  toml: 'text/x-toml',
  ini: 'text/x-ini',
  srt: 'text/plain',
  vtt: 'text/vtt'
}

/**
 * The most bytes taken for a file by its name, checked before it's read (the
 * PC's picker and drop, the phone's upload): a PDF 10 MB, a text file 1 MB,
 * anything else the image limit. Its bytes are checked again once read.
 */
export function uploadLimit(name: string): number {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
  if (ext === 'pdf') return MAX_PDF_BYTES
  if (TEXT_TYPES[ext]) return MAX_TEXT_FILE_BYTES
  return MAX_UPLOAD_BYTES
}

/**
 * Why a selection of files to discuss is refused before any is read: more
 * than the message has room for (`left` of its 10). Null: it fits.
 */
export function tooManyFiles(picked: number, left: number): string | null {
  if (picked <= left) return null
  return left > 0
    ? `This message has room for ${left} more file${left === 1 ? '' : 's'} (at most ${MAX_FILES_PER_MESSAGE}).`
    : `This message already has ${MAX_FILES_PER_MESSAGE} files (the most).`
}

/** "The file is too large (12 MB; at most 10 MB)." */
export function tooLargeText(size: number, max: number): string {
  return `The file is too large (${Math.max(1, Math.round(size / 1e6))} MB; at most ${max / 1024 / 1024} MB).`
}

/** Extensions for the file dialog (and the phone's picker). */
export const DOC_EXTENSIONS = ['pdf', ...Object.keys(TEXT_TYPES)]

/** "PDF, 340 KB" / "Text, 4 KB" / "Text, 10 B" */
export function describeFile(f: { kind: DocKind; bytes: number }): string {
  const size =
    f.bytes >= 1024 * 1024
      ? `${(f.bytes / 1024 / 1024).toFixed(1)} MB`
      : f.bytes >= 1024
        ? `${Math.round(f.bytes / 1024)} KB`
        : `${f.bytes} B`
  if (f.kind === 'text') return `Text, ${size}`
  return `PDF, ${size}`
}
