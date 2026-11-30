// Small hand-made files for the Phase 11 tests (no real document needed).

/** A PDF with `pages` plain page objects (or, with objStm, pages that can't be counted). */
export function pdf(pages = 2, o: { objStm?: boolean } = {}): Uint8Array {
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ')
  const body = [
    '%PDF-1.7',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages} >> endobj`,
    ...(o.objStm
      ? [
          `${3 + pages} 0 obj << /Type /ObjStm /N ${pages} /First 10 /Length 0 >> stream\nendstream endobj`
        ]
      : Array.from(
          { length: pages },
          (_, i) => `${3 + i} 0 obj << /Type /Page /Parent 2 0 R >> endobj`
        )),
    '%%EOF'
  ]
  return new Uint8Array(Buffer.from(body.join('\n'), 'latin1'))
}

export const utf8 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'utf8'))

export function utf16le(s: string): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]))
}

export function utf16be(s: string): Uint8Array {
  const le = Buffer.from(s, 'utf16le')
  le.swap16()
  return new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), le]))
}
