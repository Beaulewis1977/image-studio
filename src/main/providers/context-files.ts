// Files you attached to discuss (Phase 11), as every provider sends them:
// a text file as text the app reads itself, between two marker lines, so the
// model knows where it starts and ends. PDFs go as each provider's own block.

import { decodeText } from '../edits/documents'
import { ProviderError, type ContextFile } from './types'

/** A text file as the text the model reads. */
export async function fileText(f: ContextFile): Promise<string> {
  return `[File: ${f.name}]\n${decodeText(await loadFile(f))}\n[End of file: ${f.name}]`
}

/** Why a file can't be sent: gone (or in the Trash), or not the bytes it was attached with. */
export class FileUnavailable extends Error {
  constructor(readonly why: 'missing' | 'changed') {
    super(why)
    this.name = 'FileUnavailable'
  }
}

/** A file's bytes, or a clear error when it's gone or has changed (nothing is sent then). */
export async function loadFile(f: ContextFile): Promise<Uint8Array> {
  try {
    return await f.load()
  } catch (err) {
    const changed = err instanceof FileUnavailable && err.why === 'changed'
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: changed ? 'A file has changed' : 'A file isn’t available',
        message: changed
          ? `${f.name} isn’t the file you attached any more (its size or contents changed in the app’s uploads), so this chat can’t be sent with it. Start a new chat and attach it again.`
          : `${f.name} isn’t available any more (it may be in the Trash), so this chat can’t be sent with it. Restore it, or start a new chat.`,
        retryable: false
      },
      'no'
    )
  }
}

/** A PDF as a base64 data URL (OpenAI's file_data). */
export function pdfDataUrl(bytes: Uint8Array): string {
  return `data:application/pdf;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
}
