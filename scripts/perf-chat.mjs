// Startup and long-chat performance (Phase 8). Runs the built app in fixtures
// mode with one very long chat (`--fixture-chat-messages=N`) in a fresh temp
// folder (removed afterwards), and prints numbers only (no paths, no names).
// The fake OpenAI server answers; nothing real is called or charged.
//
//   npm run perf:chat              (2,000 messages)
//   npm run perf:chat -- 5000
//
// Measures: the first start (making the sample data) and a second start to
// the loaded window, opening the long chat to its last message, scrolling it
// to the top, memory (window and main process), and sending a message at the
// end of the long chat vs in a new chat (the reply's saves while streaming).

/* global document, requestAnimationFrame */
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const count = Number(process.argv[2] ?? 2000)
const require = createRequire(join(root, 'package.json'))
const { _electron: electron } = require('playwright')
const dir = mkdtempSync(join(tmpdir(), 'studio-perf-chat-'))
const mb = (b) => Math.round(b / 1048576)
const r = { messages: count }

const launch = () =>
  electron.launch({
    executablePath: require('electron'),
    args: [root, '--fixtures', `--fixture-chat-messages=${count}`],
    env: { ...process.env, STUDIO_FIXTURES: '1', STUDIO_FIXTURES_DIR: dir },
    timeout: 300_000
  })

async function memory(app) {
  const m = await app.evaluate(({ app: a }) => a.getAppMetrics())
  const main = await app.evaluate(() => process.memoryUsage())
  return {
    windowMb: Math.round(
      Math.max(...m.filter((x) => x.type === 'Tab').map((x) => x.memory.workingSetSize)) / 1024
    ),
    mainRssMb: mb(main.rss),
    mainHeapUsedMb: mb(main.heapUsed)
  }
}

/**
 * Send `text` in the open chat; ms until the new reply settles, and how it
 * ended. A very long chat's context is over the fixtures' per-request limit,
 * so the message waits for your OK (the spending check): given here, and
 * the time it waited for it isn't counted.
 */
async function sendAndWait(win, text) {
  // The last reply's id before sending (a long chat is virtualized: counting
  // the replies on screen says nothing).
  const lastReply = () =>
    win.evaluate(
      () =>
        [...document.querySelectorAll('[data-message="assistant"]')]
          .at(-1)
          ?.getAttribute('data-message-id') ?? null
    )
  const before = await lastReply()
  const box = win.getByRole('textbox', { name: 'Message' })
  await box.fill(text)
  const settled = ['done', 'failed', 'interrupted', 'stopped']
  const next = () =>
    win
      .waitForFunction(
        ({ n, settled }) => {
          const ask = [...document.querySelectorAll('[data-queue] button')].some(
            (b) => b.textContent?.trim() === 'Send'
          )
          if (ask) return 'ask'
          const last = [...document.querySelectorAll('[data-message="assistant"]')].at(-1)
          const st = last?.getAttribute('data-status')
          return last && last.getAttribute('data-message-id') !== n && settled.includes(st)
            ? st
            : false
        },
        { n: before, settled },
        { timeout: 120_000 }
      )
      .then((h) => h.jsonValue())
      .catch(() => 'timed out')
  let s = Date.now()
  await box.press('Control+Enter')
  let status = await next()
  if (status === 'ask') {
    r.askedFirst = true
    await win
      .locator('[data-queue] button', { hasText: /^Send$/ })
      .first()
      .click()
    s = Date.now()
    status = await next()
  }
  return { ms: Date.now() - s, status }
}

const t0 = Date.now()
let app = await launch()
try {
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
  await win.locator('[data-loaded]').waitFor({ timeout: 300_000 })
  r.firstStartWithSampleDataMs = Date.now() - t0
} finally {
  await app.close().catch(() => {})
}

try {
  const s0 = Date.now()
  app = await launch()
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
  await win.locator('[data-loaded]').waitFor({ timeout: 120_000 })
  r.warmStartToWindowMs = Date.now() - s0
  await win.waitForTimeout(1000)
  r.atStart = await memory(app)

  // Open the long chat: until its last message is on screen.
  const o0 = Date.now()
  await win.locator('[data-sidebar-row$=":s-long"] [data-row-main]').first().click()
  await win.locator(`[data-message-id="ml-${count - 1}"]`).waitFor({ timeout: 120_000 })
  r.openLongChatMs = Date.now() - o0

  // Scroll from the bottom to the top (1,200 px per frame).
  r.scrollToTop = await win.evaluate(async () => {
    const el = document.querySelector('[data-nav-scroll="main"]')
    const lt = []
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) lt.push(e.duration)
    }).observe({ type: 'longtask' })
    const frames = []
    let last = performance.now()
    const start = last
    while (el.scrollTop > 0) {
      el.scrollTop -= 1200
      await new Promise((d) => requestAnimationFrame(d))
      const now = performance.now()
      frames.push(now - last)
      last = now
    }
    frames.sort((a, b) => a - b)
    const avg = frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length)
    return {
      frames: frames.length,
      totalMs: Math.round(performance.now() - start),
      avgFps: Math.round(1000 / avg),
      p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0),
      maxFrameMs: Math.round(frames.at(-1) ?? 0),
      longTasks: lt.length,
      domNodes: document.getElementsByTagName('*').length
    }
  })
  await win.waitForTimeout(3000)
  r.afterScroll = await memory(app)

  // A reply at the end of the long chat, then in a new chat.
  await win.evaluate(() => {
    const el = document.querySelector('[data-nav-scroll="main"]')
    el.scrollTop = el.scrollHeight
  })
  r.replyInLongChatMs = await sendAndWait(win, 'Draw a red kite over the harbor')
  await win.keyboard.press('Control+N')
  await win.getByRole('textbox', { name: 'Message' }).waitFor()
  r.replyInNewChatMs = await sendAndWait(win, 'Draw a red kite over the harbor')
  r.afterReplies = await memory(app)
} finally {
  await app?.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log(JSON.stringify(r, null, 2))
