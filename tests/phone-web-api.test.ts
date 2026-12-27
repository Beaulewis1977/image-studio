// The phone app's connection to the PC (src/renderer/src/mobile/web-api.ts),
// with a fake WebSocket, fetch and page: a sign-in refused while the phone
// wakes up (and the check failing too) still connects again; the open chat
// is loaded only once the PC has its watch in place; a reload asked for while
// one is loading runs again after it. Nothing leaves the test.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/mobile/token', () => ({
  saveSwToken: async () => undefined,
  clearSwToken: async () => undefined
}))

type Ev = Record<string, unknown>

class FakeSocket {
  static OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  sent: Ev[] = []
  onopen?: () => void
  onmessage?: (m: { data: string }) => void
  onclose?: (e: { code: number }) => void
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  send(d: string): void {
    this.sent.push(JSON.parse(d) as Ev)
  }
  close(): void {
    this.drop(1000)
  }
  open(): void {
    this.readyState = 1
    this.onopen?.()
  }
  say(ev: Ev): void {
    this.onmessage?.({ data: JSON.stringify(ev) })
  }
  drop(code: number): void {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

let page: { visibilityState: string; fire(): void }
let fetched: string[]
let me: () => Promise<Response>
/** The chat snapshot request waits for this, when set. */
let rpcGate: Promise<void> | undefined

const ok = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  FakeSocket.all = []
  fetched = []
  me = async () => ok({})
  rpcGate = undefined
  const handlers: (() => void)[] = []
  page = {
    visibilityState: 'visible',
    fire: () => handlers.forEach((h) => h())
  }
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('location', { protocol: 'https:', host: 'pc.example.ts.net:8444' })
  vi.stubGlobal('localStorage', {
    getItem: () => 'phone-token',
    setItem: () => undefined,
    removeItem: () => undefined
  })
  vi.stubGlobal('document', {
    get visibilityState() {
      return page.visibilityState
    },
    addEventListener: (_t: string, h: () => void) => handlers.push(h)
  })
  vi.stubGlobal('fetch', async (path: string) => {
    fetched.push(path)
    if (path === '/api/ws-ticket') return ok({ ticket: 'one-time' })
    if (path === '/api/me') return me()
    if (path === '/api/rpc') await rpcGate
    return ok({})
  })
  vi.resetModules()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

const socket = (): FakeSocket => FakeSocket.all.at(-1)!
const watches = (ws: FakeSocket): Ev[] => ws.sent.filter((m) => m.type === 'watch')

/** The PC answers a watch the phone sent (by its number; default: the last one). */
function ack(nth = -1, ws = socket()): void {
  const w = watches(ws).at(nth)!
  ws.say({ type: 'watching', sessionId: w.sessionId, n: w.n })
}

async function live(): Promise<{ api: typeof import('../src/renderer/src/mobile/web-api') }> {
  const api = await import('../src/renderer/src/mobile/web-api')
  api.phone.connect()
  await flush()
  socket().open()
  socket().say({ type: 'ready' })
  ack() // no chat open yet
  await flush()
  return { api }
}

const SID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b'

async function opened(api: Awaited<ReturnType<typeof live>>['api']): Promise<void> {
  const p = api.phoneApi.openChat(SID)
  await flush()
  ack()
  await p
}

describe('the phone’s connection to the PC', () => {
  it('a refused sign-in while the check fails too (the phone just woke): it connects again', async () => {
    await live()
    me = async () => {
      throw new TypeError('Failed to fetch')
    }
    socket().drop(4401)
    await flush()
    expect(fetched).toContain('/api/me')
    const before = fetched.filter((p) => p === '/api/ws-ticket').length
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetched.filter((p) => p === '/api/ws-ticket').length).toBe(before + 1)
  })

  it('a chat is loaded only once the PC watches it; after a reconnect too', async () => {
    const { api } = await live()
    const p = api.phoneApi.openChat(SID)
    await flush()
    expect(watches(socket()).at(-1)).toMatchObject({ type: 'watch', sessionId: SID })
    expect(fetched).not.toContain('/api/rpc') // not before the PC has the watch
    ack()
    await p
    expect(fetched).toContain('/api/rpc')
    // Reconnected: the chat is reloaded only after the new socket's watch is in place.
    const resync = vi.fn(async () => undefined)
    api.phone.onResync(resync)
    socket().drop(1006)
    await vi.advanceTimersByTimeAsync(5000)
    socket().open()
    socket().say({ type: 'ready' })
    await flush()
    expect(watches(socket())).toMatchObject([{ type: 'watch', sessionId: SID }])
    expect(resync).not.toHaveBeenCalled()
    ack()
    await flush()
    expect(resync).toHaveBeenCalledWith(SID)
  })

  it('each answer is for one watch: A → hidden → A waits for the last A’s own answer', async () => {
    const { api } = await live()
    const resync = vi.fn(async () => undefined)
    api.phone.onResync(resync)
    const p = api.phoneApi.openChat(SID) // A
    await flush()
    page.visibilityState = 'hidden'
    page.fire() // hidden
    page.visibilityState = 'visible'
    page.fire() // A again
    await flush()
    const ws = socket()
    expect(
      watches(ws)
        .slice(-3)
        .map((w) => w.sessionId)
    ).toEqual([SID, null, SID])
    ack(-3) // the first A
    await p
    await flush()
    expect(resync).not.toHaveBeenCalled() // the later A isn't in place yet
    ack(-2)
    await flush()
    expect(resync).not.toHaveBeenCalled()
    ack(-1)
    await flush()
    expect(resync).toHaveBeenCalledWith(SID)
  })

  it('a watch the PC never answers: the connection starts again (and the chat still opens)', async () => {
    const { api } = await live()
    const first = socket()
    const p = api.phoneApi.openChat(SID)
    await vi.advanceTimersByTimeAsync(5000)
    await p
    expect(first.readyState).toBe(3) // closed
    await vi.advanceTimersByTimeAsync(5000)
    expect(socket()).not.toBe(first) // a new one
  })

  it('a change that arrives while a chat loads is applied after the snapshot is in place', async () => {
    const { api } = await live()
    const order: string[] = []
    api.phoneApi.onChatChanged?.(() => order.push('change'))
    let answer: () => void = () => undefined
    rpcGate = new Promise((r) => (answer = r))
    const p = api.phoneApi.openChat(SID).then(() => order.push('snapshot in place'))
    await flush()
    ack()
    await flush()
    expect(fetched).toContain('/api/rpc') // the snapshot is loading
    socket().say({ type: 'chat', change: { sessionId: SID, messages: [] } })
    expect(order).toEqual([])
    answer()
    await p
    await flush()
    expect(order).toEqual(['snapshot in place', 'change'])
  })

  it('back on screen while a reload is still loading: it reloads again after it', async () => {
    const { api } = await live()
    await opened(api)
    let finish: () => void = () => undefined
    const resync = vi.fn(() => new Promise<void>((r) => (finish = r)))
    api.phone.onResync(resync)
    const backOnScreen = async (): Promise<void> => {
      page.visibilityState = 'hidden'
      page.fire()
      ack()
      page.visibilityState = 'visible'
      page.fire()
      await flush()
      ack()
      await flush()
    }
    await backOnScreen()
    expect(resync).toHaveBeenCalledTimes(1)
    await backOnScreen() // the first reload is still loading
    expect(resync).toHaveBeenCalledTimes(1)
    finish()
    await flush()
    expect(resync).toHaveBeenCalledTimes(2)
  })
})

it('what the phone decodes itself is the PC’s checked picture, never an SVG (1.14.0)', async () => {
  const { phoneApi } = await import('../src/renderer/src/mobile/web-api')
  await phoneApi.imageBytes('svg-1')
  expect(fetched).toEqual(['/api/image/svg-1/pixels'])
})
