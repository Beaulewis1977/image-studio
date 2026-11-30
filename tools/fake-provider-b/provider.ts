// The Fakeco provider: the app's provider interface implemented for the fake
// second provider (tools/fake-provider-b/server.ts). Test-only: loaded by
// tests, and by `--fixtures --fake-providers` for screenshots; the packaged
// app never contains it (electron-builder.yml leaves its chunk out, and
// scripts/check-asar.cjs fails the build if it's there).

import { usage } from '../../src/shared/pricing'
import type { PriceTable } from '../../src/shared/pricing'
import type { ErrorInfo, ModelInfo } from '../../src/shared/providers/types'
import { parseSse } from '../../src/main/net/sse'
import { fileText } from '../../src/main/providers/context-files'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ContextItem,
  type ImageContext,
  type ImageOutcome,
  type ImageRequest,
  type JobHandle,
  type OpContext,
  type Provider,
  type ResultRef,
  type VideoOutcome,
  type VideoRequest
} from '../../src/main/providers/types'

export const FAKECO_ID = 'fakeco'

type Json = Record<string, unknown>

export const FAKECO_MODELS: ModelInfo[] = [
  {
    ref: { provider: FAKECO_ID, model: 'fakeco-chat-1' },
    label: 'Fakeco Chat 1',
    blurb: 'Test chat model (function tools, no image tool)',
    known: true,
    chat: { streaming: true, functionTools: true, imageInput: true },
    priceHint: '$0.50 in · $1 out / 1M tokens'
  },
  {
    ref: { provider: FAKECO_ID, model: 'fakeco-image-pro' },
    label: 'Fakeco Image Pro',
    blurb: 'Test image model: edits, up to 4 references',
    known: true,
    thirdParty: { vendor: 'Fake Labs (test only)', termsUrl: 'https://example.com/terms' },
    image: {
      generate: true,
      edit: true,
      mask: false,
      maxInputImages: 4,
      maxPartialImages: 0,
      style: 'job',
      qualities: [],
      sizes: { presets: ['1:1', '16:9', '9:16'] },
      formats: ['png'],
      backgrounds: ['auto'],
      maxCount: 4,
      extras: [
        {
          id: 'style',
          kind: 'choice',
          label: 'Style',
          choices: [
            { value: 'vivid', label: 'Vivid' },
            { value: 'natural', label: 'Natural' }
          ],
          default: 'vivid'
        }
      ]
    },
    priceHint: '2 credits / megapixel'
  },
  {
    ref: { provider: FAKECO_ID, model: 'fakeco-inpaint' },
    label: 'Fakeco Inpaint',
    blurb: 'Test image model: masked edits, up to 2 images',
    known: true,
    image: {
      generate: true,
      edit: true,
      mask: true,
      maxInputImages: 2,
      maxPartialImages: 0,
      style: 'job',
      qualities: [],
      sizes: { presets: ['1:1'] },
      formats: ['png'],
      backgrounds: ['auto'],
      maxCount: 2,
      extras: []
    },
    priceHint: '$0.01 / image'
  },
  {
    ref: { provider: FAKECO_ID, model: 'fakeco-image-lite' },
    label: 'Fakeco Image Lite',
    blurb: 'Test image model: new images only (no edits)',
    known: true,
    image: {
      generate: true,
      edit: false,
      mask: false,
      maxInputImages: 0,
      maxPartialImages: 0,
      style: 'job',
      qualities: [],
      sizes: { presets: ['1:1'] },
      formats: ['png'],
      backgrounds: ['auto'],
      maxCount: 4,
      extras: []
    },
    priceHint: '$0.004 / image'
  },
  {
    ref: { provider: FAKECO_ID, model: 'fakeco-video-1' },
    label: 'Fakeco Video 1',
    blurb: 'Test video model (image to video too)',
    known: true,
    video: {
      durations: [4, 8],
      resolutions: ['720p'],
      aspectRatios: ['16:9'],
      audio: false,
      imageToVideo: true,
      extras: []
    },
    priceHint: '$0.10 / second'
  }
]

export function fakecoPrices(): PriceTable {
  return {
    provider: FAKECO_ID,
    checked: '2026-11-18',
    sources: ['tools/fake-provider-b/server.ts (test only)'],
    creditUsd: 0.01,
    entries: [
      { model: 'fakeco-chat-1', unit: 'input_token', usd: 0.5, per: 1_000_000 },
      { model: 'fakeco-chat-1', unit: 'output_token', usd: 1, per: 1_000_000 },
      { model: 'fakeco-image-pro', unit: 'megapixel', credits: 2, per: 1 },
      { model: 'fakeco-image-lite', unit: 'image', usd: 0.004, per: 1 },
      { model: 'fakeco-inpaint', unit: 'image', usd: 0.01, per: 1 },
      { model: 'fakeco-video-1', unit: 'second', usd: 0.1, per: 1 }
    ]
  }
}

