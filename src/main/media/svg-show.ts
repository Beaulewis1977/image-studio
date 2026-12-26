// Which SVGs may be drawn live (1.14.0): in the app's window and on the
// phone. An SVG is drawn there only once it's under the drawing limits
// (svg-limits.ts) and a test draw in a hidden window of its own finished in
// time. Any other is kept exactly as it is, but shows "Too complex to
// preview" in its place, so no SVG can freeze the app: one a chat model just
// wrote, one from OpenAI's image API, or one saved years ago.
//
// What the test found is kept on the image's record with the hash of what was
// drawn, so each SVG is tried once (again if its file or the limits change).

import { createHash } from 'node:crypto'
import type { Asset } from '@shared/entities'
import { log } from '../core/logger'
import { svgProblem } from './svg-limits'
import { sanitizeSvg, svgAnimation, svgBox, svgMoves, svgSize, withViewBox } from './svg-safe'
import { MAX_SVG_PIXELS, type TestDraw } from './svg-tiles'

/**
 * Raised whenever the limits (svg-limits.ts) or the test change: what an
 * earlier check found isn't trusted, and every SVG is checked once more.
 * 1: the first 1.14.0 draft; 2: after its first two reviews.
 */
export const SVG_CHECK = 2
/** A test draw longer than this is too heavy (its process is ended). */
export const TEST_DRAW_MS = 10_000
/** The test draw's longest side. */
export const TEST_DRAW_PX = 1024

export interface SvgShowDeps {
  testDraw(
    svg: string,
    width: number,
    height: number,
    timesMs: number[],
    limitMs: number
  ): Promise<TestDraw>
  /** The hidden window's picture of a cleaned SVG that passed, at this size (a PNG). */
  draw(svg: string, width: number, height: number): Promise<Uint8Array>
  asset(id: string): Asset | undefined
  /** Keep what the test found on the image's record (and, for an older one, that it moves). */
  record(id: string, found: Pick<Asset, 'svgDrawn' | 'animated' | 'durationMs'>): void
}

/**
 * What the check of one cleaned SVG found. `why`: too heavy, in a few words.
 * unreadable: a browser can't read it (a tag or a name it doesn't know the
 * meaning of), so it shows nothing: harmless to show, never one to save.
 */
export type SvgVerdict =
  { state: 'ok'; png?: Uint8Array } | { state: 'heavy'; why: string } | { state: 'unreadable' }

/** The test draw's size: the SVG's own shape, its longest side TEST_DRAW_PX. */
export function testSize(svg: string, px = TEST_DRAW_PX): { width: number; height: number } {
  const own = svgSize(svg) ?? { width: 1, height: 1 }
  const k = px / Math.max(own.width, own.height)
  const fit = (n: number): number => Math.min(px, Math.max(1, Math.round(n * k)))
  return { width: fit(own.width), height: fit(own.height) }
}

export class SvgShow {
  /** Checks under way, by hash: one SVG asked for in several places is tried once. */
  private readonly running = new Map<string, Promise<SvgVerdict>>()

  constructor(private readonly d: SvgShowDeps) {}

  /** Check a cleaned SVG. Throws when it couldn't be tried (never "ok" then). */
  check(svg: string): Promise<SvgVerdict> {
    const key = hashOf(svg)
    const had = this.running.get(key)
    if (had) return had
    const p = this.tryIt(svg).finally(() => this.running.delete(key))
    this.running.set(key, p)
    return p
  }

  private async tryIt(svg: string): Promise<SvgVerdict> {
    const why = svgProblem(svg)
    if (why) return { state: 'heavy', why }
    const { width, height } = testSize(svg)
    const a = svgAnimation(svg)
    const length = a.durationMs ?? 1000
    const times = a.animated ? [0, Math.round(length / 3), Math.round((length * 2) / 3)] : [0]
    const own = svgBox(svg) ?? { width, height }
    const r = await this.d.testDraw(withViewBox(svg, own), width, height, times, TEST_DRAW_MS)
    if (r.state === 'heavy') return { state: 'heavy', why: 'it takes too long to draw' }
    return r
  }

