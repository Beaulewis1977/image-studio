// How much drawing an SVG asks for (1.14.0). The cleaner (svg-safe.ts) makes an
// SVG harmless to open, but a small one can still ask for endless drawing:
// copies of copies (<use>), a pattern or marker drawn on every shape. 1.6 KB
// of nested <use> (a million copies) wasn't drawn after 25 s (measured with
// Electron 45), and an <img> with it would freeze the app's window.
//
// This counts what would really be drawn, copies included, without drawing
// it. It counts high where it can't be exact (CSS selectors), never low.
// Pure: no DOM. What passes still gets a test draw (svg-show.ts).

export const SVG_LIMITS = {
  /**
   * Elements drawn, groups and every copy counted. 34,000 (10,000 nested
   * copies) took 0.3 s and 340,000 3.3 s (measured 2026-12-23).
   */
  drawn: 50_000,
  /** Points and letters drawn, every copy counted (2,000,000 took under 0.5 s). */
  points: 2_000_000,
  /** Levels: elements in elements, copies followed. */
  depth: 64,
  /** SMIL animation elements. */
  animations: 500
}

interface Ref {
  id: string
  /** once: drawn once for the element; shapes: for every shape in it (fill, stroke); points: at every point (markers). */
  per: 'once' | 'shapes' | 'points'
}

interface Node {
  name: string
  children: Node[]
  refs: Ref[]
  points: number
  classes: string[]
  id?: string
}

interface Size {
  drawn: number
  points: number
  depth: number
}

/** Elements that never paint by themselves (a rule for "every element" isn't about them). */
const NOT_PAINTED =
  /^(fe[a-z]+|filter|lineargradient|radialgradient|stop|animate\w*|set|mpath|defs|style|title|desc|metadata)$/
/** Drawn only where something refers to them. */
const ONLY_USED = /^(defs|symbol|pattern|marker|mask|clippath|filter)$/
const GRADIENT = /^(linear|radial)gradient$/
const ANIMATION = /^(animate\w*|set)$/

const perOf = (property: string): Ref['per'] =>
  /^marker/.test(property) ? 'points' : /^(fill|stroke)$/.test(property) ? 'shapes' : 'once'

const decode = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')

const numbersIn = (s: string): number => s.match(/\d*\.?\d+(?:e[-+]?\d+)?/gi)?.length ?? 0

/** Shapes a marker can be drawn on, at their two ends at least (a line has no `d` or `points`). */
const SHAPE = /^(path|line|polyline|polygon|rect|circle|ellipse)$/

/**
 * The points a path has, never fewer than the places a marker is drawn at:
 * an h, v or arc number each count one, a close (z) one, and any other
 * command's numbers one for two.
 */
function pathPointsIn(d: string): number {
  let n = 0
  for (const m of d.matchAll(/([a-df-z])([^a-df-z]*)/gi)) {
    const c = m[1].toLowerCase()
    if (c === 'z') n++
    else n += /[hva]/.test(c) ? numbersIn(m[2]) : Math.ceil(numbersIn(m[2]) / 2)
  }
  return n
}

