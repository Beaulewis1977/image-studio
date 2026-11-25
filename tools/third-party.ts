// Which npm packages end up in the built app, and their license notices.
//
// The build plugin records every package whose code, styles or files (fonts)
// are bundled into out/main, out/preload and out/renderer, and fails the build
// unless THIRD_PARTY_NOTICES has each one's full notice: exactly what its own
// license files say, or a reviewed hand-written one (HAND_WRITTEN). `npm run notices`
// (scripts/notices.mjs) rebuilds and writes those notices from each package's
// own license and notice files.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Plugin } from 'vite'

export interface BundledPackage {
  name: string
  version: string
  /** The package's folder (forward slashes). */
  dir: string
}

/** Everything after this line in THIRD_PARTY_NOTICES is written by `npm run notices`. */
export const GENERATED_MARKER =
  '=== Bundled packages (written by `npm run notices` from each package; do not edit below) ==='

/** Set by `npm run notices`: the build records the packages without failing on missing notices. */
export const UPDATE_ENV = 'IMAGE_STUDIO_NOTICES'

const RULE = '-'.repeat(80)

/** A module id or file path without Rollup's virtual-module prefix or a query. */
function cleanPath(id: string): string {
  return id.replace(/^\0/, '').replace(/[?#].*$/, '')
}

/** The package a module or file belongs to, from its path, or null for the app's own files. */
export function packageOfPath(id: string): { name: string; dir: string } | null {
  const path = cleanPath(id).replace(/\\/g, '/')
  const at = path.lastIndexOf('/node_modules/')
  if (at < 0) return null
  const base = path.slice(0, at + '/node_modules/'.length)
  const rest = path.slice(base.length).split('/')
  const count = rest[0].startsWith('@') ? 2 : 1
  if (rest.length <= count || rest.slice(0, count).some((part) => !part)) return null
  const name = rest.slice(0, count).join('/')
  return { name, dir: base + name }
}

/**
 * The bundler's own helper code in the output (Rolldown's runtime, Vite's
 * preload helper): virtual modules with no file path of their own.
 */
export function helperPackage(id: string): string | null {
  const match = /^\0(rolldown|vite)\//.exec(id)
  return match ? match[1] : null
}

/**
 * The packages an app stylesheet pulls in with `@import 'package'`. Tailwind's
 * compiler inlines those (tailwindcss itself, tw-animate-css), so they never
 * show up as modules of their own.
 */
export function cssPackageImports(css: string): string[] {
  const names = new Set<string>()
  for (const match of css.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/g)) {
    const spec = match[1]
    if (/^(\.|\/|[a-z]+:)/i.test(spec)) continue
    const parts = spec.split('/')
    names.add(spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0])
  }
  return [...names]
}

/** The line that heads a package's notice (and that the build looks for). */
export function noticeHeading(pkg: Pick<BundledPackage, 'name' | 'version'>): string {
  return `${pkg.name}@${pkg.version}`
}

/** The first word of every notice's heading: the line after a rule. */
export function noticeHeadings(notices: string): Set<string> {
  const lines = notices.split(/\r?\n/)
  const headings = new Set<string>()
  lines.forEach((line, i) => {
    if (i > 0 && lines[i - 1] === RULE && line && line !== RULE) headings.add(line.split(' ')[0])
  })
  return headings
}

/**
 * Notices written by hand above the marker, for packages that ship no license
 * file: name@version → the SHA-256 of the notice's text (everything between
 * its heading's closing rule and the next rule). Check a new or changed one
 * against the package's source, then update its hash here.
 */
export const HAND_WRITTEN: Record<string, string> = {
  // MIT; the npm package has no LICENSE file, so its repository's LICENSE (commit 7301c16).
  'react-remove-scroll-bar@2.3.8':
    'df27e477594fa06e48f78509b4010680822d4a8aa2c3408a64d50e17ab724bcb'
}

