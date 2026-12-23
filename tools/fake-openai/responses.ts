// The fake OpenAI server's Responses API and Images API (tests and fixtures
// mode; never the real API, never any cost). Shapes follow the reference as
// checked on 2026-11-18:
//   https://developers.openai.com/api/reference/resources/responses/methods/create
//   https://developers.openai.com/api/reference/resources/responses/streaming-events
//   https://developers.openai.com/api/docs/guides/background
//   https://developers.openai.com/api/reference/resources/images/methods/generate
//
// What it does, so the app's chat paths can be tested end to end:
//  - a short text reply, streamed as output_text deltas;
//  - with the image_generation tool and a prompt that asks for a picture: an
//    image_generation_call with partial previews and a final PNG;
//  - with the app's own create_image / edit_image function tools instead: a
//    function_call, then (after the function_call_output comes back) a text
//    reply;
//  - background mode: the response is kept, GET /responses/{id} returns it
//    (?stream=true&starting_after=N replays the rest), and /cancel stops it.
// Scenarios (x-fake-scenario header or the key's sk-fake-<name>- prefix):
//  drop_mid      the stream is cut after a few events (the response still finishes)
//  moderation_image  the image call fails with moderation_blocked
//  tool_refuse   a 2.6 model in the image tool is refused (400)
//  slow_stream   the stream sends its events slowly (a reply stays under way)
//  slow_usage    as slow_stream, and a cancelled response still reports its usage
//                (OpenAI's cancel example returns "usage": null, as the others do)
//  slow_drop_image as slow_usage, but the cancelled response has no image call
//                and no image usage (the chat's usage only)
//  slow_lost_image as slow_stream, but cancelling fails (500), and reading it back
//                later gives the chat's usage only (no image call, no image usage)
//  slow_job_usage as slow_job, and a cancelled response still reports its usage
//  slow_job      a background response stays in progress for a few checks
//  fail_stream   the stream sends response.failed (server_error)
//  slow_id       as slow_stream, but the response's id (response.created) comes after 400 ms
//  stuck_id      as slow_stream, but the response's id comes after 3 s
//  cancel_down   as slow_stream, but its first 3 cancels fail (500); read back it's in
//                progress 4 times (still running while its cancels fail), and a
//                cancelled response reports its usage
//  cancel_lag    as slow_usage, but after a cancel that works, reading it back still
//                says in progress once (the cancel hasn't taken yet)
//  cancel_done   as slow_stream, but it has already finished at the server: a cancel
//                gets 400 (a finished response can't be cancelled), and reading it
//                back gives the completed response with its usage
//  no_usage      a reply that's done, with "usage": null (part_usage: its output tokens only)
//  slow_queue    as slow_stream, but read back it says queued while the test holds it
//                (responses.queueHold = true) and finishes once released (1.7.2)
//  short_images  an Images stream ends normally after the first image (of several asked for)
//  cut_images    an Images stream sends the first image, then an error event
//  effort_refuse a reasoning effort other than low / medium / high gets a 400 (param reasoning.effort)
//  option_refuse `complexity` gets a 400 on any image model (it always does on GPT-Image 2.5)

import { FREEZE_SVG } from './freeze-svg'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { encodePng } from '../../src/main/fixtures/png'
import { sampleGif } from '../../src/main/fixtures/gif'
import { checkEdit, type EditSeen } from './edits'
import { echoed, isScripted, sampleDrawing, scriptedCalls, stepOf } from '../fake-script'

type Json = Record<string, unknown>

export interface StoredResponse {
  id: string
  events: Json[]
  final: Json
  /** Checks left before a slow background response is done. */
  pendingChecks: number
  cancelled: boolean
  /** Read back, it says queued while the test holds the queue (slow_queue). */
  queues?: boolean
  /** A cancelled response still reports its usage (slow_usage), without its image (slow_drop_image). */
  usageOnCancel?: 'all' | 'chat'
  /** Cancelling fails, and reading it back gives the chat's usage only (slow_lost_image). */
  lostImage?: boolean
  /** Tests only (Phase 12b): the scripted message this reply follows, and its step. */
  script?: { prompt: string; step: number }
  /** Cancels that fail (500) before one works (cancel_down). */
  cancelFails?: number
  /** Read-backs after a cancel that still say in progress (cancel_lag). */
  lagAfterCancel?: number
  /** It has finished at the server: a cancel gets 400 (cancel_done). */
  finishedAlready?: boolean
  /** Lets a held stream go (holdAt): set while it waits. */
  letGo?: () => void
}

export interface ResponsesState {
  stored: Map<string, StoredResponse>
  /** Request bodies the app sent (for tests: what was sent, never a key). */
  bodies: { path: string; body: Json }[]
  counter: number
  /** slow_queue: read back, a response says queued until the test sets this false. */
  queueHold: boolean
  /**
   * While set, a streamed response sends nothing more once it has sent its
   * first text ('text') or started its image call ('image'), until it's
   * cancelled or its connection closes (then it ends): a test's Stop can't
   * land after the reply has finished.
   */
  holdAt: 'text' | 'image' | null
}

