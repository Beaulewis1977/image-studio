// Running ffmpeg safely (Phase 7): a separate program, started directly
// (never through a shell), with an argument list the app built itself
// (media/recipe.ts; never a command line from you or the AI), stdin closed,
// a small environment, its own working folder, a time limit, progress, and
// Cancel. It reads only files the app names and writes only where the app
// says (a fresh folder of the app's own); every input also gets
// `-protocol_whitelist file,pipe`, so it can't open a network address.

import { TOOLKIT_FILTERS } from '@shared/ffmpeg'
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import type { FfmpegEncoders } from '@shared/ffmpeg'

/** How to start it: the exe (or, for the fake in tests/fixtures, node + a script). */
export interface FfmpegExe {
  file: string
  /** Before ffmpeg's own arguments (the fake's script path). */
  prefix?: string[]
  /** Added to the small environment (the fake: ELECTRON_RUN_AS_NODE). */
  env?: Record<string, string>
}

export interface RunOptions {
  cwd: string
  timeoutMs: number
  signal?: AbortSignal
  /** From `-progress pipe:1`: how far it is (ms of output), as it goes. */
  onProgress?: (outMs: number) => void
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  cancelled: boolean
}

const MAX_OUTPUT = 1024 * 1024
export const MAX_ARGS = 2000

export class UnsafeArgsError extends Error {}

/** Every argument is a plain string the app built: no NUL, not huge. */
export function assertSafeArgs(args: readonly string[]): void {
  // Well above the largest recipe (60 stills, see tests): a cap, not a budget.
  if (args.length > MAX_ARGS) throw new UnsafeArgsError('Too many ffmpeg arguments.')
  let total = 0
  for (const a of args) {
    if (typeof a !== 'string' || a.includes('\0'))
      throw new UnsafeArgsError('An ffmpeg argument isn’t allowed.')
    // Each argument quoted, with a space between (how Windows passes them).
    total += a.length + 3
  }
  // Windows' limit for a whole command line (32,767 characters), with room for the exe's path.
  if (total > MAX_COMMAND_LINE)
    throw new UnsafeArgsError(
      'This conversion is too long for Windows to start (too many frames, or very long file paths). Use fewer frames.'
    )
}

/** What the argument list may add up to (Windows: 32,767 characters, less the exe's path). */
export const MAX_COMMAND_LINE = 32_000

/** The environment ffmpeg gets: only what Windows needs, plus the exe's own. */
function smallEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const keep = ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP']
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]
  return { ...env, ...extra }
}

export function runFfmpeg(
  exe: FfmpegExe,
  args: readonly string[],
  o: RunOptions
): Promise<RunResult> {
  assertSafeArgs(args)
  if (!isAbsolute(exe.file)) throw new UnsafeArgsError('ffmpeg must be given by its full path.')
  if (!isAbsolute(o.cwd)) throw new UnsafeArgsError('The working folder must be a full path.')
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let pending = ''
    let done = false
    let timedOut = false
    let cancelled = false
    const child = spawn(exe.file, [...(exe.prefix ?? []), ...args], {
      shell: false,
      windowsHide: true,
      cwd: o.cwd,
      env: smallEnv(exe.env),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const finish = (code: number | null, err?: string): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr: err ? `${stderr}${err}` : stderr, timedOut, cancelled })
    }
    const kill = (): void => {
      try {
        child.kill()
      } catch {
        // already gone
      }
    }
    const onAbort = (): void => {
      cancelled = true
      kill()
    }
    o.signal?.addEventListener('abort', onAbort)
    if (o.signal?.aborted) onAbort()
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, o.timeoutMs)
    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString('utf8')
      if (stdout.length < MAX_OUTPUT) stdout += s
      if (!o.onProgress) return
      pending += s
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const m = /^out_time_us=(\d+)$/.exec(line.trim())
        if (m) o.onProgress(Math.floor(Number(m[1]) / 1000))
      }
    })
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8')
    })
    child.on('error', (err) => finish(-1, err.message))
    child.on('close', (code) => finish(code))
  })
}

/** What `ffmpeg -version` and `-encoders` say about a build. */
export interface FfmpegFacts {
  version: string
  /** From its configuration: LGPL unless built with --enable-gpl (GPL) or --enable-nonfree. */
  license: 'LGPL-3.0' | 'LGPL-2.1' | 'GPL-3.0' | 'GPL-2.0' | 'nonfree'
  encoders: FfmpegEncoders
  /** Which of the toolkit's filters it has (Phase 7b; left out when -filters didn't answer). */
  filters?: string[]
}

export function parseFacts(version: string, encoders: string): FfmpegFacts | null {
  const v = /ffmpeg version (\S+)/.exec(version)
  if (!v) return null
  const conf = /configuration:(.*)/.exec(version)?.[1] ?? ''
  const v3 = /--enable-version3\b/.test(conf)
  const license: FfmpegFacts['license'] = /--enable-nonfree\b/.test(conf)
    ? 'nonfree'
    : /--enable-gpl\b/.test(conf)
      ? v3
        ? 'GPL-3.0'
        : 'GPL-2.0'
      : v3
        ? 'LGPL-3.0'
        : 'LGPL-2.1'
  const has = (name: string): boolean =>
    new RegExp(`^\\s*V[\\w.]{5}\\s+${name}\\s`, 'm').test(encoders)
  // Sound encoders (Phase 9b): their lines start with A.
  const hasAudio = (name: string): boolean =>
    new RegExp(`^\\s*A[\\w.]{5}\\s+${name}\\s`, 'm').test(encoders)
  return {
    version: v[1],
    license,
    encoders: {
      gif: new RegExp('^\\s*V[\\w.]{5}\\s+gif\\s', 'm').test(encoders),
      webp: has('libwebp_anim') || has('libwebp'),
      h264: has('h264_mf'),
      vp9: has('libvpx-vp9'),
      av1: has('libsvtav1') || has('libaom-av1'),
      apng: has('apng'),
      png: has('png'),
      jpeg: has('mjpeg'),
      webpStill: has('libwebp'),
      aac: hasAudio('aac'),
      opus: hasAudio('libopus'),
      ...(has('libsvtav1')
        ? { av1Encoder: 'libsvtav1' as const }
        : has('libaom-av1')
          ? { av1Encoder: 'libaom-av1' as const }
          : {})
    }
  }
}

/** Which of the toolkit's filters a `-filters` list has (Phase 7b). */
export function parseFilters(list: string): string[] {
  const names = new Set<string>()
  for (const m of list.matchAll(/^\s*[A-Z.]{2,3}\s+(\w+)\s+\S+->\S+/gm)) names.add(m[1])
  return TOOLKIT_FILTERS.filter((f) => names.has(f))
}
