// Copy image and Open with Windows, for the image card and the gallery
// (1.10.0: what a large image may and may not do). The file itself is never
// changed.

import type { Asset } from '@shared/entities'
import { isLargeImage, largeSize } from '@shared/edits'

export interface PictureDecoder {
  /** The image decoded (Electron's nativeImage: on the main thread). */
  decode(path: string): { isEmpty(): boolean; toPNG(): Buffer }
  /** Put a PNG on the clipboard. */
  write(png: Buffer): Promise<void>
}

/**
 * Copy image: the picture on the clipboard as a PNG. A large image (over
 * 40 MP) is refused before anything is decoded: on the main thread it would
 * hold the whole app for seconds.
 */
export async function copyAsPicture(a: Asset, d: PictureDecoder): Promise<void> {
  if (isLargeImage(a))
    throw new Error(
      `This image is too large to copy as a picture (${largeSize(a)}). Use Save a copy, Open with Windows or Show in folder.`
    )
  const img = d.decode(a.path)
  if (img.isEmpty())
    throw new Error('This image can’t be copied (the clipboard doesn’t take its format).')
  await d.write(img.toPNG())
}

/**
 * Open with Windows: the file's path, for an image or video only. Never an
 * SVG (a browser would open it, scripts and all) or another kind of file.
 */
export function openableFile(a: Asset): string {
  const svg = a.format.toLowerCase() === 'svg' || /svg/i.test(a.mime ?? '')
  if (svg || (a.media !== undefined && a.media !== 'image' && a.media !== 'video'))
    throw new Error('This file opens in Image Studio only.')
  return a.path
}