export function newResponsesState(): ResponsesState {
  return { stored: new Map(), bodies: [], counter: 0, queueHold: false, holdAt: null }
}

/** The event a hold waits after: the first text, or the start of an image call (the app shows each). */
function holdsAfter(e: Json, at: 'text' | 'image'): boolean {
  if (at === 'text') return e.type === 'response.output_text.delta'
  return (
    e.type === 'response.output_item.added' &&
    ((e.item ?? {}) as Json).type === 'image_generation_call'
  )
}

/** holdAt: after that event, the stream waits until it's cancelled or its connection closes. */
function heldAt(
  at: 'text' | 'image',
  r: StoredResponse,
  res: ServerResponse
): (e: Json) => Promise<void> | undefined {
  return (e) => {
    if (!holdsAfter(e, at)) return undefined
    return new Promise<void>((resolve) => {
      if (r.cancelled || res.destroyed || res.writableEnded) return resolve()
      r.letGo = resolve
      res.once('close', () => resolve())
    })
  }
}

const IMAGE_WORDS =
  /\b(image|picture|draw|photo|paint|illustrat|logo|render|make|create|edit|change|darker|brighter|remove|add)\w*/i

/** A small sample PNG (a gradient whose colors depend on the prompt). */
export function fakePng(seed: string, size = 64, alpha = false): Buffer {
  let h = 0
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  const a: [number, number, number] = [(h >> 16) & 0xff, (h >> 8) & 0xff, h & 0xff]
  const b: [number, number, number] = [255 - a[0], 255 - a[1], 255 - a[2]]
  return encodePng(size, size, (x, y) => {
    const t = (x + y) / (2 * size)
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
      alpha && x < size / 4 ? 0 : 255
    ]
  })
}

function lastUserText(input: unknown): string {
  if (typeof input === 'string') return input
  if (!Array.isArray(input)) return ''
  for (let i = input.length - 1; i >= 0; i--) {
    const it = input[i] as Json
    if (it?.role !== 'user') continue
    if (typeof it.content === 'string') return it.content
    if (Array.isArray(it.content)) {
      const t = (it.content as Json[]).filter(
        (c) => c.type === 'input_text' && typeof c.text === 'string'
      )
      const text = t
        .map((c) => c.text as string)
        .filter((s) => !s.startsWith('[Image '))
        .join(' ')
      if (text.trim()) return text
    }
  }
  return ''
}

function endsWithToolOutput(input: unknown): boolean {
  return (
    Array.isArray(input) &&
    (input[input.length - 1] as Json | undefined)?.type === 'function_call_output'
  )
}

function words(text: string): string[] {
  return text.match(/\S+\s*/g) ?? []
}

