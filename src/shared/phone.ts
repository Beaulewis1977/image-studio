// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion (Phase 6): types shared by the main process, Settings →
// Phone & remote and the phone web app.
//
// Off by default. The companion server listens on 127.0.0.1 only, and
// `tailscale serve` publishes it over HTTPS to your own tailnet (never Funnel,
// never a router port). Home Wi-Fi mode isn't in 0.6.0.

export interface PhoneSettings {
  /** The companion is on (it starts with the app while this stays on). */
  enabled: boolean
  /** The local port (127.0.0.1 only). */
  port: number
  /** The HTTPS port `tailscale serve` publishes on your tailnet. */
  httpsPort: number
  /** Phones can look and download, but not send, change or upload anything. */
  readOnly: boolean
  /** On: every OK for a request from the phone comes from the PC. */
  confirmOnPc: boolean
  /** Push alerts may be sent to phones that turned them on (opt-in per phone too). */
  push: boolean
}

export const DEFAULT_PHONE: PhoneSettings = {
  enabled: false,
  // Not the Claude Session Dashboard's (47821 and 8443): two apps' phone
  // companions on one PC must never share an address.
  port: 47822,
  httpsPort: 8444,
  readOnly: false,
  confirmOnPc: true,
  push: false
}

/** A paired phone, as Settings shows it (its token's hash never leaves the main process). */
export interface PhoneDevice {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string
  /** The browser, from the pairing request. */
  agent?: string
  /** Connected right now. */
  connected?: boolean
  /** Push alerts are on for this phone. */
  push?: boolean
}

export interface ActivityEntry {
  at: string
  deviceId?: string
  device?: string
  /** e.g. "pair", "send", "rename", "revoke", "denied", "expire". Never a prompt. */
  action: string
  detail?: string
  ok: boolean
}

export type ServeState = 'on' | 'off' | 'conflict' | 'unknown'

export interface TailscaleStatus {
  installed: boolean
  version?: string
  /** "Running", "NeedsLogin", "Stopped"… */
  backendState?: string
  loggedIn: boolean
  /** This PC's MagicDNS name, without the trailing dot. */
  dnsName?: string
  tailnet?: string
  /** HTTPS certificates are on for the tailnet (`tailscale serve` needs them). */
  httpsEnabled?: boolean
  /** Phones and tablets on the tailnet. */
  phones?: { name: string; os: string; online: boolean }[]
  /** The app's `tailscale serve` rule. */
  serve: ServeState
  serveUrl?: string
  error?: string
}

export interface PairingInfo {
  /** One-time code, e.g. "K7QM-2XRA". */
  code: string
  /** What the QR code holds: the companion's address with the code in its #fragment. */
  url: string
  expiresAt: string
}

export interface PhoneStatus {
  settings: PhoneSettings
  running: boolean
  /** Where the server listens ("127.0.0.1:47821"). */
  listening?: string
  /** The address a phone opens (https://…), when there is one. */
  url?: string
  error?: string
  tailscale?: TailscaleStatus
  /** The serve rule the app added (it only ever removes this one). */
  serveRule?: { httpsPort: number; target: string }
  devices: PhoneDevice[]
  pairing?: PairingInfo
  /** The built phone app is missing (development without `npm run build`). */
  webAppMissing?: boolean
  /** Something to tell you once (the phone address changed). */
  notice?: string
}

/** What a paired phone learns about itself and the PC. */
export interface PhoneMe {
  device: PhoneDevice
  readOnly: boolean
  confirmOnPc: boolean
  appVersion: string
  /** Push alerts are on for this phone. */
  push: boolean
  /** The PC sends push alerts at all (Settings → Phone & remote). */
  pushAllowed: boolean
}

/** Server → phone messages on the WebSocket. */
export type PhoneEvent =
  | { type: 'ready' }
  /** The PC has the phone's watch for this chat (or none) in place. */
  | { type: 'watching'; sessionId: string | null; n?: number }
  /** Something changed: fetch it again. */
  | { type: 'event'; channel: 'sessions' | 'gallery' | 'models' | 'policy' }
  /** The open chat changed (scrubbed, like every answer to the phone). */
  | { type: 'chat'; change: unknown }
  /** A partial preview of an image being made in the open chat. */
  | { type: 'partial'; partial: unknown }
  | { type: 'toast'; title: string; body?: string }
  | { type: 'revoked' }

/**
 * What a push alert says: only the kind and the chat's id (random, says
 * nothing). Never a prompt, title, project, path or image: the phone loads
 * the details over Tailscale when the alert is tapped.
 */
export type PushKind = 'finished' | 'waiting' | 'failed' | 'test'

export interface PushNotice {
  v: 1
  kind: PushKind
  /** The chat to open. */
  ref?: string
}

export const PUSH_TEXT: Record<PushKind, string> = {
  finished: 'Your image is ready',
  waiting: 'Image Studio is waiting for your OK on the PC',
  failed: 'A generation stopped with an error',
  test: 'Push alerts work on this phone'
}

export const APP_STORE_URL = 'https://apps.apple.com/app/tailscale/id1470499037'
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.tailscale.ipn'
export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download/windows'
/** Installs Tailscale with winget (shown to you, and run only after you OK it). */
export const WINGET_TAILSCALE = 'winget install --id Tailscale.Tailscale -e --source winget'
