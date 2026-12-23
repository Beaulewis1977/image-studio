// A fake OpenAI API on 127.0.0.1, for tests and fixtures mode
// (`npm run dev -- --fixtures`). It answers with the real API's shapes
// (checked against https://developers.openai.com/api/reference on
// 2026-11-17) and never costs anything.
//
// GET /v1/models, every error the app must handle, and (Phase 2) the
// Responses API with streaming and background mode, and the Images API
// (responses.ts), and (Phase 5) GET /v1/organization/costs with an Admin
// key (costs.ts); an Admin key anywhere else is refused, as the real API does.
// Phase 15: the Files and Batch API (batches.ts).
//
// Choosing what happens (first match wins):
//   1. an `x-fake-scenario: <name>` request header (tests);
//   2. the key: `sk-fake-<name>-…` (e.g. sk-fake-ratelimit-1234567890abcd);
//   3. the server's default scenario (setScenario).
// Every request is recorded (method, path, scenario, whether it had a key),
// so tests can check what the app sent, e.g. that nothing was retried.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ApiModel } from '../../src/main/providers/openai/catalog'
import { FAKE_MODELS } from './models'
import { handleImages, handleResponses, newResponsesState, type ResponsesState } from './responses'
import { handleCosts, isAdminKey, type FakeCost } from './costs'
import { handleBatches, newBatchState, type FakeBatchState } from './batches'

export type { FakeCost }

export const SCENARIOS = [
  'ok',
  'invalid_key',
  'ratelimit',
  'credit',
  'spendlimit',
  'quota',
  'moderation',
  'overloaded',
  'servererror',
  'redirect',
  'slow',
  'drop',
  'empty',
  'slowdown',
  'drop_mid',
  'moderation_image',
  'tool_refuse',
  'slow_stream',
  'slow_usage',
  'slow_drop_image',
  'slow_lost_image',
  'slow_job_usage',
  'slow_job',
  'fail_stream',
  'short_images',
  'cut_images',
  'effort_refuse',
  'option_refuse',
  'gif_no_access',
  'gif_too_big',
  'svg_no_selection',
  'svg_heavy',
  'slow_id',
  'stuck_id',
  'cancel_down',
  'cancel_lag',
  'cancel_done',
  'slow_queue',
  'no_usage',
  'part_usage'
] as const
export type Scenario = (typeof SCENARIOS)[number]

export interface RecordedCall {
  method: string
  /** The path alone (no query string). */
  path: string
  /** The query string as sent, e.g. `?stream=true&starting_after=5` ('' when there's none). */
  query: string
  scenario: Scenario
  /** The request had a Bearer key (the key itself is never recorded). */
  authorized: boolean
  at: number
}

export interface FakeOpenAI {
  /** e.g. http://127.0.0.1:52344/v1 */
  base: string
  calls: RecordedCall[]
  /** Responses kept (background mode) and the request bodies the app sent. */
  responses: ResponsesState
  /** What the Costs API reports (tests and fixtures add days to it). */
  costs: FakeCost[]
  /** The Files and Batch API's state (Phase 15): tests move batches along. */
  batches: FakeBatchState
  setScenario(s: Scenario): void
  /**
   * The `slow` scenario's replies wait (instead of the timer) until
   * releaseSlow(): a test holds a reply for as long as it needs and lets it
   * go, with no race against a clock.
   */
  holdSlow(): void
  /** Let every held `slow` reply go (and later ones use the timer again). */
  releaseSlow(): void
  close(): Promise<void>
}

export interface FakeOptions {
  scenario?: Scenario
  models?: ApiModel[]
  /** Delay for the `slow` scenario (ms). */
  slowMs?: number
  /** What the Costs API reports. */
  costs?: FakeCost[]
  /** Batches move one step on every GET (fixtures mode). */
  autoBatches?: boolean
}

/** The request IDs OpenAI sends (x-request-id), fake but the same form. */
function requestId(): string {
  return `req_fake${Math.random().toString(16).slice(2, 14)}`
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    'x-request-id': requestId(),
    ...headers
  })
  res.end(text)
}

function apiError(
  message: string,
  type: string,
  code: string | null,
  param: string | null = null
): unknown {
  return { error: { message, type, param, code } }
}

/**
 * The error answers, in the shapes the docs describe (error-codes guide, image
 * guide). Where the docs give no `code` for an error, it's null here (the app
 * goes by the status then).
 */
