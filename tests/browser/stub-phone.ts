// Settings → Phone & remote for the browser tests: phone access, a fake
// Tailscale (installed and signed in unless asked otherwise), pairing, two
// paired phones and the activity log, in memory. Nothing runs, nothing is
// served, no command is started. Calls go to the test's log.

import type { StudioApi } from '../../src/shared/api'
import {
  DEFAULT_PHONE,
  type ActivityEntry,
  type PhoneDevice,
  type PhoneStatus,
  type TailscaleStatus
} from '../../src/shared/phone'

export interface PhoneStubOptions {
  tailscale?: 'missing' | 'signed-out' | 'ready'
}

type PhoneApi = Pick<
  StudioApi,
  | 'phoneStatus'
  | 'phoneUpdate'
  | 'phoneStart'
  | 'phoneStop'
  | 'phoneRetryServe'
  | 'phonePair'
  | 'phoneCancelPair'
  | 'phoneRevoke'
  | 'phoneRename'
  | 'phoneActivity'
  | 'phoneSendTest'
  | 'phonePushOff'
  | 'phonePushTest'
  | 'phoneDiagnostics'
  | 'tailscaleInstall'
  | 'tailscaleLogin'
  | 'phoneOpenLink'
  | 'onPhoneChanged'
>

const DNS = 'my-pc.tail1234.ts.net'

export function stubPhoneApi(
  log: (name: string, ...args: unknown[]) => void,
  o: PhoneStubOptions = {}
): PhoneApi {
  let settings = { ...DEFAULT_PHONE }
  let running = false
  let rule = false
  let ts: 'missing' | 'signed-out' | 'ready' = o.tailscale ?? 'ready'
  let pairing: PhoneStatus['pairing']
  const listeners = new Set<() => void>()
  const changed = (): void => {
    for (const l of listeners) l()
  }
  let devices: PhoneDevice[] = [
    {
      id: 'dev-1',
      name: 'Sam’s iPhone',
      createdAt: '2026-11-10T15:00:00.000Z',
      lastSeenAt: '2026-11-21T09:30:00.000Z',
      agent: 'Safari',
      connected: true,
      push: true
    },
    {
      id: 'dev-2',
      name: 'Tablet',
      createdAt: '2026-11-01T12:00:00.000Z',
      lastSeenAt: '2026-11-15T18:00:00.000Z'
    }
  ]
  const activity: ActivityEntry[] = [
    { at: '2026-11-21T09:30:00.000Z', action: 'send', device: 'Sam’s iPhone', ok: true },
    { at: '2026-11-21T09:00:00.000Z', action: 'pair', device: 'Sam’s iPhone', ok: true }
  ]
  const tailscale = (): TailscaleStatus =>
    ts === 'missing'
      ? { installed: false, loggedIn: false, serve: 'unknown' }
      : {
          installed: true,
          version: '1.104.2',
          backendState: ts === 'ready' ? 'Running' : 'NeedsLogin',
          loggedIn: ts === 'ready',
          dnsName: ts === 'ready' ? DNS : undefined,
          httpsEnabled: ts === 'ready',
          phones: [{ name: 'iphone-15', os: 'iOS', online: true }],
          serve: ts !== 'ready' ? 'unknown' : rule ? 'on' : 'off',
          ...(rule ? { serveUrl: `https://${DNS}:8443/` } : {})
        }
  const status = async (): Promise<PhoneStatus> => ({
    settings,
    running,
    ...(running ? { listening: `127.0.0.1:${settings.port}` } : {}),
    ...(running && rule ? { url: `https://${DNS}:${settings.httpsPort}/` } : {}),
    tailscale: tailscale(),
    ...(rule
      ? {
          serveRule: { httpsPort: settings.httpsPort, target: `http://127.0.0.1:${settings.port}` }
        }
      : {}),
    devices,
    ...(pairing ? { pairing } : {})
  })
  return {
    phoneStatus: status,
    phoneUpdate: async (patch) => {
      log('phoneUpdate', patch)
      settings = { ...settings, ...patch }
      changed()
      return status()
    },
    phoneStart: async () => {
      log('phoneStart')
      running = true
      settings = { ...settings, enabled: true }
      if (ts === 'ready') rule = true
      changed()
      return status()
    },
    phoneStop: async () => {
      log('phoneStop')
      running = false
      rule = false
      pairing = undefined
      settings = { ...settings, enabled: false }
      changed()
      return status()
    },
    phoneRetryServe: async () => status(),
    phonePair: async () => {
      log('phonePair')
      if (!running) return { error: 'Turn on phone access first.' }
      pairing = {
        code: 'K7QM-2XRA',
        url: `https://${DNS}:8443/#pair=K7QM-2XRA`,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString()
      }
      changed()
      return pairing
    },
    phoneCancelPair: async () => {
      pairing = undefined
      changed()
    },
    phoneRevoke: async (id) => {
      log('phoneRevoke', id)
      devices = devices.filter((d) => d.id !== id)
      changed()
    },
    phoneRename: async (id, name) => {
      log('phoneRename', id, name)
      devices = devices.map((d) => (d.id === id ? { ...d, name } : d))
      changed()
    },
    phoneActivity: async () => activity,
    phoneSendTest: async () => 1,
    phonePushOff: async (id) => {
      log('phonePushOff', id)
      devices = devices.map((d) => (d.id === id ? { ...d, push: false } : d))
      changed()
    },
    phonePushTest: async () => 1,
    phoneDiagnostics: async () => 'Image Studio 0.6.0 (win32 x64)\nPhone access: off',
    tailscaleInstall: async () => {
      log('tailscaleInstall')
      ts = 'signed-out'
      changed()
      return { ok: true }
    },
    tailscaleLogin: async () => {
      log('tailscaleLogin')
      ts = 'ready'
      changed()
      return { ok: true, opened: true }
    },
    phoneOpenLink: async (url) => log('phoneOpenLink', url),
    onPhoneChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }
}
