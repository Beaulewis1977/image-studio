// Providers & accounts pieces: the key fields and lists (masked once saved),
// the connection test and the models list. Used on the Settings page and in the first-run
// setup. The key goes straight to the main process to be encrypted; the
// window never gets it back.

import { useState } from 'react'
import { toast } from 'sonner'
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import { formatDay, retirementNote } from '@shared/dates'
import { formatRelative } from '@shared/format'
import type { ConnectionResult, KeyKind, KeyStatus } from '@shared/types'
import { refKey, type ModelInfo, type ModelRef } from '@shared/providers/types'
import {
  NEW_MODEL_MIN_OUTPUT,
  newModelEntry,
  newModelKey,
  newModelMissing,
  type NewModel
} from '@shared/new-models'
import { applySettingsPatch } from '@/lib/settings-actions'
import { api, errorMessage } from '@/lib/api'
import { refreshModels, useApp } from '@/lib/store'
import { keyChanged, testConnection } from '@/lib/account'
import { cn } from '@/lib/utils'
import { ConfirmDialog } from '../ConfirmDialog'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Checkbox } from '../ui/checkbox'
import { LongestReplyInput, MissingPricesNote, PriceInput } from './ModelPriceFields'

// The keys page the error-codes guide links to (developers.openai.com/api/docs/guides/error-codes).
export const OPENAI_KEYS_PAGE = 'https://platform.openai.com/settings/organization/api-keys'

export function KeyField({ kind, onSaved }: { kind: KeyKind; onSaved?: () => void }) {
  const keys = useApp((s) => s.keys)
  const fixtures = useApp((s) => s.info?.fixtures)
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const saved = kind === 'api' ? keys?.api : keys?.admin
  const unreadable = keys?.unreadable.includes(kind)
  const canEncrypt = keys?.encryptionAvailable !== false
  const name = kind === 'api' ? 'API key' : 'Admin key'

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const status = await api.setKey(kind, value)
      if (kind === 'api') keyChanged()
      useApp.getState().set({ keys: status })
      setValue('')
      setEditing(false)
      toast.success(`${name} saved`, { description: 'Encrypted with Windows on this PC.' })
      onSaved?.()
      if (kind === 'api') await testConnection()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    try {
      const status = await api.removeKey(kind)
      if (kind === 'api') keyChanged()
      useApp.getState().set({
        keys: status,
        ...(kind === 'api' ? { connection: null, models: await api.models() } : {})
      })
      toast(`${name} removed`)
    } catch (e) {
      toast.error(`Couldn’t remove the ${name.toLowerCase()}`, { description: errorMessage(e) })
    }
  }

  if (!canEncrypt)
    return (
      <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        Windows can’t encrypt keys right now, so no key can be saved. Keys are never stored in plain
        text.
      </div>
    )

  if (saved && !editing)
    return (
      <div className="flex flex-wrap items-center gap-2" data-key-saved={kind}>
        <span className="inline-flex h-8 items-center gap-2 rounded-md border border-border bg-surface px-2.5 font-mono text-[12.5px]">
          <KeyRound className="size-3.5 text-muted-foreground" />
          <span data-key-masked>{saved.masked}</span>
        </span>
        {unreadable ? (
          <Badge variant="warning">Can’t be read on this PC</Badge>
        ) : (
          <Badge variant="success">
            <ShieldCheck /> Encrypted
          </Badge>
        )}
        <span className="text-2xs text-subtle-foreground">
          Added {formatRelative(saved.addedAt)}
        </span>
        <span className="ml-auto flex gap-1">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Replace
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(true)}>
            Remove
          </Button>
        </span>
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={`Remove the ${name.toLowerCase()}?`}
          description={
            kind === 'api'
              ? 'The app can’t generate images until you add a key again. The key stays valid at OpenAI: revoke it there if you want it gone.'
              : 'Billing will no longer read your actual spend from OpenAI.'
          }
          confirmLabel={`Remove ${name.toLowerCase()}`}
          destructive
          onConfirm={remove}
        />
      </div>
    )

  return (
    <div className="space-y-1.5" data-key-form={kind}>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void save()
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          placeholder={kind === 'api' ? (fixtures ? 'sk-fake-ok-…' : 'sk-proj-…') : 'sk-admin-…'}
          aria-label={name}
          aria-invalid={!!error}
          className="max-w-[340px] font-mono"
          data-key-input={kind}
        />
        <Button type="submit" variant="primary" size="md" disabled={busy || !value.trim()}>
          {busy && <Loader2 className="animate-spin" />}
          Save key
        </Button>
        {editing && (
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              setEditing(false)
              setValue('')
              setError(null)
            }}
          >
            Cancel
          </Button>
        )}
      </form>
      {error ? (
        <div className="text-xs text-destructive" role="alert" data-key-error>
          {error}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void api.openExternal(OPENAI_KEYS_PAGE)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          {kind === 'api'
            ? 'Create a key on platform.openai.com'
            : 'Admin keys are made by organization owners on platform.openai.com (set an expiry date)'}
          <ExternalLink className="size-3" />
        </button>
      )}
    </div>
  )
}

