// Phase 7: SVGs the app saves or exports are cleaned (allow-list, rebuilt
// from tokens): no scripts, handlers, outside references, foreignObject,
// DOCTYPE/entities. What OpenAI makes (static vector art) comes through.

import { describe, expect, it } from 'vitest'
import {
  forDownload,
  safeCss,
  safeSvgBytes,
  sanitizeSvg,
  xmlDecode,
  svgAnimation,
  svgSize,
  withViewBox
} from '../src/main/media/svg-safe'

const clean = (s: string): string => sanitizeSvg(s)!.svg

describe('sanitizeSvg', () => {
  it('keeps ordinary vector art (case of SVG names kept)', () => {
    const src =
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><title>Logo &amp; mark</title><path d="M0 0L10 10" fill="url(#g)" style="stroke:#000"/><text x="1" y="9">Field &amp; Flour</text></svg>'
    const out = clean(src)
    expect(out).toContain('<linearGradient id="g">')
    expect(out).toContain('fill="url(#g)"')
    expect(out).toContain('viewBox="0 0 10 10"')
    expect(out).toContain('Field &amp; Flour')
    expect(out).toContain('style="stroke:#000"')
    expect(sanitizeSvg(src)!.removed).toEqual([])
  })

  it('removes scripts, handlers, foreignObject, iframes and images', () => {
    const out = clean(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><script href="x.js"/><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(1)></div></foreignObject><iframe src="https://evil.example"/><image href="https://evil.example/a.png"/><rect onclick="alert(1)" width="1" height="1"/></svg>'
    )
    expect(out).not.toMatch(/script|onload|onclick|onerror|foreignObject|iframe|image|alert|evil/i)
    expect(out).toContain('<rect width="1" height="1"/>')
  })

  it('removes links out of the file, however they are written', () => {
    const out = clean(
      '<svg><a href="javascript:alert(1)"><circle r="1"/></a><use href="https://evil.example/s.svg#x"/><use xlink:href="data:image/svg+xml;base64,PHN2Zz4="/><use href="#ok"/><rect fill="url(https://evil.example/p.svg#x)" filter="url( &#x6a;avascript:1 )"/><rect style="background:url(&quot;https://evil.example&quot;)"/></svg>'
    )
    expect(out).not.toMatch(/evil|javascript|data:|<a\b/i)
    expect(out).toContain('<use href="#ok"/>')
    // The circle inside the dropped link goes with it.
    expect(out).not.toContain('circle')
  })

  it('encoded schemes and whitespace tricks are caught', () => {
    for (const v of [
      '&#106;avascript:1',
      'java\tscript:1',
      'JaVaScRiPt:1',
      '&#x6A;avascript&colon;1'
    ])
      expect(clean(`<svg><rect mask="${v}"/></svg>`)).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'
      )
  })

  it('no DOCTYPE, entities, comments or processing instructions', () => {
    const out = clean(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///c:/windows/win.ini"><!ENTITY lol "lol">]><!-- hi --><?xml-stylesheet href="https://evil.example/s.css"?><svg><text>&x;&lol;&#65;</text></svg>'
    )
    expect(out).not.toMatch(/DOCTYPE|ENTITY|win\.ini|evil|stylesheet|hi/)
    // Undefined entities are escaped (shown as text), never expanded.
    expect(out).toContain('&amp;x;&amp;lol;&#65;')
  })

  it('CSS: no @import, no url() out of the file, no expressions', () => {
    expect(safeCss('@import url(https://e.example/x.css); .a{fill:red}').css).toBe(' .a{fill:red}')
    expect(safeCss('.a{fill:url(#g)}').css).toBe('.a{fill:url(#g)}')
    expect(safeCss('.a{background:url(https://e.example)}').css).toBe('.a{background:none}')
    expect(safeCss('.a{width:expression(alert(1))}').css).toBe('')
    const out = clean(
      '<svg><style>@import "https://e.example/x.css"; .a{fill:url(https://e.example/p)} </style><style><![CDATA[ .b{fill:#000} ]]></style></svg>'
    )
    expect(out).not.toMatch(/e\.example|@import/)
    expect(out).toContain('.b{fill:#000}')
  })

  it('animations stay (7b) but can’t change a link, a handler or a style', () => {
    const out = clean(
      '<svg><circle r="1"><animate attributeName="r" from="1" to="5" dur="1s" repeatCount="indefinite"/></circle><a2/><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="onclick" values="alert(1)"/></svg>'
    )
    expect(out).toContain(
      '<animate attributeName="r" from="1" to="5" dur="1s" repeatCount="indefinite"/>'
    )
    expect(out).not.toMatch(/javascript|alert|attributeName="href"|attributeName="onclick"/)
  })

  it('only an <svg> root; anything after it is dropped', () => {
    expect(sanitizeSvg('<html><svg/></html>')).toBeNull()
    expect(sanitizeSvg('not xml')).toBeNull()
    expect(clean('<svg><rect/></svg><script>alert(1)</script>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'
    )
    // A cut-off file is closed.
    expect(clean('<svg><g><rect/>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><g><rect/></g></svg>'
    )
  })

  it('CSS escapes, comments and references can’t sneak a load past it (review of PR #14)', () => {
    // Each of these loads e.example in a browser if it survives.
    const sheets = [
      '@\\69mport url(https://e.example/x.css);',
      '\\@import "https://e.example/x.css";',
      '@im\\port "https://e.example/x.css";',
      '.a{background:u\\rl(https://e.example/p.png)}',
      '.a{background:\\75 rl(https://e.example/p.png)}',
      '@im/**/port "https://e.example/x.css";',
      '.a{background:url/**/(https://e.example/p.png)}',
      '.a{background-image:image-set("https://e.example/p.png" 1x)}',
      '.a{background-image:-webkit-image-set("https://e.example/p.png" 1x)}',
      '@font-face{font-family:x;src:url(https://e.example/f.woff)}',
      '.a{background:&#117;rl(https://e.example/p.png)}'
    ]
    for (const css of sheets) {
      const out = clean(`<svg><style>${css}</style><rect style="${css.replace(/"/g, "'")}"/></svg>`)
      expect(out, css).not.toMatch(/e\.example/)
    }
    // Escaped CDATA in a style element too.
    expect(
      clean('<svg><style><![CDATA[ @\\69mport url(https://e.example/x.css); ]]></style></svg>')
    ).not.toMatch(/e\.example|import/)
    // A presentation attribute is CSS: no escapes there either.
    for (const v of ['\\75rl(https://e.example/p.svg#x)', 'u\\rl(https://e.example/p.svg#x)'])
      expect(clean(`<svg><rect fill="${v}" filter="${v}" mask="${v}"/></svg>`), v).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'
      )
    // Ordinary CSS still comes through.
    expect(clean('<svg><style>.a{fill:#123}/* note */</style></svg>')).toContain('.a{fill:#123}')
  })

  it('a stylesheet split across XML pieces is checked as written (third review of PR #14)', () => {
    // Each piece alone looks harmless; joined in the output they'd load e.example.
    const split = [
      '<svg><style>@im<!-- x -->port "https://e.example/x.css";</style></svg>',
      '<svg><style>.a{background:u<!---->rl(https://e.example/p.png)}</style></svg>',
      '<svg><style>@imp<![CDATA[ort "https://e.example/x.css";]]></style></svg>',
      '<svg><style><![CDATA[.a{background:ur]]><![CDATA[l(https://e.example/p.png)}]]></style></svg>',
      '<svg><style>@im<?pi x?>port "https://e.example/x.css";</style></svg>',
      // An element inside <style> is dropped, never kept to split it.
      '<svg><style>@im<desc>z</desc>port "https://e.example/x.css";</style></svg>'
    ]
    for (const svg of split) expect(clean(svg), svg).not.toMatch(/e\.example|@im\s*port/)
    // Written escaped, exactly as checked (never changed after: an & or < in a
    // CSS string once made invalid XML, or was removed; fourth review).
    expect(clean('<svg><style><![CDATA[.a::after{content:"a & b < c"}]]></style></svg>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.a::after{content:&quot;a &amp; b &lt; c&quot;}</style></svg>'
    )
    // Text that XML can't read (a bare &): the stylesheet is dropped.
    expect(clean('<svg><style>.a{fill:#123} & x</style></svg>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><style></style></svg>'
    )
    // The written sheet is one piece of text, checked whole.
    expect(clean('<svg><style>.a{fill:<!-- c -->#123}</style></svg>')).toContain(
      '<style>.a{fill:#123}</style>'
    )
  })

  it('attributes are checked as the browser decodes them (second review of PR #14)', () => {
    const encoded = [
      // A presentation attribute: XML references hide a CSS escape or a url(.
      '<rect fill="&#92;75rl(https://e.example/p.svg#x)"/>',
      '<rect fill="&#x5c;75rl(https://e.example/p.svg#x)"/>',
      '<rect filter="u&#114;l(https://e.example/f.svg#x)"/>',
      '<rect mask="&#117;&#114;&#108;(https://e.example/m.svg#x)"/>',
      '<rect style="background:&#92;75rl(https://e.example/p.png)"/>',
      '<rect style="background:u&#114;l(https://e.example/p.png)"/>',
      // An animation's target or value, encoded.
      '<set attributeName="&#104;ref" to="https://e.example/x.svg#y"/>',
      '<set attributeName="xlink&#58;href" to="https://e.example/x.svg#y"/>',
      '<animate attributeName="fill" to="&#92;75rl(https://e.example/p.svg#x)"/>',
      '<animate attributeName="fill" values="u&#114;l(https://e.example/p.svg#x)"/>',
      '<use href="&#104;ttps://e.example/s.svg#x"/>',
      // A reference XML doesn't know: the attribute is dropped.
      '<rect fill="&colon;url(https://e.example/p.svg#x)"/>'
    ]
    for (const el of encoded) {
      const out = clean(`<svg>${el}</svg>`)
      expect(out, el).not.toMatch(/e\.example|href="h|url\(h/i)
    }
    // A safe value written encoded comes through decoded (and re-escaped).
    expect(clean('<svg><use href="&#35;ok"/><rect fill="&#35;f00" x="1&amp;"/></svg>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="#ok"/><rect fill="#f00" x="1&amp;"/></svg>'
    )
    expect(xmlDecode('a&amp;b&#65;&#x42;')).toBe('a&bAB')
    expect(xmlDecode('a & b')).toBeNull()
    expect(xmlDecode('&nbsp;')).toBeNull()
  })

  it('namespaces are only SVG’s and XLink’s, and no prefixed link can be animated (Phase 8, S7)', () => {
    const out = clean(
      '<svg xmlns="http://evil.example/ns" xmlns:svg="http://www.w3.org/1999/xlink" xmlns:xlink="http://e.example/x"><g id="a"/><use href="#a"><set attributeName="svg:href" to="https://e.example/n.svg#x"/><animate attributeName="fill" to="red"/></use></svg>'
    )
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(out).toContain('xmlns:svg="http://www.w3.org/2000/svg"')
    expect(out).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"')
    expect(out).not.toMatch(/evil|e\.example|svg:href/)
    // A plain animation on the same element still comes through.
    expect(out).toContain('<animate attributeName="fill" to="red"/>')
    // An attribute named like an object property isn't mistaken for a namespace.
    expect(clean('<svg><rect constructor="1" toString="2"/></svg>')).not.toMatch(/function/)
  })

  it('bytes: an XML declaration and UTF-8', () => {
    const r = safeSvgBytes(new TextEncoder().encode('<svg><text>é</text></svg>'))!
    expect(new TextDecoder().decode(r.bytes)).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"><text>é</text></svg>'
    )
  })
})

describe('forDownload (the phone: its view and Save to phone)', () => {
  it('an SVG saved before cleaning goes out cleaned; other images as they are', () => {
    const old = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onload="x()" fill="#3a7"/></svg>'
    )
    const out = new TextDecoder().decode(forDownload(old, 'image/svg+xml')!)
    expect(out).toContain('<rect fill="#3a7"/>')
    expect(out).not.toMatch(/script|onload|alert/)
    expect(forDownload(new TextEncoder().encode('not an svg'), 'image/svg+xml')).toBeNull()
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    expect(forDownload(png, 'image/png')).toBe(png)
  })
})

describe('SVG size and animation (7b)', () => {
  it('size: width and height, else the viewBox (and one of them with it)', () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="300px" height="150">')).toEqual({
      width: 300,
      height: 150
    })
    expect(svgSize("<svg viewBox='0 0 200 100'>")).toEqual({ width: 200, height: 100 })
    expect(svgSize('<svg viewBox="0,0,200,100" width="400">')).toEqual({ width: 400, height: 200 })
    expect(svgSize('<svg width="100%" height="100%" viewBox="0 0 64 32">')).toEqual({
      width: 64,
      height: 32
    })
    expect(svgSize('<svg>')).toBeNull()
    expect(svgSize('<html>')).toBeNull()
  })

  it('animation: SMIL and CSS, and the longest one’s length', () => {
    expect(
      svgAnimation(
        '<svg><circle><animate attributeName="r" dur="1.5s"/></circle><rect><animateTransform dur="800ms"/></rect></svg>'
      )
    ).toEqual({ animated: true, durationMs: 1500 })
    expect(
      svgAnimation(
        '<svg><style>@keyframes s{to{opacity:0}} .a{animation: s 2.5s 1s infinite} .b{animation-duration:400ms}</style></svg>'
      )
    ).toEqual({ animated: true, durationMs: 2500 })
    expect(svgAnimation('<svg><rect/></svg>')).toEqual({ animated: false, durationMs: null })
    expect(svgAnimation('<svg><set attributeName="fill" to="red"/></svg>')).toEqual({
      animated: true,
      durationMs: null
    })
  })

  it('an animated SVG keeps its animation through the sanitizer, and loses what it may not change', () => {
    const out = clean(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>@keyframes spin{to{transform:rotate(360deg)}} g{animation:spin 2s linear infinite}</style><g><rect width="5" height="5"><animate attributeName="x" values="0;5;0" dur="2s" repeatCount="indefinite"/><animate attributeName="href" to="https://evil.example"/><set attributeName="onclick" to="alert(1)"/><animateTransform attributeName="transform" type="rotate" from="0" to="90" dur="1s" onbegin="alert(1)"/></rect></g></svg>'
    )
    expect(out).toContain('@keyframes spin')
    expect(out).toContain(
      '<animate attributeName="x" values="0;5;0" dur="2s" repeatCount="indefinite"'
    )
    expect(out).toContain('<animateTransform attributeName="transform" type="rotate"')
    expect(out).not.toContain('evil.example')
    expect(out).not.toMatch(/onclick|onbegin|alert/)
    expect(svgAnimation(out)).toEqual({ animated: true, durationMs: 2000 })
  })
})

