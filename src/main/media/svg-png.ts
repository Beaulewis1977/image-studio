// A cleaned SVG as a PNG at an exact size, drawn by the hidden window
// (svg-render.ts) through a file in the app's own temp folder: Save for print,
// and the pixels the window gets in an SVG's place (svg-show.ts).

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CONVERT_TMP } from './convert'
import type { SvgFrameRenderer } from './svg-tiles'

export async function svgToPng(
  render: Pick<SvgFrameRenderer, 'frames'>,
  dataDir: string,
  svg: string,
  width: number,
  height: number
): Promise<Uint8Array> {
  const dir = join(dataDir, CONVERT_TMP, randomUUID())
  await mkdir(dir, { recursive: true })
  try {
    const [png] = await render.frames(svg, width, height, [0], dir, new AbortController().signal)
    return new Uint8Array(await readFile(png))
  } finally {
    // Only the app's own temp folder for this picture.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
