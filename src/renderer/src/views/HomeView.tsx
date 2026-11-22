// Home: the first-run setup (three steps: key, connection, defaults) until
// it's done or skipped, then the start screen for a new chat.

import { toast } from 'sonner'
import {
  ArrowRight,
  Check,
  FolderOpen,
  Images,
  KeyRound,
  PlugZap,
  SlidersHorizontal
} from 'lucide-react'
import { formatRelative, formatUsd } from '@shared/format'
import { coerceEffort, coerceImageOptions } from '@shared/options'
import { optionsPatch, type Draft } from '@shared/chat'
import type { ReactNode } from 'react'
import { api, errorMessage } from '@/lib/api'
import { openSession, reloadLists, useApp } from '@/lib/store'
import { imageCapsOf, modelInfo } from '@/lib/models'
import { applySettingsPatch, openSettingsTarget } from '@/lib/settings-actions'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ModelPicker } from '@/components/models/ModelPicker'
import { Composer } from '@/components/chat/Composer'
import { KeyField } from '@/components/settings/Account'
import { testConnection } from '@/lib/account'
import { StudioMark } from '@/components/brand'

function Step({
  n,
  done,
  active,
  title,
  icon,
  children
}: {
  n: number
  done: boolean
  active: boolean
  title: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <li
      className={cn(
        'rounded-xl border bg-card p-4 shadow-card transition-colors',
        active ? 'border-primary/40' : 'border-border',
        !active && !done && 'opacity-70'
      )}
      data-setup-step={n}
      data-done={done || undefined}
    >
      <div className="flex items-center gap-3">
        <span
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold',
            done
              ? 'bg-success text-white'
              : active
                ? 'bg-primary text-primary-foreground'
                : 'bg-secondary text-muted-foreground'
          )}
        >
          {done ? <Check className="size-4" /> : n}
        </span>
        <span className="flex items-center gap-2 text-[14px] font-semibold">
          <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
          {title}
        </span>
      </div>
      {(active || done) && <div className="mt-3 pl-10">{children}</div>}
    </li>
  )
}

function Setup() {
  const keys = useApp((s) => s.keys)
  const connection = useApp((s) => s.connection)
  const refreshing = useApp((s) => s.models.refreshing)
  const settings = useApp((s) => s.settings)
  const catalog = useApp((s) => s.models.catalog)
  const info = useApp((s) => s.info)
  const hasKey = !!keys?.api
  const connected = hasKey && !!connection?.ok
  const step = !hasKey ? 1 : !connected ? 2 : 3

  const finish = async (): Promise<void> => {
    try {
      await applySettingsPatch({ onboarded: true })
      if (connected)
        toast.success('You’re set up', {
          description: 'Describe an image to start your first chat.'
        })
    } catch (e) {
      toast.error('Couldn’t save', { description: errorMessage(e) })
    }
  }

  return (
    <div className="mx-auto w-full max-w-[640px] px-8 py-12" data-first-run>
      <div className="mb-8 flex items-center gap-3">
        <StudioMark className="size-10" />
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Welcome to Image Studio</h1>
          <p className="text-[13px] text-muted-foreground">
            Three steps and you’re ready. Images are billed to your OpenAI API account, not your
            ChatGPT plan.
          </p>
        </div>
      </div>
      <ol className="space-y-3">
        <Step
          n={1}
          done={hasKey}
          active={step === 1}
          title="Add your OpenAI API key"
          icon={<KeyRound />}
        >
          <p className="mb-3 text-xs text-muted-foreground">
            It’s encrypted with Windows and stays on this PC. The app only sends it to
            api.openai.com.
          </p>
          <KeyField kind="api" />
        </Step>
        <Step
          n={2}
          done={connected}
          active={step === 2}
          title="Test the connection"
          icon={<PlugZap />}
        >
          {connected ? (
            <p className="text-xs text-success">
              Connected · {connection?.modelCount} models available ·{' '}
              {formatRelative(connection!.at)}
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Reads the models your key can use. Free: nothing is generated.
              </p>
              {connection && !connection.ok && (
                <p className="text-xs text-destructive" role="alert">
                  {connection.error?.title}: {connection.error?.message}
                </p>
              )}
              <Button
                variant="primary"
                size="sm"
                disabled={refreshing}
                onClick={() => void testConnection()}
              >
                <PlugZap /> Test connection
              </Button>
            </div>
          )}
        </Step>
        <Step
          n={3}
          done={false}
          active={step === 3}
          title="Choose your defaults"
          icon={<SlidersHorizontal />}
        >
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-4">
              <span className="text-[13px]">Image model</span>
              <ModelPicker
                kinds={['image']}
                ariaLabel="Image model"
                value={{ image: settings.generation.imageModel }}
                align="end"
                className="w-[260px]"
                onPick={(_k, ref) =>
                  void applySettingsPatch({
                    generation: {
                      ...settings.generation,
                      ...coerceImageOptions(settings.generation, imageCapsOf(catalog, ref)).value,
                      imageModel: ref
                    }
                  })
                }
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-[13px]">Chat model</span>
              <ModelPicker
                kinds={['chat']}
                ariaLabel="Chat model"
                value={{ chat: settings.chat.model }}
                align="end"
                className="w-[260px]"
                onPick={(_k, ref) =>
                  void applySettingsPatch({
                    chat: {
                      ...settings.chat,
                      model: ref,
                      reasoningEffort: coerceEffort(
                        settings.chat.reasoningEffort,
                        modelInfo(catalog, ref)?.chat
                      ).value
                    }
                  })
                }
              />
            </label>
            <div className="flex items-center justify-between gap-4">
              <span className="text-[13px]">Images are saved to</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="truncate font-mono text-xs text-muted-foreground"
                  data-library-path
                >
                  {info?.libraryDir}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => openSettingsTarget('library.folder')}
                >
                  Change
                </Button>
              </span>
            </div>
            <div className="pt-1">
              <Button variant="primary" onClick={() => void finish()} data-finish-setup>
                Finish setup <ArrowRight />
              </Button>
            </div>
          </div>
        </Step>
      </ol>
      {step < 3 && (
        <button
          type="button"
          onClick={() => void finish()}
          className="mt-5 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          Skip for now
        </button>
      )}
    </div>
  )
}

