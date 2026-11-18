// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// What the main process sends to its window goes through toRenderer: as is,
// except in fixtures mode, where the checkout's real paths are shown as the
// sample PC's (see fixtures/display.ts).

let outgoing: (<T>(value: T) => T) | undefined

/** Set once at startup, in fixtures mode. */
export function setOutgoingFilter(filter: <T>(value: T) => T): void {
  outgoing = filter
}

/** `value` as the window gets it. */
export function toRenderer<T>(value: T): T {
  return outgoing ? outgoing(value) : value
}
