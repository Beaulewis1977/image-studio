// Making an SVG safe to keep and pass on (Phase 7). The app only ever shows
// SVGs where nothing in them can run (an <img>, served with a CSP sandbox),
// but a saved or exported .svg can be opened anywhere (a browser, another
// app), so what the app writes is cleaned first: an allow-list of SVG
// elements and attributes, rebuilt from the tokens (never passed through).
//
// Removed: <script>, <foreignObject>, <iframe>/<object>/<embed>, <image>
// (OpenAI's SVGs have no raster images), <a> links, event handlers (on*),
// any reference that isn't inside the file (href / url() not starting with
// #, @import), javascript:/data: values, DOCTYPE and entities, processing
// instructions, comments. Animation elements are kept (Phase 7b animates
// SVGs) but may not change a link or a handler.
//
// Pure string work: no DOM, no network, no entity expansion.

const ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'title',
  'desc',
  'metadata',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'marker',
  'style',
  'filter',
  'feblend',
  'fecolormatrix',
  'fecomponenttransfer',
  'fecomposite',
  'feconvolvematrix',
  'fediffuselighting',
  'fedisplacementmap',
  'fedistantlight',
  'fedropshadow',
  'feflood',
  'fefunca',
  'fefuncb',
  'fefuncg',
  'fefuncr',
  'fegaussianblur',
  'femerge',
  'femergenode',
  'femorphology',
  'feoffset',
  'fepointlight',
  'fespecularlighting',
  'fespotlight',
  'fetile',
  'feturbulence',
  'animate',
  'animatetransform',
  'animatemotion',
  'mpath',
  'set'
])

/**
 * Attributes (lower case) an animation may not change: a link under any
 * prefix (`svg:href` too), a handler or a style.
 */
const UNANIMATABLE = /(^|:)href$|^on|^style$/

/**
 * The only namespaces an SVG declares: SVG's and XLink's. Any other value is
 * put back to the right one (an `xmlns:svg` aimed at XLink would turn
 * `svg:href` into a link).
 */
const NAMESPACES: Record<string, string> = {
  xmlns: 'http://www.w3.org/2000/svg',
  'xmlns:svg': 'http://www.w3.org/2000/svg',
  'xmlns:xlink': 'http://www.w3.org/1999/xlink'
}

const ATTR_NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/
const NAMESPACED_OK = new Set([
  'xmlns',
  'xmlns:xlink',
  'xmlns:svg',
  'xml:space',
  'xml:lang',
  'xlink:href'
])

export interface SafeSvg {
  svg: string
  /** What was taken out, in words (for the log). */
  removed: string[]
}

function escapeText(s: string): string {
  return s
    .replace(/&(?!(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos);)/g, '&amp;')
    .replace(/</g, '&lt;')
}

/** A decoded attribute value written back: every special character escaped (nothing kept as is). */
function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
}

/**
 * An attribute's value as a browser's XML parser reads it (character
 * references and the five predefined entities decoded), or null when it has
 * any other reference (not valid without a DOCTYPE: dropped). Every check
 * runs on this decoded value, so "&#92;75rl(…)" is seen as "\75rl(…)".
 */
export function xmlDecode(raw: string): string | null {
  let bad = false
  const out = raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][\w.-]*);|&/g, (m, ref?: string) => {
    if (!ref) {
      bad = true
      return m
    }
    if (ref[0] === '#') {
      const n = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1))
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) {
        bad = true
        return m
      }
      return String.fromCodePoint(n)
    }
    const e = XML_ENTITIES[ref]
    if (e === undefined) bad = true
    return e ?? m
  })
  // XML turns tabs and line breaks in attribute values into spaces.
  return bad ? null : out.replace(/[\t\n\r]/g, ' ')
}

/** A character reference's text, so "&#106;avascript:" is caught too. */
function decodeRefs(s: string): string {
  return s
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h: string) =>
      String.fromCodePoint(parseInt(h, 16) % 0x110000)
    )
    .replace(/&#(\d{1,7});?/g, (_, d: string) => String.fromCodePoint(Number(d) % 0x110000))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '')
}

