// 1.12.1, item 2: a tool, image or video card never keeps the provider's own
// words (they can quote the prompt): not on the card, not on the phone, not to
// the chat model. The app's own words stay. Fake servers only ($0).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { appError, cardError } from '../src/shared/errors'
import type { ErrorInfo } from '../src/shared/providers/types'
import { toPhone } from '../src/main/phone/scrub'
import { compatError } from '../src/main/providers/compat/errors'
import { classifyAnthropicError } from '../src/main/providers/anthropic/errors'
import { classifyGeminiError, geminiError } from '../src/main/providers/gemini/errors'
import { classifyApiError, classifyResponseError } from '../src/main/providers/openai/errors'
import { ProviderError } from '../src/main/providers/types'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { chatChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const SAID = 'Invalid value near “MY-PRIVATE-PROMPT”.'
const SECRET = 'MY-PRIVATE-PROMPT'
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const card = (m: Message, name: string): ReplyTool =>
  (m.items ?? []).find((i): i is ReplyTool => i.type === 'tool' && i.name === name)!

/** The card has the plain line; the provider's words are nowhere in the item, for the phone either. */
function plain(item: { error?: ErrorInfo }): void {
  expect(item.error).toMatchObject({
    kind: 'bad_request',
    status: 400,
    title: 'The request failed'
  })
  expect(item.error!.message).toMatch(
    /^The provider answered with an error \(bad_request, HTTP 400\)/
  )
  expect(JSON.stringify(item)).not.toContain(SECRET)
  expect(JSON.stringify(toPhone(item, { hide: [] }))).not.toContain(SECRET)
}

describe('every card', () => {
  it('an image tool: its card, and what the chat model is told', async () => {
    h = await chatHarness('fix1121-image')
    const image = h.registry.get('openai')!.image!
    vi.spyOn(image, 'run').mockRejectedValue(
      new ProviderError(classifyApiError(400, { error: { message: SAID } }), 'no')
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat', { appImageTools: true }))
    plain(card(reply(await h.idle(s.id)), 'create_image'))
    const told = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses').at(-1)!
    expect(JSON.stringify(told.body)).toContain('Failed: The request failed.')
    expect(JSON.stringify(told.body)).not.toContain(SECRET)
  })

  it('the app’s own words stay on it', async () => {
    h = await chatHarness('fix1121-own')
    const image = h.registry.get('openai')!.image!
    vi.spyOn(image, 'run').mockRejectedValue(
      new ProviderError(appError('bad_request', 'Too many images', 'It takes 4 images.'), 'no')
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat', { appImageTools: true }))
    expect(card(reply(await h.idle(s.id)), 'create_image').error).toMatchObject({
      title: 'Too many images',
      message: 'It takes 4 images.'
    })
  })

  it('OpenAI’s built-in image tool', async () => {
    h = await chatHarness('fix1121-builtin')
    vi.spyOn(h.registry.get('openai')!.chat!, 'run').mockImplementation(async (_req, ctx) => {
      ctx.emit({
        type: 'image-failed',
        key: 'ig_1',
        error: { ...classifyResponseError({ code: 'invalid_prompt', message: SAID }), status: 400 }
      })
      return { status: 'completed', toolCalls: [], usage: [] }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat'))
    const item = (reply(await h.idle(s.id)).items ?? []).find(
      (i): i is ReplyImage => i.type === 'image'
    )!
    expect(item.status).toBe('failed')
    plain(item)
  })

  it('a clip: refused before Google has it (Direct), and after (its stream says so)', async () => {
    h = await chatHarness('fix1121-clip')
    const refusal = (): ProviderError =>
      new ProviderError(
        classifyGeminiError(400, { error: { code: 'invalid_request', message: SAID } }),
        'no'
      )
    for (const afterHandle of [false, true]) {
      vi.spyOn(h.registry.get('google')!.video!, 'run').mockImplementation(async (_req, ctx) => {
        if (afterHandle)
          await ctx.onJob({ provider: 'google', op: 'video', id: 'v1_x', data: { stored: false } })
        throw refusal()
      })
      const s = h.chat.createSession()
      const user = await h.chat.send(s.id, {
        ...h.draft('A paper boat', {
          chatModel: GEMINI_CHAT,
          imageModel: GEMINI_IMAGE,
          videoModel: GEMINI_VIDEO,
          video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
        }),
        mode: 'direct' as const,
        directVideo: true
      })
      const messages = (): Promise<Message[]> => h!.messages(s.id)
      await until(
        'the clip’s card asks',
        async () => (await messages()).find((m) => m.id === user.id)?.status === 'waiting',
        chatChanged(h.chat, s.id)
      )
      await h.ok(s.id, user.id)
      await until(
        'the clip failed',
        async () => {
          const a = reply(await messages())
          return !!a && card(a, 'create_video')?.status === 'failed'
        },
        chatChanged(h.chat, s.id)
      )
      plain(card(reply(await messages()), 'create_video'))
    }
  })
})

describe('no provider error with its own words goes unmarked', () => {
  const statuses = [
    302,
    400,
    401,
    402,
    403,
    404,
    408,
    409,
    413,
    422,
    429,
    500,
    502,
    503,
    504,
    529,
    undefined
  ]
  /** Its words are only ever in a marked message, and never on a card. */
  const checked = (info: ErrorInfo): void => {
    const { message, ...rest } = info
    expect(JSON.stringify({ ...rest, code: undefined })).not.toContain(SECRET)
    if (message.includes(SECRET)) expect(info.quoted, JSON.stringify(info)).toBe(true)
    const kept = cardError(info)
    expect(JSON.stringify(kept)).not.toContain(SECRET)
    expect(kept).not.toHaveProperty('quoted')
  }

  it('OpenAI', () => {
    const codes = [
      undefined,
      'moderation_blocked',
      'credit_balance_exhausted',
      'project_spend_limit_exceeded',
      'insufficient_quota',
      'slow_down',
      'model_not_found',
      'invalid_prompt',
      'image_too_large',
      'server_error',
      'rate_limit_exceeded',
      SAID
    ]
    for (const code of codes) {
      for (const status of statuses)
        checked(classifyApiError(status ?? 418, { error: { message: SAID, code } }))
      checked(classifyResponseError({ message: SAID, code }))
    }
    expect(classifyApiError(400, { error: { message: SAID } }).quoted).toBe(true)
    // The safety system's refusal is the app's own words: it stays.
    const refused = classifyApiError(400, { error: { message: SAID, code: 'moderation_blocked' } })
    expect(cardError(refused).message).toMatch(/safety system declined/)
  })

  it('Google', () => {
    const codes = [
      undefined,
      ...['safety', 'image_other', 'authentication', 'payment_required', 'permission_denied'],
      ...['model_not_found', 'not_found', 'rate_limit_exceeded', 'quota_exceeded'],
      ...['failed_precondition', 'invalid_request', 'no_image', 'no_video', 'cancelled'],
      ...['service_unavailable', 'deadline_exceeded', SAID]
    ]
    for (const code of codes)
      for (const status of statuses) {
        checked(geminiError(code, SAID, status))
        checked(geminiError(code, `${SAID} It is no longer available.`, status))
        checked(classifyGeminiError(status ?? 418, { error: { code, message: SAID } }))
        checked(classifyGeminiError(status ?? 418, SAID))
      }
  })

  it('Anthropic (1.13.0)', () => {
    const types = [
      undefined,
      ...['invalid_request_error', 'authentication_error', 'billing_error', 'permission_error'],
      ...['not_found_error', 'request_too_large', 'rate_limit_error', 'timeout_error'],
      ...['overloaded_error', 'api_error', SAID]
    ]
    for (const type of types)
      for (const status of statuses)
        for (const code of [undefined, 'enforced_spend_limit_reached', SAID]) {
          const error = { type, message: SAID, details: { error_code: code } }
          checked(classifyAnthropicError(status ?? 418, { error }))
          checked(classifyAnthropicError(status ?? 418, SAID))
        }
  })

  it('a custom endpoint, whatever its error’s shape', () => {
    const bodies = [
      { error: { message: SAID } },
      { error: { message: SAID, code: 'content_filter' } },
      { error: { code: SAID } },
      { error: SAID },
      { message: SAID },
      { detail: SAID },
      { msg: SAID },
      SAID
    ]
    for (const body of bodies)
      for (const status of statuses) checked(compatError('My server', status ?? 418, body))
  })
})