/** Build the events (and final response) for one request. */
export function buildResponse(st: ResponsesState, body: Json, scenario: string): StoredResponse {
  const id = `resp_fake${(++st.counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const model = String(body.model ?? 'gpt-6.2-sol')
  const tools = Array.isArray(body.tools) ? (body.tools as Json[]) : []
  const imageTool = tools.find((t) => t.type === 'image_generation')
  const fnNames = tools.filter((t) => t.type === 'function').map((t) => String(t.name))
  const prompt = lastUserText(body.input)
  // The app's own "[Attached: Image 1 = img_…]" line (Phase 14b) isn't the user's words.
  const wantsImage = IMAGE_WORDS.test(prompt.replace(/\[Attached: [^\]]*\]/g, ''))
  const afterTool = endsWithToolOutput(body.input)
  // Tests only (Phase 12b): scripted calls (tools/fake-script.ts). A chained
  // step (previous_response_id, only tool outputs) takes the script of the
  // response it follows, one step on.
  const items = Array.isArray(body.input) ? (body.input as Json[]) : []
  const lastUser = items.map((it) => it?.role === 'user').lastIndexOf(true)
  const prev =
    lastUser < 0 && typeof body.previous_response_id === 'string'
      ? st.stored.get(body.previous_response_id)
      : undefined
  const script = prev?.script
    ? { prompt: prev.script.prompt, step: prev.script.step + 1 }
    : isScripted(prompt)
      ? {
          prompt,
          step: stepOf(items.slice(lastUser + 1), (it) => it.type === 'function_call_output')
        }
      : undefined
  const scripted = script
    ? scriptedCalls(script.prompt, script.step, fnNames)
    : wantsImage && !afterTool
      ? sampleDrawing(JSON.stringify(body.input), fnNames)
      : []
  // Skills (Phase 14a, tests only): a message with "skill:<name>" reads that
  // skill with load_skill first (when it's offered) and makes the image in the
  // next step; with "samestep" it does both in one step (the case the app
  // refuses on its own tools' path, and records on the built-in tool's).
  const lastInput = Array.isArray(body.input)
    ? (body.input[body.input.length - 1] as Json | undefined)
    : undefined
  const rawOutput = lastInput?.output
  const lastOutput =
    typeof rawOutput === 'string'
      ? rawOutput
      : Array.isArray(rawOutput)
        ? (rawOutput as Json[]).map((x) => String(x.text ?? '')).join(' ')
        : ''
  const afterSkill =
    afterTool && (/^Skill "/.test(lastOutput) || /read the skill first/.test(lastOutput))
  const skillName = /\bskill:([a-z0-9-]+)/.exec(prompt)?.[1]
  const sameStep = /\bsamestep\b/.test(prompt)
  const fileName = /\bname:(\S+)/.exec(prompt)?.[1]
  const readSkill = !!skillName && fnNames.includes('load_skill') && !afterTool
  // Tests only (1.8.3): with "retry", a refusal because the limits changed
  // is answered by calling the image tool again (the case the app stops); and
  // (1.9.2) so is a failed image ("Failed: …"), which may have been charged.
  const afterRefusal =
    afterTool && /\bretry\b/.test(prompt) && /limits changed|^Failed:/i.test(lastOutput)
  // After the skill was read (or the image call waited for it), the image is made.
  const imageNow =
    !script &&
    ((wantsImage && !afterTool && (!readSkill || sameStep)) || afterSkill || afterRefusal)
  const events: Json[] = []
  let seq = 0
  const ev = (type: string, rest: Json = {}): void => {
    events.push({ type, sequence_number: seq++, ...rest })
  }
  const base: Json = {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model,
    status: 'in_progress',
    background: !!body.background,
    store: body.store !== false,
    output: []
  }
  ev('response.created', { response: { ...base } })
  ev('response.in_progress', { response: { ...base } })
  const output: Json[] = []
  let outIndex = 0
  // The prompt helper (Phase 14b, tests and fixtures only): one prompt and a Settings line.
  const helper = JSON.stringify(body.input ?? '').includes('You write one image prompt')
  const text = script
    ? scripted.length
      ? 'Looking.'
      : 'Done reading.'
    : helper
      ? `A cheerful cartoon ${prompt.replace(/\[Attached: [^\]]*\]/g, '').trim() || 'frog'}: thick white outline, flat bright colours, centred, no text.\nSettings: Background → Transparent, Format → PNG`
      : afterTool
        ? 'Done — here it is. Want any changes?'
        : wantsImage
          ? `Sure, here’s ${prompt.length > 60 ? 'your image' : `“${prompt.trim()}”`}.`
          : `You said: ${prompt.trim() || 'nothing'}. How can I help with images today?`
  // The message.
  const msgId = `msg_fake${seq}`
  ev('response.output_item.added', {
    output_index: outIndex,
    item: { type: 'message', id: msgId, role: 'assistant', status: 'in_progress', content: [] }
  })
  ev('response.content_part.added', {
    item_id: msgId,
    output_index: outIndex,
    content_index: 0,
    part: { type: 'output_text', text: '' }
  })
  for (const w of words(text))
    ev('response.output_text.delta', {
      item_id: msgId,
      output_index: outIndex,
      content_index: 0,
      delta: w
    })
  ev('response.output_text.done', {
    item_id: msgId,
    output_index: outIndex,
    content_index: 0,
    text
  })
  const message = {
    type: 'message',
    id: msgId,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }]
  }
  ev('response.output_item.done', { output_index: outIndex, item: message })
  output.push(message)
  outIndex++
  let imageOutputTokens = 0
  if (imageTool && imageNow) {
    const igId = `ig_fake${seq}${Math.random().toString(36).slice(2, 6)}`
    const fmt = String(imageTool.output_format ?? 'png')
    ev('response.output_item.added', {
      output_index: outIndex,
      item: { type: 'image_generation_call', id: igId, status: 'in_progress' }
    })
    ev('response.image_generation_call.in_progress', { item_id: igId, output_index: outIndex })
    ev('response.image_generation_call.generating', { item_id: igId, output_index: outIndex })
    const partials = Math.min(3, Number(imageTool.partial_images ?? 0) || 0)
    for (let i = 0; i < partials; i++)
      ev('response.image_generation_call.partial_image', {
        item_id: igId,
        output_index: outIndex,
        partial_image_index: i,
        partial_image_b64: fakePng(`${prompt}#${i}`, 16).toString('base64'),
        output_format: fmt
      })
    if (scenario === 'moderation_image') {
      const failed = {
        type: 'image_generation_call',
        id: igId,
        status: 'failed',
        result: null,
        error: {
          code: 'moderation_blocked',
          message: 'Your request was rejected by the safety system.',
          moderation_details: { moderation_stage: 'input', categories: ['violence'] }
        }
      }
      ev('response.output_item.done', { output_index: outIndex, item: failed })
      output.push(failed)
    } else {
      const item = {
        type: 'image_generation_call',
        id: igId,
        status: 'completed',
        result: fakePng(prompt, 64, imageTool.background === 'transparent').toString('base64'),
        revised_prompt: `A detailed image of ${prompt.trim()}, soft light`,
        // Like the real tool: "edit" when it changed an earlier image.
        action: /\b(edit|change|darker|brighter|remove|same)\b/i.test(prompt) ? 'edit' : 'generate',
        output_format: fmt,
        size: String(imageTool.size ?? '1024x1024'),
        quality: String(imageTool.quality ?? 'medium'),
        background: String(imageTool.background ?? 'opaque')
      }
      ev('response.image_generation_call.completed', { item_id: igId, output_index: outIndex })
      ev('response.output_item.done', { output_index: outIndex, item })
      output.push(item)
      imageOutputTokens = 1056 + partials * 100
    }
    outIndex++
  }
  // tool_choice { type: 'function', name } makes the model call that function.
  const forced =
    body.tool_choice && typeof body.tool_choice === 'object'
      ? String((body.tool_choice as Json).name ?? '')
      : ''
  const wantsEdit =
    forced === 'edit_image' || /\b(edit|change|darker|brighter|remove|same)\b/i.test(prompt)
  // The image the user attached to edit, when the message says so.
  const target = /= (img_\d+) \(the image to edit/.exec(prompt)?.[1] ?? 'img_1'
  const fn =
    imageNow || (!afterTool && !!forced)
      ? wantsEdit && fnNames.includes('edit_image')
        ? 'edit_image'
        : fnNames.includes('create_image')
          ? 'create_image'
          : null
      : null
  if (fn && !imageTool) {
    // Tests only (1.8.3): "pair" makes two calls in one step.
    const calls = /\bpair\b/.test(prompt) && !afterTool ? 2 : 1
    for (let k = 0; k < calls; k++) {
      const callId = `call_fake${seq}${Math.random().toString(36).slice(2, 6)}`
      const fcId = `fc_fake${seq}`
      const args = JSON.stringify(
        fn === 'edit_image'
          ? { prompt: `Edit: ${prompt.trim()}`, image_ids: [target] }
          : {
              prompt: `A detailed image of ${prompt.trim()}`,
              count: null,
              // Phase 14a (tests only): a file name when the message gives one ("name:<x>").
              ...(fileName ? { name: fileName } : {})
            }
      )
      ev('response.output_item.added', {
        output_index: outIndex,
        item: {
          type: 'function_call',
          id: fcId,
          call_id: callId,
          name: fn,
          arguments: '',
          status: 'in_progress'
        }
      })
      ev('response.function_call_arguments.delta', {
        item_id: fcId,
        output_index: outIndex,
        delta: args
      })
      ev('response.function_call_arguments.done', {
        item_id: fcId,
        output_index: outIndex,
        arguments: args
      })
      const item = {
        type: 'function_call',
        id: fcId,
        call_id: callId,
        name: fn,
        arguments: args,
        status: 'completed'
      }
      ev('response.output_item.done', { output_index: outIndex, item })
      output.push(item)
      if (k + 1 < calls) outIndex++
    }
  }
  if (readSkill) {
    const item = {
      type: 'function_call',
      id: `fc_skill${seq}`,
      call_id: `call_skill${seq}${Math.random().toString(36).slice(2, 6)}`,
      name: 'load_skill',
      arguments: JSON.stringify({ name: skillName }),
      status: 'completed'
    }
    ev('response.output_item.added', {
      output_index: outIndex,
      item: { ...item, arguments: '', status: 'in_progress' }
    })
    ev('response.output_item.done', { output_index: outIndex, item })
    output.push(item)
    outIndex++
  }
  // The test-only fake tool (Step 0, tests/fake-tool.ts): offered as a
  // function next to anything else (the built-in image tool too), it's called
  // when the message says "note". Never offered outside its tests.
  if (fnNames.includes('fake_note') && !afterTool && /\bnote\b/i.test(prompt)) {
    const callId = `call_note${seq}${Math.random().toString(36).slice(2, 6)}`
    const item = {
      type: 'function_call',
      id: `fc_note${seq}`,
      call_id: callId,
      name: 'fake_note',
      arguments: JSON.stringify({ text: prompt.trim().slice(0, 200) }),
      status: 'completed'
    }
    ev('response.output_item.added', {
      output_index: outIndex,
      item: { ...item, arguments: '', status: 'in_progress' }
    })
    ev('response.output_item.done', { output_index: outIndex, item })
    output.push(item)
  }
  // convert_media (Phase 7b), when the message says "convert": the arguments a
  // strict-mode model can send. Every setting the message doesn't name is null
  // where the schema allows null, and otherwise the first value it lists
  // (strict mode makes the model pick one: real-data re-check of PR #20).
  if (fnNames.includes('convert_media') && !afterTool && /\bconvert\b/i.test(prompt)) {
    const tool = ((body.tools as Json[] | undefined) ?? []).find((t) => t.name === 'convert_media')
    const props = ((tool?.parameters as Json | undefined)?.properties ?? {}) as Record<string, Json>
    const rotate = /\brotate\D{0,3}(90|180|270)/i.exec(prompt)?.[1]
    const named: Json = {
      image_ids: [target],
      what: 'convert',
      format: /\bmp4\b/i.test(prompt) ? 'mp4' : /\bwebm\b/i.test(prompt) ? 'webm-vp9' : 'gif',
      ...(rotate ? { rotate: Number(rotate) } : {})
    }
    const args: Json = {}
    for (const [k, s] of Object.entries(props)) {
      if (k in named) {
        args[k] = named[k]
        continue
      }
      const types = Array.isArray(s.type) ? s.type : [s.type]
      const list = Array.isArray(s.enum) ? (s.enum as unknown[]) : null
      const nullOk = types.includes('null') && (!list || list.includes(null))
      args[k] = nullOk ? null : list ? list[0] : types.includes('string') ? '' : 0
    }
    const item = {
      type: 'function_call',
      id: `fc_conv${seq}`,
      call_id: `call_conv${seq}${Math.random().toString(36).slice(2, 6)}`,
      name: 'convert_media',
      arguments: JSON.stringify(args),
      status: 'completed'
    }
    ev('response.output_item.added', {
      output_index: outIndex,
      item: { ...item, arguments: '', status: 'in_progress' }
    })
    ev('response.output_item.done', { output_index: outIndex, item })
    output.push(item)
  }
  // Tests only (Phase 12b): the scripted calls for this step.
  for (const [k, c] of scripted.entries()) {
    const item = {
      type: 'function_call',
      id: `fc_script${seq}_${k}`,
      call_id: `call_script${seq}_${k}${Math.random().toString(36).slice(2, 6)}`,
      name: c.name,
      arguments: JSON.stringify(c.args),
      status: 'completed'
    }
    // Its place in the output (the items before it, whatever they were).
    const at = output.length
    ev('response.output_item.added', {
      output_index: at,
      item: { ...item, arguments: '', status: 'in_progress' }
    })
    ev('response.output_item.done', { output_index: at, item })
    output.push(item)
  }
  // A chain is billed whole, as OpenAI does: what it continues counts as input again.
  const before = (
    typeof body.previous_response_id === 'string'
      ? st.stored.get(body.previous_response_id)?.final.usage
      : undefined
  ) as { input_tokens: number; output_tokens: number } | undefined
  const inputTokens =
    Math.ceil(JSON.stringify(body.input ?? '').length / 4) +
    (before ? before.input_tokens + before.output_tokens : 0)
  const final: Json = {
    ...base,
    status: 'completed',
    output,
    usage: {
      input_tokens: inputTokens,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: Math.ceil(text.length / 4) + 40,
      output_tokens_details: { reasoning_tokens: 32 },
      total_tokens: inputTokens + Math.ceil(text.length / 4) + 40
    },
    ...(imageOutputTokens
      ? {
          tool_usage: {
            image_gen: {
              input_tokens: 60,
              input_tokens_details: { image_tokens: 0, text_tokens: 60 },
              output_tokens: imageOutputTokens,
              total_tokens: 60 + imageOutputTokens
            }
          }
        }
      : {})
  }
  if (scenario === 'no_usage') final.usage = null
  if (scenario === 'part_usage') {
    const { input_tokens: _in, total_tokens: _total, ...part } = final.usage as Json
    final.usage = part
  }
  if (scenario === 'fail_stream') {
    events.splice(4)
    const failed = {
      ...base,
      status: 'failed',
      error: { code: 'server_error', message: 'The server had an error.' }
    }
    events.push({ type: 'response.failed', sequence_number: 4, response: failed })
    return { id, events, final: failed, pendingChecks: 0, cancelled: false }
  }
  ev('response.completed', { response: final })
  return {
    id,
    events,
    final,
    pendingChecks:
      scenario === 'slow_job' || scenario === 'slow_job_usage'
        ? 3
        : scenario === 'cancel_down'
          ? 4
          : 0,
    cancelled: false,
    ...(script ? { script } : {}),
    ...(scenario === 'cancel_down' ? { cancelFails: 3 } : {}),
    ...(scenario === 'cancel_lag' ? { lagAfterCancel: 1 } : {}),
    ...(scenario === 'cancel_done' ? { finishedAlready: true } : {}),
    ...(scenario === 'slow_usage' ||
    scenario === 'slow_job_usage' ||
    scenario === 'cancel_down' ||
    scenario === 'cancel_lag'
      ? { usageOnCancel: 'all' as const }
      : scenario === 'slow_drop_image' || scenario === 'slow_lost_image'
        ? { usageOnCancel: 'chat' as const }
        : {}),
    ...(scenario === 'slow_lost_image' ? { lostImage: true } : {}),
    ...(scenario === 'slow_queue' ? { queues: true } : {})
  }
}

