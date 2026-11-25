// The bundled packages' notices (tools/third-party.ts): which packages the
// build counts as bundled, and that THIRD_PARTY_NOTICES must have each one.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GENERATED_MARKER,
  HAND_WRITTEN,
  bundledPackages,
  cssPackageImports,
  helperPackage,
  noticeBody,
  noticeProblems,
  packageOfPath,
  renderNotice,
  sha256,
  writeNotices,
  type BundledPackage
} from '@tools/third-party.ts'
import { makeTemp, removeTemp } from './helpers'

const RULE = '-'.repeat(80)

let dir: string | undefined
afterEach(async () => {
  await removeTemp(dir)
  dir = undefined
})

/** A fake node_modules package in the temp folder. */
async function fakePackage(
  root: string,
  name: string,
  files: Record<string, string>,
  json: Record<string, unknown> = {}
): Promise<BundledPackage> {
  const pkgDir = join(root, 'node_modules', name).replace(/\\/g, '/')
  await mkdir(pkgDir, { recursive: true })
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name, version: '1.2.3', ...json }))
  for (const [file, text] of Object.entries(files)) await writeFile(join(pkgDir, file), text)
  return { name, version: '1.2.3', dir: pkgDir }
}

describe('packageOfPath', () => {
  it('finds plain, scoped and nested packages, with either slash', () => {
    expect(packageOfPath('C:\\app\\node_modules\\react\\cjs\\react.js')).toEqual({
      name: 'react',
      dir: 'C:/app/node_modules/react'
    })
    expect(packageOfPath('/app/node_modules/@radix-ui/react-dialog/dist/index.mjs')?.name).toBe(
      '@radix-ui/react-dialog'
    )
    expect(packageOfPath('/app/node_modules/a/node_modules/b/index.js')).toEqual({
      name: 'b',
      dir: '/app/node_modules/a/node_modules/b'
    })
  })

  it('drops a query and the virtual-module prefix, and ignores the app’s own files', () => {
    expect(packageOfPath('/app/node_modules/x/style.css?inline')?.name).toBe('x')
    expect(packageOfPath('\0/app/node_modules/x/index.js?commonjs-proxy')?.name).toBe('x')
    expect(packageOfPath('/app/src/main/index.ts')).toBeNull()
    expect(packageOfPath('/app/node_modules/@scope')).toBeNull()
  })
})

describe('helperPackage and cssPackageImports', () => {
  it('counts the bundler’s helper code as Rolldown’s and Vite’s', () => {
    expect(helperPackage('\0rolldown/runtime.js')).toBe('rolldown')
    expect(helperPackage('\0vite/preload-helper.js')).toBe('vite')
    expect(helperPackage('/app/src/vite/thing.ts')).toBeNull()
  })

  it('reads the packages a stylesheet @imports, not its own files or URLs', () => {
    const css = `@import 'tailwindcss';
@import "tw-animate-css";
@import '@fontsource-variable/inter/wght.css';
@import url('@scope/pkg');
@import './local.css';
@import 'https://example.test/font.css';`
    expect(cssPackageImports(css)).toEqual([
      'tailwindcss',
      'tw-animate-css',
      '@fontsource-variable/inter',
      '@scope/pkg'
    ])
  })
})

