// Settings → Phone & remote (Phase 6). The setup checklist (Tailscale on
// this PC, signed in, HTTPS certificates, the Tailscale app on the phone,
// phone access on, pairing by QR code), the paired phones, read-only mode,
// Confirm on PC, push alerts, the activity log and diagnostics. Steps and
// marks adapted from Claude Session Dashboard's wizard (MIT, Copyright (c)
// 2026 Beau Lewis).

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  ClipboardCopy,
  Download,
  ExternalLink,
  LogIn,
  Pencil,
  QrCode as QrIcon,
  RefreshCw,
  Send,
  Smartphone,
  Trash2
} from 'lucide-react'
import {
  APP_STORE_URL,
  PLAY_STORE_URL,
  TAILSCALE_DOWNLOAD_URL,
  WINGET_TAILSCALE,
  type ActivityEntry,
  type PhoneDevice,
  type PhoneSettings as PhoneSettingsT,
  type PhoneStatus
} from '@shared/phone'
import { formatRelative } from '@shared/format'
import { SETTINGS } from '@shared/settings-registry'
import { api, errorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { QrCode } from '@/components/QrCode'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Row, SettingItem } from './page'

type Check = 'ok' | 'fail' | 'todo'

function Mark({ c }: { c: Check }) {
  if (c === 'ok')
    return <CircleCheck className="size-4.5 shrink-0 text-success" aria-label="Done" />
  if (c === 'fail')
    return <CircleX className="size-4.5 shrink-0 text-destructive" aria-label="Needs fixing" />
  return (
    <CircleDashed className="size-4.5 shrink-0 text-subtle-foreground" aria-label="Not done yet" />
  )
}

function Step({
  n,
  c,
  title,
  children
}: {
  n: number
  c: Check
  title: string
  children?: ReactNode
}) {
  return (
    <li className="flex gap-3" data-phone-step={n} data-check={c}>
      <Mark c={c} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">
          <span className="mr-1.5 text-subtle-foreground">{n}.</span>
          {title}
        </div>
        {children && (
          <div className="mt-1 space-y-2 text-xs leading-relaxed text-muted-foreground">
            {children}
          </div>
        )}
      </div>
    </li>
  )
}

function Countdown({ until }: { until: string }) {
  const [left, setLeft] = useState(() => Date.parse(until) - Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setLeft(Date.parse(until) - Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [until])
  if (left <= 0) return <>expired</>
  const s = Math.ceil(left / 1000)
  return (
    <>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </>
  )
}

/** "https://login.tailscale.com/…" inside an error message, if any. */
function tailscaleLinkIn(text: string | undefined): string | undefined {
  return text?.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0]
}

function usePhoneStatus(): { status: PhoneStatus | null; set: (s: PhoneStatus) => void } {
  const [status, set] = useState<PhoneStatus | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void =>
      void api.phoneStatus().then(
        (s) => live && set(s),
        () => undefined
      )
    load()
    const off = api.onPhoneChanged(load)
    return () => {
      live = false
      off()
    }
  }, [])
  return { status, set }
}

