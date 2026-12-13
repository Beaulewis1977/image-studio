// The providers this run of the app has, and the catalog the pickers show.
// Structure adapted from Claude Session Dashboard's provider registry (MIT,
// Copyright (c) 2026 Beau Lewis).
//
// Providers are registered at startup (OpenAI, Gemini; the fake second
// provider only in tests and `--fixtures --fake-providers`), and custom
// endpoints as you add them (Phase 10a).

import type {
  Catalog,
  ModelInfo,
  ModelRef,
  ProviderId,
  ProviderSummary
} from '@shared/providers/types'
import {
  applyOverrides,
  familyOf,
  type PriceOverride,
  type PriceTable,
  type PriceTables
} from '@shared/pricing'
import { newModelMissing, type NewModel } from '@shared/new-models'
import type { NetPolicy, DownloadGrants } from '../core/net-guard'
import type { Provider } from './types'

export class ProviderRegistry {
  private readonly byId = new Map<ProviderId, Provider>()
  private readonly listeners = new Set<() => void>()

  constructor(providers: readonly Provider[]) {
    for (const p of providers) {
      if (this.byId.has(p.info.id)) throw new Error(`Provider ${p.info.id} is registered twice`)
      this.byId.set(p.info.id, p)
      p.onModelsChanged(() => this.emit())
    }
    if (!this.byId.size) throw new Error('At least one provider is needed')
  }

  /**
   * A provider added while the app runs (a custom endpoint you add in
   * Settings, Phase 10a). Providers are never taken out: a removed endpoint
   * stays, with no key and no models, so old records keep its name.
   */
  add(p: Provider): void {
    if (this.byId.has(p.info.id)) throw new Error(`Provider ${p.info.id} is registered twice`)
    this.byId.set(p.info.id, p)
    p.onModelsChanged(() => this.emit())
    this.emit()
  }

  all(): Provider[] {
    return [...this.byId.values()]
  }

  get(id: ProviderId): Provider | undefined {
    return this.byId.get(id)
  }

  /** The provider of a model ref (throws when this app doesn't have it). */
  of(ref: { provider: ProviderId }): Provider {
    const p = this.byId.get(ref.provider)
    if (!p) throw new Error(`Unknown provider: ${ref.provider}`)
    return p
  }

  model(ref: ModelRef | null | undefined): ModelInfo | undefined {
    if (!ref) return undefined
    const p = this.byId.get(ref.provider)
    return p?.models().find((m) => m.ref.model === ref.model) ?? p?.unlisted?.(ref.model)
  }

  /** Every provider (summaries), and the models of those with a key (the ones you hid marked). */
  catalog(): Catalog {
    const providers: ProviderSummary[] = []
    const models: ModelInfo[] = []
    const hidden = new Set(this.hidden())
    for (const p of this.byId.values()) {
      const hasKey = p.hasKey()
      providers.push({
        id: p.info.id,
        label: p.info.label,
        kind: p.info.kind,
        hasKey,
        ...(p.info.thirdParty ? { thirdParty: p.info.thirdParty } : {}),
        ...(p.modelsError() ? { error: p.modelsError() } : {}),
        refreshing: p.refreshing(),
        ...(p.fetchedAt() ? { fetchedAt: p.fetchedAt() } : {}),
        ...(p.info.testOnly ? { testOnly: true } : {}),
        ...(p.info.removed ? { removed: p.info.removed } : {})
      })
      models.push(
        ...p
          .models()
          .map((m) => (hidden.has(`${m.ref.provider}:${m.ref.model}`) ? { ...m, hidden: true } : m))
      )
    }
    return { providers, models, hidden: [...hidden] }
  }

  /** Your own prices per provider (Settings → Billing & budget), read on each use. */
  private overrides: (id: ProviderId) => readonly PriceOverride[] | undefined = () => undefined

  setPriceOverrides(fn: (id: ProviderId) => readonly PriceOverride[] | undefined): void {
    this.overrides = fn
  }

  /** What you entered for new chat models (1.9.0; by `provider:model`), read on each use. */
  private added: () => Record<string, NewModel> = () => ({})

  setNewModels(fn: () => Record<string, NewModel>): void {
    this.added = fn
  }

  /** The models you hid (1.9.0; by `provider:model`), read on each use. */
  private hidden: () => readonly string[] = () => []

  setHidden(fn: () => readonly string[]): void {
    this.hidden = fn
  }

  /** Your entries changed: the pickers and Settings hear it. */
  changed(): void {
    this.emit()
  }

  /**
   * The prices every cost uses: each provider's bundled table, then your
   * prices for its new chat models (1.9.0), with your own prices in it.
   */
  prices(): PriceTables {
    const out: PriceTables = {}
    const added = Object.entries(this.added())
    for (const p of this.byId.values()) {
      const table = p.prices()
      // One entry per new model, its family's (a dated copy's own is ignored),
      // and only with both prices: otherwise it's fully unpriced (round 1 of
      // review, P1 #2 and P2 #10: no partial price or hold).
      const mine = p.newModelPrices
        ? added
            .filter(([k, s]) => k.startsWith(`${p.info.id}:`) && !newModelMissing(s).length)
            .map(([k, s]) => [k.slice(p.info.id.length + 1), s] as const)
            .filter(([model]) => familyOf(model) === model)
            .flatMap(([model, s]) => p.newModelPrices!(model, s))
        : []
      out[p.info.id] = applyOverrides(
        mine.length ? { ...table, entries: [...table.entries, ...mine] } : table,
        this.overrides(p.info.id)
      )
    }
    return out
  }

  /** The bundled tables as they came (Settings shows them beside your prices). */
  bundledPrices(): PriceTable[] {
    return this.all()
      .filter((p) => !p.info.testOnly || p.hasKey())
      .map((p) => p.prices())
  }

  /** Hosts of the providers' terms and privacy pages (for links that open in the browser). */
  linkHosts(): string[] {
    return this.all().flatMap((p) => p.info.linkHosts ?? [])
  }

  /** The network policy: every provider's API bases, plus granted result downloads. */
  policy(bases: Record<ProviderId, string>, grants: DownloadGrants): NetPolicy {
    return { bases: Object.values(bases), grants }
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(): void {
    for (const l of this.listeners) l()
  }
}
