// The keys the app holds (every saved key, any provider), and taking them out
// of text: the log, and providers' error text before it's shown in a chat or
// sent to the phone. No dependencies (provider types use it on both sides).

/** Known secrets (the saved keys): redacted wherever they appear. */
const secrets = new Set<string>()

/** A key the app holds: never written to the log or shown in an error, in any form. */
export function registerSecret(value: string): void {
  if (value) secrets.add(value)
}

export function forgetSecret(value: string): void {
  secrets.delete(value)
}

/** Every saved key in `text` (whatever its length; the longest first) as [redacted]. */
export function redactSecrets(text: string): string {
  let out = text
  for (const s of [...secrets].sort((a, b) => b.length - a.length))
    out = out.split(s).join('[redacted]')
  return out
}
