// The Anthropic provider (1.13.0): Claude chat models through the Messages
// API, with an API key only (never a Claude sign-in). Chat only: Claude makes
// no images; in Chat mode it uses the app's own tools with the image and
// video models you picked. Everything specific to it stays in this folder.
//
// No resume after a restart, and nothing to cancel or read back: a client
// that disconnects from a request "on track to succeed" is still charged
// (support.claude.com/en/articles/8977456), so a Stop keeps its whole hold.

import type { ModelInfo } from '@shared/providers/types'
import type { PriceTable } from '@shared/pricing'
import { newModelEntry, newModelInfo, type NewModel } from '@shared/new-models'
import type { ChatContext, ChatOutcome, ChatRequest, Provider } from '../types'
import { ANTHROPIC_ID, mappedIds, modelInfo } from './capabilities'
import type { AnthropicClient } from './client'
import { carried, imageProblem, runChat } from './messages'
import type { AnthropicModels } from './models'
import {
  anthropicPrices,
  boundChat,
  chatHint,
  CHARS_PER_TOKEN,
  estimateChat,
  newModelPrices
} from './prices'

export interface AnthropicProviderDeps {
  client: () => AnthropicClient
  models: AnthropicModels
  hasKey: () => boolean
  /** What you entered for new chat models (1.9.0; absent: nothing). */
  added?: () => Record<string, NewModel>
}

export class AnthropicProvider implements Provider {
  readonly info = {
    id: ANTHROPIC_ID,
    label: 'Anthropic',
    kind: 'builtin' as const,
    hosts: [{ origin: 'https://api.anthropic.com', source: 'fixed' as const }],
    // Its keys, billing, docs and privacy pages open in the browser.
    linkHosts: [
      'platform.claude.com',
      'support.claude.com',
      'privacy.claude.com',
      'www.anthropic.com'
    ],
    stopEndsCharges: false
  }

  constructor(private readonly d: AnthropicProviderDeps) {}

  prices(): PriceTable {
    return anthropicPrices()
  }

  hasKey(): boolean {
    return this.d.hasKey()
  }

  newModelPrices(model: string, s: NewModel) {
    return newModelPrices(model, s)
  }

  unlisted(model: string): ModelInfo | undefined {
    if (mappedIds().includes(model)) return undefined
    const ref = { provider: ANTHROPIC_ID, model }
    return newModelInfo(ref, newModelEntry(this.d.added?.(), ref))
  }

  /**
   * The mapped models the key can use (all of them until the list is read),
   * with a retirement date once Anthropic sets one; then (1.9.0's rules) the
   * active Claude models the map doesn't know, new until you enter prices. A
   * model that's being retired and isn't mapped (Opus 4.5) isn't offered.
   */
  models(): ModelInfo[] {
    const list = this.d.models.list()
    const by = new Map((list ?? []).map((m) => [m.id, m]))
    const mapped = mappedIds()
      .filter((id) => !list || by.has(id))
      .map((id) => modelInfo(id, chatHint))
      .filter((m): m is ModelInfo => !!m)
      .map((m) => {
        const retires = by.get(m.ref.model)?.retires
        return retires ? { ...m, shutdownDate: retires } : m
      })
    const fresh = (list ?? [])
      .filter((m) => m.lifecycle === 'active' && /^claude-[a-z0-9-]+$/.test(m.id))
      .flatMap((m) => this.unlisted(m.id) ?? [])
    return [...mapped, ...fresh]
  }

  async refreshModels(): Promise<void> {
    await this.d.models.refresh()
  }

  onModelsChanged(fn: () => void): () => void {
    return this.d.models.onChange(fn)
  }

  modelsError() {
    return this.d.models.error()
  }

  refreshing(): boolean {
    return this.d.models.refreshing()
  }

  fetchedAt(): number | undefined {
    return this.d.models.fetchedAt()
  }

  /** The key in use changed: the list is for the old key. */
  keyChanged(): void {
    this.d.models.clear()
    if (this.d.hasKey()) void this.d.models.refresh()
  }

  readonly estimate = {
    chat: estimateChat,
    chatBound: boundChat,
    charsPerToken: CHARS_PER_TOKEN
  }

  readonly chat = {
    run: (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> =>
      runChat(this.d.client(), req, ctx),
    carried,
    imageProblem
  }
}