/** Every part of the section (one status, shared). */
export function PhoneSettingsSection() {
  const { status, set } = usePhoneStatus()
  const [busy, setBusy] = useState(false)
  const run = useCallback(
    async (fn: () => Promise<PhoneStatus>, ok?: string): Promise<void> => {
      setBusy(true)
      try {
        const s = await fn()
        set(s)
        if (s.error) toast.error('Phone access', { description: s.error })
        else if (ok) toast.success(ok)
      } catch (e) {
        toast.error('Phone access', { description: errorMessage(e) })
      } finally {
        setBusy(false)
      }
    },
    [set]
  )
  const update = (patch: Partial<PhoneSettingsT>): Promise<void> =>
    run(() => api.phoneUpdate(patch))

  // Still checking: every setting of the section is here already (as "Checking…"),
  // so a search that finds one (it counts from the settings list) shows its row.
  if (!status)
    return (
      <>
        {SETTINGS.filter((d) => d.section === 'phone').map((d) => (
          <SettingItem key={d.id} id={d.id}>
            <Row label={d.label} hint="Checking…" />
          </SettingItem>
        ))}
      </>
    )
  const s = status.settings
  return (
    <>
      <SettingItem id="phone.access">
        <AccessRow status={status} busy={busy} run={run} />
      </SettingItem>
      <SettingItem id="phone.port">
        <PortRow status={status} busy={busy} update={update} />
      </SettingItem>
      <SettingItem id="phone.setup">
        <SetupSteps status={status} busy={busy} run={run} />
      </SettingItem>
      <SettingItem id="phone.devices">
        <Devices devices={status.devices} />
      </SettingItem>
      <SettingItem id="phone.readOnly">
        <Row
          label="Read-only"
          hint="Phones can look at chats and the gallery and download images, but can’t send, change or upload anything."
        >
          <Switch
            checked={s.readOnly}
            disabled={busy}
            onCheckedChange={(v) => void update({ readOnly: v })}
            aria-label="Read-only"
          />
        </Row>
      </SettingItem>
      <SettingItem id="phone.confirmOnPc">
        <Row
          label="Confirm on PC"
          hint="On (recommended): every “needs your OK” from the phone is confirmed here. Off: the phone may OK only “over the per-request limit”, “unknown price” and “may charge again”. A budget’s hard stop, anything billed to your card, video and add-on approvals always need the PC; the daily cap can’t be passed at all."
        >
          <Switch
            checked={s.confirmOnPc}
            disabled={busy}
            onCheckedChange={(v) => void update({ confirmOnPc: v })}
            aria-label="Confirm on PC"
          />
        </Row>
      </SettingItem>
      <SettingItem id="phone.push">
        <Row
          label="Push alerts"
          hint={
            <>
              Each phone turns them on too. An alert says only “Your image is ready”, “waiting for
              your OK on the PC” or “stopped with an error”: never a prompt, a title or an image. To
              send it, this PC contacts your phone’s push service (fcm.googleapis.com,
              *.push.apple.com, updates.push.services.mozilla.com or push.services.mozilla.com),
              only at the address the phone gave. On iPhone, add the app to the Home Screen first.
            </>
          }
        >
          <Switch
            checked={s.push}
            disabled={busy}
            onCheckedChange={(v) => void update({ push: v })}
            aria-label="Push alerts"
          />
        </Row>
      </SettingItem>
      <SettingItem id="phone.activity">
        <Activity running={status.running} />
      </SettingItem>
    </>
  )
}

type Run = (fn: () => Promise<PhoneStatus>, ok?: string) => Promise<void>

/** A port the phone's address may use: 1024–65535 (whole numbers). */
function validPhonePort(v: string): number | null {
  const n = Number(v)
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null
}

function PortRow({
  status,
  busy,
  update
}: {
  status: PhoneStatus
  busy: boolean
  update: (patch: Partial<PhoneSettingsT>) => Promise<void>
}) {
  const current = status.settings.httpsPort
  const [text, setText] = useState(String(current))
  const [shown, setShown] = useState(current)
  if (shown !== current) {
    setShown(current)
    setText(String(current))
  }
  const port = validPhonePort(text)
  const taken = /Use port (\d+)/.exec(status.error ?? '')?.[1]
  const host = status.tailscale?.dnsName ?? 'this-pc.your-tailnet.ts.net'
  return (
    <Row
      label="Phone address port"
      hint={
        <>
          The port in your phone’s address:{' '}
          <span className="font-mono text-foreground" data-phone-address>
            https://{host}:{port ?? current}/
          </span>
          . 1024–65535, and not one another app uses (Claude Session Dashboard uses 8443). Changing
          it moves phone access: open the new address on your phone, add it to the Home Screen again
          and pair again.
          {port === null && (
            <span className="mt-0.5 block text-destructive">
              Use a whole number from 1024 to 65535.
            </span>
          )}
          {taken && (
            <Button
              size="xs"
              variant="link"
              className="px-0"
              onClick={() => void update({ httpsPort: Number(taken) })}
            >
              Use port {taken}
            </Button>
          )}
        </>
      }
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (port !== null && port !== current) void update({ httpsPort: port })
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          inputMode="numeric"
          aria-label="Phone address port"
          aria-invalid={port === null}
          className="h-8 w-24"
        />
        <Button size="sm" type="submit" disabled={busy || port === null || port === current}>
          Save
        </Button>
      </form>
    </Row>
  )
}