function errorFor(s: Scenario, res: ServerResponse): boolean {
  switch (s) {
    case 'invalid_key':
      sendJson(
        res,
        401,
        apiError(
          'Incorrect API key provided: sk-fake…. You can find your API key at https://platform.openai.com/account/api-keys.',
          'invalid_request_error',
          null
        )
      )
      return true
    case 'ratelimit':
      sendJson(
        res,
        429,
        apiError(
          'Your request rate increased too quickly. Slow down.',
          'rate_limit_error',
          'slow_down'
        ),
        { 'retry-after': '2' }
      )
      return true
    case 'credit':
      sendJson(
        res,
        429,
        apiError(
          'Your organization has no prepaid credits remaining.',
          'insufficient_quota',
          'credit_balance_exhausted'
        )
      )
      return true
    case 'spendlimit':
      sendJson(
        res,
        429,
        apiError(
          'Your organization reached its enforced spend limit.',
          'insufficient_quota',
          'organization_spend_limit_exceeded'
        )
      )
      return true
    case 'quota':
      sendJson(
        res,
        429,
        apiError(
          'You exceeded your current quota, please check your plan and billing details.',
          'insufficient_quota',
          null
        )
      )
      return true
    case 'moderation':
      sendJson(res, 400, {
        error: {
          message: 'Your request was rejected by the safety system.',
          type: 'image_generation_user_error',
          param: null,
          code: 'moderation_blocked',
          moderation_details: { moderation_stage: 'input', categories: ['example'] }
        }
      })
      return true
    case 'overloaded':
      sendJson(
        res,
        503,
        apiError(
          'The model is currently overloaded. Please try again later.',
          'service_unavailable_error',
          'server_is_overloaded'
        ),
        { 'retry-after': '1' }
      )
      return true
    case 'servererror':
      sendJson(
        res,
        500,
        apiError('The server had an error while processing your request.', 'server_error', null)
      )
      return true
    case 'redirect':
      // The app must never follow this (it would send the key elsewhere).
      res.writeHead(302, { Location: 'https://example.invalid/steal' })
      res.end()
      return true
    case 'drop':
      res.socket?.destroy()
      return true
    case 'slowdown':
      sendJson(
        res,
        429,
        apiError('Please slow down your request rate.', 'rate_limit_error', 'slow_down'),
        { 'retry-after': '2' }
      )
      return true
    default:
      return false
  }
}

function scenarioOf(
  req: IncomingMessage,
  fallback: Scenario
): { scenario: Scenario; authorized: boolean; key: string | undefined } {
  const header = String(req.headers['x-fake-scenario'] ?? '')
  const auth = String(req.headers.authorization ?? '')
  const key = /^Bearer\s+(\S+)$/.exec(auth)?.[1]
  const fromKey = key ? /^sk-fake-([a-z_]+)-/.exec(key)?.[1] : undefined
  const pick = (v: string | undefined): Scenario | undefined =>
    (SCENARIOS as readonly string[]).includes(v ?? '') ? (v as Scenario) : undefined
  return { scenario: pick(header) ?? pick(fromKey) ?? fallback, authorized: !!key, key }
}

export async function startFakeOpenAI(opts: FakeOptions = {}): Promise<FakeOpenAI> {
  let current: Scenario = opts.scenario ?? 'ok'
  // While set, `slow` replies wait for it (holdSlow / releaseSlow).
  let slowGate: Promise<void> | null = null
  let openSlowGate: (() => void) | null = null
  const calls: RecordedCall[] = []
  const models = opts.models ?? FAKE_MODELS
  const responses = newResponsesState()
  const costs: FakeCost[] = opts.costs ?? []
  const batches = newBatchState(!!opts.autoBatches)

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const { scenario, authorized, key } = scenarioOf(req, current)
    calls.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      query: url.search,
      scenario,
      authorized,
      at: Date.now()
    })
    // The request body (JSON), capped.
    const chunks: Buffer[] = []
    let size = 0
    let tooBig = false
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > 600 * 1024 * 1024) tooBig = true
      else chunks.push(c)
    })
    const rawReady = new Promise<Buffer | null>((resolve) =>
      req.on('end', () => resolve(tooBig || !chunks.length ? null : Buffer.concat(chunks)))
    )
    const bodyReady = rawReady.then((raw) => {
      if (!raw) return null
      try {
        return JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      } catch {
        return null
      }
    })
    const go = async (): Promise<void> => {
      if (!authorized) {
        sendJson(
          res,
          401,
          apiError('You didn’t provide an API key.', 'invalid_request_error', null)
        )
        return
      }
      if (handleCosts(req, res, url, key, costs)) return
      if (isAdminKey(key)) {
        sendJson(
          res,
          401,
          apiError(
            'Admin API keys cannot be used for non-administration endpoints.',
            'invalid_request_error',
            null
          )
        )
        return
      }
      if (errorFor(scenario, res)) return
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        sendJson(res, 200, { object: 'list', data: scenario === 'empty' ? [] : models })
        return
      }
      if (await handleBatches(batches, req, res, url, await rawReady)) return
      const body = await bodyReady
      if (await handleResponses(responses, req, res, url, body, scenario)) return
      if (await handleImages(responses, req, res, url, body, scenario)) return
      const m = /^\/v1\/models\/([^/]+)$/.exec(url.pathname)
      if (req.method === 'GET' && m) {
        const found = models.find((x) => x.id === decodeURIComponent(m[1]))
        if (found) sendJson(res, 200, found)
        else
          sendJson(
            res,
            404,
            apiError(`The model '${m[1]}' does not exist`, 'invalid_request_error', null, 'model')
          )
        return
      }
      sendJson(
        res,
        404,
        apiError(
          `Unknown request URL: ${req.method} ${url.pathname}. (Not in the fake server yet.)`,
          'invalid_request_error',
          null
        )
      )
    }
    const run = (): void => {
      go().catch(() => {
        if (!res.headersSent)
          sendJson(res, 500, apiError('Fake server error', 'server_error', null))
        else res.end()
      })
    }
    if (scenario === 'slow') {
      if (slowGate) void slowGate.then(run)
      else setTimeout(run, opts.slowMs ?? 3000)
    } else run()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}/v1`,
    calls,
    responses,
    costs,
    batches,
    setScenario: (s) => {
      current = s
    },
    holdSlow: () => {
      if (slowGate) return
      slowGate = new Promise<void>((resolve) => {
        openSlowGate = resolve
      })
    },
    releaseSlow: () => {
      openSlowGate?.()
      slowGate = null
      openSlowGate = null
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}