function Start() {
  const sessions = useApp((s) => s.sessions)
  const keys = useApp((s) => s.keys)
  const set = useApp((s) => s.set)
  const recent = [...sessions]
    .filter((s) => !s.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4)
  // The chat is made when you send (so an empty one is never left behind).
  const send = async (draft: Draft): Promise<void> => {
    const s = await api.createSession(null)
    try {
      // What you picked on Home stays the new chat's own choice (its next
      // messages use it too: before, they went back to the defaults).
      const base = await api.sendDefaults(null)
      const patch = optionsPatch(base, draft)
      if (Object.keys(patch).length) await api.setSessionOptions(s.id, patch)
      await api.send(s.id, draft)
    } finally {
      await reloadLists()
      openSession(s.id)
    }
  }
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col px-8 pt-[12vh] pb-12" data-home>
      <h1 className="text-center text-[26px] font-semibold tracking-[-0.02em]">
        What will you create?
      </h1>
      <p className="mt-2 text-center text-[13px] text-muted-foreground">
        Describe an image. Follow-ups like “make the sky darker” edit the right image.
      </p>
      <div className="mt-8">
        <Composer sessionId={null} busy={false} onSend={send} autoFocus />
      </div>
      {!keys?.api && (
        <div className="mt-4 text-center text-xs text-warning">
          No API key yet.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => openSettingsTarget('account.api-key')}
          >
            Add one in Settings
          </button>
        </div>
      )}
      {recent.length > 0 && (
        <div className="mt-10">
          <div className="mb-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
            Recent chats
          </div>
          <div className="grid grid-cols-2 gap-2">
            {recent.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => openSession(s.id)}
                className="rounded-lg border border-border bg-card px-3 py-2.5 text-left shadow-card transition-colors hover:border-border-strong"
              >
                <div className="truncate text-[13px] font-medium">{s.title}</div>
                <div className="mt-0.5 text-2xs text-muted-foreground">
                  {formatRelative(s.updatedAt)}
                  {s.costUsd !== undefined && ` · ${formatUsd(s.costUsd)}`}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="mt-6 flex justify-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => set({ view: 'gallery' })}>
          <Images /> Gallery
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void api.openFolder('library').catch(() => undefined)}
        >
          <FolderOpen /> Library folder
        </Button>
      </div>
    </div>
  )
}

export function HomeView() {
  const onboarded = useApp((s) => s.settings.onboarded)
  return (
    <main aria-label="Home" className="h-full overflow-y-auto bg-background" data-nav-scroll="main">
      {onboarded ? <Start /> : <Setup />}
    </main>
  )
}