/** The text of the notice headed `heading` (from the line after its second rule to the next rule). */
export function noticeBody(notices: string, heading: string): string | null {
  const lines = notices.replace(/\r\n/g, '\n').split('\n')
  const at = lines.findIndex(
    (line, i) => i > 0 && lines[i - 1] === RULE && line.split(' ')[0] === heading
  )
  if (at < 0 || lines[at + 1] !== RULE) return null
  const rest = lines.slice(at + 2)
  const end = rest.findIndex((line) => line === RULE || line === GENERATED_MARKER)
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim()
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * What's wrong with THIRD_PARTY_NOTICES for these packages: a generated
 * notice must be exactly what `npm run notices` writes from the package's own
 * license files now (so a missing, cut-short or stale one fails), and a
 * hand-written one must match its reviewed hash in HAND_WRITTEN.
 */
export function noticeProblems(
  packages: BundledPackage[],
  notices: string,
  handWritten: Record<string, string> = HAND_WRITTEN
): string[] {
  const text = notices.replace(/\r\n/g, '\n')
  const at = text.indexOf(GENERATED_MARKER)
  const head = at < 0 ? text : text.slice(0, at)
  const generated = at < 0 ? '' : text.slice(at + GENERATED_MARKER.length)
  const problems: string[] = []
  for (const pkg of packages) {
    const key = noticeHeading(pkg)
    const hash = handWritten[key]
    if (hash) {
      const body = noticeBody(head, key)
      if (body === null) problems.push(`${key}: no hand-written notice above the marker`)
      else if (sha256(body) !== hash) {
        problems.push(
          `${key}: the hand-written notice isn't the reviewed one (its SHA-256 is ${sha256(body)}); check it and update HAND_WRITTEN in tools/third-party.ts`
        )
      }
      continue
    }
    if (licenseFiles(pkg.dir).length === 0) {
      problems.push(
        `${key}: ships no license file; write its notice by hand above the marker and add it to HAND_WRITTEN`
      )
    } else if (!generated.includes(`\n${renderNotice(pkg)}`)) {
      problems.push(`${key}: no notice, or it doesn't match the package's license files`)
    }
  }
  return problems
}

/** One entry per name@version, sorted by name. */
export function uniquePackages(packages: BundledPackage[]): BundledPackage[] {
  const byKey = new Map(packages.map((pkg) => [noticeHeading(pkg), pkg]))
  return [...byKey.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  )
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([-._].*)?$/i

/** A package's license and notice files (LICENSE, LICENSE-MIT, NOTICE...), by name. */
export function licenseFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

interface PackageJson {
  version?: string
  license?: string
  homepage?: string
  repository?: string | { url?: string }
}

function readPackageJson(dir: string): PackageJson {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson
}

function sourceUrl(json: PackageJson): string | undefined {
  const repo = typeof json.repository === 'string' ? json.repository : json.repository?.url
  const url = repo ?? json.homepage
  if (!url) return undefined
  return url
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^([\w.-]+\/[\w.-]+)$/, 'https://github.com/$1')
    .replace(/\.git$/, '')
}

/**
 * The notice for one package: its heading, license name and source, then the
 * text of each license and notice file it ships. Fails for a package that
 * ships none, so it's never listed without its license text.
 */
export function renderNotice(pkg: BundledPackage): string {
  const json = readPackageJson(pkg.dir)
  const files = licenseFiles(pkg.dir)
  if (files.length === 0) {
    throw new Error(
      `${noticeHeading(pkg)} ships no license file; write its notice by hand above the marker in THIRD_PARTY_NOTICES and add it to HAND_WRITTEN`
    )
  }
  const url = sourceUrl(json)
  const texts = files.map((file) =>
    readFileSync(join(pkg.dir, file), 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .trim()
  )
  return [
    RULE,
    `${noticeHeading(pkg)} (${json.license ?? 'license below'})${url ? ` ${url}` : ''}`,
    RULE,
    '',
    texts.join('\n\n'),
    ''
  ].join('\n')
}

/**
 * THIRD_PARTY_NOTICES with its generated part replaced by these packages'
 * notices, except those with a notice written by hand above the marker.
 */
export function writeNotices(notices: string, packages: BundledPackage[]): string {
  const at = notices.indexOf(GENERATED_MARKER)
  if (at < 0) throw new Error(`THIRD_PARTY_NOTICES has no marker line: ${GENERATED_MARKER}`)
  const head = notices.slice(0, at + GENERATED_MARKER.length).replace(/\r\n/g, '\n')
  const byHand = noticeHeadings(head)
  const generated = uniquePackages(packages).filter((pkg) => !byHand.has(noticeHeading(pkg)))
  return [head, '', ...generated.map(renderNotice)].join('\n')
}

/** The packages in a bundle's chunks and files (fonts, images), except the skipped files. */
export function bundledPackages(
  files: Iterable<
    | { type: 'chunk'; fileName: string; moduleIds: readonly string[] }
    | { type: 'asset'; fileName: string; originalFileNames?: readonly string[] }
  >,
  options: { root: string; viteRoot: string; skip?: RegExp }
): BundledPackage[] {
  const found = new Map<string, { name: string; dir: string }>()
  const add = (name: string): void => {
    const dir = join(options.root, 'node_modules', name).replace(/\\/g, '/')
    if (existsSync(join(dir, 'package.json'))) found.set(dir, { name, dir })
  }
  for (const file of files) {
    if (options.skip?.test(file.fileName)) continue
    const sources =
      file.type === 'chunk'
        ? file.moduleIds
        : (file.originalFileNames ?? []).map((name) => resolve(options.viteRoot, name))
    for (const id of sources) {
      const helper = helperPackage(id)
      if (helper) add(helper)
      const pkg = packageOfPath(id)
      if (pkg) found.set(pkg.dir, pkg)
      const path = cleanPath(id)
      if (pkg || helper || !path.endsWith('.css') || !existsSync(path)) continue
      for (const name of cssPackageImports(readFileSync(path, 'utf8'))) add(name)
    }
  }
  return uniquePackages(
    [...found.values()].map(({ name, dir }) => ({
      name,
      dir,
      version: readPackageJson(dir).version ?? '0.0.0'
    }))
  )
}

export interface ThirdPartyOptions {
  /** Which build this is (main, preload or renderer); the record is out/third-party/<target>.json. */
  target: string
  /** The repo's root (THIRD_PARTY_NOTICES, node_modules, out). */
  root: string
  /** Output files that are never packed (they don't need notices). */
  skip?: RegExp
}

/**
 * Records the packages bundled into this build's output, and fails the build
 * when THIRD_PARTY_NOTICES lacks a notice for any of them.
 */
export function thirdPartyNotices(options: ThirdPartyOptions): Plugin {
  let viteRoot = options.root
  return {
    name: 'image-studio-third-party-notices',
    apply: 'build',
    configResolved(config) {
      viteRoot = config.root
    },
    generateBundle(_output, bundle) {
      const packages = bundledPackages(Object.values(bundle), { ...options, viteRoot })
      const record = join(options.root, 'out', 'third-party', `${options.target}.json`)
      mkdirSync(dirname(record), { recursive: true })
      writeFileSync(record, JSON.stringify(packages, null, 2) + '\n')

      if (process.env[UPDATE_ENV] === 'update') return
      const noticesFile = join(options.root, 'THIRD_PARTY_NOTICES')
      const notices = existsSync(noticesFile) ? readFileSync(noticesFile, 'utf8') : ''
      const problems = noticeProblems(packages, notices)
      if (problems.length > 0) {
        this.error(
          `THIRD_PARTY_NOTICES doesn't cover what the app bundles (run \`npm run notices\`):\n` +
            problems.map((problem) => `  - ${problem}`).join('\n')
        )
      }
    }
  }
}
