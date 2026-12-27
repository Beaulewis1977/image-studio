// How much drawing an SVG asks for (1.14.0). The cleaner (svg-safe.ts) makes an
// SVG harmless to open, but a small one can still ask for endless drawing:
// copies of copies (<use>), a pattern or marker drawn on every shape. 1.6 KB
// of nested <use> (a million copies) wasn't drawn after 25 s (measured with
// Electron 45), and an <img> with it would freeze the app's window.
//
// This counts what would really be drawn, copies included, without drawing
// it. It counts high where it can't be exact (CSS selectors), never low.
// Pure: no DOM. What passes still gets a test draw (svg-show.ts).
//
// It runs in the main process before that test draw's own time limit, so it
// has to be quick itself (round 1 of the review): the file and its
// stylesheet are read once, left to right; each reference stays where it's
// written and is worked out once, as numbers, for everything that uses it
// (nothing is copied onto each shape); and it stops at the first limit passed.

export const SVG_LIMITS = {
  /**
   * Elements drawn, groups and every copy counted (and elements in the file).
   * 34,000 (10,000 nested copies) took 0.3 s and 340,000 3.3 s (measured
   * 2026-12-23).
   */
  drawn: 50_000,
  /** Points and letters drawn, every copy counted (2,000,000 took under 0.5 s). */
  points: 2_000_000,
  /** Levels: elements in elements, copies followed. */
  depth: 64,
  /** SMIL animation elements, every copy counted. */
  animations: 500,
  /** Characters of CSS in <style> elements. */
  css: 256 * 1024
}

/** once: drawn once for the element; shapes: for every shape in it (fill, stroke); points: at every point (markers). */
type Per = 'once' | 'shapes' | 'points'

interface Ref {
  id: string
  per: Per
}

interface Size {
  drawn: number
  points: number
  animations: number
  depth: number
}

/**
 * Where references are written (an element, a style rule) or gathered (every
 * rule for a class): its own and its parts', never copies of them. `sums`:
 * what they add, once it's worked out.
 */
interface Source {
  refs: Ref[]
  parts: Source[]
  sums: Partial<Record<Per, Size>>
}

interface Node extends Source {
  name: string
  parent: Node | null
  children: Node[]
  points: number
  /** An animation element: 1. Any other: those another place puts on it (by its id). */
  animations: number
  classes: string[]
  id?: string
  size?: Size
}

/** Elements that never paint by themselves (a rule for "every element" isn't about them). */
const NOT_PAINTED =
  /^(fe[a-z]+|filter|lineargradient|radialgradient|stop|animate\w*|set|mpath|style|title|desc|metadata)$/
/** Drawn only where something refers to them. */
const ONLY_USED = /^(defs|symbol|pattern|marker|mask|clippath|filter)$/
/** Those whose content gets its paint from where it's written, not from what uses it. */
const DRAWN_ELSEWHERE = /^(pattern|marker|mask|clippath)$/
const GRADIENT = /^(linear|radial)gradient$/
const ANIMATION = /^(animate\w*|set)$/
/** Shapes a marker can be drawn on, at their two ends at least (a line has no `d` or `points`). */
const SHAPE = /^(path|line|polyline|polygon|rect|circle|ellipse)$/

const perOf = (property: string): Per =>
  /^marker/.test(property) ? 'points' : /^(fill|stroke)$/.test(property) ? 'shapes' : 'once'

const decode = (s: string): string =>
  s.includes('&')
    ? s
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
    : s

/** Too much to draw: why, in a few words for the card and the chat model. */
class TooMuch extends Error {}

const L = SVG_LIMITS
const DEEP = `it has more than ${L.depth} levels of shapes inside shapes`
const SHAPES = `it draws more than ${L.drawn.toLocaleString('en-US')} shapes, copies included`
const POINTS = `it draws more than ${L.points.toLocaleString('en-US')} points, copies included`
const ANIMATIONS = `it has more than ${L.animations} animations, copies included`
const CSS_SIZE = `its stylesheet is over ${L.css / 1024} KB`
const CSS_ODD = 'its stylesheet can’t be read'

