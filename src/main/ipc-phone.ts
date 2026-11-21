// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Settings → Phone & remote: IPC for the PC's window only. None of these
// channels are on the phone's allow-list (phone/rpc.ts), so a phone can never
// change pairing, the server, Tailscale, read-only mode or Confirm on PC.

import { spawn } from 'node:child_process'
import { win32 } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import {
  APP_STORE_URL,
  PLAY_STORE_URL,
  TAILSCALE_DOWNLOAD_URL,
  WINGET_TAILSCALE,
  type PhoneSettings
} from '@shared/phone'
import { handle } from './ipc-guard'
import type { PhoneService } from './phone/service'
import { findLink } from './phone/tailscale'

export interface PhoneIpcDeps {
  phone: PhoneService
  window(): BrowserWindow | undefined
  fixtures: boolean
  openExternal(url: string): Promise<void>
}

/** The only links the wizard opens: the phone app stores, Tailscale's download page. */
const STORE_LINKS = new Set([APP_STORE_URL, PLAY_STORE_URL, TAILSCALE_DOWNLOAD_URL])

function systemRoot(env: NodeJS.ProcessEnv = process.env): string {
  for (const v of [env.SystemRoot, env.SYSTEMROOT, env.windir, env.WINDIR])
    if (v && /^[A-Za-z]:[\\/]/.test(v)) return v
  return 'C:\\Windows'
}

const powershell = (): string =>
  win32.join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '')
const id = (v: unknown): string => {
  const s = str(v, 80)
  if (!/^[A-Za-z0-9-]{1,80}$/.test(s)) throw new Error('Not a device id')
  return s
}

export function registerPhoneIpc(deps: PhoneIpcDeps): void {
  const { phone } = deps

  const ask = async (message: string, detail: string, ok: string): Promise<boolean> => {
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: [ok, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      message,
      detail
    }
    const w = deps.window()
    const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts)
    return r.response === 0
  }

  handle('phone:status', () => phone.status())
  handle('phone:update', (_e, patch: unknown) => {
    const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<PhoneSettings>
    return phone.update({
      ...(typeof p.readOnly === 'boolean' ? { readOnly: p.readOnly } : {}),
      ...(typeof p.confirmOnPc === 'boolean' ? { confirmOnPc: p.confirmOnPc } : {}),
      ...(typeof p.push === 'boolean' ? { push: p.push } : {}),
      ...(typeof p.port === 'number' ? { port: p.port } : {}),
      ...(typeof p.httpsPort === 'number' ? { httpsPort: p.httpsPort } : {})
    })
  })
  handle('phone:start', () => phone.start())
  handle('phone:stop', () => phone.stop())
  handle('phone:retryServe', () => phone.retryServe())
  handle('phone:pair', () => phone.startPairing())
  handle('phone:cancelPair', () => phone.cancelPairing())
  handle('phone:revoke', (_e, v: unknown) => phone.revoke(id(v)))
  handle('phone:rename', (_e, v: unknown, name: unknown) => phone.rename(id(v), str(name, 60)))
  handle('phone:activity', () => phone.activity(300))
  handle('phone:sendTest', (_e, v: unknown) => phone.sendTest(v == null ? undefined : id(v)))
  handle('phone:pushOff', (_e, v: unknown) => phone.pushOff(id(v), 'pc'))
  handle('phone:pushTest', (_e, v: unknown) => phone.webPush({ kind: 'test' }, id(v)))
  handle('phone:diagnostics', () => phone.diagnostics())

  // ---------------------------------------------------------- Tailscale

  /** Shows the exact command and runs it only after your OK (never silently). */
  handle('phone:tailscaleInstall', async () => {
    if (process.platform !== 'win32' || deps.fixtures)
      return { ok: false, error: 'Not in fixtures mode.' }
    const yes = await ask(
      'Install Tailscale?',
      `A PowerShell window opens and runs exactly this:\n\n${WINGET_TAILSCALE}\n\nWindows may ask for administrator rights. When it’s done, come back here and sign in.`,
      'Run it'
    )
    if (!yes) return { ok: false, cancelled: true }
    // A fixed command: nothing from the window or a file reaches it.
    const child = spawn(
      powershell(),
      [
        '-NoProfile',
        '-Command',
        `Start-Process -FilePath '${powershell()}' -ArgumentList '-NoExit','-Command','${WINGET_TAILSCALE}'`
      ],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    child.unref()
    phone.registry.log({
      action: 'tailscale',
      detail: 'Started installing Tailscale (winget)',
      ok: true
    })
    return { ok: true }
  })
  handle('phone:tailscaleLogin', async () => {
    if (deps.fixtures) return { ok: false, error: 'Not in fixtures mode.' }
    const r = await phone.tailscale.loginLink()
    if (r.link && findLink(r.link) === r.link) {
      await deps.openExternal(r.link)
      return { ok: true, opened: true }
    }
    const gui = await phone.tailscale.guiPath()
    if (gui) {
      spawn(gui, [], { detached: true, stdio: 'ignore' }).unref()
      return { ok: true, opened: false, app: true }
    }
    return { ok: false, error: r.error ?? 'Open the Tailscale app and sign in.' }
  })
  handle('phone:openLink', async (_e, link: unknown) => {
    // Only Tailscale's own sign-in / approval pages, and the store pages.
    const l = str(link, 500)
    if (STORE_LINKS.has(l) || (l && findLink(l) === l)) await deps.openExternal(l)
  })
}