describe('noticeProblems', () => {
  /** THIRD_PARTY_NOTICES as `npm run notices` writes it, for these packages. */
  const notices = (head: string, pkgs: BundledPackage[]): string =>
    writeNotices(`${head}${GENERATED_MARKER}\n`, pkgs)

  it('passes notices written by npm run notices, with either line ending', async () => {
    dir = await makeTemp('notices')
    const a = await fakePackage(dir, 'a', {
      LICENSE: 'MIT License\n\nCopyright A\n\nPermission...'
    })
    const b = await fakePackage(dir, '@scope/b', { 'LICENSE.md': 'ISC License\nCopyright B' })
    const text = notices('', [a, b])
    expect(noticeProblems([a, b], text, {})).toEqual([])
    expect(noticeProblems([a, b], text.replace(/\n/g, '\r\n'), {})).toEqual([])
  })

  it('fails a heading with no license text, a cut-short notice and a missing one', async () => {
    dir = await makeTemp('notices')
    const a = await fakePackage(dir, 'a', {
      LICENSE: 'MIT License\n\nCopyright A\n\nPermission...'
    })
    const b = await fakePackage(dir, 'b', { LICENSE: 'ISC License\nCopyright B' })
    const full = notices('', [a, b])
    // Only the heading (what the earlier, heading-only check let through).
    const headingOnly = `${GENERATED_MARKER}\n\n${RULE}\na@1.2.3 (MIT)\n${RULE}\n\n${RULE}\nb@1.2.3 (ISC)\n${RULE}\n`
    expect(noticeProblems([a, b], headingOnly, {})).toHaveLength(2)
    // Cut short: a's text loses its last line.
    const cut = full.replace('Copyright A\n\nPermission...', 'Copyright A')
    expect(noticeProblems([a, b], cut, {})).toEqual([
      "a@1.2.3: no notice, or it doesn't match the package's license files"
    ])
    // Stale: written for another version.
    expect(noticeProblems([{ ...a, version: '1.2.4' }], full, {})).toHaveLength(1)
    // A mention in another license's text isn't a notice.
    expect(noticeProblems([a], `${GENERATED_MARKER}\nsee a@1.2.3 for details\n`, {})).toHaveLength(
      1
    )
  })

  it('checks a hand-written notice against its reviewed hash', async () => {
    dir = await makeTemp('notices')
    const c = await fakePackage(dir, 'c', {}) // ships no license file
    const body = 'From its repository.\n\nMIT License\n\nCopyright C\n\nPermission...'
    const head = [
      'THIRD-PARTY NOTICES',
      '',
      RULE,
      'c@1.2.3 (MIT) by hand',
      RULE,
      '',
      body,
      '',
      ''
    ].join('\n')
    const text = notices(head, [c])
    expect(noticeBody(text, 'c@1.2.3')).toBe(body)
    expect(noticeProblems([c], text, { 'c@1.2.3': sha256(body) })).toEqual([])

    // Cut short, or with no text at all: fails.
    const cut = text.replace('\n\nPermission...', '')
    expect(noticeProblems([c], cut, { 'c@1.2.3': sha256(body) })[0]).toMatch(
      /c@1\.2\.3: the hand-written notice isn't the reviewed one/
    )
    const empty = text.replace(body, '')
    expect(noticeProblems([c], empty, { 'c@1.2.3': sha256(body) })).toHaveLength(1)
    // Below the marker doesn't count as hand-written.
    expect(
      noticeProblems([c], `${GENERATED_MARKER}\n${head}`, { 'c@1.2.3': sha256(body) })
    ).toEqual(['c@1.2.3: no hand-written notice above the marker'])
    // Not reviewed (no hash): a package with no license file fails.
    expect(noticeProblems([c], text, {})[0]).toMatch(/c@1\.2\.3: ships no license file/)
  })
})

describe('renderNotice and writeNotices', () => {
  it('copies every license and notice file a package ships', async () => {
    dir = await makeTemp('notices')
    const pkg = await fakePackage(
      dir,
      'apache-thing',
      {
        // Trailing spaces on a line are dropped.
        'LICENSE.txt': 'Apache License  \r\n> \r\nVersion 2.0',
        NOTICE: 'Copyright Someone',
        'README.md': 'x'
      },
      { license: 'Apache-2.0', repository: { url: 'git+https://github.com/o/apache-thing.git' } }
    )
    expect(renderNotice(pkg)).toBe(
      [
        RULE,
        'apache-thing@1.2.3 (Apache-2.0) https://github.com/o/apache-thing',
        RULE,
        '',
        'Apache License\n>\nVersion 2.0\n\nCopyright Someone',
        ''
      ].join('\n')
    )
  })

  it('refuses a package that ships no license file', async () => {
    dir = await makeTemp('notices')
    const pkg = await fakePackage(dir, 'no-license', { 'README.md': '# License\nMIT' })
    expect(() => renderNotice(pkg)).toThrow(/no-license@1\.2\.3 ships no license file/)
  })

  it('keeps the part above the marker and skips packages written there by hand', async () => {
    dir = await makeTemp('notices')
    const a = await fakePackage(dir, 'a', { LICENSE: 'MIT A' })
    const b = await fakePackage(dir, 'b', {}) // no license file: written by hand
    const head = [
      'THIRD-PARTY NOTICES',
      '',
      RULE,
      'b@1.2.3 (MIT) by hand',
      RULE,
      '',
      'MIT B',
      ''
    ].join('\n')
    const old = `${head}${GENERATED_MARKER}\n\n${RULE}\nstale@0.0.1 (MIT)\n${RULE}\n`
    const next = writeNotices(old, [a, b, a])
    expect(next.startsWith(head + GENERATED_MARKER)).toBe(true)
    expect(next).not.toContain('stale@0.0.1')
    expect(next.match(/^a@1\.2\.3 /gm)).toHaveLength(1)
    expect(noticeProblems([a, b], next, { 'b@1.2.3': sha256('MIT B') })).toEqual([])
    expect(() => writeNotices('no marker here', [a])).toThrow(/no marker line/)
  })
})