/**
 * A provider's saved keys (Settings → Providers & accounts): one is in use,
 * each has your name for it; add, switch, rename, remove (it asks first). The
 * key goes straight to the main process to be encrypted; the window only ever
 * gets the masked form back.
 */
export function ProviderKeyList({
  provider,
  label,
  placeholder,
  keysPage,
  keysPageLabel,
  onKeyInUseChanged
}: {
  provider: string
  /** "OpenAI", "Google Gemini". */
  label: string
  placeholder: string
  /** Where keys are made (none for a custom endpoint: its own docs say). */
  keysPage?: string
  keysPageLabel?: string
  /** The key in use changed (added, switched or removed). */
  onKeyInUseChanged?: (hasKey: boolean) => void | Promise<void>
}) {
  const keys = useApp((s) => s.keys)
  const fixtures = useApp((s) => s.info?.fixtures)
  const mine = keys?.providers[provider] ?? { keys: [], active: null }
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const canEncrypt = keys?.encryptionAvailable !== false
  const nextName = (): string => {
    const taken = new Set(mine.keys.map((k) => k.name.toLowerCase()))
    let n = mine.keys.length + 1
    while (taken.has(`key ${n}`)) n++
    return `Key ${n}`
  }

  const after = async (status: KeyStatus, inUseChanged: boolean): Promise<void> => {
    useApp.getState().set({ keys: status })
    if (!inUseChanged) return
    if (provider === 'openai') keyChanged()
    const has = !!status.providers[provider]?.active
    await onKeyInUseChanged?.(has)
  }

  const add = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const status = await api.addKey(provider, name.trim() || nextName(), value)
      setValue('')
      setName('')
      toast.success(`${label} key saved and in use`, {
        description: 'Encrypted with Windows on this PC.'
      })
      await after(status, true)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const act = async (fn: () => Promise<KeyStatus>, inUseChanged: boolean, done?: string) => {
    try {
      const status = await fn()
      if (done) toast(done)
      await after(status, inUseChanged)
    } catch (e) {
      toast.error('That didn’t work', { description: errorMessage(e) })
    }
  }

  if (!canEncrypt)
    return (
      <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        Windows can’t encrypt keys right now, so no key can be saved. Keys are never stored in plain
        text.
      </div>
    )

  return (
    <div className="space-y-2" data-key-list={provider}>
      {mine.keys.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {mine.keys.map((k) => {
            const inUse = mine.active === k.id
            return (
              <li
                key={k.id}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
                data-key-row={k.name}
                data-key-in-use={inUse ? 'yes' : 'no'}
              >
                {renaming?.id === k.id ? (
                  <form
                    className="flex gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const n = renaming.name
                      setRenaming(null)
                      if (n.trim() && n.trim() !== k.name)
                        void act(() => api.renameKey(provider, k.id, n), false)
                    }}
                  >
                    <Input
                      autoFocus
                      value={renaming.name}
                      onChange={(e) => setRenaming({ id: k.id, name: e.target.value })}
                      onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                      aria-label="Key name"
                      className="h-7 w-44"
                      maxLength={60}
                    />
                    <Button size="xs" variant="outline" type="submit">
                      Save
                    </Button>
                  </form>
                ) : (
                  <span className="min-w-0 truncate text-[13px] font-medium">{k.name}</span>
                )}
                <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground">
                  <KeyRound className="size-3.5" />
                  <span data-key-masked>{k.masked}</span>
                </span>
                {k.unreadable ? (
                  <Badge variant="warning">Can’t be read on this PC</Badge>
                ) : inUse ? (
                  <Badge variant="success">
                    <ShieldCheck /> In use
                  </Badge>
                ) : null}
                <span className="text-2xs text-subtle-foreground">
                  Added {formatRelative(k.addedAt)}
                </span>
                <span className="ml-auto flex gap-1">
                  {!inUse && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void act(() => api.useKey(provider, k.id), true, `Now using “${k.name}”`)
                      }
                    >
                      Use this one
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setRenaming({ id: k.id, name: k.name })}
                  >
                    Rename
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setRemoving({ id: k.id, name: k.name })}
                  >
                    Remove
                  </Button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void add()
        }}
        data-key-add={provider}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={nextName()}
          aria-label={`Name for the new ${label} key`}
          className="w-40"
          maxLength={60}
        />
        <Input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          placeholder={
            fixtures
              ? `${/^(sk-ant|AIza|sk)/.exec(placeholder)?.[0] ?? 'sk'}-fake-ok-…`
              : placeholder
          }
          aria-label={`New ${label} key`}
          aria-invalid={!!error}
          className="max-w-[300px] font-mono"
          data-key-input={provider}
        />
        <Button type="submit" variant="primary" size="md" disabled={busy || !value.trim()}>
          {busy && <Loader2 className="animate-spin" />}
          {mine.keys.length ? 'Add key' : 'Save key'}
        </Button>
      </form>
      {error ? (
        <div className="text-xs text-destructive" role="alert" data-key-error>
          {error}
        </div>
      ) : (
        keysPage && (
          <button
            type="button"
            onClick={() => void api.openExternal(keysPage)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            {keysPageLabel}
            <ExternalLink className="size-3" />
          </button>
        )
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove the key “${removing?.name ?? ''}”?`}
        description={
          removing && mine.active === removing.id
            ? `It’s the key in use: ${label} can’t be used until you pick or add another. It’s only removed from this PC: the key stays valid at ${label}, so revoke it there if you want it gone.`
            : `It’s only removed from this PC: the key stays valid at ${label}, so revoke it there if you want it gone.`
        }
        confirmLabel="Remove key"
        destructive
        onConfirm={() => {
          const r = removing
          setRemoving(null)
          if (r)
            void act(
              () => api.deleteKey(provider, r.id),
              mine.active === r.id,
              `Removed “${r.name}”`
            )
        }}
      />
    </div>
  )
}

export function ConnectionTest() {
  const keys = useApp((s) => s.keys)
  const connection = useApp((s) => s.connection)
  const refreshing = useApp((s) => s.models.refreshing)
  const disabled = !keys?.api || refreshing
  return (
    <div className="space-y-2">
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => void testConnection()}
        data-test-connection
      >
        {refreshing ? <Loader2 className="animate-spin" /> : <PlugZap />}
        Test connection
      </Button>
      {connection && (
        <div
          className={cn(
            'flex items-start gap-1.5 text-xs',
            connection.ok ? 'text-success' : 'text-destructive'
          )}
          data-connection={connection.ok ? 'ok' : 'failed'}
        >
          {connection.ok ? (
            <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <CircleX className="mt-0.5 size-3.5 shrink-0" />
          )}
          <span>
            {connection.ok
              ? `Connected · ${connection.modelCount ?? 0} models available · ${formatRelative(connection.at)}`
              : `${connection.error?.title ?? 'Failed'}: ${connection.error?.message ?? ''}`}
          </span>
        </div>
      )}
    </div>
  )
}

export function ModelsAvailable({
  provider = 'openai',
  label = 'OpenAI'
}: {
  provider?: string
  label?: string
}) {
  const models = useApp((s) => s.models)
  const keys = useApp((s) => s.keys)
  const catalog = models.catalog
  const now = new Date()
  const summary = catalog?.providers.find((p) => p.id === provider)
  const mine = (catalog?.models ?? []).filter((m) => m.ref.provider === provider)
  const fetched = summary?.fetchedAt
  const hasKey = provider === 'openai' ? !!keys?.api : !!keys?.providers[provider]?.active
  if (!hasKey)
    return (
      <p className="text-xs text-muted-foreground">
        Add your API key to see the models it can use.
      </p>
    )
  return (
    <div className="space-y-3" data-models-list>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {fetched ? (
          <span>
            Read from {label} {formatRelative(fetched)}
          </span>
        ) : (
          <span>Not read yet.</span>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={models.refreshing}
          onClick={() =>
            void refreshModels().then((m) => {
              if (m.error) toast.error(m.error.title, { description: m.error.message })
            })
          }
        >
          <RefreshCw className={cn(models.refreshing && 'animate-spin')} /> Refresh
        </Button>
      </div>
      {(provider === 'openai' ? models.error : summary?.error) && (
        <div className="text-xs text-destructive">
          {(provider === 'openai' ? models.error : summary?.error)!.title}:{' '}
          {(provider === 'openai' ? models.error : summary?.error)!.message}
        </div>
      )}
      {fetched && (
        <div className="grid grid-cols-2 gap-3">
          {(['image', 'chat'] as const).map((kind) => {
            const list = mine.filter((m) => !m.hidden && (kind === 'image' ? !!m.image : !!m.chat))
            return (
              <div key={kind} className="rounded-lg border border-border bg-surface p-3">
                <div className="mb-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                  {kind === 'image' ? 'Image models' : 'Chat models'} · {list.length}
                </div>
                <ul className="space-y-1.5">
                  {list.map((m) => {
                    const note = retirementNote(m.shutdownDate, now)
                    return (
                      <li key={m.ref.model} className="text-[12.5px]" title={m.ref.model}>
                        <div className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate">{m.label}</span>
                          {!m.known && (
                            <Badge variant="muted" data-new-badge>
                              New
                            </Badge>
                          )}
                          {note && (
                            <Badge variant="warning" title={note}>
                              {formatDay(m.shutdownDate!)}
                            </Badge>
                          )}
                          <button
                            type="button"
                            className="flex size-6 shrink-0 items-center justify-center rounded text-subtle-foreground hover:bg-hover hover:text-foreground"
                            aria-label={`Hide ${m.label}`}
                            title="Hide: it isn't offered in the pickers (Unhide any time)"
                            onClick={() => setModelHidden(m.ref, true)}
                          >
                            <EyeOff className="size-3.5" />
                          </button>
                        </div>
                        {/* One set of fields per family: on its own row, or its first dated copy's. */}
                        {!m.known &&
                          m.chat &&
                          list.find(
                            (x) => !x.known && newModelKey(x.ref) === newModelKey(m.ref)
                          ) === m && <NewModelFields model={m} />}
                      </li>
                    )
                  })}
                  {list.length === 0 && (
                    <li className="text-xs text-muted-foreground">None for this key.</li>
                  )}
                </ul>
              </div>
            )
          })}
        </div>
      )}
      {fetched && mine.some((m) => m.hidden) && (
        <details className="rounded-lg border border-border bg-surface p-3" data-hidden-models>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Hidden ({mine.filter((m) => m.hidden).length})
          </summary>
          <ul className="mt-2 space-y-1.5">
            {mine
              .filter((m) => m.hidden)
              .map((m) => (
                <li
                  key={m.ref.model}
                  className="flex items-center gap-2 text-[12.5px]"
                  title={m.ref.model}
                >
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{m.label}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`Unhide ${m.label}`}
                    onClick={() => setModelHidden(m.ref, false)}
                  >
                    <Eye /> Unhide
                  </Button>
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** Hide or unhide a model (1.9.0): never deleted; a hidden one in use falls back with a note. */
function setModelHidden(ref: ModelRef, on: boolean): void {
  const models = useApp.getState().settings.models
  const key = refKey(ref)
  const hidden = on ? [...new Set([...models.hidden, key])] : models.hidden.filter((k) => k !== key)
  applySettingsPatch({ models: { ...models, hidden } }).catch((e: unknown) =>
    toast.error(on ? 'Couldn’t hide it' : 'Couldn’t unhide it', { description: errorMessage(e) })
  )
}

/**
 * A new chat model's prices and what it can do (1.9.0, the Model manager),
 * with the custom endpoints' fields: until both prices are entered, every
 * request asks first, and the daily cap stops it.
 */
function NewModelFields({ model }: { model: ModelInfo }) {
  const added = useApp((s) => s.settings.models.added)
  const capOn = useApp((s) => s.settings.spending.dailyCap.enabled)
  const cur = newModelEntry(added, model.ref)
  /** Saved (true), or not (false, with a toast saying why). */
  const save = (patch: Partial<NewModel>): Promise<boolean> => {
    const models = useApp.getState().settings.models
    const next = { ...newModelEntry(models.added, model.ref), ...patch }
    // Its family's one entry (a dated copy has none of its own).
    return applySettingsPatch({
      models: { ...models, added: { ...models.added, [newModelKey(model.ref)]: next } }
    }).then(
      () => true,
      (e: unknown) => {
        toast.error('Couldn’t save its prices', { description: errorMessage(e) })
        return false
      }
    )
  }
  return (
    <div className="mt-1 space-y-1.5 rounded-md bg-muted/40 p-2" data-new-model={model.ref.model}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        <PriceInput
          label="Input / 1M"
          value={cur.inputUsd}
          positive
          onSave={(inputUsd) => save({ inputUsd })}
        />
        <PriceInput
          label="Output / 1M"
          value={cur.outputUsd}
          positive
          onSave={(outputUsd) => save({ outputUsd })}
        />
        <LongestReplyInput
          value={cur.maxOutput}
          min={NEW_MODEL_MIN_OUTPUT}
          onSave={(maxOutput) =>
            save({ maxOutput }).then((ok) =>
              ok
                ? { saved: true as const }
                : // What's saved now, read back from settings (a failed save
                  // reloads them; another save may have landed meanwhile).
                  {
                    saved: false,
                    now: newModelEntry(useApp.getState().settings.models.added, model.ref).maxOutput
                  }
            )
          }
        />
        <label
          className="flex items-center gap-1.5"
          title="The app's tools (make and edit images, video): only once both prices are entered"
        >
          <Checkbox checked={cur.tools} onCheckedChange={(v) => save({ tools: v === true })} />
          Can use tools (make images)
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={cur.vision} onCheckedChange={(v) => save({ vision: v === true })} />
          Sees images
        </label>
      </div>
      <MissingPricesNote missing={newModelMissing(cur)} capOn={capOn} />
      <p className="text-2xs text-muted-foreground">
        Not in the app’s model list yet: it gets no reasoning effort, PDFs or built-in image tool.
        {model.ref.provider === 'openai'
          ? ' Cached input counts at your input price, cache writes at 1.25× it.'
          : ''}
      </p>
    </div>
  )
}

/**
 * Test the connection for a provider other than OpenAI (its models list, read
 * again with the key in use). The result shows here only: OpenAI's keeps its
 * own place in the app's state.
 */
export function ProviderConnectionTest({ provider, label }: { provider: string; label: string }) {
  const keys = useApp((s) => s.keys)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ConnectionResult | null>(null)
  const hasKey = !!keys?.providers[provider]?.active
  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await api.testConnection(provider)
      setResult(r)
      useApp.getState().set({ models: await api.models() })
    } catch (e) {
      setResult({
        ok: false,
        at: Date.now(),
        error: { kind: 'unknown', title: 'Connection failed', message: errorMessage(e) }
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!hasKey || busy}
        onClick={() => void run()}
        data-provider-test={provider}
      >
        {busy ? <Loader2 className="animate-spin" /> : <PlugZap />}
        Test connection
      </Button>
      {result && (
        <div
          className={cn(
            'flex items-start gap-1.5 text-xs',
            result.ok ? 'text-success' : 'text-destructive'
          )}
          data-provider-connection={result.ok ? 'ok' : 'failed'}
        >
          {result.ok ? (
            <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <CircleX className="mt-0.5 size-3.5 shrink-0" />
          )}
          <span>
            {result.ok
              ? `Connected to ${label} · ${result.modelCount ?? 0} models on the key’s list · ${formatRelative(result.at)}`
              : `${result.error?.title ?? 'Failed'}: ${result.error?.message ?? ''}`}
          </span>
        </div>
      )}
    </div>
  )
}
