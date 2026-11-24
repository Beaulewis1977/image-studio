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

  it('every other way in is refused too (review of PR #22)', async () => {
    const cases = [
      // Electron by namespace, default import, dynamic import or require.
      "import * as electron from 'electron'\nexport const a = electron.net.fetch('https://x.example/')",
      "import electron from 'electron'\nexport const a = electron",
      "export const a = import('electron')",
      "export const a = require('electron')",
      // Another object's fetch: Electron's session or net.
      "import { session } from 'electron'\nexport const a = session.defaultSession.fetch('https://x.example/')",
      "export const a = (ses: { fetch(u: string): unknown }) => ses.fetch('https://x.example/')",
      // DNS and the other module spellings.
      "import { lookup } from 'node:dns/promises'\nexport const a = lookup",
      "import dns from 'dns'\nexport const a = dns",
      "export const a = require('node:https')",
      "export const a = import('node:tls')",
      "import { request } from 'undici'\nexport const a = request",
      // Another object's fetch read, by a computed key or destructured
      // (second review of PR #22).
      "import { session } from 'electron'\nexport const a = session.defaultSession['fetch']('https://x.example/')",
      "import { session } from 'electron'\nexport const a = session.defaultSession[`fetch`]('https://x.example/')",
      "import { session } from 'electron'\nexport const a = session.defaultSession.fetch.bind(session.defaultSession)",
      "import { session } from 'electron'\nconst f = session.defaultSession.fetch\nexport const a = f",
      "import { session } from 'electron'\nconst { fetch: f } = session.defaultSession\nexport const a = f",
      "import { session } from 'electron'\nconst { 'fetch': f } = session.defaultSession\nexport const a = f"
    ]
    for (const code of cases)
      expect((await lint(code, 'src/main/probe.ts')).length, code).toBeGreaterThan(0)
  })

  it('fetch, other Node modules and the phone server are fine', async () => {
    expect(
      await lint(
        "import { join } from 'node:path'\nimport { app } from 'electron'\nexport const a = [join, fetch, app, globalThis.fetch('https://api.openai.com/v1/models')]\nexport class B { fetch() { return this.fetch() } }",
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

  it('encoded as in a file: URL, and followed by punctuation (review of PR #22)', () => {
    const jane = 'C:\\Users\\Jane Doe'
    expect(hideHome('Blocked file:///C:/Users/Jane%20Doe/secret.txt', jane)).toBe(
      'Blocked file:///~/secret.txt'
    )
    expect(hideHome('file:///c:/users/jane%20doe', jane)).toBe('file:///~')
    expect(hideHome('C%3A%5CUsers%5CJane%20Doe%5Cx and C:%2FUsers%2FJane%20Doe', jane)).toBe(
      '~%5Cx and ~'
    )
    expect(
      hideHome(
        'in C:\\Users\\Jane Doe: not found; (C:\\Users\\Jane Doe), C:\\Users\\Jane Doe!',
        jane
      )
    ).toBe('in ~: not found; (~), ~!')
    const jose = 'C:\\Users\\José'
    expect(hideHome('file:///C:/Users/Jos%C3%A9/a and C:\\Users\\José\\b', jose)).toBe(
      'file:///~/a and ~\\b'
    )
    // Still only the whole folder.
    expect(hideHome('C:\\Users\\Jane Doe2\\x', jane)).toBe('C:\\Users\\Jane Doe2\\x')
    expect(hideHome('file:///C:/Users/Jane%20Doe%20Jr/x', jane)).toBe(
      'file:///C:/Users/Jane%20Doe%20Jr/x'
    )
    expect(hideHome('C:\\Users\\Joséé\\x', jose)).toBe('C:\\Users\\Joséé\\x')
  })

  it('as a Windows short (8.3) alias, and before a full stop (second review of PR #22)', () => {
    const jane = 'C:\\Users\\Jane Doe'
    expect(hideHome('C:\\Users\\JANEDO~1\\AppData\\x and C:/Users/janedo~2/y', jane)).toBe(
      '~\\AppData\\x and ~/y'
    )
    expect(hideHome('C:\\Users\\JA1B2C~5\\x', jane)).toBe('~\\x')
    expect(hideHome('C:\\Users\\RUNNER~1\\AppData\\Local\\Temp', 'C:\\Users\\runneradmin')).toBe(
      '~\\AppData\\Local\\Temp'
    )
    expect(hideHome('C:\\Users\\JOHN~1.SMI\\x', 'C:\\Users\\john.smith')).toBe('~\\x')
    expect(hideHome('Saved in C:\\Users\\Jane Doe.', jane)).toBe('Saved in ~.')
    expect(hideHome('Saved in C:\\Users\\JANEDO~1.', jane)).toBe('Saved in ~.')
    // A name that is already short has no alias; other folders stay.
    expect(hideHome('C:\\Users\\SOMEON~1\\x', 'C:\\Users\\Someone')).toBe('C:\\Users\\SOMEON~1\\x')
    expect(hideHome('C:\\Users\\Jane Doe.old\\x', jane)).toBe('C:\\Users\\Jane Doe.old\\x')
    expect(hideHome('C:\\Users\\JANEDO~1x\\y', jane)).toBe('C:\\Users\\JANEDO~1x\\y')
    expect(hideHome('C:\\Program Files\\PROGRA~1\\x', jane)).toBe('C:\\Program Files\\PROGRA~1\\x')
  })

  it('a blocked window request is shortened only after the home folder is hidden', () => {
    const main = readFileSync(join(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    expect(main).toMatch(
      /Blocked a window request to \$\{hideHome\(details\.url\)\.slice\(0, 80\)\}/
    )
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
