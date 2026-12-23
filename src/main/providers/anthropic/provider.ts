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
import type { ChatContext, ChatOutcome, ChatRequest, Provider } from '../types'
import { ANTHROPIC_ID, mappedIds, modelInfo } from './capabilities'
import type { AnthropicClient } from './client'
import { carried, runChat } from './messages'
import { anthropicPrices, boundChat, chatHint, CHARS_PER_TOKEN, estimateChat } from './prices'

export interface AnthropicProviderDeps {
  client: () => AnthropicClient
  hasKey: () => boolean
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

  models(): ModelInfo[] {
    return mappedIds()
      .map((id) => modelInfo(id, chatHint))
      .filter((m): m is ModelInfo => !!m)
  }

  async refreshModels(): Promise<void> {}

  onModelsChanged(): () => void {
    return () => undefined
  }

  modelsError(): undefined {
    return undefined
  }

  refreshing(): boolean {
    return false
  }

  fetchedAt(): number | undefined {
    return undefined
  }

  readonly estimate = {
    chat: estimateChat,
    chatBound: boundChat,
    charsPerToken: CHARS_PER_TOKEN
  }

  readonly chat = {
    run: (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> =>
      runChat(this.d.client(), req, ctx),
    carried
  }
}