/** A cancelled response as OpenAI returns it (the cancel reference's example: "usage": null). */
function cancelledBody(r: StoredResponse): Json {
  if (!r.usageOnCancel) return { ...r.final, status: 'cancelled', usage: null }
  if (r.usageOnCancel === 'all') return { ...r.final, status: 'cancelled' }
  const { tool_usage: _image, ...rest } = r.final
  const output = Array.isArray(rest.output) ? (rest.output as Json[]) : []
  return {
    ...rest,
    status: 'cancelled',
    output: output.filter((i) => i.type !== 'image_generation_call')
  }
}

function sse(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'x-request-id': `req_fake${Date.now()}`
  })
}

async function writeEvents(
  res: ServerResponse,
  events: Json[],
  dropAfter?: number,
  delayMs = 2,
  firstDelayMs = 0,
  /** After an event: a wait before the next (holdAt); once it's over the stream ends. */
  hold?: (e: Json) => Promise<void> | undefined
): Promise<void> {
  // A keep-alive first (the app must skip it).
  res.write(`event: keepalive\ndata: {"type":"keepalive","sequence_number":-1}\n\n`)
  if (firstDelayMs) await new Promise((r) => setTimeout(r, firstDelayMs))
  let n = 0
  for (const e of events) {
    if (dropAfter !== undefined && n >= dropAfter) {
      res.socket?.destroy()
      return
    }
    res.write(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`)
    n++
    const held = hold?.(e)
    if (held) {
      await held
      if (!res.destroyed && !res.writableEnded) res.end()
      return
    }
    await new Promise((r) => setTimeout(r, delayMs))
  }
  res.end()
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    'x-request-id': `req_fake${Date.now()}`
  })
  res.end(text)
}

function apiErr(
  message: string,
  type: string,
  code: string | null,
  param: string | null = null
): Json {
  return { error: { message, type, code, param } }
}

/** Handle /v1/responses…; returns false when the path isn't one of these. */
export async function handleResponses(
  st: ResponsesState,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  body: Json | null,
  scenario: string
): Promise<boolean> {
  if (req.method === 'POST' && url.pathname === '/v1/responses') {
    const b = body ?? {}
    st.bodies.push({ path: url.pathname, body: b })
    const tool = (Array.isArray(b.tools) ? (b.tools as Json[]) : []).find(
      (t) => t.type === 'image_generation'
    )
    const effort = (b.reasoning as Json | undefined)?.effort
    // input_file as the file-inputs guide shows it (Phase 11): a filename and
    // a PDF as a base64 data URL; anything else is refused, as a check.
    const files = (Array.isArray(b.input) ? (b.input as Json[]) : []).flatMap((m) =>
      Array.isArray(m.content) ? (m.content as Json[]).filter((c) => c.type === 'input_file') : []
    )
    const badFile = files.find(
      (f) =>
        typeof f.filename !== 'string' ||
        !f.filename ||
        !String(f.file_data ?? '').startsWith('data:application/pdf;base64,')
    )
    if (badFile) {
      json(
        res,
        400,
        apiErr('Invalid input_file.', 'invalid_request_error', 'invalid_value', 'input')
      )
      return true
    }
    // Tests only (Phase 12b): an error that quotes what the request held.
    const echo = echoed(b.input)
    if (echo) {
      json(res, 400, apiErr(`Invalid input near “${echo}”.`, 'invalid_request_error', null))
      return true
    }
    if (
      scenario === 'effort_refuse' &&
      typeof effort === 'string' &&
      !['low', 'medium', 'high'].includes(effort)
    ) {
      json(
        res,
        400,
        apiErr(
          `Unsupported value: '${effort}' is not supported with the '${String(b.model)}' model.`,
          'invalid_request_error',
          'unsupported_value',
          'reasoning.effort'
        )
      )
      return true
    }
    if (
      tool &&
      tool.complexity !== undefined &&
      (scenario === 'option_refuse' || /^gpt-image-2\.5/.test(String(tool.model ?? '')))
    ) {
      json(
        res,
        400,
        apiErr(
          `Complexity '${String(tool.complexity)}' is not supported for this image model.`,
          'invalid_request_error',
          'invalid_value',
          'tools[0].complexity'
        )
      )
      return true
    }
    if (scenario === 'tool_refuse' && tool && /^gpt-image-2\.6/.test(String(tool.model ?? ''))) {
      json(
        res,
        400,
        apiErr(
          `The image_generation tool does not support model '${String(tool.model)}' yet.`,
          'invalid_request_error',
          'invalid_value',
          'tools[0].model'
        )
      )
      return true
    }
    const r = buildResponse(st, b, scenario)
    if (b.store !== false || b.background) st.stored.set(r.id, r)
    if (b.stream) {
      sse(res)
      await writeEvents(
        res,
        r.events,
        scenario === 'drop_mid' ? 6 : undefined,
        [
          'slow_stream',
          'slow_queue',
          'slow_usage',
          'slow_drop_image',
          'slow_lost_image',
          'slow_id',
          'stuck_id',
          'cancel_down',
          'cancel_lag',
          'cancel_done'
        ].includes(scenario)
          ? 60
          : 2,
        scenario === 'slow_id' ? 400 : scenario === 'stuck_id' ? 3_000 : 0,
        st.holdAt ? heldAt(st.holdAt, r, res) : undefined
      )
    } else json(res, 200, r.final)
    return true
  }
  const m = /^\/v1\/responses\/(resp_[A-Za-z0-9_-]+)(\/cancel)?$/.exec(url.pathname)
  if (!m) return false
  const r = st.stored.get(m[1])
  if (!r) {
    json(res, 404, apiErr(`No response found with id '${m[1]}'.`, 'invalid_request_error', null))
    return true
  }
  if (m[2]) {
    if (req.method !== 'POST') return false
    if (r.finishedAlready) {
      json(
        res,
        400,
        apiErr(
          'This response has already finished and can’t be cancelled.',
          'invalid_request_error',
          null
        )
      )
      return true
    }
    if (r.lostImage || (r.cancelFails ?? 0) > 0) {
      if (r.cancelFails) r.cancelFails--
      json(res, 500, apiErr('The server had an error.', 'server_error', null))
      return true
    }
    r.cancelled = true
    r.letGo?.()
    json(res, 200, cancelledBody(r))
    return true
  }
  if (req.method !== 'GET') return false
  if (r.cancelled && (r.lagAfterCancel ?? 0) > 0) {
    r.lagAfterCancel!--
    json(res, 200, { ...r.final, status: 'in_progress', output: [], usage: null })
    return true
  }
  if (r.cancelled || (r.lostImage && url.searchParams.get('stream') !== 'true')) {
    json(res, 200, cancelledBody(r))
    return true
  }
  if (r.queues && st.queueHold && url.searchParams.get('stream') !== 'true') {
    json(res, 200, { ...r.final, status: 'queued', output: [], usage: null })
    return true
  }
  if (r.pendingChecks > 0) {
    r.pendingChecks--
    json(res, 200, { ...r.final, status: 'in_progress', output: [] })
    return true
  }
  if (url.searchParams.get('stream') === 'true') {
    const after = Number(url.searchParams.get('starting_after') ?? '-1')
    sse(res)
    await writeEvents(
      res,
      r.events.filter((e) => Number(e.sequence_number) > after)
    )
    return true
  }
  json(res, 200, r.final)
  return true
}

/** Why the fake refuses a GIF request (like the API would), or null. */
function gifRefusal(
  b: Json,
  gif: boolean,
  scenario: string
): { status: number; message: string; type: string; code: string; param: string } | null {
  const bad = (message: string, param: string, code = 'invalid_value') => ({
    status: 400,
    message,
    type: 'invalid_request_error',
    code,
    param
  })
  if (!gif) {
    if (b.frame_count !== undefined)
      return bad('frame_count is only supported with output_format=gif.', 'frame_count')
    if (b.frame_duration_ms !== undefined)
      return bad('frame_duration_ms is only supported with output_format=gif.', 'frame_duration_ms')
    return null
  }
  if (!/^gpt-image-2\.6/.test(String(b.model ?? '')))
    return bad('GIF output is not supported for this model.', 'output_format')
  if (b.stream) return bad('GIF output does not support streaming.', 'stream')
  if (b.mask) return bad('GIF output does not support masks.', 'mask')
  if (b.output_compression !== undefined)
    return bad('GIF output does not support output_compression.', 'output_compression')
  const fc = b.frame_count
  if (fc !== undefined && (!Number.isInteger(fc) || Number(fc) < 2 || Number(fc) > 16))
    return bad('frame_count must be between 2 and 16.', 'frame_count')
  const fd = b.frame_duration_ms
  if (fd !== undefined && (!Number.isInteger(fd) || Number(fd) < 20 || Number(fd) > 2000))
    return bad('frame_duration_ms must be between 20 and 2000.', 'frame_duration_ms')
  if (scenario === 'gif_no_access')
    return {
      status: 403,
      message: 'Your organization does not have access to the GIF preview for this model.',
      type: 'invalid_request_error',
      code: 'model_feature_not_available',
      param: 'output_format'
    }
  if (scenario === 'gif_too_big')
    return bad(
      'The requested GIF exceeds the total request pixel budget. Reduce frame_count, the frame size or n.',
      'frame_count'
    )
  return null
}

/** Handle /v1/images/generations and /v1/images/edits; false for other paths. */
export async function handleImages(
  st: ResponsesState,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  body: Json | null,
  scenario = 'ok'
): Promise<boolean> {
  const gen = url.pathname === '/v1/images/generations'
  const edit = url.pathname === '/v1/images/edits'
  if (req.method !== 'POST' || (!gen && !edit)) return false
  const b = body ?? {}
  let seen: EditSeen | undefined
  const checked = edit ? checkEdit(b) : undefined
  if (checked && 'seen' in checked) seen = checked.seen
  st.bodies.push({
    path: url.pathname,
    body: {
      ...b,
      images: Array.isArray(b.images) ? `[${(b.images as unknown[]).length} images]` : undefined,
      mask: b.mask ? '[mask]' : undefined,
      markup: b.markup ? '[markup]' : undefined,
      ...(seen ? { edit: seen } : {})
    }
  })
  if (checked && 'problem' in checked) {
    json(
      res,
      400,
      apiErr(
        checked.problem.message,
        'invalid_request_error',
        checked.problem.code,
        checked.problem.param
      )
    )
    return true
  }
  if (edit && (!Array.isArray(b.images) || !b.images.length)) {
    json(
      res,
      400,
      apiErr(
        'An image is required for edits.',
        'invalid_request_error',
        'missing_required_parameter',
        'images'
      )
    )
    return true
  }
  if (
    b.complexity !== undefined &&
    (scenario === 'option_refuse' || /^gpt-image-2\.5/.test(String(b.model ?? '')))
  ) {
    json(
      res,
      400,
      apiErr(
        `Complexity '${String(b.complexity)}' is not supported for this image model.`,
        'invalid_request_error',
        'invalid_value',
        'complexity'
      )
    )
    return true
  }
  const n = Math.max(1, Math.min(10, Number(b.n ?? 1) || 1))
  const prompt = String(b.prompt ?? '')
  const fmt = String(b.output_format ?? 'png')
  // Animated GIF (the Images reference, 2026-11-21): 2.6 only, frame fields
  // only with GIF, no streaming; the preview may not be on the account.
  const gif = fmt === 'gif'
  const gifProblem = gifRefusal(b, gif, scenario)
  if (gifProblem) {
    json(
      res,
      gifProblem.status,
      apiErr(gifProblem.message, gifProblem.type, gifProblem.code, gifProblem.param)
    )
    return true
  }
  const frames = gif ? Number(b.frame_count ?? 9) : 1
  const inTokens = edit ? (seen?.imageTokens ?? 1000) : 0
  const outTokens = 1056 * frames * n
  const usage = {
    input_tokens: 40 + inTokens,
    input_tokens_details: { text_tokens: 40, image_tokens: inTokens },
    output_tokens: outTokens,
    output_tokens_details: { image_tokens: outTokens, text_tokens: 0 },
    total_tokens: 40 + outTokens + inTokens
  }
  // SVG (the Images reference, 2026-11-21): svg.model only with "SVG model
  // selection" (the svg_no_selection scenario refuses it); the author's
  // tokens come as svg_usage. The fake's SVG carries a script and a handler
  // on purpose: the app must clean them out before saving.
  const svg = fmt === 'svg'
  const author = (b.svg as { model?: string } | undefined)?.model
  if (svg && author && scenario === 'svg_no_selection') {
    json(
      res,
      400,
      apiErr(
        'SVG model selection is not enabled for this project.',
        'invalid_request_error',
        'invalid_value',
        'svg.model'
      )
    )
    return true
  }
  const images = Array.from({ length: n }, (_, i) =>
    (gif
      ? sampleGif(`${prompt}#${i}`, frames, Number(b.frame_duration_ms ?? 200))
      : svg
        ? Buffer.from(
            // svg_heavy: the SVG that froze the drawing engine (1.14.0).
            scenario === 'svg_heavy'
              ? FREEZE_SVG
              : `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onload="alert(1)"><script>alert(1)</script><rect width="64" height="64" fill="#3a7"/><text x="4" y="36">${prompt.replace(/[<&]/g, '')}</text></svg>`,
            'utf8'
          )
        : fakePng(`${prompt}#${i}`, 64, b.background === 'transparent')
    ).toString('base64')
  )
  if (b.stream) {
    sse(res)
    const kind = edit ? 'image_edit' : 'image_generation'
    const events: Json[] = []
    const partials = Math.min(3, Number(b.partial_images ?? 0) || 0)
    for (let i = 0; i < n; i++) {
      for (let p = 0; p < partials; p++)
        events.push({
          type: `${kind}.partial_image`,
          b64_json: fakePng(`${prompt}#${i}p${p}`, 16).toString('base64'),
          partial_image_index: p,
          output_format: fmt
        })
      events.push({
        type: `${kind}.completed`,
        b64_json: images[i],
        output_format: fmt,
        usage: {
          ...usage,
          output_tokens: 1056,
          output_tokens_details: { image_tokens: 1056, text_tokens: 0 }
        }
      })
    }
    if (scenario === 'short_images' || scenario === 'cut_images') {
      const first = events.findIndex((e) => String(e.type).endsWith('.completed'))
      events.splice(first + 1)
      if (scenario === 'cut_images')
        events.push({
          type: 'error',
          error: { type: 'server_error', code: 'server_error', message: 'The server had an error.' }
        })
    }
    for (const e of events) {
      res.write(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`)
      await new Promise((r) => setTimeout(r, 2))
    }
    res.end()
    return true
  }
  json(res, 200, {
    created: Math.floor(Date.now() / 1000),
    output_format: fmt,
    data: images.map((b64_json) => ({ b64_json })),
    usage,
    ...(svg
      ? {
          svg_usage: {
            input_tokens: 2000,
            model: author ?? 'gpt-5.5',
            output_tokens: 5000,
            reasoning_tokens: 1000,
            total_tokens: 7000
          }
        }
      : {})
  })
  return true
}
