// Settings → Providers & accounts → Custom endpoints (Phase 10a): the
// OpenAI-compatible servers you add yourself. Each has its address (it can't
// change: remove it and add it again), its keys (the usual key list; none
// needed for a server on this PC), the models you chose with what each can do,
// and your prices (blank: unknown, so the daily cap stops it). Removing one
// asks first; its host is blocked at once and its keys are deleted.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Trash2, TriangleAlert } from 'lucide-react'
import {
  elsewhereNote,
  MAX_ENDPOINTS,
  missingPrices,
  newEndpointModel,
  type Endpoint,
  type EndpointModel,
  type EndpointPatch
} from '@shared/endpoints'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox, Switch } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ProviderKeyList } from './Account'

/** The pickers' models list changed (an endpoint or its models): read it again. */
async function refreshModels(): Promise<void> {
  useApp.getState().set({ models: await api.models() })
}

const isLocal = (base: string): boolean =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(`${base}/`)

export function CustomEndpoints() {
  const [list, setList] = useState<Endpoint[] | null>(null)
  const [name, setName] = useState('')
  const [base, setBase] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api.endpoints().then(
      (l) => live && setList(l),
      (e: unknown) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [])

  const add = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.addEndpoint({ name: name.trim(), base: base.trim() })
      setName('')
      setBase('')
      setList(await api.endpoints())
      await refreshModels()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4" data-custom-endpoints>
      {list?.map((e) => (
        <EndpointCard
          key={e.id}
          endpoint={e}
          onChanged={(next) =>
            setList((l) => (next ? (l?.map((x) => (x.id === next.id ? next : x)) ?? null) : l))
          }
          onRemoved={(left) => setList(left)}
        />
      ))}
      {list && list.length < MAX_ENDPOINTS && (
        <div className="space-y-2 rounded-md border border-dashed p-3" data-endpoint-add>
          <div className="text-[13px] font-medium">Add an endpoint</div>
          <div className="flex flex-wrap gap-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name (e.g. OpenRouter)"
              aria-label="Endpoint name"
              className="h-8 w-[180px]"
            />
            <Input
              value={base}
              onChange={(e) => setBase(e.target.value)}
              placeholder="https://…/v1"
              aria-label="Endpoint address"
              className="h-8 min-w-[240px] flex-1"
              spellCheck={false}
            />
            <Button
              size="sm"
              onClick={() => void add()}
              disabled={busy || !name.trim() || !base.trim()}
            >
              <Plus className="size-3.5" />
              Add
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Its base address with the version, as its docs give it (the app adds /chat/completions,
            /images/generations and /models). HTTPS only, or http://localhost for a server on this
            PC. Then add its key and choose its models.
          </p>
          {error && (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function EndpointCard({
  endpoint: e,
  onChanged,
  onRemoved
}: {
  endpoint: Endpoint
  onChanged: (e: Endpoint | null) => void
  onRemoved: (left: Endpoint[]) => void
}) {
  const capOn = useApp((s) => s.settings?.spending.dailyCap.enabled)
  const [removing, setRemoving] = useState(false)
  const [remote, setRemote] = useState<string[] | null>(null)
  const [reading, setReading] = useState(false)
  const [typed, setTyped] = useState('')
  const local = isLocal(e.base)
  const hasKey = useApp((s) => !!s.keys?.providers[e.id]?.active)
  // Every save starts from the latest saved endpoint (never an older edit's
  // copy), one at a time. The fields stay open meanwhile, so nothing you
  // type while a save is under way is lost: its own save waits its turn.
  const latest = useRef(e)
  useEffect(() => {
    latest.current = e
  }, [e])
  const [saving, setSaving] = useState(false)

  // Saves (a price, a new model, any field) wait for the one before them.
  const queue = useRef<Promise<void>>(Promise.resolve())
  const save = (patch: (cur: Endpoint) => EndpointPatch): Promise<void> => {
    const run = queue.current.then(async () => {
      setSaving(true)
      try {
        const next = await api.updateEndpoint(e.id, patch(latest.current))
        latest.current = next
        onChanged(next)
        await refreshModels()
      } catch (err) {
        toast.error('That wasn’t saved', { description: errorMessage(err) })
      } finally {
        setSaving(false)
      }
    })
    queue.current = run
    return run
  }
  const setModels = (fn: (models: EndpointModel[]) => EndpointModel[]): Promise<void> =>
    save((cur) => ({ models: fn(cur.models) }))
  const addModel = (id: string, kind: EndpointModel['kind']): void => {
    const clean = id.trim()
    if (!clean) return
    void setModels((ms) =>
      ms.some((m) => m.id === clean) ? ms : [...ms, newEndpointModel(clean, kind)]
    )
  }

  const read = async (): Promise<void> => {
    setReading(true)
    try {
      const r = await api.endpointModels(e.id)
      if (r.ok) setRemote(r.ids)
      else toast.error(r.title, { description: r.message })
    } catch (err) {
      toast.error('The models list couldn’t be read', { description: errorMessage(err) })
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="space-y-3 rounded-md border p-3" data-endpoint={e.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          defaultValue={e.name}
          onBlur={(ev) => {
            const v = ev.target.value.trim()
            if (v && v !== e.name) void save(() => ({ name: v }))
          }}
          aria-label="Endpoint name"
          className="h-8 w-[180px] font-medium"
        />
        <code className="truncate text-xs text-muted-foreground" title={e.base}>
          {e.base}
        </code>
        <Badge variant="muted" title="Your prompts and images go to this server">
          Third-party · added by you
        </Badge>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => setRemoving(true)}
          aria-label={`Remove ${e.name}`}
        >
          <Trash2 className="size-3.5" />
          Remove
        </Button>
      </div>

      <div className="space-y-1">
        <div className="text-xs font-medium">
          Key{local ? ' (optional for a server on this PC)' : ''}
        </div>
        <ProviderKeyList
          provider={e.id}
          label={e.name}
          placeholder="Its API key"
          onKeyInUseChanged={refreshModels}
        />
        {!local && !hasKey && (
          <p className="flex items-center gap-1 text-xs text-warning" data-endpoint-no-key>
            <TriangleAlert className="size-3.5" />
            No key: enter its key to use it.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Saved encrypted with Windows; shown masked, never logged, and only ever sent to{' '}
          {new URL(e.base).host} (a key is dropped if the endpoint’s address ever differs).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <label className="flex items-center gap-2">
          <Switch
            checked={e.streamUsage}
            onCheckedChange={(v) => void save(() => ({ streamUsage: v }))}
            aria-label="Ask for usage while streaming"
          />
          Ask for usage while streaming
        </label>
        <span className="flex items-center gap-2">
          Reply length field
          <Segmented
            ariaLabel="Reply length field"
            value={e.maxTokensField}
            onChange={(v) => void save(() => ({ maxTokensField: v }))}
            options={[
              { value: 'max_tokens', label: 'max_tokens' },
              { value: 'max_completion_tokens', label: 'max_completion_tokens' }
            ]}
          />
        </span>
        <Input
          defaultValue={e.termsUrl ?? ''}
          onBlur={(ev) => {
            const v = ev.target.value.trim() || null
            if (v !== e.termsUrl) void save(() => ({ termsUrl: v }))
          }}
          placeholder="Its terms or privacy page (https://…)"
          aria-label="Terms link"
          className="h-8 min-w-[220px] flex-1"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Turn usage off if the server refuses <code>stream_options</code>; with no usage reported, a
        reply counts the most it could cost.
      </p>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium">Models</span>
          <Button size="sm" variant="outline" onClick={() => void read()} disabled={reading}>
            Read its models list (free)
          </Button>
          <Input
            value={typed}
            onChange={(ev) => setTyped(ev.target.value)}
            placeholder="Or type a model id"
            aria-label="Model id"
            className="h-8 w-[200px]"
            spellCheck={false}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!typed.trim()}
            onClick={() => {
              addModel(typed, 'chat')
              setTyped('')
            }}
          >
            Add chat model
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!typed.trim()}
            onClick={() => {
              addModel(typed, 'image')
              setTyped('')
            }}
          >
            Add image model
          </Button>
        </div>
        {remote && (
          <div
            className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2"
            data-remote-models
          >
            {!remote.length && <p className="text-xs text-muted-foreground">It lists no models.</p>}
            {remote.map((id) => {
              const added = e.models.some((m) => m.id === id)
              const elsewhere = elsewhereNote(id)
              return (
                <div key={id} className="flex items-center gap-2 text-xs">
                  <code className="min-w-0 flex-1 truncate">{id}</code>
                  {elsewhere && (
                    <span className="shrink-0 text-warning" data-elsewhere>
                      {elsewhere}
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={added}
                    onClick={() => addModel(id, 'chat')}
                  >
                    {added ? 'Added' : 'Chat'}
                  </Button>
                  {!added && (
                    <Button size="sm" variant="ghost" onClick={() => addModel(id, 'image')}>
                      Image
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        <fieldset
          className="m-0 min-w-0 space-y-2 border-0 p-0"
          data-saving={saving ? 'yes' : 'no'}
        >
          {e.models.map((m) => (
            <ModelRow
              key={m.id}
              model={m}
              capOn={!!capOn}
              onSave={(patch) =>
                void setModels((ms) => ms.map((x) => (x.id === m.id ? { ...x, ...patch } : x)))
              }
              onRemove={() => void setModels((ms) => ms.filter((x) => x.id !== m.id))}
            />
          ))}
        </fieldset>
      </div>

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${e.name}?`}
        description={`The app stops talking to ${new URL(e.base).host} at once, and its saved keys are deleted from this PC. Your chats, images and costs keep its name.`}
        confirmLabel="Remove"
        destructive
        onConfirm={async () => {
          try {
            onRemoved(await api.removeEndpoint(e.id))
            useApp.getState().set({ keys: await api.keyStatus() })
            await refreshModels()
            toast(`${e.name} removed`)
          } catch (err) {
            toast.error('It wasn’t removed', { description: errorMessage(err) })
          }
        }}
      />
    </div>
  )
}

/** A price box: blank is "not entered" (unknown), never $0. */
function PriceInput({
  label,
  value,
  onSave
}: {
  label: string
  value: number | null
  onSave: (v: number | null) => void
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const parsed = text.trim() === '' ? null : Number(text)
  const ok = parsed === null || (Number.isFinite(parsed) && parsed >= 0)
  return (
    <label className="flex items-center gap-1 text-xs">
      {label} $
      <Input
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onBlur={() => ok && parsed !== value && onSave(parsed)}
        aria-label={label}
        aria-invalid={!ok}
        inputMode="decimal"
        placeholder="—"
        className="h-7 w-[80px] text-right tabular-nums"
      />
    </label>
  )
}

function ModelRow({
  model: m,
  capOn,
  onSave,
  onRemove
}: {
  model: EndpointModel
  capOn: boolean
  /** What changed (applied to the latest saved model). */
  onSave: (patch: Partial<EndpointModel>) => void
  onRemove: () => void
}) {
  const missing = missingPrices(m)
  return (
    <div className="space-y-1.5 rounded-md bg-muted/40 p-2" data-endpoint-model={m.id}>
      <div className="flex flex-wrap items-center gap-2">
        <code className="text-xs">{m.id}</code>
        <Input
          defaultValue={m.label}
          onBlur={(ev) => {
            const v = ev.target.value.trim()
            if (v && v !== m.label) onSave({ label: v })
          }}
          aria-label="Shown name"
          className="h-7 w-[160px]"
        />
        <Segmented
          ariaLabel="Kind"
          value={m.kind}
          onChange={(kind) => onSave({ kind })}
          options={[
            { value: 'chat', label: 'Chat' },
            { value: 'image', label: 'Image' }
          ]}
        />
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={onRemove}
          aria-label={`Remove ${m.id}`}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      {m.kind === 'chat' ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <label className="flex items-center gap-1.5">
            <Checkbox checked={m.tools} onCheckedChange={(v) => onSave({ tools: v === true })} />
            Can use tools (make images)
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox checked={m.vision} onCheckedChange={(v) => onSave({ vision: v === true })} />
            Sees images
          </label>
          <label className="flex items-center gap-1">
            Longest reply
            <Input
              defaultValue={String(m.maxOutput)}
              onBlur={(ev) => {
                const n = Math.round(Number(ev.target.value))
                if (Number.isFinite(n) && n >= 1 && n <= 1_000_000 && n !== m.maxOutput)
                  onSave({ maxOutput: n })
              }}
              aria-label="Longest reply (tokens)"
              inputMode="numeric"
              className="h-7 w-[80px] text-right tabular-nums"
            />
            tokens
          </label>
          <PriceInput
            label="Input / 1M"
            value={m.inputUsd}
            onSave={(inputUsd) => onSave({ inputUsd })}
          />
          <PriceInput
            label="Output / 1M"
            value={m.outputUsd}
            onSave={(outputUsd) => onSave({ outputUsd })}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <PriceInput
            label="Per image"
            value={m.imageUsd}
            onSave={(imageUsd) => onSave({ imageUsd })}
          />
          <label className="flex items-center gap-1">
            Sizes
            <Input
              defaultValue={m.sizes.join(', ')}
              onBlur={(ev) => {
                const sizes = ev.target.value
                  .split(/[,\s]+/)
                  .map((x) => x.trim().toLowerCase())
                  .filter(Boolean)
                if (
                  sizes.every((x) => /^\d{2,5}x\d{2,5}$/.test(x)) &&
                  sizes.join() !== m.sizes.join()
                )
                  onSave({ sizes })
              }}
              placeholder="1024x1024, 1536x1024 (none: not sent)"
              aria-label="Sizes"
              className="h-7 w-[240px]"
            />
          </label>
          <span className="text-muted-foreground">One image per send; new images only.</span>
        </div>
      )}
      {missing.length > 0 && (
        <p
          className={`flex items-center gap-1 text-xs ${capOn ? 'text-warning' : 'text-muted-foreground'}`}
          data-missing-prices
        >
          {capOn && <TriangleAlert className="size-3.5" />}
          No {missing.join(' or ')} price entered:{' '}
          {capOn
            ? 'with the daily cap on it can’t be sent (the cap can’t hold an unknown price).'
            : 'it asks before each request.'}
        </p>
      )}
    </div>
  )
}
