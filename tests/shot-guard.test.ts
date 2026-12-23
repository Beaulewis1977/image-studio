// The screenshots' "no real data" check (scripts/shot-guard.cjs, 1.12.1).

import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

const { namesIn, privateNames, realData } = createRequire(import.meta.url)(
  '../scripts/shot-guard.cjs'
) as {
  namesIn: (text: string) => string[]
  privateNames: (path: string) => string[] | null
  realData: (
    text: string,
    pc: { user?: string; paths?: string[]; zones?: string[]; names?: string[] }
  ) => string | null
}
const pc = {
  user: 'someone',
  paths: ['C:\\Users\\someone', 'C:/Users/someone'],
  zones: ['America/Lima'],
  names: ['Secret Garden']
}

describe('what a screenshot may not show', () => {
  const cases: [string, string, RegExp][] = [
    ['a path', '<p>c:/users/SOMEONE/Pictures</p>', /path/],
    ['the user name', '<p>Hi Someone</p>', /user name/],
    ['the time zone', '<p>america/lima</p>', /time zone/],
    ['an OpenAI key', 'sk-proj-abcdefghijkl1234', /API key/],
    ['a Google key', `AIza${'Sy0-_abcde'.repeat(3)}12345`, /API key/],
    ['a Google key of the other form', `AQ.${'Ab8'.repeat(10)}`, /API key/],
    ['an email address', 'Signed in as jane.doe+x@mail.somewhere.co', /email/],
    ['a real tailnet', 'https://my-pc.tailabc99.ts.net:8444/', /tailnet/],
    ['a private name', '<span>secret garden cards</span>', /private list/]
  ]
  for (const [what, text, why] of cases)
    it(what, () => {
      const found = realData(text, pc)
      expect(found).toMatch(why)
      // Said without repeating it.
      expect(found).not.toContain(text)
    })

  it('the sample data is fine', () => {
    const sample = [
      'sk-fake-ok-screenshot0000000000 AIza… sk-proj-…',
      'you@example.com',
      'https://my-pc.tail1234.ts.net:8444/ this-pc.your-tailnet.ts.net *.ts.net'
    ].join('\n')
    expect(realData(sample, pc)).toBeNull()
  })
})

describe('your private list', () => {
  it('one name a line; comments, blank lines and very short ones are left out', () => {
    expect(namesIn('# mine\r\nSecret Garden\n\n ab \nBlue Heron # the app\n')).toEqual([
      'Secret Garden',
      'Blue Heron'
    ])
  })

  it('no list: null, so the script warns', async () => {
    const dir = await makeTemp('shot-guard')
    try {
      expect(privateNames(join(dir, 'none.txt'))).toBeNull()
      await writeFile(join(dir, 'mine.txt'), 'Secret Garden\n')
      expect(privateNames(join(dir, 'mine.txt'))).toEqual(['Secret Garden'])
    } finally {
      await removeTemp(dir)
    }
  })
})