function AccessRow({ status, busy, run }: { status: PhoneStatus; busy: boolean; run: Run }) {
  const link = tailscaleLinkIn(status.error)
  const rule = status.serveRule
  return (
    <Row
      label="Phone access"
      hint={
        <span data-phone-access={status.running ? 'on' : 'off'}>
          {status.running ? (
            status.url ? (
              <>
                On: <span className="font-mono text-foreground">{status.url}</span> (your tailnet
                only; nothing listens on your network).
              </>
            ) : (
              'On, but Tailscale isn’t serving it yet: see the steps below.'
            )
          ) : (
            'Off: nothing is listening. Your keys and files never leave this PC either way.'
          )}
          {rule && (
            <span className="mt-0.5 block">
              The app’s own <span className="font-mono">tailscale serve</span> rule: HTTPS port{' '}
              {rule.httpsPort} → {rule.target}. Turning phone access off removes only this rule; any
              other serve rule on this PC is left as it is.
            </span>
          )}
          {status.error && <span className="mt-0.5 block text-destructive">{status.error}</span>}
          {link && (
            <Button
              size="xs"
              variant="link"
              className="px-0"
              onClick={() => void api.phoneOpenLink(link)}
            >
              <ExternalLink /> Open Tailscale’s approval page, then Retry
            </Button>
          )}
          {link && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void run(() => api.phoneRetryServe())}
            >
              <RefreshCw /> Retry
            </Button>
          )}
        </span>
      }
    >
      <Switch
        checked={status.running}
        disabled={busy}
        onCheckedChange={(v) =>
          void run(
            () => (v ? api.phoneStart() : api.phoneStop()),
            v ? 'Phone access is on' : 'Phone access is off'
          )
        }
        aria-label="Phone access"
      />
    </Row>
  )
}