/**
 * The points a path (or a list of points) has, never fewer than the places a
 * marker is drawn at: an h, v or arc number each count one, a close (z) one,
 * and any other command's numbers one for two.
 */
function pointsIn(d: string): number {
  let n = 0
  let half = 0
  let each = false
  const tokens = /[a-df-z]|\d*\.?\d+(?:e[-+]?\d+)?/gi
  for (let m = tokens.exec(d); m; m = tokens.exec(d)) {
    const c = m[0].charCodeAt(0) | 32
    // A letter: a command (or a word: its numbers count one for two).
    if (c >= 97) {
      if (c === 122) n++
      each = c === 104 || c === 118 || c === 97
    } else if (each) n++
    else half++
    if (n + half / 2 > L.points) throw new TooMuch(POINTS)
  }
  return n + Math.ceil(half / 2)
}

/** Points of the shapes written in CSS (`path("…")`, `polygon(…)`), to the end of each declaration. */
function cssPoints(css: string): number {
  let n = 0
  for (const m of css.matchAll(/\b(?:path|polygon|shape)\([^;}]*/gi)) n += pointsIn(m[0])
  return n
}

/** A rule (or an @ block) open where the CSS is being read. */
interface Block {
  prelude: string
  /** Its references, on what its selectors are for (made with its first one). */
  source?: Source
}

/**
 * CSS read once, left to right: `found` gets each declaration that refers to
 * a part of the file, with the blocks it's in. CSS that a browser would read
 * in another way than this does (a brace inside brackets, a comment left
 * after cleaning) is refused, never guessed at.
 */
