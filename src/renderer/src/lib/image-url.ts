// An image's address for <img>: studio-asset://<id>[/thumb-N] in the PC's
// window; on the phone, /api/image/<id>/<size> on the companion (its service
// worker adds the phone's token in a header: never in the address). No DOM
// here: the gallery grid's math uses it in Node tests too.

import { onPhone } from './platform'

export type ImageSize = 'full' | 'thumb-256' | 'thumb-512'

export function imageUrl(id: string, size: ImageSize = 'full', version?: number | string): string {
  const v = version !== undefined ? `?v=${version}` : ''
  if (onPhone()) return `/api/image/${id}/${size}${v}`
  return size === 'full' ? `studio-asset://${id}${v}` : `studio-asset://${id}/${size}${v}`
}
