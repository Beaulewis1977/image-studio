// The instructions text store (Phase 14a, "What was sent"): every distinct
// text the chat model was sent (a reply's whole instructions, each skill in
// use or read) is kept once, as texts/<sha256>.txt in the data folder, and
// image records point to it. An edited skill keeps its old text here, so old
// images still show what was used. Written once, never changed or deleted
// (it holds no keys); backed up with the rest of the data.

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '../core/json-store'
import { log } from '../core/logger'

export const TEXTS_DIR = 'texts'
const SHA = /^[0-9a-f]{64}$/

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export class TextStore {
  /** Written (or found) in this run. */
  private known = new Set<string>()
  private writing = new Map<string, Promise<void>>()

  constructor(private readonly dataDir: string) {}

  private file(sha: string): string {
    return join(this.dataDir, TEXTS_DIR, `${sha}.txt`)
  }

  /**
   * Keep a text (once per SHA-256) and return its SHA. Waits until it's on
   * disk; a failure is logged and the SHA still returned (the record says
   * which text it was, even if the text can't be shown).
   */
  async put(text: string): Promise<string> {
    const sha = sha256(text)
    if (this.known.has(sha)) return sha
    let w = this.writing.get(sha)
    if (!w) {
      w = (async () => {
        const path = this.file(sha)
        if (!(await stat(path).catch(() => null))) await writeFileAtomic(path, text, [this.dataDir])
        this.known.add(sha)
      })()
        .catch((err: unknown) =>
          log.warn(`A sent text couldn’t be kept: ${(err as Error).message}`)
        )
        .finally(() => this.writing.delete(sha))
      this.writing.set(sha, w)
    }
    await w
    return sha
  }

  /** A kept text by its SHA (null when it isn't there or doesn't match). */
  async get(sha: string): Promise<string | null> {
    if (!SHA.test(sha)) return null
    const text = await readFile(this.file(sha), 'utf8').catch(() => null)
    return text !== null && sha256(text) === sha ? text : null
  }
}