function errorOf(status: number, body: Json): ErrorInfo {
  const msg = typeof body.problem === 'string' ? body.problem : `Fakeco answered ${status}.`
  if (status === 401 || status === 403)
    return {
      kind: 'invalid_key',
      status,
      title: 'Fakeco refused the key',
      message: msg,
      retryable: false
    }
  if (status === 422 || status === 400)
    return {
      kind: 'bad_request',
      status,
      title: 'Fakeco refused the request',
      message: msg,
      retryable: false
    }
  if (status === 404)
    return {
      kind: 'not_found',
      status,
      title: 'Not found at Fakeco',
      message: msg,
      retryable: false
    }
  return { kind: 'server', status, title: 'Fakeco had a problem', message: msg, retryable: true }
}

export interface FakecoDeps {
  base: string
  key?: string
  fetch?: typeof fetch
}

export class FakecoProvider implements Provider {
  readonly info = {
    id: FAKECO_ID,
    label: 'Fakeco',
    kind: 'aggregator' as const,
    hosts: [] as { origin: string; source: 'fixed' | 'user' }[],
    thirdParty: { vendor: 'Fake Labs (test only)', termsUrl: 'https://example.com/terms' },
    testOnly: true
  }
  private listeners = new Set<() => void>()
  private fetched = Date.now()

  constructor(private readonly d: FakecoDeps) {
    this.info.hosts = [{ origin: new URL(d.base).origin, source: 'fixed' }]
  }

  prices(): PriceTable {
    return fakecoPrices()
  }

  hasKey(): boolean {
    return !!(this.d.key ?? 'fk-ok-0123456789abcdef')
  }

  models(): ModelInfo[] {
    return FAKECO_MODELS
  }

  async refreshModels(): Promise<void> {
    this.fetched = Date.now()
    for (const l of this.listeners) l()
  }