/** `property: … url(#id)` in CSS declarations. */
function cssRefs(css: string): { property: string; id: string; at: number }[] {
  const out: { property: string; id: string; at: number }[] = []
  for (const m of css.matchAll(/url\(\s*["']?#([\w.:-]+)["']?\s*\)/gi)) {
    const before = css.slice(0, m.index)
    const from = Math.max(before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}'))
    const property = before.slice(from + 1).split(':')[0]
    out.push({ property: property.trim().toLowerCase(), id: m[1], at: m.index })
  }
  return out
}

/**
 * Which elements a reference in a stylesheet is for: the last part of each
 * selector (a class, an id or an element), or 'all' when it can't be told
 * (keyframes, nested rules, functions, custom properties): never too few.
 */
function selectorsAt(css: string, at: number): string[] | 'all' {
  const open: string[] = []
  let text = ''
  for (const c of css.slice(0, at)) {
    if (c === '{') {
      open.push(text.trim())
      text = ''
    } else if (c === '}') {
      open.pop()
      text = ''
    } else if (c === ';') text = ''
    else text += c
  }
  const rules = open.filter((p) => !/^@(media|supports|layer|container)\b/i.test(p))
  if (rules.length !== 1 || /[@(|&]/.test(rules[0])) return 'all'
  const out: string[] = []
  for (const s of rules[0].split(',')) {
    const last =
      s
        .trim()
        .split(/[\s>+~]+/)
        .at(-1) ?? ''
    const m = /\.[\w-]+/.exec(last) ?? /#[\w-]+/.exec(last) ?? /^[a-z]+/i.exec(last)
    if (!m) return 'all'
    out.push(/^[.#]/.test(m[0]) ? m[0] : m[0].toLowerCase())
  }
  return out
}

/** Points in CSS shapes (`d: path("…")`). */
const pathPoints = (css: string): number =>
  [...css.matchAll(/path\(\s*["']?([^)"']*)/gi)].reduce((n, m) => n + pathPointsIn(m[1]), 0)

/** Too much to draw: why, in a few words for the card and the chat model. */
class TooMuch extends Error {}

/**
 * Why a cleaned SVG (sanitizeSvg's output) is too much to draw, or null.
 */
export function svgProblem(svg: string): string | null {
  try {
    measure(svg)
    return null
  } catch (err) {
    if (err instanceof TooMuch) return err.message
    throw err
  }
}

/** Counts what a cleaned SVG draws, copies included (throws TooMuch past a limit). */
function measure(svg: string): void {
  const L = SVG_LIMITS
  const deep = `it has more than ${L.depth} levels of shapes inside shapes`
  const root: Node = { name: '', children: [], refs: [], points: 0, classes: [] }
  const all: Node[] = []
  const byId = new Map<string, Node>()
  const stack = [root]
  /** References an animation puts on another element (its href). */
  const later: { target: string; refs: Ref[]; classes: string[] }[] = []
  const everywhere: Ref[] = []
  let css = ''
  let animations = 0
  const refsOf = (text: string): Ref[] => {
    const out: Ref[] = []
    for (const r of cssRefs(text)) {
      const ref: Ref = { id: r.id, per: perOf(r.property) }
      // A custom property can be used on any element inside.
      if (r.property.startsWith('--')) everywhere.push(ref)
      else out.push(ref)
    }
    return out
  }
  for (const m of svg.matchAll(/<(\/?)([A-Za-z]+)([^<>]*)>|([^<]+)/g)) {
    const parent = stack[stack.length - 1]
    if (m[4] !== undefined) {
      if (parent.name === 'style') css += decode(m[4])
      else if (m[4].trim()) parent.points += m[4].length
      continue
    }
    if (m[1]) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const n: Node = { name: m[2].toLowerCase(), children: [], refs: [], points: 0, classes: [] }
    if (SHAPE.test(n.name)) n.points = 2
    const attrs = new Map<string, string>()
    for (const a of m[3].matchAll(/([\w:.-]+)="([^"]*)"/g))
      attrs.set(a[1].toLowerCase(), decode(a[2]))
    const animates = ANIMATION.test(n.name)
    if (animates && ++animations > L.animations)
      throw new TooMuch(`it has more than ${L.animations} animations`)
    const href = attrs.get('href') ?? attrs.get('xlink:href')
    for (const [k, v] of attrs) {
      if (k === 'd') n.points += pathPointsIn(v)
      else if (k === 'points') n.points += Math.ceil(numbersIn(v) / 2)
      else if (k === 'style') {
        n.refs.push(...refsOf(v))
        n.points += pathPoints(v)
      } else if (k !== 'href' && k !== 'xlink:href')
        for (const r of v.matchAll(/url\(\s*["']?#([\w.:-]+)/gi))
          n.refs.push({
            id: r[1],
            per: perOf(animates ? (attrs.get('attributename') ?? '').toLowerCase() : k)
          })
    }
    if (animates) {
      // What it sets goes on the element it animates (its parent, or its href's).
      const classes =
        attrs.get('attributename')?.toLowerCase() === 'class'
          ? ['to', 'from', 'by', 'values'].flatMap((k) =>
              (attrs.get(k) ?? '').split(/[\s;]+/).filter(Boolean)
            )
          : []
      if (href) later.push({ target: href.slice(1), refs: n.refs, classes })
      else {
        parent.refs.push(...n.refs)
        parent.classes.push(...classes)
      }
      n.refs = []
    } else if (href) n.refs.push({ id: href.slice(1), per: 'once' })
    n.classes.push(...(attrs.get('class') ?? '').split(/\s+/).filter(Boolean))
    n.id = attrs.get('id')
    if (n.id && !byId.has(n.id)) byId.set(n.id, n)
    parent.children.push(n)
    all.push(n)
    if (!m[3].trimEnd().endsWith('/')) {
      stack.push(n)
      if (stack.length > L.depth + 1) throw new TooMuch(deep)
    }
  }
  for (const l of later) {
    const n = byId.get(l.target)
    n?.refs.push(...l.refs)
    n?.classes.push(...l.classes)
  }
  // The stylesheet's references, on the elements their rules are for.
  const rules = new Map<string, Ref[]>()
  const cssOnly = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const r of cssRefs(cssOnly)) {
    const ref: Ref = { id: r.id, per: perOf(r.property) }
    const to = r.property.startsWith('--') ? 'all' : selectorsAt(cssOnly, r.at)
    if (to === 'all') everywhere.push(ref)
    else for (const s of to) rules.set(s, [...(rules.get(s) ?? []), ref])
  }
  // A shape given in the stylesheet counts for every element (it may be any).
  const shape = pathPoints(cssOnly)
  for (const n of all) {
    if (NOT_PAINTED.test(n.name)) continue
    n.points += shape
    n.refs.push(...everywhere)
    for (const k of [n.name, ...(n.id ? [`#${n.id}`] : []), ...n.classes.map((c) => `.${c}`)])
      n.refs.push(...(rules.get(k) ?? []))
  }

  const done = new Map<Node, Size>()
  const open = new Set<Node>()
  const sizeOf = (n: Node, level: number): Size => {
    const had = done.get(n)
    if (had) return had
    if (open.has(n)) throw new TooMuch('a part of it is drawn inside itself')
    if (level > L.depth) throw new TooMuch(deep)
    open.add(n)
    const s: Size = { drawn: 1, points: n.points, depth: 0 }
    const add = (x: Size, times = 1): void => {
      s.drawn += x.drawn * times
      s.points += x.points * times
      s.depth = Math.max(s.depth, x.depth)
    }
    for (const c of n.children) if (!ONLY_USED.test(c.name)) add(sizeOf(c, level + 1))
    const shapes = s.drawn
    const points = Math.max(1, s.points)
    const refs = n.refs.map((r) => ({ ...r, to: byId.get(r.id) }))
    for (const r of refs) if (r.to && r.per === 'once') add(sizeOf(r.to, level + 1))
    // A fill, stroke or marker goes to every shape inside, copies too.
    const copies = { shapes: Math.max(shapes, s.drawn), points: Math.max(points, s.points) }
    for (const r of refs)
      if (r.to && r.per !== 'once' && !GRADIENT.test(r.to.name))
        add(sizeOf(r.to, level + 1), copies[r.per])
    s.depth++
    open.delete(n)
    done.set(n, s)
    if (s.depth > L.depth) throw new TooMuch(deep)
    if (s.drawn > L.drawn)
      throw new TooMuch(
        `it draws more than ${L.drawn.toLocaleString('en-US')} shapes, copies included`
      )
    if (s.points > L.points)
      throw new TooMuch(
        `it draws more than ${L.points.toLocaleString('en-US')} points, copies included`
      )
    return s
  }
  // The svg element is level 1.
  for (const c of root.children) sizeOf(c, 1)
}
