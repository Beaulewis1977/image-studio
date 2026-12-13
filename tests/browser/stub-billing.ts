// The browser tests' Billing page numbers (made up, fixed): a credit renewing
// on the 15th, $34.91 entered as the balance, an OpenAI budget at 92% with a
// hard stop, and a month of spend by day.

import type { BillingSummary } from '../../src/shared/api'
import { DEFAULT_CREDIT, type AppSettings } from '../../src/shared/types'

const DAY = 86_400_000

export function billingFixture(settings: AppSettings): BillingSummary {
  const now = Date.parse('2026-11-20T18:00:00Z')
  const month = {
    start: Date.parse('2026-11-01T05:00:00Z'),
    end: Date.parse('2026-12-01T06:00:00Z')
  }
  const period = {
    start: Date.parse('2026-11-15T06:00:00Z'),
    end: Date.parse('2026-12-15T06:00:00Z')
  }
  const credit = settings.spending.providers.openai?.credit ?? DEFAULT_CREDIT
  return {
    now,
    timeZone: 'America/Chicago',
    month,
    totals: {
      month: 12.4,
      today: 0.62,
      todayVideo: { spent: 0, reserved: 0 },
      byProvider: { openai: 12.4 },
      byCategory: { chat: 1.1, image: 10.8, video: 0, unsplit: 0.5 },
      // 1.9.0: requests with no price set (shown only).
      unpriced: { openai: 2 }
    },
    days: Array.from({ length: 20 }, (_, i) => ({
      day: `2026-11-${String(i + 1).padStart(2, '0')}`,
      usd: Math.round(((i * 7) % 9) * 11) / 100
    })),
    months: Array.from({ length: 12 }, (_, i) => ({
      month: `${i < 1 ? 2025 : 2026}-${String(((i + 11) % 12) + 1).padStart(2, '0')}`,
      usd: i > 8 ? 4 + i : 0
    })),
    topSessions: [
      { id: 's-1', title: 'Mascot: friendly fox', projectId: 'p-brand', usd: 6.2, gone: false },
      { id: 'gone', title: 'A chat in the Trash', projectId: null, usd: 0.4, gone: true }
    ],
    batchJobs: [
      { id: 'job-a', name: 'Recipe test A', usd: 0.031, state: 'shown' },
      { id: 'job-w', name: 'RC18 W', usd: 0.006346, state: 'trashed' },
      { id: 'job-c', name: 'RC18 C', usd: 0.0011, state: 'removed' }
    ],
    topProjects: [
      { id: 'p-brand', name: 'Brand kit', usd: 6.2 },
      { id: null, name: 'No project', usd: 6.2 }
    ],
    credits: [
      {
        provider: 'openai',
        label: 'OpenAI',
        credit: { ...credit, enabled: true },
        state: {
          period,
          startedWith: 37.91,
          spent: 3,
          remaining: 34.91,
          burnPerDay: 0.55,
          projected: 16.5,
          lasts: true,
          runsOutAt: null,
          fromBalance: true,
          source: 'app'
        }
      }
    ],
    budgets: [
      {
        scope: 'openai',
        label: 'OpenAI',
        range: period,
        limitUsd: 10,
        spentUsd: 9.2,
        reservedUsd: 0,
        hardStop: true
      }
    ],
    warnAt: [75, 90],
    costs: { available: false, org: null, project: null, error: null, refreshing: false },
    projectReported: null,
    projectLocal: null,
    projectSince: null
  }
}

export const _DAY = DAY
