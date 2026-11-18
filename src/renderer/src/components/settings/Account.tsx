// OpenAI account pieces: the key fields (masked once saved), the connection
// test and the models list. Used on the Settings page and in the first-run
// setup. The key goes straight to the main process to be encrypted; the
// window never gets it back.

import { useState } from 'react'
import { toast } from 'sonner'
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import { formatDay, retirementNote } from '@shared/openai/models'
import { formatRelative } from '@shared/format'
import type { KeyKind } from '@shared/types'
import { api, errorMessage } from '@/lib/api'
import { refreshModels, useApp } from '@/lib/store'
import { keyChanged, testConnection } from '@/lib/account'
import { cn } from '@/lib/utils'
import { ConfirmDialog } from '../ConfirmDialog'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

// The keys page the error-codes guide links to (developers.openai.com/api/docs/guides/error-codes).
const KEYS_PAGE = 'https://platform.openai.com/settings/organization/api-keys'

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
          onClick={() => void api.openExternal(KEYS_PAGE)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          {kind === 'api'
            ? 'Create a key on platform.openai.com'
            : 'Admin keys are made by organization owners on platform.openai.com'}
          <ExternalLink className="size-3" />
        </button>
      )}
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

export function ModelsAvailable() {
  const models = useApp((s) => s.models)
  const keys = useApp((s) => s.keys)
  const catalog = models.catalog
  const now = new Date()
  if (!keys?.api)
    return (
      <p className="text-xs text-muted-foreground">
        Add your API key to see the models it can use.
      </p>
    )
  return (
    <div className="space-y-3" data-models-list>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {catalog ? (
          <span>Read from OpenAI {formatRelative(catalog.fetchedAt)}</span>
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
      {models.error && (
        <div className="text-xs text-destructive">
          {models.error.title}: {models.error.message}
        </div>
      )}
      {catalog && (
        <div className="grid grid-cols-2 gap-3">
          {(['image', 'chat'] as const).map((kind) => {
            const list = kind === 'image' ? catalog.image : catalog.chat
            return (
              <div key={kind} className="rounded-lg border border-border bg-surface p-3">
                <div className="mb-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                  {kind === 'image' ? 'Image models' : 'Chat models'} · {list.length}
                </div>
                <ul className="space-y-1.5">
                  {list.map((m) => {
                    const note = retirementNote(m.shutdownDate, now)
                    return (
                      <li key={m.id} className="flex items-center gap-2 text-[12.5px]" title={m.id}>
                        <span className="min-w-0 flex-1 truncate">{m.label}</span>
                        {!m.known && <Badge variant="muted">new</Badge>}
                        {note && (
                          <Badge variant="warning" title={note}>
                            {formatDay(m.shutdownDate!)}
                          </Badge>
                        )}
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
      {catalog && (catalog.otherCount > 0 || catalog.shutDown.length > 0) && (
        <p className="text-2xs text-subtle-foreground">
          {catalog.otherCount > 0 &&
            `${catalog.otherCount} other models (audio, embeddings…) aren’t used here. `}
          {catalog.shutDown.length > 0 &&
            `Not offered (shut down): ${catalog.shutDown.join(', ')}.`}
        </p>
      )}
    </div>
  )
}