/** Without whitespace and controls, lower case: for scheme checks. */
function squash(s: string): string {
  let out = ''
  for (const c of decodeRefs(s)) {
    const n = c.codePointAt(0)!
    if (n <= 0x20 || c === '\\' || /\s/.test(c)) continue
    out += c
  }
  return out.toLowerCase()
}

/** CSS that only points inside the file (url(#id)), with no @import or expressions. */
export function safeCss(css: string): { css: string; changed: boolean } {
  // CSS escapes (\40 import, u\rl(…)) are decoded by browsers after any check
  // a pattern can make, so CSS with a backslash (or a character reference) is
  // dropped whole: OpenAI's SVGs don't use any. Comments go first.
  if (css.includes('\\') || /&#|&[a-z]+;/i.test(css)) return { css: '', changed: true }
  let changed = false
  let out = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, () => {
    changed = true
    return ''
  })
  out = out.replace(/@import[^;]*;?/gi, () => {
    changed = true
    return ''
  })
  out = out.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, _q: string, target: string) => {
    if (/^#[\w.:-]+$/.test(target.trim())) return m
    changed = true
    return 'none'
  })
  // Anything still able to reach out (a url( that didn't parse, an expression, a behaviour).
  const flat = squash(out).replace(/url\((['"]?)#[\w.:-]+\1\)/g, '')
  // Anything else that can load from outside: image-set() and src() take plain
  // strings; @font-face, @namespace.
  if (
    /url\(|image-set\(|src\(|expression\(|javascript:|behavior:|-moz-binding|@import|@font-face|@namespace/.test(
      flat
    )
  ) {
    changed = true
    return { css: '', changed }
  }
  return { css: out, changed }
}

function safeAttr(
  el: string,
  name: string,
  value: string,
  attrs: Map<string, string>
): string | null {
  const n = name.toLowerCase()
  if (!ATTR_NAME.test(name)) return null
  if (n.startsWith('on')) return null
  if (n.includes(':') && !NAMESPACED_OK.has(n)) return null
  if (Object.hasOwn(NAMESPACES, n)) return NAMESPACES[n]
  // Presentation attributes (fill, filter, mask…) are read as CSS, where a
  // backslash is an escape the checks below can't see through.
  if (value.includes('\\')) return null
  const v = squash(value)
  if (n === 'href' || n === 'xlink:href')
    return /^#[\w.:-]+$/.test(value.trim()) ? value.trim() : null
  if (/javascript:|vbscript:|data:/.test(v)) return null
  if (n === 'style') {
    const c = safeCss(value)
    return c.css.trim() ? c.css : null
  }
  if (/url\(/.test(v) && !/^url\(#[\w.:-]+\)$/.test(v)) return null
  // Animations: never of a link, a handler or a style.
  if (el.startsWith('animate') || el === 'set') {
    if (n === 'attributename' && UNANIMATABLE.test(value.trim().toLowerCase())) return null
    const target = (attrs.get('attributeName') ?? attrs.get('attributename') ?? '').toLowerCase()
    if ((n === 'to' || n === 'from' || n === 'values' || n === 'by') && UNANIMATABLE.test(target))
      return null
  }
  return value
}

/**
 * The SVG with only safe parts, or null when it isn't an SVG (its root
 * element must be <svg>) or can't be read.
 */
export function sanitizeSvg(input: string | Uint8Array): SafeSvg | null {
  const src =
    typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: false }).decode(input)
  if (src.length > 50 * 1024 * 1024) return null
  const removed = new Set<string>()
  const out: string[] = []
  const stack: string[] = []
  /** Where on the stack the element being dropped (with all it holds) is; -1: none. */
  let skipAt = -1
  let sawRoot = false
  let rootClosed = false
  let i = 0
  /**
   * A <style>'s text, gathered and checked as ONE stylesheet when it closes:
   * exactly what's written is what was checked (pieces split by comments or
   * CDATA once each passed alone and joined into an outside reference).
   */
  let styleText: string[] | null = null
  /** A text piece of the stylesheet that XML can't read (a bare &, an unknown entity): it's dropped. */
  let styleBad = false
  /**
   * Text: `cdata` is literal (never decoded); other text is XML, which the
   * browser decodes (&amp; → &) before CSS reads it, so a stylesheet's text
   * is decoded here too: it's checked as the browser will read it.
   */
  const text = (t: string, cdata = false): void => {
    if (skipAt >= 0 || !stack.length) return
    if (stack[stack.length - 1] === 'style') {
      const css = cdata ? t : xmlDecode(t)
      if (css === null) styleBad = true
      else styleText?.push(css)
    } else out.push(cdata ? escapeAttr(t) : escapeText(t))
  }
  const closeStyle = (): void => {
    if (styleText === null) return
    const c = styleBad ? { css: '', changed: true } : safeCss(styleText.join(''))
    if (c.changed) removed.add('outside references in CSS')
    // Exactly the text that was checked, escaped for XML (the browser decodes
    // it back to the same text): nothing removed or changed after the check.
    out.push(escapeAttr(c.css))
    styleText = null
    styleBad = false
  }
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      text(src.slice(i))
      break
    }
    if (lt > i) text(src.slice(i, lt))
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      i = end < 0 ? src.length : end + 3
      continue
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      text(src.slice(lt + 9, end < 0 ? src.length : end), true)
      i = end < 0 ? src.length : end + 3
      continue
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2)
      i = end < 0 ? src.length : end + 2
      continue
    }
    if (src.startsWith('<!', lt)) {
      // DOCTYPE (with an internal subset: entities are never expanded).
      removed.add('DOCTYPE')
      let depth = 0
      let j = lt + 2
      for (; j < src.length; j++) {
        const c = src[j]
        if (c === '[') depth++
        else if (c === ']') depth--
        else if (c === '>' && depth <= 0) break
      }
      i = j + 1
      continue
    }
    // A tag: find its end outside quotes.
    let j = lt + 1
    let quote = ''
    for (; j < src.length; j++) {
      const c = src[j]
      if (quote) {
        if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '>') break
    }
    if (j >= src.length) return null
    const raw = src.slice(lt + 1, j)
    i = j + 1
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim().toLowerCase().replace(/^svg:/, '')
      // Closes the nearest open element of that name (and any left open
      // inside it, e.g. HTML's <img> in a dropped foreignObject).
      const k = stack.lastIndexOf(name)
      if (k < 0) continue
      while (stack.length > k) {
        const at = stack.length - 1
        const open = stack.pop()!
        if (skipAt < 0 || at < skipAt) {
          if (open === 'style') closeStyle()
          out.push(`</${originalCase(open)}>`)
        }
        if (at === skipAt) skipAt = -1
      }
      if (!stack.length) rootClosed = true
      continue
    }
    const m = /^([A-Za-z_][\w.:-]*)([\s\S]*?)(\/?)\s*$/.exec(raw)
    if (!m) return null
    const name = m[1].toLowerCase().replace(/^svg:/, '')
    const selfClose = m[3] === '/'
    if (rootClosed) continue
    if (!sawRoot) {
      if (name !== 'svg') return null
      sawRoot = true
    }
    // Nothing inside a <style> but its text (an element there is dropped).
    const inStyle = skipAt < 0 && stack[stack.length - 1] === 'style'
    if (skipAt >= 0 || !ELEMENTS.has(name) || inStyle) {
      if (skipAt < 0) removed.add(`<${name}>`)
      if (!selfClose) {
        stack.push(name)
        if (skipAt < 0) skipAt = stack.length - 1
      }
      continue
    }
    const attrs = new Map<string, string>()
    const re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))|([^\s=/]+)/g
    let a: RegExpExecArray | null
    while ((a = re.exec(m[2]))) {
      if (a[6]) continue // a bare attribute name: not valid XML, dropped
      // Checked as the browser will read it (decoded); one it can't read is dropped.
      const decoded = xmlDecode(a[3] ?? a[4] ?? a[5] ?? '')
      if (decoded === null) {
        removed.add(`${a[1]}="…"`)
        continue
      }
      attrs.set(a[1], decoded)
    }
    const kept: string[] = []
    for (const [k, v] of attrs) {
      const s = safeAttr(name, k, v, attrs)
      if (s === null) {
        removed.add(k.toLowerCase().startsWith('on') ? 'event handlers' : `${k}="…"`)
        continue
      }
      kept.push(` ${k}="${escapeAttr(s)}"`)
    }
    if (name === 'svg' && !attrs.has('xmlns')) kept.unshift(' xmlns="http://www.w3.org/2000/svg"')
    out.push(`<${originalCase(name)}${kept.join('')}${selfClose ? '/' : ''}>`)
    if (!selfClose) stack.push(name)
    if (!selfClose && name === 'style') styleText = []
    else if (name === 'svg' && stack.length === 0) rootClosed = true
  }
  if (!sawRoot) return null
  // Close anything left open (a cut-off file).
  while (stack.length) {
    const at = stack.length - 1
    const name = stack.pop()!
    if (skipAt < 0 || at < skipAt) {
      if (name === 'style') closeStyle()
      out.push(`</${originalCase(name)}>`)
    }
    if (at === skipAt) skipAt = -1
  }
  return { svg: out.join(''), removed: [...removed] }
}

/** SVG element names are case-sensitive: the lower-cased allow-list back to SVG's spelling. */
const CASED: Record<string, string> = {
  textpath: 'textPath',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
  animatetransform: 'animateTransform',
  animatemotion: 'animateMotion'
}
function originalCase(name: string): string {
  if (CASED[name]) return CASED[name]
  if (name.startsWith('fe') && name.length > 2) {
    const rest = name.slice(2)
    const fe: Record<string, string> = {
      blend: 'Blend',
      colormatrix: 'ColorMatrix',
      componenttransfer: 'ComponentTransfer',
      composite: 'Composite',
      convolvematrix: 'ConvolveMatrix',
      diffuselighting: 'DiffuseLighting',
      displacementmap: 'DisplacementMap',
      distantlight: 'DistantLight',
      dropshadow: 'DropShadow',
      flood: 'Flood',
      funca: 'FuncA',
      funcb: 'FuncB',
      funcg: 'FuncG',
      funcr: 'FuncR',
      gaussianblur: 'GaussianBlur',
      merge: 'Merge',
      mergenode: 'MergeNode',
      morphology: 'Morphology',
      offset: 'Offset',
      pointlight: 'PointLight',
      specularlighting: 'SpecularLighting',
      spotlight: 'SpotLight',
      tile: 'Tile',
      turbulence: 'Turbulence'
    }
    if (fe[rest]) return `fe${fe[rest]}`
  }
  return name
}

/** Bytes of a safe SVG, or null when it isn't one. */
export function safeSvgBytes(bytes: Uint8Array): { bytes: Uint8Array; removed: string[] } | null {
  const r = sanitizeSvg(bytes)
  if (!r) return null
  return {
    bytes: new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n${r.svg}`),
    removed: r.removed
  }
}

/** An SVG file (its type, or its name when an older record has no type). */
export function isSvg(f: { path: string; mime: string }): boolean {
  return f.mime === 'image/svg+xml' || /\.svg$/i.test(f.path)
}

export function isSvgMime(mime: string | undefined): boolean {
  return !!mime && /^image\/svg\+xml\b/i.test(mime)
}

/**
 * An image's bytes as they may leave the app (the phone's view, Save to
 * phone): an SVG cleaned like a PC export, older ones (saved before Phase 7
 * cleaned SVGs) included, since a downloaded file doesn't keep the response's
 * sandbox; null when an SVG can't be read. Other formats as they are.
 */
export function forDownload(bytes: Uint8Array, mime: string): Uint8Array | null {
  if (!isSvgMime(mime)) return bytes
  return safeSvgBytes(bytes)?.bytes ?? null
}

/** The root <svg> tag's text (its attributes), or null. */
function rootTag(svg: string): string | null {
  return /<svg\b[^>]*>/i.exec(svg)?.[0] ?? null
}

/** CSS pixels in each absolute unit an SVG's size can have (96 to the inch). */
const PX: Record<string, number> = {
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16
}

const svgLength = (v: string | undefined): number | null => {
  const m = v ? /^\s*([\d.]+)\s*(px|in|cm|mm|pt|pc)?\s*$/i.exec(v) : null
  const n = m ? Number(m[1]) * PX[(m[2] ?? 'px').toLowerCase()] : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * An SVG's own size (Phase 7b): its width and height in px, else its viewBox;
 * null when it says neither (then it's drawn square).
 */
export function svgSize(svg: string): { width: number; height: number } | null {
  const b = svgBox(svg)
  return b && { width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) }
}

/**
 * The size a saved SVG's pixels are drawn at (SvgShow.pixels), and so what a
 * PNG copy or a mask of it must match (1.14.0): its record's, else (one saved
 * before sizes were kept) its own.
 */
export function svgPixelSize(
  a: { width?: number; height?: number } | undefined,
  svg: string
): { width: number; height: number } {
  return a?.width && a.height
    ? { width: a.width, height: a.height }
    : (svgSize(svg) ?? { width: 1024, height: 1024 })
}

/** The same as svgSize, not rounded: its exact shape (a 2.5 × 3.5 viewBox; 1.14.0). */
export function svgBox(svg: string): { width: number; height: number } | null {
  const tag = rootTag(svg)
  if (!tag) return null
  const attr = (n: string): string | undefined =>
    new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
      .exec(tag)
      ?.slice(1)
      .find((x) => x !== undefined)
  const w = svgLength(attr('width'))
  const h = svgLength(attr('height'))
  const vb = (attr('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  const vw = vb.length === 4 && vb[2] > 0 ? vb[2] : null
  const vh = vb.length === 4 && vb[3] > 0 ? vb[3] : null
  if (w && h) return { width: w, height: h }
  if (vw && vh) {
    if (w) return { width: w, height: (w * vh) / vw }
    if (h) return { width: (h * vw) / vh, height: h }
    return { width: vw, height: vh }
  }
  return null
}

/**
 * What a render draws an SVG from, at any size (Save for print, a conversion,
 * the test draw, its pixels): its own exact shape in CSS pixels (1024 × 1024
 * when it says none, as the app shows it), and its text with a viewBox.
 */
export function toRender(svg: string): { svg: string; box: { width: number; height: number } } {
  const box = svgBox(svg) ?? { width: 1024, height: 1024 }
  return { svg: withViewBox(svg, box), box }
}

/**
 * An SVG to draw at another size than its own: one with no viewBox gets one
 * from its own size (`box`: its width and height), or its shapes would stay
 * as small as they were in a larger, mostly empty picture. For the render
 * only: no file is ever changed.
 */
export function withViewBox(svg: string, box: { width: number; height: number }): string {
  const tag = rootTag(svg)
  if (!tag) return svg
  const has = /\sviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag)
  const n = (has?.[1] ?? has?.[2] ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0) return svg
  // (One a browser can't use goes: two would make the file unreadable.)
  const open = (has ? tag.replace(has[0], '') : tag).replace(
    /^<svg/i,
    (m) => `${m} viewBox="0 0 ${box.width} ${box.height}"`
  )
  const at = svg.indexOf(tag)
  return svg.slice(0, at) + open + svg.slice(at + tag.length)
}

/** The record's fields for an SVG that moves (1.14.0): it can be paused, and starts paused with reduce motion on. */
export function svgMoves(svg: string): { animated?: true; durationMs?: number } {
  const a = svgAnimation(svg)
  return a.animated ? { animated: true, ...(a.durationMs ? { durationMs: a.durationMs } : {}) } : {}
}

const toMs = (n: string, unit: string): number =>
  Number(n) * (unit.toLowerCase() === 'ms' ? 1 : 1000)

/**
 * Does it animate (SMIL elements or CSS @keyframes), and how long is its
 * longest animation (a SMIL `dur`, a CSS animation's length), when it says.
 */
export function svgAnimation(svg: string): { animated: boolean; durationMs: number | null } {
  const animated =
    /<(animate|animatetransform|animatemotion|set)\b/i.test(svg) || /@keyframes\b/i.test(svg)
  let longest = 0
  for (const m of svg.matchAll(/\sdur\s*=\s*["']\s*([\d.]+)\s*(ms|s)\s*["']/gi))
    longest = Math.max(longest, toMs(m[1], m[2]))
  for (const decl of svg.matchAll(/animation(?:-duration)?\s*:\s*([^;}"]+)/gi)) {
    // The first time in a declaration is its length (the second, its delay).
    const t = /(?:^|[\s,])([\d.]+)(ms|s)\b/i.exec(decl[1])
    if (t) longest = Math.max(longest, toMs(t[1], t[2]))
  }
  return { animated, durationMs: animated && longest > 0 ? Math.round(longest) : null }
}
