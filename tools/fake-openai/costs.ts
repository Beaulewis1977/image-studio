// The fake server's Costs API (Phase 5): GET /v1/organization/costs, in the
// shapes of https://developers.openai.com/api/reference/resources/admin.md
// ("Costs", checked 2026-11-20): day buckets with organization.costs.result
// entries (amount.value in usd), start_time / end_time (Unix seconds),
// project_ids, limit (1–180, default 7) and page / next_page / has_more.
// Only an Admin key (sk-admin-…, or sk-fake-admin-… in fixtures mode) may call it; an Admin key anywhere else is
// refused, as the real API does ("Admin API keys cannot be used for
// non-administration endpoints").

import type { IncomingMessage, ServerResponse } from 'node:http'

/** One day's spend (what the fake reports), optionally for one project. */
export interface FakeCost {
  /** Unix seconds of the UTC day it's in (any time that day). */
  day: number
  usd: number
  projectId?: string
}

const DAY = 86_400

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function err(res: ServerResponse, status: number, message: string): void {
  send(res, status, { error: { message, type: 'invalid_request_error', param: null, code: null } })
}

export const isAdminKey = (key: string | undefined): boolean =>
  !!key && (key.startsWith('sk-admin-') || key.startsWith('sk-fake-admin-'))

/** Handles the costs endpoint (true when it did). */
export function handleCosts(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  key: string | undefined,
  costs: readonly FakeCost[]
): boolean {
  if (url.pathname !== '/v1/organization/costs') return false
  if (req.method !== 'GET') {
    err(res, 405, 'Method not allowed')
    return true
  }
  if (!isAdminKey(key)) {
    err(res, 401, 'This endpoint needs an Admin API key.')
    return true
  }
  const start = Number(url.searchParams.get('start_time'))
  if (!Number.isInteger(start) || start < 0) {
    err(res, 400, 'start_time is required')
    return true
  }
  const endRaw = url.searchParams.get('end_time')
  const end = endRaw === null ? Math.floor(Date.now() / 1000) + DAY : Number(endRaw)
  const limit = Math.min(180, Math.max(1, Number(url.searchParams.get('limit') ?? 7) || 7))
  const projects = url.searchParams.getAll('project_ids')
  const first = Math.floor(start / DAY) * DAY
  const days: number[] = []
  for (let d = first; d < end; d += DAY) days.push(d)
  const offset = Number(url.searchParams.get('page') ?? 0) || 0
  const page = days.slice(offset, offset + limit)
  const data = page.map((d) => {
    const usd = costs
      .filter((c) => Math.floor(c.day / DAY) * DAY === d)
      .filter((c) => !projects.length || (c.projectId && projects.includes(c.projectId)))
      .reduce((s, c) => s + c.usd, 0)
    return {
      object: 'bucket',
      start_time: d,
      end_time: d + DAY,
      results: usd
        ? [
            {
              object: 'organization.costs.result',
              amount: { value: Math.round(usd * 1e6) / 1e6, currency: 'usd' },
              line_item: null,
              project_id: null,
              api_key_id: null,
              quantity: null,
              quantity_unit: null
            }
          ]
        : []
    }
  })
  const more = offset + limit < days.length
  send(res, 200, {
    object: 'page',
    data,
    has_more: more,
    next_page: more ? String(offset + limit) : null
  })
  return true
}
