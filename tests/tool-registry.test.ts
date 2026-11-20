// Step 0 (docs/future-addons.md): the tool registry's own rules: approval
// settings, strict schemas, names, and which tools a turn offers.

import { describe, expect, it } from 'vitest'
import type { SendOptions } from '../src/shared/chat'
import type { ModelInfo } from '../src/shared/providers/types'
import { approvalOf, needsOk } from '../src/main/tools/approval'
import {
  CREATE_IMAGE,
  CREATE_VIDEO,
  EDIT_IMAGE,
  imageTools,
  type ImageToolDeps
} from '../src/main/tools/image-tools'
import { strictProblem, ToolRegistry, type AnyTool } from '../src/main/tools/registry'
import type { Approval, TurnInfo } from '../src/main/tools/types'
import { MAX_TOOL_ROUNDS } from '../src/main/chat/service'
import { FAKE_TOOL, fakeTool } from './fake-tool'

const deps = { registry: { get: () => undefined } } as unknown as ImageToolDeps

const imageInfo = {
  ref: { provider: 'p', model: 'img' },
  label: 'Img 1',
  known: true,
  image: { generate: true, edit: true, maxInputImages: 4, maxCount: 8 }
} as unknown as ModelInfo
const chatInfo = (functionTools: boolean): ModelInfo =>
  ({
    ref: { provider: 'p', model: 'chat' },
    label: 'Chat 1',
    known: true,
    chat: { streaming: true, functionTools, imageInput: true }
  }) as unknown as ModelInfo

function turn(imagePath: TurnInfo['imagePath'], functionTools = true): TurnInfo {
  return {
    send: {
      mode: 'chat',
      chatModel: { provider: 'p', model: 'chat' },
      imageModel: { provider: 'p', model: 'img' },
      videoModel: null
    } as unknown as SendOptions,
    chatInfo: chatInfo(functionTools),
    imageInfo,
    imagePath,
    capTool: false
  }
}

const registry = (...extra: AnyTool[]): ToolRegistry =>
  new ToolRegistry([...imageTools(deps), ...extra])

describe('approval settings', () => {
  it('always asks; “ask for changes” asks for all but read tools; never doesn’t ask', () => {
    for (const risk of ['read', 'change', 'send', 'paid'] as const) {
      expect(needsOk('always', risk)).toBe(true)
      expect(needsOk('changes', risk)).toBe(risk !== 'read')
      expect(needsOk('never', risk)).toBe(false)
    }
  })

  it('a per-tool override wins over the add-on’s setting, which wins over the tool’s default', () => {
    const t = fakeTool({ approval: 'changes' }).tool
    expect(approvalOf(t)).toBe('changes')
    expect(approvalOf(t, { addons: { 'fake-addon': 'never' } })).toBe('never')
    expect(
      approvalOf(t, { addons: { 'fake-addon': 'never' }, tools: { [FAKE_TOOL]: 'always' } })
    ).toBe('always')
    // The app's own tools have no add-on: only a per-tool override changes them.
    const create = registry().get(CREATE_IMAGE)!
    expect(approvalOf(create, { addons: { app: 'always' } })).toBe('never')
    expect(approvalOf(create, { tools: { [CREATE_IMAGE]: 'always' } })).toBe('always')
  })

  it('the image tools are paid tools that never ask by themselves (the spending gate decides)', () => {
    for (const t of imageTools(deps)) {
      expect(t.risk).toBe('paid')
      expect(t.approval).toBe('never')
      expect(t.source).toEqual({ kind: 'app' })
    }
  })
})