  /**
   * What to draw for a saved SVG: its cleaned text, or the app's own "Too
   * complex to preview" picture. `thumb`: for a thumbnail, this many pixels on
   * its longest side when it says no size of its own; never one that moves
   * (its thumbnail is a still picture, made elsewhere). Throws when there's
   * nothing to show (it couldn't be tried yet).
   */
  async forShow(id: string, bytes: Uint8Array, thumb?: number): Promise<string> {
    const safe = sanitizeSvg(bytes)
    // Not an SVG at all: an empty picture, as a browser would show.
    if (!safe) return EMPTY
    if (!(await this.passes(id, safe.svg)).ok) return TOO_COMPLEX_SVG
    if (thumb !== undefined && svgAnimation(safe.svg).animated)
      throw new Error('An SVG that moves has a still thumbnail only.')
    return withSize(safe.svg, thumb ?? TEST_DRAW_PX)
  }

  /**
   * May this saved SVG (cleaned) be drawn? What its record says, else it's
   * tried now (and recorded, with whether it moves). `png`: the picture of a
   * try just made.
   */
  private async passes(id: string, svg: string): Promise<{ ok: boolean; png?: Uint8Array }> {
    const sha256 = hashOf(svg)
    const had = this.d.asset(id)?.svgDrawn
    if (had?.check === SVG_CHECK && had.sha256 === sha256) return { ok: had.ok }
    const v = await this.check(svg)
    // One a browser can't read draws nothing: harmless.
    const ok = v.state !== 'heavy'
    if (v.state === 'heavy') log.info(`An SVG isn't drawn live: ${v.why}`)
    this.d.record(id, { svgDrawn: { check: SVG_CHECK, sha256, ok }, ...svgMoves(svg) })
    return { ok, ...(v.state === 'ok' && v.png ? { png: v.png } : {}) }
  }

  /**
   * A saved SVG's pixels for the window, which never gets the SVG itself to
   * decode (a PNG copy to attach, the mask editor): the same checks, then a
   * PNG of its first frame at its own size, drawn in the hidden window.
   * Throws why when it can't be.
   */
  async pixels(id: string, bytes: Uint8Array): Promise<Uint8Array> {
    const safe = sanitizeSvg(bytes)
    if (!safe) throw new Error('That isn’t an SVG the app can read.')
    if (!(await this.passes(id, safe.svg)).ok)
      throw new Error('This SVG is too complex to draw, so it can’t be attached or painted on.')
    const a = this.d.asset(id)
    const { width, height } =
      a?.width && a.height
        ? { width: a.width, height: a.height }
        : (svgSize(safe.svg) ?? { width: TEST_DRAW_PX, height: TEST_DRAW_PX })
    if (width * height > MAX_SVG_PIXELS)
      throw new Error(`This SVG is too large to draw (${width}×${height}).`)
    const own = svgBox(safe.svg) ?? { width, height }
    return this.d.draw(withViewBox(safe.svg, own), width, height)
  }

  /**
   * An animated SVG's first frame (a PNG, for its thumbnail: a still where it
   * must not move), or null: it doesn't move, or can't be drawn. One saved
   * before 1.14.0 is checked here, so its record says from then on.
   */
  async still(id: string, bytes: Uint8Array): Promise<Uint8Array | null> {
    const safe = sanitizeSvg(bytes)
    if (!safe) return null
    const { ok, png } = await this.passes(id, safe.svg)
    if (!ok || !svgAnimation(safe.svg).animated) return null
    if (png) return png
    const v = await this.check(safe.svg)
    return (v.state === 'ok' && v.png) || null
  }
}

/**
 * A drawing with a viewBox but no size of its own (what `code-art` asks for)
 * gets one as it's served: an <img> would show it 150 pixels high.
 */
function withSize(svg: string, px: number): string {
  const tag = /^<svg\b[^>]*>/.exec(svg)?.[0]
  if (!tag || /\s(width|height)=/.test(tag)) return svg
  const { width, height } = testSize(svg, px)
  return `<svg width="${width}" height="${height}"${svg.slice(4)}`
}

const hashOf = (svg: string): string => createHash('sha256').update(svg).digest('hex')

const EMPTY = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'

/** Shown in the place of an SVG that's too complex to draw (a small picture of the app's own). */
export const TOO_COMPLEX_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320"><rect width="480" height="320" fill="#8883"/><text x="240" y="166" font-family="Segoe UI, system-ui, sans-serif" font-size="22" text-anchor="middle" fill="#888">Too complex to preview</text></svg>'
