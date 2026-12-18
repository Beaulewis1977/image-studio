// The path guard for PC file access (Phase 12a, hard rule 9), on the real
// file system in temp folders: approving a folder, the name check, and every
// threat the guard blocks (outside the folder, `..`, links and junctions,
// shortcuts, 8.3 short names, alternate data streams, key and credential
// names, the app's data folder, hard links, a folder removed or moved while
// it's open, letter case, device names, a swap between the check and the
// open, sizes). The file system is wrapped only to watch what's opened, to
// give a chosen real path for one test path, and to hold a read until the
// test lets it go.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, link, lstat, mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkNames,
  isCredentialName,
  isShortcutName,
  nameProblem,
  type ApprovedFolder
} from '../src/shared/files'
import { makeTemp, removeTemp } from './helpers'

const fsHook = vi.hoisted(() => ({
  /** Every path open() was called with. */
  opened: [] as string[],
  /** Every path realpath() and lstat() were called with. */
  looked: [] as string[],
  /** realpath answers given instead of the real one (keyed by the path in lower case). */
  realpathAs: new Map<string, string>(),
  /** The next handle's first read waits here (reached() first). */
  holdRead: null as null | { reached: () => void; release: Promise<void> },
  /** Runs before each lstat (the test's moment in between). */
  beforeLstat: null as null | ((p: string) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    lstat: (async (p: string, ...rest: unknown[]) => {
      fsHook.looked.push(String(p))
      await fsHook.beforeLstat?.(String(p))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (real.lstat as any)(p, ...rest)
    }) as typeof real.lstat,
    realpath: (async (p: string, ...rest: unknown[]) => {
      fsHook.looked.push(String(p))
      const as = fsHook.realpathAs.get(String(p).toLowerCase())
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return as ?? (real.realpath as any)(p, ...rest)
    }) as typeof real.realpath,
    open: (async (p: string, ...rest: unknown[]) => {
      fsHook.opened.push(String(p))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fh = await (real.open as any)(p, ...rest)
      const hold = fsHook.holdRead
      if (!hold) return fh
      fsHook.holdRead = null
      const read0 = fh.read.bind(fh)
      let first = true
      fh.read = async (...a: unknown[]) => {
        if (first) {
          first = false
          hold.reached()
          await hold.release
        }
        return read0(...a)
      }
      return fh
    }) as typeof real.open
  }
})

const { FileAccessError, FileGuard, isOnlineOnly } = await import('../src/main/files/guard')
const { realpath } = await import('node:fs/promises')

let root = ''
let approved = ''
let outside = ''
let data = ''
let sys = ''
let folders: ApprovedFolder[] = []
let guard: InstanceType<typeof FileGuard>

/** The refusal's code, or 'ok'. */
async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'ok'
  } catch (err) {
    if (err instanceof FileAccessError) return err.code
    throw err
  }
}

const resolve = (names: string[], want: 'file' | 'folder' | 'any' = 'any', id = 'f1') =>
  guard.resolve(id, names, want)

/** Resolve and read, as a preview does. */
async function readNames(names: string[], max = 1024 * 1024): Promise<string> {
  const r = await resolve(names, 'file')
  return Buffer.from(await guard.read(r, max)).toString('utf8')
}

/** Can this run make file and folder symlinks (Windows: Developer Mode or admin; CI can)? */
let canSymlink = false

beforeEach(async () => {
  root = await realpath(await makeTemp('file-guard'))
  approved = join(root, 'Approved')
  outside = join(root, 'Outside')
  data = join(root, 'AppData', 'ImageStudio')
  sys = join(root, 'Windows')
  for (const d of [approved, join(approved, 'Sub'), outside, data, sys])
    await mkdir(d, { recursive: true })
  await writeFile(join(approved, 'a.txt'), 'in the approved folder')
  await writeFile(join(approved, 'Sub', 'b.txt'), 'one level down')
  await writeFile(join(outside, 'secret.txt'), 'OUTSIDE')
  await writeFile(join(data, 'secrets.json'), '{"key":"sk-never"}')
  guard = new FileGuard({
    dataDir: data,
    systemDirs: [sys, join(root, 'Outer', 'ProgramData')],
    folders: () => folders
  })
  folders = [
    {
      id: 'f1',
      name: 'Approved',
      path: approved,
      ...(await guard.checkPicked(approved)),
      addedAt: 1
    }
  ]
  fsHook.opened = []
  fsHook.looked = []
  fsHook.realpathAs.clear()
  fsHook.holdRead = null
  fsHook.beforeLstat = null
  canSymlink = await symlink(join(outside, 'secret.txt'), join(root, 'probe-link'), 'file').then(
    () => true,
    () => false
  )
})