  onModelsChanged(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  modelsError(): undefined {
    return undefined
  }

  refreshing(): boolean {
    return false
  }

  fetchedAt(): number {
    return this.fetched
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<{ status: number; json: Json; res: Response }> {
    const f = this.d.fetch ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a))
    let res: Response
    try {
      res = await f(`${this.d.base}${path}`, {
        method,
        headers: {
          'X-Fakeco-Key': this.d.key ?? 'fk-ok-0123456789abcdef',
          Accept: 'application/json, text/event-stream',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal
      })
    } catch (err) {
      if (signal?.aborted)
        throw new ProviderError(
          { kind: 'cancelled', title: 'Stopped', message: 'The request was stopped.' },
          method === 'POST' ? 'maybe' : 'no'
        )
      throw new ProviderError(
        {
          kind: 'network',
          title: 'Can’t reach Fakeco',
          message: String((err as Error).message),
          retryable: true
        },
        method === 'POST' ? 'maybe' : 'no'
      )
    }
    if (res.headers.get('content-type')?.includes('text/event-stream'))
      return { status: res.status, json: {}, res }
    const text = await res.text()
    let json: Json = {}
    try {
      json = text ? (JSON.parse(text) as Json) : {}
    } catch {
      // not JSON
    }
    if (!res.ok) throw new ProviderError(errorOf(res.status, json), 'no')
    return { status: res.status, json, res }
  }

  readonly estimate = {
    chat: (model: string, chars: number) =>
      usage(
        'chat',
        { provider: FAKECO_ID, model },
        { input_token: Math.ceil(chars / 4), output_token: 400 }
      ),
    image: (model: string, o: { count: number }) =>
      model === 'fakeco-image-pro'
        ? usage('image', { provider: FAKECO_ID, model }, { megapixel: 1.05 * Math.max(1, o.count) })
        : usage('image', { provider: FAKECO_ID, model }, { image: Math.max(1, o.count) }),
    video: (model: string, o: { duration?: number }) =>
      usage('video', { provider: FAKECO_ID, model }, { second: o.duration ?? 4 })
  }

  private async messages(context: ContextItem[]): Promise<Json[]> {
    const out: Json[] = []
    for (const c of context) {
      if (c.role === 'user') {
        // Text files go as text, as every provider sends them (Phase 11); its
        // models don't read PDFs, so none come here.
        const files = await Promise.all(
          (c.files ?? []).filter((f) => f.kind === 'text').map((f) => fileText(f))
        )
        out.push({ who: 'user', text: [c.text, ...files].join('\n\n'), images: c.images.length })
      } else if (c.role === 'assistant')
        out.push({
          who: 'bot',
          text: c.text,
          calls: c.toolCalls.map((t) => ({ id: t.id, tool: t.name, input: t.args }))
        })
      else out.push({ who: 'tool', callId: c.callId, text: c.output, images: c.images.length })
    }
    return out
  }

  readonly chat = {
    run: async (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> => {
      const { res } = await this.call(
        'POST',
        '/chat',
        {
          model: req.model,
          system: req.instructions,
          messages: await this.messages(req.context),
          tools: req.tools.map((t) => ({ name: t.name, schema: t.parameters })),
          ...(req.toolChoice ? { force: req.toolChoice } : {})
        },
        ctx.signal
      )
      const calls: ChatOutcome['toolCalls'] = []
      let lines = usage('chat', { provider: FAKECO_ID, model: req.model }, {})
      if (res.body)
        for await (const e of parseSse(res.body)) {
          const data = JSON.parse(e.data || '{}') as Json
          if (e.event === 'token' && typeof data.t === 'string')
            ctx.emit({ type: 'text', delta: data.t })
          else if (e.event === 'call')
            calls.push({ id: String(data.id), name: String(data.tool), args: data.input ?? null })
          else if (e.event === 'end') {
            const u = (data.usage ?? {}) as Json
            lines = usage(
              'chat',
              { provider: FAKECO_ID, model: req.model },
              { input_token: Number(u.in) || 0, output_token: Number(u.out) || 0 }
            )
          }
        }
      return { status: 'completed', toolCalls: calls, usage: lines }
    }
  }

  private async poll(
    handle: JobHandle,
    ctx: OpContext,
    kind: 'image' | 'video'
  ): Promise<{ results: ResultRef[]; billing: Json }> {
    for (;;) {
      if (ctx.signal.aborted)
        throw new ProviderError(
          { kind: 'cancelled', title: 'Stopped', message: 'The job was stopped.' },
          'maybe'
        )
      const { json } = await this.call('GET', `/jobs/${handle.id}`, undefined, ctx.signal)
      const state = String(json.state ?? '')
      if (state === 'ready') {
        const outputs = Array.isArray(json.outputs) ? (json.outputs as Json[]) : []
        return {
          results: outputs.map((o) => ({
            kind: 'url' as const,
            url: String(o.url),
            mime: typeof o.mime === 'string' ? o.mime : kind === 'video' ? 'video/mp4' : 'image/png'
          })),
          billing: (json.billing ?? {}) as Json
        }
      }
      if (state === 'failed')
        throw new ProviderError(
          {
            kind: 'server',
            title: 'The job failed at Fakeco',
            message: String(json.problem ?? 'It failed.'),
            retryable: true,
            // The job is over at Fakeco: checking it again can't get a result.
            terminal: true
          },
          'maybe'
        )
      if (state === 'cancelled')
        throw new ProviderError(
          { kind: 'cancelled', title: 'Cancelled', message: 'The job was cancelled.' },
          'maybe'
        )
      ctx.onProgress?.(typeof json.progress === 'number' ? json.progress : null)
      await new Promise((r) => setTimeout(r, 15))
    }
  }

  private billingUsage(model: string, kind: 'image' | 'video', b: Json) {
    const ref = { provider: FAKECO_ID, model }
    if (kind === 'video') return usage('video', ref, { second: Number(b.seconds) || 0 })
    if (b.megapixels !== undefined)
      return usage('image', ref, { megapixel: Number(b.megapixels) || 0 })
    return usage('image', ref, { image: Number(b.images) || 0 })
  }

  private async submit(
    kind: 'image' | 'video',
    req: ImageRequest | VideoRequest,
    ctx: OpContext
  ): Promise<JobHandle> {
    const refs = await Promise.all(
      req.inputs.map(async (i) => Buffer.from(await i.load()).toString('base64'))
    )
    const { json } = await this.call(
      'POST',
      '/jobs',
      {
        kind,
        model: req.model,
        prompt: req.prompt,
        count: 'count' in req.options ? req.options.count : 1,
        refs,
        ...('mask' in req && req.mask
          ? { mask: Buffer.from(await req.mask.load()).toString('base64') }
          : {})
      },
      ctx.signal
    )
    const handle: JobHandle = {
      provider: FAKECO_ID,
      op: kind,
      id: String(json.job),
      data: { model: req.model }
    }
    await ctx.onJob(handle)
    return handle
  }

  readonly image = {
    run: async (req: ImageRequest, ctx: ImageContext): Promise<ImageOutcome> => {
      const handle = await this.submit('image', req, ctx)
      const r = await this.poll(handle, ctx, 'image')
      return { results: r.results, usage: this.billingUsage(req.model, 'image', r.billing) }
    },
    resume: async (handle: JobHandle, ctx: ImageContext): Promise<ImageOutcome> => {
      const r = await this.poll(handle, ctx, 'image')
      return {
        results: r.results,
        usage: this.billingUsage(
          String(handle.data?.model ?? 'fakeco-image-pro'),
          'image',
          r.billing
        )
      }
    },
    cancel: async (handle: JobHandle): Promise<void> => {
      await this.call('DELETE', `/jobs/${handle.id}`)
    }
  }

  readonly video = {
    run: async (req: VideoRequest, ctx: OpContext): Promise<VideoOutcome> => {
      const handle = await this.submit('video', req, ctx)
      const r = await this.poll(handle, ctx, 'video')
      return { results: r.results, usage: this.billingUsage(req.model, 'video', r.billing) }
    },
    resume: async (handle: JobHandle, ctx: OpContext): Promise<VideoOutcome> => {
      const r = await this.poll(handle, ctx, 'video')
      return { results: r.results, usage: this.billingUsage('fakeco-video-1', 'video', r.billing) }
    },
    cancel: async (handle: JobHandle): Promise<void> => {
      await this.call('DELETE', `/jobs/${handle.id}`)
    }
  }
}
