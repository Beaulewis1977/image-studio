// Custom endpoints and the network allow-list (Phase 10a, hard rule 3): the
// hosts you add are allowed while they're added and blocked at once when
// they're removed; a built-in provider's host can't be added; an image link
// is allowed only on the endpoint's own host. No network: pure checks.

import { describe, expect, it } from 'vitest'
import {
  ANTHROPIC_BASE,
  checkEndpointBase,
  DownloadGrants,
  GEMINI_BASE,
  NetworkBlockedError,
  OPENAI_BASE,
  policyAllows,
  type NetPolicy
} from '../src/main/core/net-guard'
import { keyProblem } from '../src/main/services/secrets'
import { providerLabel, setProviderLabels } from '../src/main/chat/spend'

describe('custom endpoint bases', () => {
  it('HTTPS, or http on this PC; never a built-in provider', () => {
    expect(checkEndpointBase('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/v1')
    expect(checkEndpointBase('http://localhost:1234/v1')).toBe('http://localhost:1234/v1')
    expect(() => checkEndpointBase('http://192.168.1.5:1234/v1')).toThrow(/https/)
    expect(() => checkEndpointBase('https://user:pw@example.com/v1')).toThrow(/user name/)
    expect(() => checkEndpointBase('https://example.com/v1?x=1')).toThrow(/\?/)
    expect(() => checkEndpointBase(OPENAI_BASE)).toThrow(/built-in/)
    expect(() => checkEndpointBase('https://api.openai.com/other')).toThrow(/built-in/)
    expect(() => checkEndpointBase(GEMINI_BASE)).toThrow(/built-in/)
    expect(() => checkEndpointBase(ANTHROPIC_BASE)).toThrow(/built-in/)
  })
  it('fixtures and tests: the local fake servers only', () => {
    expect(checkEndpointBase('http://127.0.0.1:5000/v1', true)).toBe('http://127.0.0.1:5000/v1')
    expect(() => checkEndpointBase('https://openrouter.ai/api/v1', true)).toThrow(/fake servers/)
  })
})

describe('the allow-list reads your endpoints on each request', () => {
  it('a removed endpoint is blocked at once', () => {
    let bases = ['https://llm.example.com/v1']
    const policy: NetPolicy = { bases: [OPENAI_BASE], userBases: () => bases }
    expect(policyAllows('https://llm.example.com/v1/chat/completions', policy, 'POST')).toBe(true)
    // Only under its path, never its neighbours.
    expect(policyAllows('https://llm.example.com/admin', policy)).toBe(false)
    expect(policyAllows('https://llm.example.com.evil.com/v1/models', policy)).toBe(false)
    bases = []
    expect(policyAllows('https://llm.example.com/v1/chat/completions', policy, 'POST')).toBe(false)
  })
})

describe('image links from a custom endpoint', () => {
  it('only on the endpoint’s own origin', () => {
    const grants = new DownloadGrants(false)
    const own = 'https://llm.example.com'
    expect(grants.grant('https://llm.example.com/files/a.png', 60_000, own)).toBe(
      'https://llm.example.com/files/a.png'
    )
    expect(() => grants.grant('https://cdn.example.com/a.png', 60_000, own)).toThrow(
      NetworkBlockedError
    )
    expect(() => grants.grant('http://llm.example.com/a.png', 60_000, own)).toThrow(
      NetworkBlockedError
    )
  })
  it('a server on this PC may give an http link on its own origin (only that one)', () => {
    const grants = new DownloadGrants(false)
    const own = 'http://localhost:8080'
    expect(grants.grant('http://localhost:8080/generated-images/a.png', 60_000, own)).toBe(
      'http://localhost:8080/generated-images/a.png'
    )
    expect(() => grants.grant('http://localhost:9999/a.png', 60_000, own)).toThrow()
    // Without an origin, loopback stays refused outside fixtures mode.
    expect(() => grants.grant('http://localhost:8080/a.png')).toThrow()
  })
})

describe('keys and names', () => {
  it('a custom endpoint’s key may be short (a local server’s own)', () => {
    expect(keyProblem('lm-studio', 'custom-local')).toBeNull()
    expect(keyProblem('has space', 'custom-local')).toMatch(/spaces/)
    expect(keyProblem('short', 'google')).toMatch(/whole key/)
  })
  it('messages name a custom endpoint by its name', () => {
    setProviderLabels((id) => (id === 'custom-home' ? 'Home server' : undefined))
    expect(providerLabel('custom-home')).toBe('Home server')
    expect(providerLabel('openai')).toBe('OpenAI')
    expect(providerLabel('custom-gone')).toBe('custom-gone')
    setProviderLabels(() => undefined)
  })
})
