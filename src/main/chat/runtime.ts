// A session's runner state and a reply under way (shared by the chat service
// and the code that holds, charges and releases money for it, paid-work.ts).
// Moved here unchanged from service.ts.

import type { Message } from '@shared/chat'
import type { JobHandle, Provider } from '../providers/types'
import type { SessionLog } from './session-log'

export interface Live {
  abort: AbortController
  userId: string
  assistantId: string
  provider?: Provider
  handle?: JobHandle
  /** Why it's being stopped. */
  stopping?: 'stop' | 'now'
  /** The reply's last request was settled and the reply saved as done: nothing after that can fail it. */
  finished?: boolean
  /** The chat round or Direct request under way, and what was held for it. */
  current?: { jobId: string; hold: number }
}

export interface Runtime {
  log: SessionLog
  live?: Live
  /** The queue doesn't move by itself (after a restart, or while a message waits for your OK). */
  paused: boolean
  /** Messages you confirmed (sent past the gate, except the daily cap). */
  confirmed: Set<string>
  /** Tool calls waiting for your OK. */
  waiters: Map<string, (ok: boolean) => void>
}

/** A reply's end: saved with its last request. */
export function finished(m: Message): Message {
  return { ...m, status: 'done', charged: undefined, jobId: undefined, error: undefined }
}