function readCss(css: string, found: (declaration: string, open: Block[]) => void): void {
  const open: Block[] = []
  let from = 0
  let brackets = 0
  const declaration = (to: number): void => {
    const text = css.slice(from, to)
    if (/url\(/i.test(text)) found(text, open)
  }
  const marks = /["'(){};[\]]|\/\*/g
  for (let m = marks.exec(css); m; m = marks.exec(css)) {
    const c = m[0]
    if (c === '"' || c === "'") {
      // A string: up to its other quote, or the end of its line.
      const end = c === '"' ? /["\n\r\f]/g : /['\n\r\f]/g
      end.lastIndex = marks.lastIndex
      marks.lastIndex = end.exec(css) ? end.lastIndex : css.length
    } else if (c === '(' || c === '[') brackets++
    else if (c === ')' || c === ']') brackets = Math.max(0, brackets - 1)
    else if (c === '/*' || brackets) throw new TooMuch(CSS_ODD)
    else {
      if (c === '{') open.push({ prelude: css.slice(from, m.index).trim() })
      else declaration(m.index)
      if (c === '}') open.pop()
      if (open.length > L.depth) throw new TooMuch(CSS_ODD)
      from = m.index + 1
    }
  }
  declaration(css.length)
}

/**
 * Which elements a rule is for: the last part of each selector (a class, an
 * id or an element), or null when it can't be told (keyframes, nested rules,
 * functions, attributes): every element then, never too few.
 */
function keysOf(open: Block[]): string[] | null {
  const rules = open.filter((b) => !/^@(media|supports|layer|container)\b/i.test(b.prelude))
  if (rules.length !== 1 || /[@(|&[]/.test(rules[0].prelude)) return null
  const out: string[] = []
  for (const s of rules[0].prelude.split(',')) {
    const last =
      s
        .trim()
        .split(/[\s>+~]+/)
        .at(-1) ?? ''
    const m = /\.[^.#:]+/.exec(last) ?? /#[^.#:]+/.exec(last) ?? /^[a-z]+/i.exec(last)
    if (!m) return null
    out.push(/^[.#]/.test(m[0]) ? m[0] : m[0].toLowerCase())
  }
  return out
}

/** Why a cleaned SVG (sanitizeSvg's output) is too much to draw, or null. */
export function svgProblem(svg: string): string | null {
  try {
    measure(svg)
    return null
  } catch (err) {
    if (err instanceof TooMuch) return err.message
    throw err
  }
}

/** Counts what a cleaned SVG draws, copies included (throws TooMuch at the first limit passed). */
function measure(svg: string): void {
  const source = (): Source => ({ refs: [], parts: [], sums: {} })
  const node = (name: string, parent: Node | null): Node => ({
    ...source(),
    name,
    parent,
    children: [],
    points: SHAPE.test(name) ? 2 : 0,
    animations: ANIMATION.test(name) ? 1 : 0,
    classes: []
  })
  const root = node('', null)
  const all: Node[] = []
  const byId = new Map<string, Node>()
  /** What can be on any element: a custom property, a rule that can't be told. */
  const everywhere = source()
  /** What an animation puts on another element (its href). */
  const later: { targets: string[]; refs: Ref[]; classes: string[]; points: number }[] = []
  // A mask, clip or filter "inherit"ed by hand is drawn for each shape too.
  const inherit = /\binherit\b/i.test(svg)
  const per = (property: string): Per => {
    const p = perOf(property)
    return p === 'once' && inherit ? 'shapes' : p
  }
  /** A declaration's references: on `to`, or on every element (a custom property can be used on any). */
  const refsOf = (text: string, to: () => Source): void => {
    const property = text
      .slice(0, Math.max(0, text.indexOf(':')))
      .trim()
      .toLowerCase()
    const at = property.startsWith('--') ? everywhere : to()
    for (const m of text.matchAll(/url\(\s*["']?#([\w.:-]+)/gi))
      at.refs.push({ id: m[1], per: per(property) })
  }

  let css = ''
  let animations = 0
  let points = 0
  let at = root
  let level = 0
  for (const m of svg.matchAll(/<(\/?)([A-Za-z]+)([^<>]*)>|([^<]+)/g)) {
    if (m[4] !== undefined) {
      if (at.name === 'style') {
        css += decode(m[4])
        if (css.length > L.css) throw new TooMuch(CSS_SIZE)
      } else if (m[4].trim()) at.points += m[4].length
      if ((points += m[4].length) > L.points) throw new TooMuch(POINTS)
      continue
    }
    if (m[1]) {
      if (at.parent) {
        at = at.parent
        level--
      }
      continue
    }
    const n = node(m[2].toLowerCase(), at)
    if (all.push(n) > L.drawn) throw new TooMuch(SHAPES)
    // Each name as a browser reads it (`HREF` isn't `href`).
    const attrs = new Map<string, string>()
    for (const a of m[3].matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs.set(a[1], decode(a[2]))
    const animates = ANIMATION.test(n.name)
    if (animates && ++animations > L.animations) throw new TooMuch(ANIMATIONS)
    // Its own path (animateMotion), or a shape it sets: points either way.
    const moves = n.name === 'animatemotion'
    const target = (attrs.get('attributeName') ?? '').toLowerCase()
    const hrefs: string[] = []
    for (const [name, v] of attrs) {
      const k = name.toLowerCase()
      if (k === 'href' || k === 'xlink:href') hrefs.push(v.slice(1))
      else if (k === 'd' || k === 'points') n.points += pointsIn(v)
      else if (k === 'style') {
        readCss(v, (text) => refsOf(text, () => n))
        n.points += cssPoints(v)
      } else if (moves && k === 'path') n.points += pointsIn(v)
      else if (
        animates &&
        (moves || /^(d|points)$/.test(target)) &&
        /^(to|from|by|values)$/.test(k)
      )
        n.points += pointsIn(v)
      else if (v.includes('(')) {
        for (const r of v.matchAll(/url\(\s*["']?#([\w.:-]+)/gi))
          n.refs.push({ id: r[1], per: per(animates ? target : k) })
        n.points += cssPoints(v)
      }
    }
    if ((points += n.points) > L.points) throw new TooMuch(POINTS)
    n.classes = (attrs.get('class') ?? '').split(/\s+/).filter(Boolean)
    n.id = attrs.get('id')
    if (n.id && !byId.has(n.id)) byId.set(n.id, n)
    if (animates) {
      // What it sets goes on the element it animates (its parent, or its href's).
      const classes =
        target === 'class'
          ? ['to', 'from', 'by', 'values'].flatMap((k) =>
              (attrs.get(k) ?? '').split(/[\s;]+/).filter(Boolean)
            )
          : []
      if (hrefs.length) later.push({ targets: hrefs, refs: n.refs, classes, points: n.points })
      else {
        for (const r of n.refs) at.refs.push(r)
        for (const c of classes) at.classes.push(c)
      }
      n.refs = []
    } else for (const id of hrefs) n.refs.push({ id, per: 'once' })
    at.children.push(n)
    if (!m[3].trimEnd().endsWith('/')) {
      at = n
      if (++level > L.depth) throw new TooMuch(DEEP)
    }
  }
  for (const l of later)
    for (const t of l.targets) {
      const n = byId.get(t)
      if (!n) continue
      for (const r of l.refs) n.refs.push(r)
      for (const c of l.classes) n.classes.push(c)
      n.points += l.points
      n.animations++
    }
  // The stylesheet: each rule's references once, linked from what its selectors are for.
  const keys = new Map<string, Source>()
  readCss(css, (text, open) =>
    refsOf(text, () => {
      const rule = open.at(-1)
      if (!rule) return everywhere
      if (rule.source) return rule.source
      const own = (rule.source = source())
      const to = keysOf(open)
      for (const k of to ?? []) {
        const s = keys.get(k) ?? source()
        s.parts.push(own)
        keys.set(k, s)
      }
      if (!to) everywhere.parts.push(own)
      return own
    })
  )
  // A shape given in the stylesheet counts for every element (it may be any).
  const shape = cssPoints(css)
  for (const n of all) {
    if (NOT_PAINTED.test(n.name)) continue
    n.points += shape
    n.parts.push(everywhere)
    for (const k of [n.name, `#${n.id ?? ''}`, ...n.classes.map((c) => `.${c}`)]) {
      const s = keys.get(k)
      if (s) n.parts.push(s)
    }
  }

  const add = (s: Size, x: Size, times = 1): void => {
    s.drawn += x.drawn * times
    s.points += x.points * times
    s.animations += x.animations * times
    s.depth = Math.max(s.depth, x.depth)
  }
  /** What the references of one kind add, together: worked out once. */
  const sum = (from: Source, kind: Per, level: number): Size => {
    const had = from.sums[kind]
    if (had) return had
    const s: Size = { drawn: 0, points: 0, animations: 0, depth: 0 }
    for (const p of from.parts) add(s, sum(p, kind, level))
    for (const r of from.refs) {
      const to = r.per === kind ? byId.get(r.id) : undefined
      if (to && (kind === 'once' || !GRADIENT.test(to.name))) add(s, sizeOf(to, level + 1))
    }
    from.sums[kind] = s
    return s
  }
  const open = new Set<Node>()
  const sizeOf = (n: Node, level: number): Size => {
    if (n.size) return n.size
    if (open.has(n)) throw new TooMuch('a part of it is drawn inside itself')
    if (level > L.depth) throw new TooMuch(DEEP)
    open.add(n)
    const s: Size = { drawn: 1, points: n.points, animations: n.animations, depth: 0 }
    for (const c of n.children) if (!ONLY_USED.test(c.name)) add(s, sizeOf(c, level + 1))
    add(s, sum(n, 'once', level))
    // A fill, stroke or marker goes to every shape inside, copies too.
    const { drawn, points } = s
    const paints = (from: Node): void => {
      add(s, sum(from, 'shapes', level), drawn)
      add(s, sum(from, 'points', level), Math.max(1, points))
    }
    paints(n)
    // A pattern's or marker's content also has what's inherited where it's written.
    if (DRAWN_ELSEWHERE.test(n.name)) for (let p = n.parent; p; p = p.parent) paints(p)
    s.depth++
    open.delete(n)
    if (s.depth > L.depth) throw new TooMuch(DEEP)
    if (s.drawn > L.drawn) throw new TooMuch(SHAPES)
    if (s.points > L.points) throw new TooMuch(POINTS)
    if (s.animations > L.animations) throw new TooMuch(ANIMATIONS)
    return (n.size = s)
  }
  // The svg element is level 1.
  for (const c of root.children) sizeOf(c, 1)
}