function SetupSteps({ status, busy, run }: { status: PhoneStatus; busy: boolean; run: Run }) {
  const t = status.tailscale
  // The PC asks first, in its own dialog, showing the exact command (never run silently).
  const install = (): void =>
    void api.tailscaleInstall().then(
      (r) => {
        if (r.ok) toast.success('Installing Tailscale', { description: 'Sign in when it’s done.' })
        else if (!r.cancelled) toast.error('Tailscale', { description: r.error })
      },
      (e: unknown) => toast.error('Tailscale', { description: errorMessage(e) })
    )
  const installed: Check = t?.installed ? 'ok' : t ? 'fail' : 'todo'
  const signedIn: Check = t?.loggedIn ? 'ok' : t?.installed ? 'fail' : 'todo'
  const https: Check = t?.httpsEnabled ? 'ok' : t?.loggedIn ? 'fail' : 'todo'
  const phoneApp: Check = t?.phones?.length ? 'ok' : 'todo'
  const serving: Check =
    status.running && t?.serve === 'on' ? 'ok' : status.running ? 'fail' : 'todo'
  const paired: Check = status.devices.length ? 'ok' : 'todo'
  return (
    <Row label="Set up your phone" stack hint="Tailscale keeps it on your own private network.">
      <ol className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <Step n={1} c={installed} title="Tailscale on this PC">
          {t?.installed ? (
            <>Tailscale {t.version} is installed.</>
          ) : (
            <>
              <p>
                Install Tailscale for Windows. “Install with winget…” shows you the exact command
                first and runs it only after your OK:{' '}
                <span className="font-mono text-foreground">{WINGET_TAILSCALE}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={install}>
                  <Download /> Install with winget…
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void api.phoneOpenLink(TAILSCALE_DOWNLOAD_URL)}
                >
                  <ExternalLink /> Download page
                </Button>
              </div>
            </>
          )}
        </Step>
        <Step n={2} c={signedIn} title="Signed in to Tailscale">
          {t?.loggedIn ? (
            <>This PC is on your tailnet{t.dnsName ? ` as ${t.dnsName}` : ''}.</>
          ) : t?.installed ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void api.tailscaleLogin().then(
                  (r) => {
                    if (!r.ok) toast.error('Tailscale', { description: r.error })
                  },
                  (e: unknown) => toast.error('Tailscale', { description: errorMessage(e) })
                )
              }
            >
              <LogIn /> Sign in
            </Button>
          ) : null}
        </Step>
        <Step n={3} c={https} title="HTTPS certificates on">
          {t?.httpsEnabled
            ? 'Tailscale gives the app a real HTTPS address.'
            : t?.loggedIn
              ? 'Turn on MagicDNS and HTTPS certificates in Tailscale’s admin console (DNS page), then come back.'
              : null}
        </Step>
        <Step n={4} c={phoneApp} title="Tailscale on your phone">
          {t?.phones?.length ? (
            <>Found on your tailnet: {t.phones.map((p) => `${p.name} (${p.os})`).join(', ')}.</>
          ) : (
            <>
              <p>Install the Tailscale app on your phone and sign in with the same account.</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void api.phoneOpenLink(APP_STORE_URL)}
                >
                  <ExternalLink /> App Store
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void api.phoneOpenLink(PLAY_STORE_URL)}
                >
                  <ExternalLink /> Google Play
                </Button>
              </div>
            </>
          )}
        </Step>
        <Step n={5} c={serving} title="Phone access on">
          {status.running && status.url ? (
            <>
              Your phone opens <span className="font-mono text-foreground">{status.url}</span>.
            </>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !t?.loggedIn}
              onClick={() => void run(() => api.phoneStart(), 'Phone access is on')}
            >
              <Smartphone /> Turn on phone access
            </Button>
          )}
        </Step>
        <Step n={6} c={paired} title="Pair your phone">
          <Pairing status={status} />
        </Step>
      </ol>
    </Row>
  )
}