describe('the registry', () => {
  it('every tool’s schema is strict-mode JSON Schema, and the image tools come first', () => {
    const r = registry(fakeTool().tool)
    for (const t of r.all()) expect(strictProblem(t.parameters(turn('tools')))).toBeNull()
    expect(r.all().map((t) => t.name)).toEqual([CREATE_IMAGE, EDIT_IMAGE, CREATE_VIDEO, FAKE_TOOL])
  })

  it('finds schemas strict mode can’t use', () => {
    expect(strictProblem({ type: 'object', properties: {}, required: [] })).toMatch(
      /additionalProperties/
    )
    expect(
      strictProblem({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: [],
        additionalProperties: false
      })
    ).toMatch(/a must be required/)
    expect(
      strictProblem({
        type: 'object',
        properties: {
          a: { type: 'array', items: { type: 'object', properties: { b: { type: 'string' } } } }
        },
        required: ['a'],
        additionalProperties: false
      })
    ).toMatch(/parameters\.a\[\] must set additionalProperties/)
  })

  it('the root must be an object schema (no other type, no union, no missing type)', () => {
    expect(strictProblem({ type: 'string' })).toMatch(/object schema at its root/)
    expect(strictProblem({ properties: {}, required: [], additionalProperties: false })).toMatch(
      /object schema at its root/
    )
    expect(
      strictProblem({
        type: ['object', 'null'],
        properties: {},
        required: [],
        additionalProperties: false
      })
    ).toMatch(/object schema at its root/)
    expect(
      strictProblem({
        type: 'object',
        anyOf: [{ type: 'object', properties: {}, required: [], additionalProperties: false }],
        properties: {},
        required: [],
        additionalProperties: false
      })
    ).toMatch(/object schema at its root/)
    // A tool with a scalar root is left out of the request, never sent.
    const t = fakeTool().tool
    const scalar = { ...t, parameters: () => ({ type: 'string' }) }
    expect(
      registry(scalar)
        .defs(turn('native'))
        .map((d) => d.name)
    ).toEqual([])
  })

  it('checks inside unions and shared definitions, and objects without a type', () => {
    const obj = (extra: object = {}) => ({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
      additionalProperties: false,
      ...extra
    })
    const loose = { type: 'object', properties: { b: { type: 'string' } }, required: ['b'] }
    expect(strictProblem(obj())).toBeNull()
    expect(
      strictProblem(obj({ properties: { a: { anyOf: [{ type: 'string' }, loose] } } }))
    ).toMatch(/anyOf\[1\] must set additionalProperties/)
    expect(strictProblem(obj({ $defs: { thing: loose } }))).toMatch(
      /\$defs\.thing must set additionalProperties/
    )
    expect(
      strictProblem(
        obj({ properties: { a: { properties: {}, required: [], additionalProperties: false } } })
      )
    ).toMatch(/no type: "object"/)
    // A valid nested union and definitions pass.
    expect(
      strictProblem(
        obj({
          properties: { a: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
          $defs: { ok: obj() }
        })
      )
    ).toBeNull()
  })

  it('an approval setting is read only from the settings’ own entries (a tool called “constructor”)', () => {
    const t = { ...fakeTool({ approval: 'always' }).tool, name: 'constructor' }
    expect(approvalOf(t, { tools: {} })).toBe('always')
    const fromAddon = {
      ...fakeTool({ approval: 'always' }).tool,
      source: { kind: 'mcp' as const, addonId: 'constructor' }
    }
    expect(approvalOf(fromAddon, { addons: {} })).toBe('always')
    const own: Record<string, Approval> = Object.fromEntries([['constructor', 'never']])
    expect(approvalOf(t, { tools: own })).toBe('never')
  })

  it('refuses a bad or taken name', () => {
    const t = fakeTool().tool
    expect(() => registry({ ...t, name: 'Bad Name' })).toThrow(/isn’t allowed/)
    expect(() => registry(t, { ...t })).toThrow(/already a tool called fake_note/)
  })

  it('leaves out a tool whose schema strict mode can’t use', () => {
    const t = fakeTool().tool
    const loose = { ...t, parameters: () => ({ type: 'object', properties: {} }) }
    expect(
      registry(loose)
        .defs(turn('native'))
        .map((d) => d.name)
    ).toEqual([])
  })

  it('which tools a turn offers', () => {
    const r = registry(fakeTool().tool)
    const names = (x: TurnInfo): string[] => r.defs(x).map((d) => d.name)
    // The built-in image tool makes the images: no image function tools, the others stay.
    expect(names(turn('native'))).toEqual([FAKE_TOOL])
    // The app's image tools (no video model chosen: no create_video).
    expect(names(turn('tools'))).toEqual([CREATE_IMAGE, EDIT_IMAGE, FAKE_TOOL])
    // A chat model that can't call tools gets none.
    expect(names(turn('none', false))).toEqual([])
    // The image tools' descriptions name the model you chose, with its limits.
    const create = r.defs(turn('tools'))[0]
    expect(create.description).toMatch(/with Img 1/)
    expect(JSON.stringify(create.parameters)).toMatch(/1–8/)
  })

  it('the round limit stays 6 by default', () => {
    expect(MAX_TOOL_ROUNDS).toBe(6)
  })
})