afterEach(async () => {
  fsHook.realpathAs.clear()
  fsHook.holdRead = null
  fsHook.beforeLstat = null
  await removeTemp(root)
})

describe('approving a folder', () => {
  it('records the folder’s real path and identity (volume and file id)', async () => {
    const st = await lstat(approved, { bigint: true })
    expect(await guard.checkPicked(approved)).toEqual({
      real: approved,
      volume: st.dev.toString(),
      fileId: st.ino.toString()
    })
    // A junction picked in the dialog: the folder it leads to is what's recorded.
    await symlink(outside, join(root, 'To outside'), 'junction')
    const there = await lstat(outside, { bigint: true })
    expect(await guard.checkPicked(join(root, 'To outside'))).toMatchObject({
      real: outside,
      fileId: there.ino.toString()
    })
  })

  it('refuses a drive’s root, a network or UNC path, and a mapped drive', async () => {
    expect(await codeOf(guard.checkPicked('C:\\'))).toBe('drive-root')
    expect(await codeOf(guard.checkPicked('\\\\server\\share\\Pictures'))).toBe('network')
    expect(
      await codeOf(guard.checkPicked('\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\'))
    ).toBe('network')
    // A mapped drive: Windows gives its UNC path as its real path.
    const mapped = join(root, 'Mapped')
    await mkdir(mapped)
    fsHook.realpathAs.set(mapped.toLowerCase(), '\\\\server\\share\\Pictures')
    expect(await codeOf(guard.checkPicked(mapped))).toBe('network')
    // Only the mapped drive's own path is looked up (its real path: on a real
    // mapped drive that may reach the share, a Known limit); nothing is
    // looked up on a \\server\share path.
    expect(fsHook.looked.filter((p) => /^[\\/]{2}/.test(p))).toEqual([])
    expect(fsHook.looked.filter((p) => p === mapped)).toEqual([mapped])
  })

  it('refuses the data folder, a folder in it and a folder holding it, in any letter case', async () => {
    await mkdir(join(data, 'uploads'))
    expect(await codeOf(guard.checkPicked(data))).toBe('data-folder')
    expect(await codeOf(guard.checkPicked(join(data, 'uploads')))).toBe('data-folder')
    expect(await codeOf(guard.checkPicked(root))).toBe('data-folder')
    expect(await codeOf(guard.checkPicked(data.toUpperCase()))).toBe('data-folder')
    expect(await codeOf(guard.checkPicked(data.toLowerCase()))).toBe('data-folder')
  })

  it('refuses system folders, a folder in one and a folder holding one', async () => {
    await mkdir(join(sys, 'System32'))
    await mkdir(join(root, 'Outer', 'ProgramData'), { recursive: true })
    expect(await codeOf(guard.checkPicked(sys))).toBe('system')
    expect(await codeOf(guard.checkPicked(join(sys, 'System32')))).toBe('system')
    expect(await codeOf(guard.checkPicked(join(root, 'Outer')))).toBe('system')
    expect(await codeOf(guard.checkPicked(join(root, 'Outer', 'ProgramData')))).toBe('system')
  })

  it('refuses a key or credential folder, and anything that isn’t a folder', async () => {
    await mkdir(join(root, '.SSH'))
    await mkdir(join(root, 'home', '.aws', 'Exports'), { recursive: true })
    expect(await codeOf(guard.checkPicked(join(root, '.SSH')))).toBe('credential-folder')
    expect(await codeOf(guard.checkPicked(join(root, 'home', '.aws', 'Exports')))).toBe(
      'credential-folder'
    )
    expect(await codeOf(guard.checkPicked(join(approved, 'a.txt')))).toBe('not-a-folder')
    expect(await codeOf(guard.checkPicked(join(root, 'Nowhere')))).toBe('unreadable')
    expect(await codeOf(guard.checkPicked('Approved'))).toBe('not-a-folder')
  })
})

describe('names', () => {
  it('refuses dots, separators, streams, device names and trailing dots or spaces', () => {
    const bad = [
      '',
      '.',
      '..',
      'a/b',
      'a\\b',
      'C:',
      'C:foo',
      '\\\\?\\C:\\x',
      'notes.txt:hidden',
      'notes.txt::$DATA',
      'Sub:$I30:$INDEX_ALLOCATION',
      'a<b',
      'a>b',
      'a"b',
      'a|b',
      'a?b',
      'a*b',
      'bell\u0007',
      'tab\tname',
      'CON',
      'con',
      'nul.txt',
      'Com1.tar.gz',
      'LPT9',
      'LPT¹',
      'COM³.png',
      'CONIN$',
      'conout$.log',
      'con .txt',
      'secrets.json.',
      'a.txt ',
      'x'.repeat(256)
    ]
    for (const n of bad) expect(nameProblem(n), n).not.toBeNull()
    const good = [
      'photo.png',
      '.hidden',
      'a b',
      'CONFIG',
      'nulls.txt',
      'com10.txt',
      'x'.repeat(255)
    ]
    for (const n of good) expect(nameProblem(n), n).toBeNull()
  })

  it('takes only a short list of good names', () => {
    expect(checkNames(['a', 'b.png'])).toEqual(['a', 'b.png'])
    expect(checkNames([])).toEqual([])
    expect(checkNames('a/b')).toBeNull()
    expect(checkNames(['a', '..'])).toBeNull()
    expect(checkNames(['a', 3])).toBeNull()
    expect(checkNames(Array.from({ length: 65 }, () => 'a'))).toBeNull()
  })

  it('knows key and credential names in any letter case', () => {
    const creds = [
      '.env',
      '.ENV',
      '.env.local',
      '.Env.Production',
      '.envrc',
      '.ENV-local.txt',
      '.env_prod',
      '.environment.json',
      'id_rsa',
      'id_ed25519.pub',
      'ID_ECDSA',
      'server.pem',
      'tls.KEY',
      'cert.pfx',
      'cert.p12',
      'putty.ppk',
      'vault.kdbx',
      'secrets.json',
      'SECRETS.JSON',
      'secrets.yml',
      'credentials',
      'credentials-prod.json',
      'client_secret_123.json',
      '.npmrc',
      '.netrc',
      '_netrc',
      '.git-credentials',
      '.pgpass',
      'wallet.dat',
      'backup.dpapi',
      'BACKUP.DPAPI',
      'release.keystore',
      'store.JKS',
      'AuthKey_ABC.p8',
      'notes.gpg',
      '.ssh',
      '.gnupg',
      '.aws',
      '.Azure',
      '.kube',
      '.docker',
      '.git',
      '.codex',
      '.claude',
      '.gemini'
    ]
    for (const n of creds) expect(isCredentialName(n), n).toBe(true)
    for (const n of ['photo.png', 'environment.txt', 'my.env', 'keys.txt', 'git.md', 'notes.txt'])
      expect(isCredentialName(n), n).toBe(false)
    expect(isShortcutName('Photos.LNK')).toBe(true)
    expect(isShortcutName('site.url')).toBe(true)
    expect(isShortcutName('lnk.txt')).toBe(false)
  })
})

describe('every access', () => {
  it('reads a file in the folder, and a folder below it', async () => {
    expect(await readNames(['a.txt'])).toBe('in the approved folder')
    expect(await readNames(['Sub', 'b.txt'])).toBe('one level down')
    expect((await resolve(['Sub'], 'folder')).path).toBe(join(approved, 'Sub'))
    expect((await resolve([], 'folder')).path).toBe(approved)
  })

  it('refuses another folder’s id and names that are paths (nothing is opened)', async () => {
    expect(await codeOf(resolve(['a.txt'], 'file', 'f2'))).toBe('not-approved')
    for (const n of [
      ['C:\\Windows\\win.ini'],
      [join(outside, 'secret.txt')],
      ['C:foo'],
      ['\\\\?\\C:\\x'],
      ['..', 'Outside', 'secret.txt'],
      ['Sub', '..', '..', 'Outside', 'secret.txt'],
      ['.', 'a.txt'],
      ['Sub/../a.txt']
    ])
      expect(await codeOf(resolve(n)), n.join('|')).toBe('bad-name')
    expect(fsHook.opened).toEqual([])
  })

  it('never follows a symlink, to outside or inside the folder', async (ctx) => {
    if (!canSymlink) ctx.skip() // Windows needs Developer Mode or admin to make one
    await symlink(join(outside, 'secret.txt'), join(approved, 'link.txt'), 'file')
    await symlink(join(approved, 'a.txt'), join(approved, 'same-folder.txt'), 'file')
    await symlink(outside, join(approved, 'dirlink'), 'dir')
    expect(await codeOf(readNames(['link.txt']))).toBe('link')
    expect(await codeOf(readNames(['same-folder.txt']))).toBe('link')
    expect(await codeOf(resolve(['dirlink'], 'folder'))).toBe('link')
    expect(await codeOf(readNames(['dirlink', 'secret.txt']))).toBe('link')
    expect(fsHook.opened).toEqual([])
  })

  it('never follows a junction (to outside, or to the data folder)', async () => {
    await symlink(outside, join(approved, 'jn'), 'junction')
    await symlink(data, join(approved, 'app data'), 'junction')
    expect(await codeOf(resolve(['jn'], 'folder'))).toBe('link')
    expect(await codeOf(readNames(['jn', 'secret.txt']))).toBe('link')
    expect(await codeOf(readNames(['app data', 'secrets.json']))).toBe('credential')
    expect(await codeOf(resolve(['app data'], 'folder'))).toBe('link')
    expect(fsHook.opened).toEqual([])
  })

  it('pauses a folder swapped for a junction, or reached through one above it', async () => {
    await rename(approved, `${approved}-old`)
    await symlink(`${approved}-old`, approved, 'junction')
    expect((await guard.status(folders[0])).state).toBe('paused')
    expect(await codeOf(readNames(['a.txt']))).toBe('paused')
    // A junction put in place of a folder above it.
    const inner = join(root, 'P', 'Inner')
    await mkdir(inner, { recursive: true })
    await mkdir(join(root, 'Other', 'Inner'), { recursive: true })
    await writeFile(join(root, 'Other', 'Inner', 'c.txt'), 'OTHER')
    folders.push({
      id: 'f2',
      name: 'Inner',
      path: inner,
      ...(await guard.checkPicked(inner)),
      addedAt: 2
    })
    await rename(join(root, 'P'), join(root, 'P-old'))
    await symlink(join(root, 'Other'), join(root, 'P'), 'junction')
    expect((await guard.status(folders[1])).state).toBe('paused')
    expect(await codeOf(guard.resolve('f2', ['c.txt'], 'file'))).toBe('paused')
  })

  it('lists a shortcut as a plain file but never reads or follows it', async () => {
    // A shell link's header (its target never exists for the guard: it's never resolved).
    const header = Buffer.from([
      0x4c, 0, 0, 0, 0x01, 0x14, 0x02, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46
    ])
    await writeFile(join(approved, 'Secret.lnk'), Buffer.concat([header, Buffer.alloc(60)]))
    await writeFile(
      join(approved, 'Site.URL'),
      '[InternetShortcut]\r\nURL=file:///C:/secret.txt\r\n'
    )
    expect((await resolve(['Secret.lnk'], 'file')).st.isFile()).toBe(true)
    expect(await codeOf(readNames(['Secret.lnk']))).toBe('shortcut')
    expect(await codeOf(readNames(['Site.URL']))).toBe('shortcut')
    expect(fsHook.opened).toEqual([])
  })

  it('refuses an 8.3 short name (it leads to another spelling)', async (ctx) => {
    const long = join(approved, 'Long Folder Name 2026')
    await mkdir(long)
    await writeFile(join(long, 'x.txt'), 'x')
    // Windows' own short name for it (cmd's %~s), with a time limit.
    const got = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      windowsVerbatimArguments: true
    })
    expect(got.status).toBe(0)
    const short = got.stdout.trim().split('\\').at(-1)!
    expect(await readNames(['Long Folder Name 2026', 'x.txt'])).toBe('x')
    if (short.toLowerCase() === 'long folder name 2026') ctx.skip() // this volume makes no short names
    expect(short).toMatch(/~\d/)
    expect(await codeOf(readNames([short, 'x.txt']))).toBe('elsewhere')
    expect(await codeOf(resolve([short], 'folder'))).toBe('elsewhere')
  })

  it('refuses a name whose real path is another spelling (the same rule, on any volume)', async () => {
    await mkdir(join(approved, 'SHORT~1'))
    await writeFile(join(approved, 'SHORT~1', 'x.txt'), 'x')
    fsHook.realpathAs.set(join(approved, 'SHORT~1').toLowerCase(), join(approved, 'Short folder'))
    expect(await codeOf(resolve(['SHORT~1'], 'folder'))).toBe('elsewhere')
  })

  it('never reads an alternate data stream', async () => {
    await writeFile(join(approved, 'notes.txt'), 'main text')
    await writeFile(join(approved, 'notes.txt:hidden'), 'STREAM SECRET')
    expect(await readNames(['notes.txt'])).toBe('main text')
    for (const n of ['notes.txt:hidden', 'notes.txt::$DATA', 'Sub:$I30:$INDEX_ALLOCATION'])
      expect(await codeOf(readNames([n])), n).toBe('bad-name')
  })

  it('never reads a key or credential file, in any letter case or folder', async () => {
    const files = [
      ['.env'],
      ['.ENV.local'],
      ['id_rsa'],
      ['x.pem'],
      ['SECRETS.JSON'],
      ['backup.DPAPI'],
      ['release.keystore'],
      ['a.jks'],
      ['AuthKey_X.p8'],
      ['notes.gpg'],
      ['.ssh', 'config'],
      ['.SSH', 'known_hosts'],
      ['.aws', 'credentials'],
      ['.git', 'config']
    ]
    for (const f of files) {
      if (f.length > 1) await mkdir(join(approved, f[0]), { recursive: true })
      await writeFile(join(approved, ...f), 'SECRET')
    }
    for (const f of files) expect(await codeOf(readNames(f)), f.join('\\')).toBe('credential')
    expect(fsHook.opened).toEqual([])
  })

  it('refuses a hard-linked file (its other name could be the data folder’s)', async () => {
    await link(join(data, 'secrets.json'), join(approved, 'innocent.txt'))
    expect(await codeOf(resolve(['innocent.txt'], 'file'))).toBe('hard-link')
    // Linked after the check: the read's own check refuses it.
    const r = await resolve(['a.txt'], 'file')
    await link(join(approved, 'a.txt'), join(outside, 'a-again.txt'))
    expect(await codeOf(guard.read(r, 1024))).toBe('hard-link')
  })

  it('refuses another letter case of a name (only the names as listed)', async () => {
    await writeFile(join(approved, 'photo.png'), 'png')
    expect(await codeOf(resolve(['Photo.PNG'], 'file'))).toBe('elsewhere')
    expect(await codeOf(resolve(['SUB'], 'folder'))).toBe('elsewhere')
    expect(await codeOf(readNames(['sub', 'b.txt']))).toBe('elsewhere')
  })

  it('refuses device names and names ending in a dot or space', async () => {
    for (const n of ['CON', 'nul.txt', 'COM1', 'LPT¹', 'CONIN$', 'secrets.json.', 'a.txt '])
      expect(await codeOf(resolve([n])), n).toBe('bad-name')
  })

  it('refuses a file swapped for another between the check and the open', async () => {
    await writeFile(join(approved, 'other.txt'), 'SWAPPED IN')
    const r = await resolve(['a.txt'], 'file')
    await rename(join(approved, 'other.txt'), join(approved, 'a.txt'))
    expect(await codeOf(guard.read(r, 1024))).toBe('changed')
  })

  it('refuses a file swapped for a link between the check and the open', async (ctx) => {
    if (!canSymlink) ctx.skip() // Windows needs Developer Mode or admin to make one
    await writeFile(join(approved, 'c.txt'), 'c')
    const r2 = await resolve(['c.txt'], 'file')
    await rename(join(approved, 'c.txt'), join(root, 'c-moved.txt'))
    await symlink(join(outside, 'secret.txt'), join(approved, 'c.txt'), 'file')
    expect(await codeOf(guard.read(r2, 1024))).toBe('changed')
  })

  it('refuses a folder removed from the list, before a read and during one', async () => {
    const all = folders
    folders = []
    expect(await codeOf(readNames(['a.txt']))).toBe('not-approved')
    folders = all
    const r = await resolve(['a.txt'], 'file')
    let reached!: () => void
    const atRead = new Promise<void>((res) => (reached = res))
    let release!: () => void
    fsHook.holdRead = { reached, release: new Promise<void>((res) => (release = res)) }
    const reading = codeOf(guard.read(r, 1024))
    await atRead
    folders = []
    release()
    expect(await reading).toBe('removed')
  })

  it('never opens a file once its folder was removed, nor when it was added again (a new approval)', async () => {
    const r = await resolve(['a.txt'], 'file')
    const entry = folders[0]
    folders = []
    expect(await codeOf(guard.read(r, 1024))).toBe('removed')
    // Added again: a new entry, a new generation; the old check doesn't carry over.
    folders = [{ ...entry }]
    expect(await codeOf(guard.read(r, 1024))).toBe('removed')
    expect(fsHook.opened).toEqual([])
    // A new check under the new approval reads it.
    expect(await readNames(['a.txt'])).toBe('in the approved folder')
  })

  it('pauses a folder replaced by another folder at the same path (its identity changed)', async () => {
    // Renamed away, and another folder renamed into its place: same real path.
    await rename(approved, `${approved}-old`)
    await mkdir(join(root, 'Other'))
    await writeFile(join(root, 'Other', 'a.txt'), 'ANOTHER FOLDER')
    await rename(join(root, 'Other'), approved)
    expect(await guard.status(folders[0])).toEqual({ state: 'paused', code: 'paused' })
    expect(await codeOf(readNames(['a.txt']))).toBe('paused')
    expect(fsHook.opened).toEqual([])
    // Another volume's folder at the path (a drive letter reused): the same.
    await rename(approved, join(root, 'Other'))
    await rename(`${approved}-old`, approved)
    expect((await guard.status(folders[0])).state).toBe('ok')
    folders[0] = { ...folders[0], volume: `${folders[0].volume}1` }
    expect(await guard.status(folders[0])).toEqual({ state: 'paused', code: 'paused' })
    expect(await codeOf(readNames(['a.txt']))).toBe('paused')
  })

  it('refuses a file once the folder was replaced while the names below it were walked', async () => {
    // Another folder with its own a.txt takes the approved folder's place
    // right after its status check (the guard's second look at it): the walk
    // then finds the other folder's file, and that file is what's opened.
    await mkdir(join(root, 'Other'))
    await writeFile(join(root, 'Other', 'a.txt'), 'ANOTHER FOLDER')
    let looks = 0
    fsHook.beforeLstat = async (p) => {
      if (p.toLowerCase() !== approved.toLowerCase() || ++looks !== 2) return
      fsHook.beforeLstat = null
      await rename(approved, `${approved}-old`)
      await rename(join(root, 'Other'), approved)
    }
    const r = await resolve(['a.txt'], 'file')
    expect(looks).toBe(2)
    // Opened, and refused before a byte of it is read.
    expect(await codeOf(guard.read(r, 1024))).toBe('paused')
    expect(fsHook.opened).toEqual([join(approved, 'a.txt')])
  })

  it('pauses a folder that a file of the same name took the place of', async () => {
    await rename(approved, `${approved}-old`)
    await writeFile(approved, 'a file now')
    expect((await guard.status(folders[0])).state).toBe('paused')
    expect(await codeOf(resolve([], 'folder'))).toBe('paused')
  })

  it('pauses an entry that may not be approved (a hand-edited list), whatever is on the disk', async () => {
    const id = { volume: '1', fileId: '1' }
    folders.push({ id: 'f3', name: 'ImageStudio', path: data, real: data, ...id, addedAt: 4 })
    folders.push({ id: 'f4', name: 'Windows', path: sys, real: sys, ...id, addedAt: 5 })
    expect(await guard.status(folders[1])).toEqual({ state: 'paused', code: 'data-folder' })
    expect(await guard.status(folders[2])).toEqual({ state: 'paused', code: 'system' })
    expect(await codeOf(guard.resolve('f3', ['secrets.json'], 'file'))).toBe('data-folder')
    expect(await codeOf(guard.resolve('f4', [], 'folder'))).toBe('system')
    expect(fsHook.opened).toEqual([])
  })

  it('pauses a folder renamed or deleted on the disk, and says when its drive isn’t there', async () => {
    await rename(approved, `${approved} (renamed)`)
    expect((await guard.status(folders[0])).state).toBe('paused')
    expect(await codeOf(readNames(['a.txt']))).toBe('paused')
    const free = [...'QRSTUVWXYZ'].find((l) => !existsSync(`${l}:\\`))
    if (!free) return
    const gone: ApprovedFolder = {
      id: 'f9',
      name: 'Photos',
      path: `${free}:\\Photos`,
      real: `${free}:\\Photos`,
      volume: '1',
      fileId: '1',
      addedAt: 3
    }
    folders.push(gone)
    expect(await guard.status(gone)).toEqual({ state: 'offline', code: 'offline' })
    expect(await codeOf(guard.resolve('f9', [], 'folder'))).toBe('offline')
  })

  it('checks the size before reading, and again as it reads', async () => {
    await writeFile(join(approved, 'eleven.txt'), '01234567890')
    let reached = false
    fsHook.holdRead = { reached: () => (reached = true), release: Promise.resolve() }
    expect(await codeOf(readNames(['eleven.txt'], 10))).toBe('too-large')
    expect(reached).toBe(false)
    fsHook.holdRead = null
    // It grows while it's read.
    await writeFile(join(approved, 'five.txt'), '01234')
    const r = await resolve(['five.txt'], 'file')
    let atRead!: () => void
    const at = new Promise<void>((res) => (atRead = res))
    let release!: () => void
    fsHook.holdRead = { reached: atRead, release: new Promise<void>((res) => (release = res)) }
    const reading = codeOf(guard.read(r, 8))
    await at
    await appendFile(join(approved, 'five.txt'), '0123456789')
    release()
    expect(await reading).toBe('too-large')
  })

  it('says what isn’t there or isn’t a file', async () => {
    expect(await codeOf(resolve(['nope.txt'], 'file'))).toBe('not-found')
    expect(await codeOf(resolve(['a.txt', 'below'], 'file'))).toBe('not-found')
    expect(await codeOf(resolve(['Sub'], 'file'))).toBe('not-a-file')
    expect(await codeOf(resolve(['a.txt'], 'folder'))).toBe('not-a-folder')
    expect(await codeOf(guard.read(await resolve([], 'folder'), 10))).toBe('not-a-file')
  })
})

describe('online-only files', () => {
  const st = (o: { file?: boolean; size: bigint; blocks: bigint }) =>
    ({ isFile: () => o.file ?? true, size: o.size, blocks: o.blocks }) as unknown as Parameters<
      typeof isOnlineOnly
    >[0]

  it('a file of a few KB or more that takes no room on the disk', () => {
    expect(isOnlineOnly(st({ size: 10_000n, blocks: 0n }))).toBe(true)
    expect(isOnlineOnly(st({ size: 4096n, blocks: 0n }))).toBe(true)
    // Small files kept in the folder's own records take no room either.
    expect(isOnlineOnly(st({ size: 3n, blocks: 0n }))).toBe(false)
    expect(isOnlineOnly(st({ size: 10_000n, blocks: 24n }))).toBe(false)
    expect(isOnlineOnly(st({ file: false, size: 10_000n, blocks: 0n }))).toBe(false)
  })

  it('a real small file on this disk isn’t online-only', async () => {
    const r = await resolve(['a.txt'], 'file')
    expect(isOnlineOnly(r.st)).toBe(false)
  })
})
