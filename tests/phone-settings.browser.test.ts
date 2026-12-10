// Browser test: Settings → Phone & remote (Phase 6) on the PC, with the
// in-memory phone stub (tests/browser/stub-phone.ts): the setup checklist,
// turning phone access on (and off: only the app's own serve rule), the
// pairing QR code, paired phones (rename, revoke with a confirm), read-only
// and Confirm on PC, and installing Tailscale only through the PC's own
// confirmation. Nothing runs, nothing is served.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import {
  closePage,
  openApp,
  settingsArrived,
  startApp,
  stopApp,
  type Harness
} from './browser/setup'

let h: Harness | undefined

beforeAll(async () => {
  h = await startApp('phone-settings-browser')
})
afterAll(async () => {
  await stopApp(h)
})

async function openPhone(page: Page): Promise<void> {
  await page.keyboard.press('Control+,')
  await settingsArrived(page)
  await page.locator('[data-setting-id="phone.access"]').scrollIntoViewIfNeeded()
}

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub.calls
  )

type HoldStub = { stub: { phoneStatusHold: (() => void)[] | null } }

describe('Settings → Phone & remote', () => {
  it('a search finds a phone setting while the phone status is still being checked', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      // The status waits until we let it through.
      await page.evaluate(() => {
        ;(globalThis as unknown as HoldStub).stub.phoneStatusHold = []
      })
      await page.keyboard.press('Control+,')
      await page.getByRole('searchbox', { name: 'Search settings' }).fill('Paired phones')
      await settingsArrived(page)
      // The search counts it from the settings list: its row is on the page ("Checking…").
      const row = page.locator('[data-setting-id="phone.devices"]')
      await row.waitFor()
      expect(await row.textContent()).toContain('Checking…')
      expect(await page.locator('[data-settings-section="phone"]').textContent()).toContain(
        '1 match'
      )
      // The status arrives: the same row, now the real one.
      await page.evaluate(() => {
        const stub = (globalThis as unknown as HoldStub).stub
        const held = stub.phoneStatusHold ?? []
        stub.phoneStatusHold = null
        for (const release of held) release()
      })
      await expect.poll(() => row.textContent()).not.toContain('Checking…')
      expect(await row.isVisible()).toBe(true)
    } finally {
      await closePage(page)
    }
  }, 30_000)

  it('off by default; the steps say what’s done; on, pair by QR code; off again', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openPhone(page)
      await expect
        .poll(() => page.locator('[data-phone-access]').getAttribute('data-phone-access'))
        .toBe('off')
      const step = (n: number) => page.locator(`[data-phone-step="${n}"]`)
      expect(await step(1).getAttribute('data-check')).toBe('ok')
      expect(await step(2).getAttribute('data-check')).toBe('ok')
      expect(await step(5).getAttribute('data-check')).toBe('todo')
      await step(5).getByRole('button', { name: 'Turn on phone access' }).click()
      await expect
        .poll(() => page.locator('[data-phone-access]').getAttribute('data-phone-access'))
        .toBe('on')
      await expect.poll(() => step(5).getAttribute('data-check')).toBe('ok')
      const access = page.locator('[data-setting-id="phone.access"]')
      await expect.poll(() => access.textContent()).toMatch(/removes only this rule/)
      await page.getByRole('button', { name: 'Show the QR code' }).click()
      await page.locator('[data-pairing] svg[role="img"]').waitFor()
      expect(await page.locator('[data-pair-code]').textContent()).toBe('K7QM-2XRA')
      await page.getByRole('switch', { name: 'Phone access' }).click()
      await expect
        .poll(() => page.locator('[data-phone-access]').getAttribute('data-phone-access'))
        .toBe('off')
      expect(await page.locator('[data-pairing]').count()).toBe(0)
      expect((await calls(page)).map((c) => c.name)).toEqual(
        expect.arrayContaining(['phoneStart', 'phonePair', 'phoneStop'])
      )
    } finally {
      await closePage(page)
    }
  })

  it('Tailscale missing: “Install with winget…” shows the command and leaves the asking to the PC', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { tailscale: 'missing' })
    try {
      await openPhone(page)
      const step1 = page.locator('[data-phone-step="1"]')
      await expect.poll(() => step1.getAttribute('data-check')).toBe('fail')
      expect(await step1.textContent()).toContain(
        'winget install --id Tailscale.Tailscale -e --source winget'
      )
      // Turning on needs Tailscale first.
      expect(await page.getByRole('button', { name: 'Turn on phone access' }).isDisabled()).toBe(
        true
      )
      await step1.getByRole('button', { name: 'Install with winget…' }).click()
      await expect
        .poll(async () => (await calls(page)).map((c) => c.name))
        .toContain('tailscaleInstall')
    } finally {
      await closePage(page)
    }
  })

  it('the phone address port: 8444 by default, shown in the full address; only 1024–65535', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openPhone(page)
      const field = page.getByRole('textbox', { name: 'Phone address port' })
      await field.waitFor()
      expect(await field.inputValue()).toBe('8444')
      expect(await page.locator('[data-phone-address]').textContent()).toBe(
        'https://my-pc.tail1234.ts.net:8444/'
      )
      const row = page.locator('[data-setting-id="phone.port"]')
      await field.fill('80')
      await expect.poll(() => row.textContent()).toMatch(/whole number from 1024 to 65535/)
      const save = row.getByRole('button', { name: 'Save' })
      expect(await save.isDisabled()).toBe(true)
      await field.fill('9443')
      await save.click()
      await expect
        .poll(async () =>
          (await calls(page)).filter((c) => c.name === 'phoneUpdate').map((c) => c.args[0])
        )
        .toContainEqual({ httpsPort: 9443 })
    } finally {
      await closePage(page)
    }
  })

  it('paired phones: rename, revoke after a confirm; read-only and Confirm on PC', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openPhone(page)
      const list = page.locator('[data-phone-devices]')
      await list.waitFor()
      expect(await list.locator('[data-device]').count()).toBe(2)
      expect(await list.textContent()).toMatch(/push alerts on/)
      await page.getByRole('button', { name: 'Rename Tablet' }).click()
      const name = page.getByRole('textbox', { name: 'Phone name' })
      await name.fill('Kitchen tablet')
      await name.press('Enter')
      await expect.poll(() => list.textContent()).toMatch(/Kitchen tablet/)
      await list.locator('[data-device="dev-2"]').getByRole('button', { name: 'Revoke' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
      await expect.poll(() => list.locator('[data-device]').count()).toBe(1)
      // Confirm on PC is on by default.
      const confirm = page.getByRole('switch', { name: 'Confirm on PC' })
      expect(await confirm.getAttribute('aria-checked')).toBe('true')
      await page.getByRole('switch', { name: 'Read-only' }).click()
      await expect
        .poll(async () =>
          (await calls(page)).filter((c) => c.name === 'phoneUpdate').map((c) => c.args[0])
        )
        .toContainEqual({ readOnly: true })
    } finally {
      await closePage(page)
    }
  })
})