describe('a viewBox for a render', () => {
  const box = { width: 100, height: 50.5 }
  it('is added only where a browser has none it can use', () => {
    const open = (tag: string) => withViewBox(`${tag}<g/></svg>`, box)
    expect(open('<svg width="100" height="50.5">')).toBe(
      '<svg viewBox="0 0 100 50.5" width="100" height="50.5"><g/></svg>'
    )
    for (const has of ['<svg viewBox="0 0 9 9">', '<svg viewBox="-1,-1, 9 9" width="4">'])
      expect(open(has)).toBe(`${has}<g/></svg>`)
    // One it can't use is replaced: never two.
    for (const bad of ['', '0 0 0 9', '0 0 9', 'none'])
      expect(open(`<svg viewBox="${bad}">`)).toBe('<svg viewBox="0 0 100 50.5"><g/></svg>')
    // XML names have one spelling.
    expect(open('<svg viewbox="0 0 9 9">')).toBe(
      '<svg viewBox="0 0 100 50.5" viewbox="0 0 9 9"><g/></svg>'
    )
  })
})

it('an SVG’s size in inches, millimetres… is its size in CSS pixels', () => {
  const size = (w: string, h: string) => svgSize(`<svg width="${w}" height="${h}"/>`)
  expect(size('2in', '3IN')).toEqual({ width: 192, height: 288 })
  expect(size('2.54cm', '25.4mm')).toEqual({ width: 96, height: 96 })
  expect(size('72pt', '6pc')).toEqual({ width: 96, height: 96 })
  expect(size('10px', '20')).toEqual({ width: 10, height: 20 })
  // Sizes that depend on what's around it aren't its own.
  for (const v of ['100%', '10em', 'auto']) expect(size(v, '10')).toBeNull()
})