describe('bundledPackages', () => {
  it('counts code, files and stylesheet imports, not skipped chunks or the app’s own code', async () => {
    dir = await makeTemp('notices')
    await fakePackage(dir, 'react', { LICENSE: 'MIT' })
    await fakePackage(dir, '@fontsource-variable/inter', { LICENSE: 'OFL' })
    await fakePackage(dir, 'tailwindcss', { LICENSE: 'MIT' })
    await fakePackage(dir, 'rolldown', { LICENSE: 'MIT' })
    await fakePackage(dir, 'only-in-fake', { LICENSE: 'MIT' })
    const css = join(dir, 'src', 'styles.css')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(css, "@import 'tailwindcss';\n@import 'not-installed';\n")
    const nm = (path: string): string => join(dir!, 'node_modules', path)

    const found = bundledPackages(
      [
        {
          type: 'chunk',
          fileName: 'index.js',
          moduleIds: [
            nm('react/index.js'),
            join(dir, 'src', 'main.tsx'),
            css,
            '\0rolldown/runtime.js'
          ]
        },
        {
          type: 'asset',
          fileName: 'assets/inter.woff2',
          originalFileNames: ['../node_modules/@fontsource-variable/inter/files/inter.woff2']
        },
        { type: 'chunk', fileName: 'fake-provider-b-1.js', moduleIds: [nm('only-in-fake/x.js')] }
      ],
      { root: dir, viteRoot: join(dir, 'src'), skip: /^fake-provider-b-/ }
    )
    expect(found.map((pkg) => `${pkg.name}@${pkg.version}`)).toEqual([
      '@fontsource-variable/inter@1.2.3',
      'react@1.2.3',
      'rolldown@1.2.3',
      'tailwindcss@1.2.3'
    ])
  })
})

describe('THIRD_PARTY_NOTICES', () => {
  it('has the marker, explains Electron and names no folder on this PC', async () => {
    const notices = await readFile(join(import.meta.dirname, '..', 'THIRD_PARTY_NOTICES'), 'utf8')
    const at = notices.indexOf(GENERATED_MARKER)
    expect(at).toBeGreaterThan(0)
    // Electron and FFmpeg are explained; nothing in it names this PC.
    expect(notices.slice(0, at)).toContain('LICENSES.chromium.html')
    expect(notices).not.toMatch(/[A-Z]:[\\/]|\/Users\//)
    const user = userInfo().username
    if (user.length >= 3) expect(notices.toLowerCase()).not.toContain(user.toLowerCase())
  })

  it('has each hand-written notice exactly as reviewed', async () => {
    const notices = await readFile(join(import.meta.dirname, '..', 'THIRD_PARTY_NOTICES'), 'utf8')
    const head = notices.slice(0, notices.indexOf(GENERATED_MARKER))
    for (const [key, hash] of Object.entries(HAND_WRITTEN)) {
      const body = noticeBody(head, key)
      expect(body, key).toContain('Permission is hereby granted')
      expect(sha256(body ?? ''), key).toBe(hash)
    }
  })
})
