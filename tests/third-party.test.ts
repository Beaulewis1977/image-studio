// The bundled packages' notices (tools/third-party.ts): which packages the
// build counts as bundled, and that THIRD_PARTY_NOTICES must have each one.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GENERATED_MARKER,
  bundledPackages,
  cssPackageImports,
  helperPackage,
  missingNotices,
  packageOfPath,
  renderNotice,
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

describe('missingNotices', () => {
  const pkgs: BundledPackage[] = [
    { name: 'react', version: '19.3.1', dir: '' },
    { name: '@scope/x', version: '2.0.0', dir: '' }
  ]

  it('needs a notice headed name@version, by npm run notices or by hand', () => {
    const notices = [
      RULE,
      '@scope/x@2.0.0 (MIT) by hand',
      RULE,
      '',
      GENERATED_MARKER,
      '',
      RULE,
      'react@19.3.1 (MIT) https://github.com/facebook/react',
      RULE
    ].join('\r\n')
    expect(missingNotices(pkgs, notices)).toEqual([])
  })

  it('reports a package with no notice, or one for another version', () => {
    const notices = [GENERATED_MARKER, '', RULE, 'react@19.3.0 (MIT)', RULE].join('\n')
    expect(missingNotices(pkgs, notices).map((pkg) => pkg.name)).toEqual(['react', '@scope/x'])
    // A mention in a license's text isn't a notice.
    expect(missingNotices(pkgs, 'react@19.3.1 is great\n@scope/x@2.0.0')).toHaveLength(2)
  })
})

describe('renderNotice and writeNotices', () => {
  it('copies every license and notice file a package ships', async () => {
    dir = await makeTemp('notices')
    const pkg = await fakePackage(
      dir,
      'apache-thing',
      {
        'LICENSE.txt': 'Apache License\r\nVersion 2.0',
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
        'Apache License\nVersion 2.0\n\nCopyright Someone',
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
    expect(missingNotices([a, b], next)).toEqual([])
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
})
