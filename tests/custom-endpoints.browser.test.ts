// Browser test (Phase 10a): Settings → Providers & accounts → Custom
// endpoints: add one (a refused address says why), read its models list, add
// a model, enter its prices (the "no price" note goes), remove the endpoint
// after confirming. Stub API only: no real key, no network. Each step waits
// for what the page shows (no timers), so it's race-free.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('custom-endpoints-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const calls = async (page: Page, name: string): Promise<unknown[][]> =>
  (
    await page.evaluate(
      () =>
        (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub
          .calls
    )
  )
    .filter((c) => c.name === name)
    .map((c) => c.args)

describe('Custom endpoints in Settings', () => {
  it('add, read the models list, add a model with prices, remove after confirming', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
      const section = page.locator('[data-custom-endpoints]')
      await section.waitFor()
      const form = section.locator('[data-endpoint-add]')
      await form.waitFor()

      // An address the app doesn't allow says why, and adds nothing.
      await form.getByLabel('Endpoint name').fill('LAN box')
      await form.getByLabel('Endpoint address').fill('http://192.168.1.5/v1')
      await form.getByRole('button', { name: 'Add' }).click()
      await expect.poll(() => form.getByRole('alert').textContent()).toMatch(/https/)
      expect(await section.locator('[data-endpoint]').count()).toBe(0)

      await form.getByLabel('Endpoint address').fill('https://llm.example.com/v1')
      await form.getByRole('button', { name: 'Add' }).click()
      const card = section.locator('[data-endpoint="custom-1"]')
      await card.waitFor()
      expect(await card.textContent()).toContain('Third-party · added by you')
      // Its own key list (the usual one).
      await card.locator('[data-key-list="custom-1"]').waitFor()

      await card.getByRole('button', { name: 'Read its models list (free)' }).click()
      const remote = card.locator('[data-remote-models]')
      await remote.waitFor()
      // Ollama's :cloud models run on ollama.com: labelled so, and nothing is added for you.
      const cloud = remote.locator('div', { hasText: 'glm-5.2:cloud' })
      expect(await cloud.locator('[data-elsewhere]').textContent()).toBe(
        'Runs on ollama.com, not this PC'
      )
      expect(
        await remote
          .locator('div', { hasText: 'fake-chat-mini' })
          .locator('[data-elsewhere]')
          .count()
      ).toBe(0)
      expect(await card.locator('[data-endpoint-model]').count()).toBe(0)
      await remote
        .locator('div', { hasText: 'fake-chat-mini' })
        .getByRole('button', { name: 'Chat' })
        .click()
      const row = card.locator('[data-endpoint-model="fake-chat-mini"]')
      await row.waitFor()
      // No prices yet: said so (the daily cap is off in the stub: it asks each time).
      await expect
        .poll(() => row.locator('[data-missing-prices]').textContent())
        .toMatch(/No input or output price entered/)

      await row.getByLabel('Input / 1M').fill('0.15')
      await row.getByLabel('Output / 1M').fill('0.6')
      await row.getByLabel('Output / 1M').blur()
      await expect.poll(() => row.locator('[data-missing-prices]').count()).toBe(0)
      const last = (await calls(page, 'updateEndpoint')).at(-1)!
      expect(last[0]).toBe('custom-1')
      expect((last[1] as { models: unknown[] }).models[0]).toMatchObject({
        id: 'fake-chat-mini',
        kind: 'chat',
        inputUsd: 0.15,
        outputUsd: 0.6
      })

      // Remove asks first; nothing is removed until you confirm.
      await card.getByRole('button', { name: 'Remove LAN box' }).click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toMatch(/stops talking to llm\.example\.com/)
      expect(await calls(page, 'removeEndpoint')).toHaveLength(0)
      await dialog.getByRole('button', { name: 'Remove' }).click()
      await expect.poll(() => section.locator('[data-endpoint]').count()).toBe(0)
      expect((await calls(page, 'removeEndpoint')).at(-1)?.[0]).toBe('custom-1')
    } finally {
      await closePage(page)
    }
  })

  it('a price typed while another saves is kept: each save waits its turn, from the latest state', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
      const section = page.locator('[data-custom-endpoints]')
      const form = section.locator('[data-endpoint-add]')
      await form.waitFor()
      await form.getByLabel('Endpoint name').fill('Prices')
      await form.getByLabel('Endpoint address').fill('https://prices.example.com/v1')
      await form.getByRole('button', { name: 'Add' }).click()
      const card = section.locator('[data-endpoint]').last()
      await card.waitFor()
      await card.getByLabel('Model id').fill('m1')
      await card.getByRole('button', { name: 'Add chat model' }).click()
      const row = card.locator('[data-endpoint-model="m1"]')
      await row.waitFor()
      // Saves wait until the test lets them through.
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { endpointHold: unknown[] | null } }).stub.endpointHold =
          []
      })
      await row.getByLabel('Input / 1M').fill('0.15')
      await row.getByLabel('Input / 1M').blur()
      await expect.poll(() => card.locator('fieldset').getAttribute('data-saving')).toBe('yes')
      // Under way: the next price still takes what you type (it isn't dropped), and
      // its save waits for this one.
      expect(await row.getByLabel('Output / 1M').isEnabled()).toBe(true)
      await row.getByLabel('Output / 1M').fill('0.6')
      await row.getByLabel('Output / 1M').blur()
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { endpointHold: (() => void)[] | null } })
          .stub
        const held = stub.endpointHold ?? []
        stub.endpointHold = null
        for (const r of held) r()
      })
      await expect.poll(() => card.locator('fieldset').getAttribute('data-saving')).toBe('no')
      await expect.poll(() => row.locator('[data-missing-prices]').count()).toBe(0)
      expect(await row.getByLabel('Output / 1M').inputValue()).toBe('0.6')
      const last = (await calls(page, 'updateEndpoint')).at(-1)!
      expect((last[1] as { models: unknown[] }).models[0]).toMatchObject({
        id: 'm1',
        inputUsd: 0.15,
        outputUsd: 0.6
      })
    } finally {
      await closePage(page)
    }
  })

  it('Longest reply: a save that fails after an earlier one was saved shows what’s saved now (1.9.0, round 3: P2 #3)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    type Holds = { stub: { endpointHold: ((fail?: boolean) => void)[] | null } }
    const heldCount = () =>
      page.evaluate(() => (globalThis as unknown as Holds).stub.endpointHold?.length ?? 0)
    try {
      await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
      const section = page.locator('[data-custom-endpoints]')
      const form = section.locator('[data-endpoint-add]')
      await form.waitFor()
      await form.getByLabel('Endpoint name').fill('Lengths')
      await form.getByLabel('Endpoint address').fill('https://lengths.example.com/v1')
      await form.getByRole('button', { name: 'Add' }).click()
      const card = section.locator('[data-endpoint]').last()
      await card.waitFor()
      await card.getByLabel('Model id').fill('m1')
      await card.getByRole('button', { name: 'Add chat model' }).click()
      const row = card.locator('[data-endpoint-model="m1"]')
      await row.waitFor()
      const field = row.getByLabel('Longest reply (tokens)')
      await page.evaluate(() => {
        ;(globalThis as unknown as Holds).stub.endpointHold = []
      })
      // Two edits: the first saves, the second (waiting its turn) fails.
      await field.fill('2000')
      await field.blur()
      await field.fill('3000')
      await field.blur()
      await expect.poll(heldCount).toBe(1)
      await page.evaluate(() => (globalThis as unknown as Holds).stub.endpointHold!.shift()!())
      await expect.poll(heldCount).toBe(1)
      await page.evaluate(() => {
        const stub = (globalThis as unknown as Holds).stub
        const second = stub.endpointHold!.shift()!
        stub.endpointHold = null
        second(true)
      })
      await expect
        .poll(() => row.locator('[data-longest-error]').textContent())
        .toBe('That wasn’t saved: it stays at 2,000.')
      expect(await field.inputValue()).toBe('2000')
    } finally {
      await closePage(page)
    }
  })

  it('adding a model while a price is saving keeps the price (saves wait their turn)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
      const section = page.locator('[data-custom-endpoints]')
      const form = section.locator('[data-endpoint-add]')
      await form.waitFor()
      await form.getByLabel('Endpoint name').fill('Queue')
      await form.getByLabel('Endpoint address').fill('https://queue.example.com/v1')
      await form.getByRole('button', { name: 'Add' }).click()
      const card = section.locator('[data-endpoint]').last()
      await card.waitFor()
      await card.getByLabel('Model id').fill('q1')
      await card.getByRole('button', { name: 'Add chat model' }).click()
      const row = card.locator('[data-endpoint-model="q1"]')
      await row.waitFor()
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { endpointHold: unknown[] | null } }).stub.endpointHold =
          []
      })
      await row.getByLabel('Input / 1M').fill('0.25')
      await row.getByLabel('Input / 1M').blur()
      await expect.poll(() => card.locator('fieldset').getAttribute('data-saving')).toBe('yes')
      // A new model while the price is still saving.
      await card.getByLabel('Model id').fill('q2')
      await card.getByRole('button', { name: 'Add chat model' }).click()
      // Let every save through, as they come.
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { endpointHold: (() => void)[] | null } })
          .stub
        const held = stub.endpointHold ?? []
        stub.endpointHold = null
        for (const r of held) r()
      })
      await card.locator('[data-endpoint-model="q2"]').waitFor()
      await expect.poll(() => card.locator('fieldset').getAttribute('data-saving')).toBe('no')
      const last = (await calls(page, 'updateEndpoint')).at(-1)!
      expect((last[1] as { models: unknown[] }).models).toMatchObject([
        { id: 'q1', inputUsd: 0.25 },
        { id: 'q2' }
      ])
    } finally {
      await closePage(page)
    }
  })

  it('a failed reply that may have been charged says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        stub.chats['s-4'] = [
          {
            id: 'u-y',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'hello'
          },
          {
            id: 'a-y',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'failed',
            charged: 'maybe',
            text: 'Hel',
            replyTo: 'u-y',
            error: { kind: 'server', title: 'Upstream failed', message: 'It stopped.' }
          }
        ]
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const failed = page.locator('[data-status="failed"]')
      await expect
        .poll(() => failed.locator('[data-may-be-charged]').textContent())
        .toMatch(/may have been charged/)
      expect(await failed.locator('[data-not-charged]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
