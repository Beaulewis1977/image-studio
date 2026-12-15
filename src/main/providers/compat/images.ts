// Images from a custom OpenAI-compatible endpoint (Phase 10a):
// `POST {base}/images/generations` with `n: 1` (one image per send) and
// `response_format: "b64_json"`. New images only (no edits or references).
//
// A link that comes back instead is downloaded only when it's on the
// endpoint's own host (already allowed), once, without the key, no redirects,
// size capped; a link anywhere else is refused (approved 2026-11-30: no new
// download hosts). The bytes must be an image (checked by their first bytes).

import { sniffType } from '../../edits/inspect'
import type { DownloadGrants } from '../../core/net-guard'
import { downloadResult } from '../../net/downloader'
import { ProviderError, type ImageContext, type ImageOutcome, type ImageRequest } from '../types'
import type { CompatClient } from './client'
import { estimateImage } from './prices'

type Json = Record<string, unknown>

/** The largest image the app takes from an endpoint (answer or download). */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

const failed = (name: string, message: string): ProviderError =>
  new ProviderError(
    { kind: 'unknown', title: `${name} sent no image`, message, retryable: false },
    // It answered: the image may have been charged.
    'maybe'
  )

export async function runImage(
  client: CompatClient,
  provider: string,
  grants: DownloadGrants,
  req: ImageRequest,
  ctx: ImageContext,
  /** The endpoint still exists (checked again when the link is fetched). */
  live: () => boolean = () => true
): Promise<ImageOutcome> {
  const name = client.name
  if (req.inputs.length || req.mask || req.markup)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'New images only',
        message: `${name}’s image models make new images only (no edits or references).`,
        retryable: false
      },
      'no'
    )
  const size = req.options.size && req.options.size !== 'auto' ? req.options.size : undefined
  const res = await client.request<Json>('POST', '/images/generations', {
    body: {
      model: req.model,
      prompt: req.prompt,
      n: 1,
      response_format: 'b64_json',
      ...(size ? { size } : {})
    },
    signal: ctx.signal,
    timeoutMs: 300_000,
    // base64 of the largest image, and room for the rest.
    maxBytes: Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024 * 1024,
    // The final limits check, the last step before the POST (1.9.1).
    ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
  })
  const item = (Array.isArray(res?.data) ? (res.data[0] as Json | undefined) : undefined) ?? {}
  const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined
  let bytes: Uint8Array
  if (typeof item.b64_json === 'string' && item.b64_json) {
    bytes = Buffer.from(item.b64_json, 'base64')
  } else if (typeof item.url === 'string' && item.url) {
    const own = new URL(client.base).origin
    let url: string
    try {
      // Only on the endpoint's own host (throws for anything else).
      url = grants.grant(item.url, 10 * 60_000, own, live)
    } catch {
      throw failed(
        name,
        `It sent a link on another host (${hostOf(item.url)}), which the app doesn’t download: only links on ${new URL(client.base).host} are.`
      )
    }
    try {
      bytes = (await downloadResult(url, grants, { maxBytes: MAX_IMAGE_BYTES, signal: ctx.signal }))
        .bytes
    } catch (err) {
      throw failed(name, `Its image link couldn’t be downloaded: ${(err as Error).message}`)
    } finally {
      grants.revoke(url)
    }
  } else throw failed(name, 'The answer had no image in it.')
  const mime = sniffType(bytes)
  if (!IMAGE_TYPES.includes(mime))
    throw failed(name, 'What came back isn’t a PNG, JPEG, WebP or GIF.')
  return {
    results: [
      { kind: 'bytes', image: { mime, bytes }, ...(revisedPrompt ? { revisedPrompt } : {}) }
    ],
    // One image at your price per image (an endpoint's own usage numbers aren't read).
    usage: estimateImage(provider, req.model, { ...req.options, count: 1 })
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'an address the app can’t read'
  }
}