function Pairing({ status }: { status: PhoneStatus }) {
  const p = status.pairing
  const ready = status.running && !!status.url
  if (!p)
    return (
      <>
        <p>
          Show a one-time code (5 minutes). Scan it with the phone’s camera, then open the link: the
          phone gets its own key, and only a fingerprint of it is kept here.
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={!ready}
          onClick={() =>
            void api.phonePair().then((r) => {
              if ('error' in r) toast.error('Pairing', { description: r.error })
            })
          }
        >
          <QrIcon /> Show the QR code
        </Button>
      </>
    )
  return (
    <div className="flex flex-wrap items-start gap-4" data-pairing>
      <QrCode value={p.url} size={168} label="QR code for pairing your phone" />
      <div className="space-y-2">
        <p>Scan this with your phone’s camera, or open the address and type the code.</p>
        <div className="font-mono text-lg tracking-widest text-foreground" data-pair-code>
          {p.code}
        </div>
        <p>
          The phone opens{' '}
          <span className="font-mono text-foreground" data-pair-address>
            {p.url.replace(/#.*$/, '')}
          </span>
          . Expires in <Countdown until={p.expiresAt} />. It works once.
        </p>
        <Button size="sm" variant="ghost" onClick={() => void api.phoneCancelPair()}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Devices({ devices }: { devices: PhoneDevice[] }) {
  const [revoke, setRevoke] = useState<PhoneDevice | null>(null)
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  return (
    <Row
      label="Paired phones"
      stack
      hint="A phone not used for 30 days is forgotten (pair it again). Revoking signs it out at once."
    >
      {devices.length === 0 ? (
        <div className="text-xs text-muted-foreground">No phones yet.</div>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border" data-phone-devices>
          {devices.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2" data-device={d.id}>
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  d.connected ? 'bg-success' : 'bg-border-strong'
                )}
                role="img"
                aria-label={d.connected ? 'Connected' : 'Not connected'}
              />
              <div className="min-w-0 flex-1">
                {editing?.id === d.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void api.phoneRename(d.id, editing.name).then(() => setEditing(null))
                    }}
                  >
                    <Input
                      autoFocus
                      value={editing.name}
                      maxLength={60}
                      onChange={(e) => setEditing({ id: d.id, name: e.target.value })}
                      onBlur={() => setEditing(null)}
                      aria-label="Phone name"
                      className="h-7"
                    />
                  </form>
                ) : (
                  <div className="truncate text-[13px] font-medium">{d.name}</div>
                )}
                <div className="text-2xs text-muted-foreground">
                  Paired {formatRelative(Date.parse(d.createdAt))} · last seen{' '}
                  {d.connected ? 'now' : formatRelative(Date.parse(d.lastSeenAt))}
                  {d.push ? ' · push alerts on' : ''}
                </div>
              </div>
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Rename ${d.name}`}
                onClick={() => setEditing({ id: d.id, name: d.name })}
              >
                <Pencil />
              </Button>
              {d.push && (
                <>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void api
                        .phonePushTest(d.id)
                        .then((n) =>
                          n ? toast.success('Test alert sent') : toast.error('It couldn’t be sent')
                        )
                    }
                  >
                    <Send /> Test alert
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void api.phonePushOff(d.id)}>
                    Alerts off
                  </Button>
                </>
              )}
              <Button
                size="xs"
                variant="ghost"
                className="text-destructive"
                onClick={() => setRevoke(d)}
              >
                <Trash2 /> Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!revoke}
        onOpenChange={(o) => !o && setRevoke(null)}
        title={`Revoke “${revoke?.name ?? ''}”?`}
        description="It’s signed out at once and has to be paired again."
        confirmLabel="Revoke"
        destructive
        onConfirm={async () => {
          if (revoke) await api.phoneRevoke(revoke.id)
          setRevoke(null)
        }}
      />
    </Row>
  )
}

const ACTION_LABEL: Record<string, string> = {
  pair: 'Paired',
  revoke: 'Revoked',
  expire: 'Forgotten',
  denied: 'Refused',
  server: 'Phone access',
  push: 'Push',
  upload: 'Upload',
  mask: 'Mask',
  settings: 'Settings',
  tailscale: 'Tailscale',
  test: 'Test'
}

function Activity({ running }: { running: boolean }) {
  const [list, setList] = useState<ActivityEntry[] | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const load = (): void => void api.phoneActivity().then(setList)
    load()
    return api.onPhoneChanged(load)
  }, [open])
  return (
    <Row
      label="Activity"
      stack
      hint="What phones did (what kind of change, never a prompt or an image)."
    >
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide' : 'Show'} activity
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!running}
          onClick={() =>
            void api
              .phoneSendTest()
              .then((n) =>
                n
                  ? toast.success(`Test message sent to ${n} connection${n === 1 ? '' : 's'}`)
                  : toast('No phone is connected right now')
              )
          }
        >
          <Send /> Test the live connection
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void api
              .phoneDiagnostics()
              .then((t) => api.copyText(t))
              .then(() => toast.success('Diagnostics copied'))
          }
        >
          <ClipboardCopy /> Copy diagnostics
        </Button>
      </div>
      {open && (
        <ul className="max-h-64 space-y-1 overflow-auto text-xs" data-phone-activity>
          {(list ?? []).slice(0, 100).map((e, i) => (
            <li key={`${e.at}-${i}`} className={cn(!e.ok && 'text-destructive')}>
              <span className="text-subtle-foreground">{new Date(e.at).toLocaleString()}</span> ·{' '}
              {ACTION_LABEL[e.action] ?? e.action}
              {e.device ? ` · ${e.device}` : ''}
              {e.detail ? ` · ${e.detail}` : ''}
            </li>
          ))}
          {list && !list.length && <li className="text-muted-foreground">Nothing yet.</li>}
        </ul>
      )}
    </Row>
  )
}
