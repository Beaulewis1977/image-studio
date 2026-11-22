// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion as a whole: its settings, the server, the one
// `tailscale serve` rule, pairing, live updates and push alerts.
//
// Off by default. Turning it on starts the server on 127.0.0.1 and adds the
// app's own `tailscale serve` rule (recorded in phone.json). Turning it off
// stops the server and removes that rule, and only that one: a rule the app
// didn't record making (yours, or another app's) is never touched, even on
// the same port. Home Wi-Fi mode isn't in 0.6.0.

import { EventEmitter } from 'node:events'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ActivityEntry,
  PairingInfo,
  PhoneEvent,
  PhoneSettings,
  PhoneStatus,
  PushKind,
  TailscaleStatus
} from '@shared/phone'
import type { SessionActivity } from '@shared/chat'
import type { JsonStore } from '../core/json-store'
import type { KeyBox } from '../services/secrets'
import { DeviceRegistry, type PhoneFile } from './devices'
import { allowedHosts, LOOPBACK } from './network'
import { openSecret, sealSecret, SecretUnavailableError } from './secrets'
import { PhoneServer, type ServerDeps } from './server'
import type { ScrubOptions } from './scrub'
import type { TailscaleClient } from './tailscale'
import {
  createVapidKeys,
  parseSubscription,
  sendPush,
  type PushPost,
  type VapidKeys
} from './webpush'
import type { WebAssets } from './web-assets'

export interface PhoneServiceDeps {
  store: JsonStore<PhoneFile>
  settings(): PhoneSettings
  saveSettings(next: PhoneSettings): Promise<void>
  call: ServerDeps['call']
  image: ServerDeps['image']
  video?: ServerDeps['video']
  upload: ServerDeps['upload']
  layer: ServerDeps['layer']
  copy: ServerDeps['copy']
  web: WebAssets
  /** The built phone app (out/renderer/mobile.html). */
  webAppFile: string
  tailscale: TailscaleClient
  keys: KeyBox
  appVersion: string
  fixtures: boolean
  scrub(): ScrubOptions
  /** For tests: how a push is posted (default: the guarded fetch). */
  pushPost?: PushPost
  now?: () => number
}

/** The local port of a rule the app recorded ("http://127.0.0.1:47821" → 47821). */
export function recordedPort(target: string): number | undefined {
  const m = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(target)
  const n = m ? Number(m[1]) : NaN
  return n >= 0 && n <= 65535 ? n : undefined
}

export function webAppFile(rendererDir: string): string {
  return join(rendererDir, 'mobile.html')
}

const phones = (n: number): string => `${n} phone${n === 1 ? '' : 's'}`

export class PhoneService extends EventEmitter<{ changed: [] }> {
  readonly registry: DeviceRegistry
  readonly server: PhoneServer
  private pairing: PairingInfo | undefined
  private lastError: string | undefined
  private ts: TailscaleStatus | undefined
  private changeTimer: NodeJS.Timeout | undefined
  private eventTimers = new Map<string, NodeJS.Timeout>()
  /** The chat each phone has open (its live changes go to that phone). */
  private watching = new Map<string, ReadonlySet<string>>()
  private lastActivity: Record<string, SessionActivity> = {}

  constructor(private readonly deps: PhoneServiceDeps) {
    super()
    this.registry = new DeviceRegistry(deps.store, deps.now)
    this.server = new PhoneServer({
      registry: this.registry,
      call: deps.call,
      image: deps.image,
      ...(deps.video ? { video: deps.video } : {}),
      upload: deps.upload,
      layer: deps.layer,
      copy: deps.copy,
      web: deps.web,
      flags: () => ({
        readOnly: this.settings.readOnly,
        confirmOnPc: this.settings.confirmOnPc,
        appVersion: deps.appVersion,
        pushAllowed: this.settings.push
      }),
      hosts: () => this.hosts(),
      scrub: deps.scrub,
      changed: () => this.changed(),
      watch: (id, sids) => {
        if (sids.length) this.watching.set(id, new Set(sids))
        else this.watching.delete(id)
      },
      push: {
        publicKey: () => this.pushPublicKey(),
        subscribe: (id, sub) => this.subscribePush(id, sub),
        unsubscribe: (id) => this.pushOff(id, 'phone'),
        test: (id) => this.webPush({ kind: 'test' }, id),
        state: (id, endpoint) => {
          const d = this.registry.pushTargets().find((x) => x.id === id)
          return {
            on: !!d,
            matches: !!d && typeof endpoint === 'string' && d.push!.endpoint === endpoint
          }
        }
      },
      now: deps.now
    })
  }

