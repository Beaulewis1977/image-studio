// Phase 8 hardening (S5, S6, S12): the fetch guard never follows a redirect
// past its check, other network modules can't be imported in the main
// process, and the log shows the home folder as ~.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { guardFetch, OPENAI_BASE } from '../src/main/core/net-guard'
import { hideHome } from '../src/main/core/logger'

describe('the fetch guard and redirects', () => {
  const seen: (RequestInit | undefined)[] = []
  const inner = (async (_u: unknown, init?: RequestInit) => {
    seen.push(init)
    return new Response('{}')
  }) as typeof fetch
  const f = guardFetch(inner, () => OPENAI_BASE)

  it('a call without a redirect setting gets the redirect back instead of following it', async () => {
    seen.length = 0
    await f('https://api.openai.com/v1/models')
    await f('https://api.openai.com/v1/models', { redirect: 'follow' })
    await f('https://api.openai.com/v1/models', { method: 'GET', headers: { a: 'b' } })
    expect(seen.map((i) => i?.redirect)).toEqual(['manual', 'manual', 'manual'])
    expect(seen[2]?.headers).toEqual({ a: 'b' })
  })

  it('keeps "error" and "manual" as asked', async () => {
    seen.length = 0
    await f('https://api.openai.com/v1/models', { redirect: 'error' })
    await f('https://api.openai.com/v1/models', { redirect: 'manual' })
    expect(seen.map((i) => i?.redirect)).toEqual(['error', 'manual'])
  })
})

describe('network modules in the main process', () => {
  const eslint = new ESLint({ cwd: join(import.meta.dirname, '..') })
  const lint = async (code: string, file: string): Promise<string[]> => {
    const [r] = await eslint.lintText(code, { filePath: join(import.meta.dirname, '..', file) })
    return r.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message)
  }

  it('node:https, node:net, Electron net and a dynamic node:http are refused', async () => {
    const code = [
      "import { request } from 'node:https'",
      "import { connect } from 'net'",
      "import { net } from 'electron'",
      "export const a = [request, connect, net, import('node:http')]"
    ].join('\n')
    expect(await lint(code, 'src/main/probe.ts')).toHaveLength(4)
  })

  it('fetch, other Node modules and the phone server are fine', async () => {
    expect(
      await lint(
        "import { join } from 'node:path'\nexport const a = [join, fetch]",
        'src/main/probe.ts'
      )
    ).toEqual([])
    expect(
      await lint(
        "import { createServer } from 'node:http'\nexport const a = createServer",
        'src/main/phone/server.ts'
      )
    ).toEqual([])
  })
}, 60_000)

describe('the home folder in the log', () => {
  const home = 'C:\\Users\\Someone'

  it('shows as ~ with either slash and in any case', () => {
    expect(hideHome('Saved C:\\Users\\Someone\\AppData\\Roaming\\ImageStudio\\x.json', home)).toBe(
      'Saved ~\\AppData\\Roaming\\ImageStudio\\x.json'
    )
    expect(hideHome('c:/users/someone/Pictures/a.png and C:\\USERS\\SOMEONE', home)).toBe(
      '~/Pictures/a.png and ~'
    )
    expect(hideHome('"C:\\Users\\Someone" done', home)).toBe('"~" done')
  })

  it('leaves another folder that only starts the same alone', () => {
    expect(hideHome('C:\\Users\\Someone2\\x', home)).toBe('C:\\Users\\Someone2\\x')
    expect(hideHome('D:\\Images\\x', home)).toBe('D:\\Images\\x')
    expect(hideHome('anything', 'C:\\')).toBe('anything')
  })
})

describe('Chromium looks for no proxy', () => {
  it('the main process turns proxy discovery (WPAD) off before the app is ready', () => {
    const main = readFileSync(join(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    const at = main.indexOf("app.commandLine.appendSwitch('no-proxy-server')")
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(main.indexOf('await app.whenReady()'))
  })
})