  get settings(): PhoneSettings {
    return this.deps.settings()
  }

  get tailscale(): TailscaleClient {
    return this.deps.tailscale
  }

  private hosts(): Set<string> {
    const s = this.settings
    const addr = this.server.address()
    return allowedHosts({
      port: addr?.port ?? s.port,
      tailscaleName: this.ts?.dnsName,
      httpsPort: s.httpsPort
    })
  }

  /** Tell Settings (debounced). */
  changed(): void {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined
      this.emit('changed')
    }, 150)
  }

  // ------------------------------------------------------------ live updates

  /** "Fetch it again" to phones (at most one per second per channel). */
  notify(channel: Extract<PhoneEvent, { type: 'event' }>['channel']): void {
    if (!this.server.running || this.eventTimers.has(channel)) return
    this.eventTimers.set(
      channel,
      setTimeout(() => {
        this.eventTimers.delete(channel)
        this.server.broadcast({ type: 'event', channel })
      }, 1000)
    )
  }

  /** A chat changed: to the phones that have it open (scrubbed by the server). */
  chatChanged(change: { sessionId: string }): void {
    if (!this.server.running) return
    for (const [id, sids] of this.watching)
      if (sids.has(change.sessionId)) this.server.broadcast({ type: 'chat', change }, id)
  }

  partial(p: { sessionId: string }): void {
    if (!this.server.running) return
    for (const [id, sids] of this.watching)
      if (sids.has(p.sessionId)) this.server.broadcast({ type: 'partial', partial: p }, id)
  }

  /**
   * The chats' activity changed: push alerts for chats that just finished,
   * failed or started waiting for an OK. Not to a phone that has that chat
   * open right now (it sees it already). Resolves to the chats that just
   * started waiting.
   */
  activityChanged(now: Record<string, SessionActivity>): string[] {
    const before = this.lastActivity
    this.lastActivity = { ...now }
    const waiting: string[] = []
    for (const [sid, a] of Object.entries(now)) {
      if (before[sid] === a) continue
      if (a === 'waiting') waiting.push(sid)
      const kind: PushKind | undefined =
        a === 'finished'
          ? 'finished'
          : a === 'failed'
            ? 'failed'
            : a === 'waiting'
              ? 'waiting'
              : undefined
      if (!kind) continue
      void this.webPush({ kind, ref: sid }, undefined, (deviceId) => this.isWatching(deviceId, sid))
    }
    return waiting
  }

  /**
   * This phone has this chat on screen right now (connected, and the page
   * visible: a hidden or locked phone stops watching), so it needs no alert.
   */
  isWatching(deviceId: string, sessionId: string): boolean {
    return this.server.isConnected(deviceId) && !!this.watching.get(deviceId)?.has(sessionId)
  }

  /** A phone is connected right now. */
  anyConnected(): boolean {
    return this.registry.list().some((d) => this.server.isConnected(d.id))
  }

  // ------------------------------------------------------------ status

  /** Where a phone opens the companion. */
  phoneUrl(): string | undefined {
    const s = this.settings
    if (!this.server.running) return undefined
    if (this.ts?.serve === 'on' && this.ts.dnsName)
      return `https://${this.ts.dnsName}${s.httpsPort === 443 ? '' : `:${s.httpsPort}`}/`
    return undefined
  }

  async refreshTailscale(): Promise<TailscaleStatus> {
    const s = this.settings
    this.ts = await this.deps.tailscale.status(s.httpsPort, s.port)
    return this.ts
  }

  async status(refresh = true): Promise<PhoneStatus> {
    if (refresh) await this.refreshTailscale().catch(() => undefined)
    const addr = this.server.address()
    let webAppMissing = false
    try {
      await access(this.deps.webAppFile)
    } catch {
      webAppMissing = true
    }
    const t = (this.deps.now ?? Date.now)()
    if (this.pairing && (Date.parse(this.pairing.expiresAt) < t || !this.registry.pairingActive()))
      this.pairing = undefined
    const rule = this.deps.store.value.serveRule
    return {
      settings: this.settings,
      running: this.server.running,
      listening: addr ? `${addr.host}:${addr.port}` : undefined,
      url: this.phoneUrl(),
      error: this.lastError,
      tailscale: this.ts,
      ...(rule ? { serveRule: rule } : {}),
      devices: this.registry.list((id) => this.server.isConnected(id)),
      pairing: this.pairing,
      webAppMissing,
      ...(this.notice ? { notice: this.notice } : {})
    }
  }

  activity(limit?: number): ActivityEntry[] {
    return this.registry.activity(limit)
  }

  // ------------------------------------------------------------ on / off

  // Start, stop, update and retry run one at a time: overlapping clicks can't
  // leave a second listener (or a second serve rule) behind.
  private queue: Promise<unknown> = Promise.resolve()
  private closing = false
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  update(patch: Partial<PhoneSettings>): Promise<PhoneStatus> {
    return this.serial(() => this.doUpdate(patch))
  }

  start(): Promise<PhoneStatus> {
    return this.serial(() => this.doStart())
  }

  stop(): Promise<PhoneStatus> {
    return this.serial(() => this.doStop(this.settings, false))
  }

  retryServe(): Promise<PhoneStatus> {
    return this.serial(() => this.doRetryServe())
  }

  private async doUpdate(patch: Partial<PhoneSettings>): Promise<PhoneStatus> {
    const before = this.settings
    const next: PhoneSettings = { ...before }
    if (typeof patch.readOnly === 'boolean') next.readOnly = patch.readOnly
    if (typeof patch.confirmOnPc === 'boolean') next.confirmOnPc = patch.confirmOnPc
    if (typeof patch.push === 'boolean') next.push = patch.push
    const port = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 65535 ? v : undefined
    next.port = port(patch.port) ?? next.port
    next.httpsPort = port(patch.httpsPort) ?? next.httpsPort
    await this.deps.saveSettings(next)
    if (
      before.readOnly !== next.readOnly ||
      before.confirmOnPc !== next.confirmOnPc ||
      before.push !== next.push
    )
      this.registry.log({
        action: 'settings',
        detail: `On the PC: read-only ${next.readOnly ? 'on' : 'off'}, confirm on PC ${next.confirmOnPc ? 'on' : 'off'}, push ${next.push ? 'on' : 'off'}`,
        ok: true
      })
    // Where it listens changed: restart (and move the serve rule).
    const moved = before.port !== next.port || before.httpsPort !== next.httpsPort
    if (moved && this.server.running) {
      await this.doStop(before, true)
      if (this.deps.store.value.serveRule) {
        // The old rule couldn't be removed: don't move, or it would be left
        // pointing at the old port.
        const why = this.lastError
        await this.deps.saveSettings({ ...before })
        await this.doStart()
        this.lastError = `Phone access wasn’t moved: the Tailscale rule for the old port couldn’t be removed (${why ?? 'unknown error'}). Try again.`
        this.changed()
        return this.status()
      }
      await this.doStart()
    }
    // Phones show (or hide) their send and edit controls, and push alerts, from this.
    if (
      before.readOnly !== next.readOnly ||
      before.confirmOnPc !== next.confirmOnPc ||
      before.push !== next.push
    )
      this.server.broadcast({ type: 'event', channel: 'policy' })
    this.changed()
    return this.status()
  }

  /**
   * After serveOn: the rule is the app's only if this call added it, or the
   * app recorded it before (the same port and target, e.g. left after a
   * crash). A matching rule that was already there is used but never recorded,
   * so turning phone access off never removes it.
   */
  private recordRule(r: { ok: boolean; added?: boolean }, s: PhoneSettings): void {
    if (!r.ok) return
    const target = `http://${LOOPBACK}:${s.port}`
    const had = this.deps.store.value.serveRule
    const ours = r.added === true || (had?.httpsPort === s.httpsPort && had.target === target)
    if (ours)
      this.deps.store.update((f) => {
        f.serveRule = { httpsPort: s.httpsPort, target }
      })
    else
      this.registry.log({
        action: 'tailscale',
        detail: `A matching serve rule on port ${s.httpsPort} was already there: used, and left in place when phone access is off`,
        ok: true
      })
  }

  private async doStart(): Promise<PhoneStatus> {
    if (this.closing) return this.status(false)
    const s = this.settings
    this.lastError = await this.dropStaleRule(s)
    // Before listening: a Funnel or HTTP rule to the local port would publish it at once.
    this.lastError ??= await this.deps.tailscale
      .exposure(s.httpsPort, s.port)
      .catch((err: Error) => err.message)
    if (this.lastError) {
      this.changed()
      return this.status()
    }
    try {
      await this.server.start(s.port)
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      this.lastError =
        e.code === 'EADDRINUSE'
          ? `Port ${s.port} is already in use on this PC. Choose another port.`
          : e.message
      return this.status()
    }
    if (!s.enabled) await this.deps.saveSettings({ ...s, enabled: true })
    const r = await this.deps.tailscale
      .serveOn(s.httpsPort, s.port)
      .catch((err: Error) => ({ ok: false, link: undefined, error: err.message }))
    if (r.ok) this.recordRule(r, s)
    else if (r.link) this.lastError = `Tailscale needs your OK first: ${r.link}`
    else this.lastError = r.error
    this.registry.log({ action: 'server', detail: 'Phone access on (Tailscale)', ok: true })
    this.changed()
    return this.status()
  }

  /**
   * Remove the serve rule the app recorded (serveOff removes it only while it
   * still points at the app's server). Forgotten once it's gone, or once it
   * isn't the app's any more (left alone); kept on record when removing it
   * failed, so it's tried again. Resolves to the error, if any.
   */
  private async removeRecorded(
    rule: { httpsPort: number; target: string },
    fallbackPort: number
  ): Promise<string | undefined> {
    const r = await this.deps.tailscale
      .serveOff(rule.httpsPort, recordedPort(rule.target) ?? fallbackPort)
      .catch((err: Error) => ({ ok: false, error: err.message, notOurs: false }))
    if (r.ok || r.notOurs) {
      this.deps.store.update((f) => {
        if (f.serveRule?.httpsPort === rule.httpsPort && f.serveRule.target === rule.target)
          f.serveRule = undefined
      })
      if (r.notOurs)
        this.registry.log({
          action: 'tailscale',
          detail: `The rule on port ${rule.httpsPort} was changed by someone else: left in place and no longer the app's`,
          ok: true
        })
      return undefined
    }
    return r.error ?? 'unknown error'
  }

  /**
   * Before adding a rule: one the app recorded on another port or target (the
   * port was changed, or a setting was reset) is removed first. If that fails
   * the new one isn't added: the app records one rule, and would lose the old.
   */
  private async dropStaleRule(s: PhoneSettings): Promise<string | undefined> {
    const had = this.deps.store.value.serveRule
    if (!had || (had.httpsPort === s.httpsPort && had.target === `http://${LOOPBACK}:${s.port}`))
      return undefined
    const error = await this.removeRecorded(had, s.port)
    return error
      ? `The app’s earlier Tailscale rule on port ${had.httpsPort} couldn’t be removed (${error}), so nothing new was added. Try again.`
      : undefined
  }

  /** Stop the server and remove the app's serve rule: only the one it recorded, never another. */
  private async doStop(prev: PhoneSettings, keepEnabled: boolean): Promise<PhoneStatus> {
    await this.server.stop()
    this.watching.clear()
    this.pairing = undefined
    this.registry.cancelPairing()
    this.lastError = undefined
    const rule = this.deps.store.value.serveRule
    if (rule) {
      const error = await this.removeRecorded(rule, prev.port)
      if (error) this.lastError = error
    }
    if (!keepEnabled && this.settings.enabled)
      await this.deps.saveSettings({ ...this.settings, enabled: false })
    this.registry.log({ action: 'server', detail: 'Phone access off', ok: true })
    this.changed()
    return this.status()
  }

  /** Said once to the PC's window (e.g. the phone address changed). */
  private notice: string | undefined

  /**
   * Development builds of 0.6.0 used the Claude Session Dashboard's ports
   * (HTTPS 8443, local 47821), so its phone app could reach Image Studio.
   * Moved to 8444 / 47822. A recorded 8443 → 127.0.0.1:47821 rule may be the
   * dashboard's own (its defaults): forgotten, never removed, so the
   * dashboard's phone app reaches it again once Image Studio leaves 47821.
   * Any other recorded rule stays on record: it's removed before the new one
   * is added (and phone access waits, saying so, if that fails).
   */
  async moveOffSharedPorts(): Promise<boolean> {
    const s = this.settings
    const rule = this.deps.store.value.serveRule
    const dashboards = rule?.httpsPort === 8443 && rule.target === `http://${LOOPBACK}:47821`
    const oldPorts = s.httpsPort === 8443 && s.port === 47821
    if (!oldPorts && !dashboards) return false
    if (dashboards)
      this.deps.store.update((f) => {
        f.serveRule = undefined
      })
    if (!oldPorts) return true
    await this.deps.saveSettings({ ...s, httpsPort: 8444, port: 47822 })
    this.notice =
      'Phone access moved to port 8444 (port 8443 belongs to Claude Session Dashboard). The phone address changed: on your phone, remove the old Image Studio Home Screen icon, open the new address from Settings → Phone & remote, add it to the Home Screen again, and pair again.'
    this.registry.log({
      action: 'settings',
      detail:
        'Moved phone access off the dashboard’s ports (HTTPS 8443 → 8444, local 47821 → 47822)',
      ok: true
    })
    return true
  }

  /** At app start: move off the dashboard's ports if needed, then bring the companion back if it was on. */
  async autoStart(): Promise<void> {
    await this.serial(() => this.moveOffSharedPorts())
    if (this.settings.enabled) await this.start()
  }

  /** Quitting: stop serving (and remove the app's rule), but remember it was on. */
  shutdown(): Promise<void> {
    this.closing = true
    return this.serial(async () => {
      if (this.server.running || this.deps.store.value.serveRule)
        await this.doStop(this.settings, true)
      await this.deps.store.flush().catch(() => undefined)
    })
  }

  /** Retry `tailscale serve` (after you approved HTTPS in the browser). */
  private async doRetryServe(): Promise<PhoneStatus> {
    const s = this.settings
    if (this.server.running) {
      this.lastError = await this.dropStaleRule(s)
      if (this.lastError) return this.status()
      const r = await this.deps.tailscale.serveOn(s.httpsPort, s.port)
      if (r.ok) this.recordRule(r, s)
      else this.lastError = r.link ? `Tailscale needs your OK first: ${r.link}` : r.error
    }
    return this.status()
  }

  // ------------------------------------------------------------ pairing

  startPairing(): PairingInfo | { error: string } {
    if (!this.server.running) return { error: 'Turn on phone access first.' }
    const base = this.phoneUrl()
    if (!base)
      return { error: 'Tailscale isn’t serving the app yet. Finish the Tailscale steps first.' }
    this.pairing = this.registry.startPairing(base)
    this.changed()
    return this.pairing
  }

  cancelPairing(): void {
    this.pairing = undefined
    this.registry.cancelPairing()
    this.changed()
  }

  revoke(id: string): void {
    this.registry.revoke(id)
    this.server.disconnect(id)
    this.watching.delete(id)
    this.changed()
  }

  rename(id: string, name: string): void {
    this.registry.rename(id, name)
    this.changed()
  }

  /** A test message over the live connection (not a push). */
  sendTest(deviceId?: string): number {
    if (!this.server.running) return 0
    const n = this.server.broadcast(
      { type: 'toast', title: 'Hello from your PC', body: 'Live updates work.' },
      deviceId
    )
    this.registry.log({
      action: 'test',
      detail: `Test message sent to ${n} connection${n === 1 ? '' : 's'}`,
      ok: n > 0
    })
    this.changed()
    return n
  }

  // ------------------------------------------------------------ push

  private vapidLoad: Promise<VapidKeys> | undefined

  /**
   * The app's VAPID keys: made once, kept in phone.json (the private key
   * sealed with safeStorage), read once per run. Without encryption there
   * are no push alerts (it's tried again next time).
   */
  private vapid(): Promise<VapidKeys> {
    this.vapidLoad ??= this.loadVapid().catch((err: unknown) => {
      this.vapidLoad = undefined
      throw err
    })
    return this.vapidLoad
  }

  private async loadVapid(): Promise<VapidKeys> {
    const saved = this.deps.store.value.vapid
    // In read-only mode nothing is saved or cleared (checked where it would be, after each wait).
    const readOnly = (): boolean => this.settings.readOnly
    const needsWrite = (): Error =>
      new Error('Push alerts need setting up on the PC first: turn read-only mode off.')
    if (saved) {
      let opened: Awaited<ReturnType<typeof openSecret>> | undefined
      try {
        opened = await openSecret(this.deps.keys, saved.privateKey)
      } catch (err) {
        if (err instanceof SecretUnavailableError) throw err
      }
      if (opened) {
        const { plain, resave } = opened
        if (resave && !readOnly())
          this.deps.store.update((f) => {
            if (f.vapid?.publicKey === saved.publicKey)
              f.vapid = { publicKey: saved.publicKey, privateKey: resave }
          })
        return { publicKey: saved.publicKey, privateKeyPkcs8: plain }
      }
      // Can't be read on this PC any more: new keys. Phones turn push on
      // again (their subscriptions belong to the old key); they stay paired.
      if (readOnly()) throw needsWrite()
      this.registry.clearPush()
    }
    if (readOnly()) throw needsWrite()
    const k = createVapidKeys()
    const sealed = await sealSecret(this.deps.keys, k.privateKeyPkcs8)
    if (readOnly()) throw needsWrite()
    this.deps.store.update((f) => {
      f.vapid = { publicKey: k.publicKey, privateKey: sealed }
    })
    return k
  }

  async pushPublicKey(): Promise<string> {
    return (await this.vapid()).publicKey
  }

  /** A phone turns its push alerts on: checked again right before it's saved (read-only may have come on meanwhile). */
  async subscribePush(deviceId: string, raw: unknown): Promise<{ ok: boolean; error?: string }> {
    const sub = parseSubscription(raw)
    if ('error' in sub) return { ok: false, error: sub.error }
    const refused = (): string | undefined =>
      this.settings.readOnly
        ? 'Read-only mode is on. Change it on the PC.'
        : !this.settings.push
          ? 'Push alerts are off on the PC (Settings → Phone & remote).'
          : undefined
    if (refused()) return { ok: false, error: refused() }
    try {
      await this.vapid()
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    if (refused()) return { ok: false, error: refused() }
    const d = this.registry.get(deviceId)
    this.registry.setPush(deviceId, sub)
    this.registry.log({
      action: 'push',
      deviceId,
      device: d?.name,
      detail: 'Push alerts turned on for this phone',
      ok: true
    })
    this.changed()
    return { ok: true }
  }

  /** Turn a phone's push alerts off (from the PC, or the phone itself). */
  pushOff(deviceId: string, by: 'pc' | 'phone' = 'pc'): void {
    const d = this.registry.get(deviceId)
    if (!d?.push) return
    this.registry.setPush(deviceId, undefined)
    this.registry.log({
      action: 'push',
      deviceId,
      device: d.name,
      detail:
        by === 'pc' ? 'Push alerts turned off on the PC' : 'Push alerts turned off on the phone',
      ok: true
    })
    this.changed()
  }

  /**
   * Send a push alert to every paired phone with push on (or one): only
   * `{v, kind, ref}`. Only while phone access and push are on. Fixtures mode
   * never sends anything (it's logged as simulated). Resolves to how many
   * phones it went to.
   */
  async webPush(
    notice: { kind: PushKind; ref?: string },
    deviceId?: string,
    skip?: (deviceId: string) => boolean
  ): Promise<number> {
    const s = this.settings
    if (!s.enabled || !s.push) return 0
    const targets = this.registry
      .pushTargets()
      .filter((d) => (!deviceId || d.id === deviceId) && !skip?.(d.id))
    if (!targets.length) return 0
    if (this.deps.fixtures) {
      this.registry.log({
        action: 'push',
        detail: `Push “${notice.kind}” (simulated) for ${phones(targets.length)}`,
        ok: true
      })
      this.changed()
      return targets.length
    }
    let vapid: VapidKeys
    try {
      vapid = await this.vapid()
    } catch (err) {
      this.registry.log({
        action: 'push',
        detail: `Push “${notice.kind}” not sent: ${(err as Error).message}`,
        ok: false
      })
      this.changed()
      return 0
    }
    const results = await Promise.all(
      targets.map(async (d) => ({
        d,
        r: await sendPush(d.push!, notice, vapid, { post: this.deps.pushPost, now: this.deps.now })
      }))
    )
    let sent = 0
    for (const { d, r } of results) {
      if (r.ok) sent++
      else if (r.gone && this.settings.readOnly)
        // Read-only: the phone's record isn't changed; it's dropped once read-only is off.
        this.registry.log({
          action: 'push',
          deviceId: d.id,
          device: d.name,
          detail:
            'The phone ended its push subscription (kept while read-only mode is on, dropped after)',
          ok: false
        })
      else if (r.gone) {
        this.registry.setPush(d.id, undefined)
        this.registry.log({
          action: 'push',
          deviceId: d.id,
          device: d.name,
          detail: 'The phone ended its push subscription: push alerts are off for it now',
          ok: false
        })
      } else
        this.registry.log({
          action: 'push',
          deviceId: d.id,
          device: d.name,
          detail: `Push “${notice.kind}” failed: ${r.error ?? 'unknown error'}`,
          ok: false
        })
    }
    if (sent)
      this.registry.log({
        action: 'push',
        detail: `Push “${notice.kind}” sent to ${phones(sent)}`,
        ok: true
      })
    this.changed()
    return sent
  }

  /** For "Copy diagnostics": no tokens, codes, keys, e-mail or names. */
  async diagnostics(): Promise<string> {
    const st = await this.status()
    const t = st.tailscale
    const lines = [
      `Image Studio ${this.deps.appVersion} (${process.platform} ${process.arch})`,
      `Phone access: ${st.running ? 'on' : 'off'} · listening ${st.listening ?? '-'}`,
      `Ports: local ${st.settings.port}, Tailscale HTTPS ${st.settings.httpsPort}`,
      `Read-only ${st.settings.readOnly} · confirm on PC ${st.settings.confirmOnPc} · push ${st.settings.push}`,
      `Paired phones: ${st.devices.length} (${st.devices.filter((d) => d.connected).length} connected)`,
      `Phone app built: ${!st.webAppMissing}`,
      `Tailscale: ${t ? `${t.installed ? `installed ${t.version ?? ''}` : 'not installed'} · state ${t.backendState ?? '-'} · HTTPS certs ${t.httpsEnabled ? 'on' : 'off'} · serve ${t.serve}` : '-'}`,
      `App’s serve rule: ${st.serveRule ? `port ${st.serveRule.httpsPort}` : 'none'}`,
      st.error ? `Last error: ${st.error.replace(/https:\/\/\S+/g, '<link>')}` : ''
    ]
    return lines.filter(Boolean).join('\n')
  }
}
