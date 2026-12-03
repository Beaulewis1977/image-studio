// The phone companion's web app (Phase 6): pairing, then the chats, the
// gallery and its own settings, on the same store and components as the PC's
// window (window.studio is the phone's HTTPS transport, mobile/web-api.ts).
// Shell adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau
// Lewis).

import { useCallback, useEffect, useState } from 'react'
import { Toaster, toast } from 'sonner'
import { Eye, Images, MessageSquare, Settings, WifiOff } from 'lucide-react'
import type { PhoneMe } from '@shared/phone'
import type { ThemePref } from '@shared/types'
import { api } from '@/lib/api'
import { applyModelsEvent, openSession, useApp } from '@/lib/store'
import { applyChatChange, applyPartial, loadActivity, loadChat } from '@/lib/chat'
import { setPhonePolicy, setPhoneReadOnly } from '@/lib/platform'
import { useThemeEffect } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { ProjectChooserDialog } from '@/components/ProjectChooser'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ChatView } from '@/views/ChatView'
import { bootstrap } from './bootstrap'
import { ChatsScreen } from './ChatsScreen'
import { GalleryScreen } from './GalleryScreen'
import { PairScreen } from './PairScreen'
import { PushSection } from './PushSection'
import { SettingsScreen } from './SettingsScreen'
import { phone, type Conn } from './web-api'
import { usePhoneNav, type PhoneTab } from '@/lib/phone-nav'

const THEME_KEY = 'studio.phone.theme'

function readTheme(): ThemePref {
  try {
    const t = localStorage.getItem(THEME_KEY)
    return t === 'light' || t === 'dark' ? t : 'system'
  } catch {
    return 'system'
  }
}

/** Everything the screens show, from the PC (the phone's share of loadAll). */
async function loadPhone(): Promise<PhoneMe> {
  const me = await phone.me()
  const [settings, models, projects, sessions, presets] = await Promise.all([
    api.getSettings(),
    api.models(),
    api.listProjects(),
    api.listSessions(),
    api.listPresets().catch(() => [])
  ])
  const st = useApp.getState()
  st.set({
    info: await api.getInfo(),
    settings: { ...st.settings, ...settings },
    models,
    projects,
    sessions,
    presets,
    // The phone never shows the PC's first-run setup.
    loaded: true
  })
  void loadActivity().catch(() => undefined)
  return me
}

/** A chat to open: from a tapped push alert (#chat=<id>, or the service worker's message). */
function useOpenFromPush(): void {
  useEffect(() => {
    const fromHash = (): void => {
      const m = /^#chat=([A-Za-z0-9-]{8,64})$/.exec(location.hash)
      if (!m) return
      history.replaceState(null, '', location.pathname + location.search)
      openSession(m[1])
    }
    fromHash()
    const onMessage = (e: MessageEvent): void => {
      const d = e.data as { type?: unknown; ref?: unknown } | undefined
      if (
        d?.type === 'studio-open-chat' &&
        typeof d.ref === 'string' &&
        /^[A-Za-z0-9-]{8,64}$/.test(d.ref)
      )
        openSession(d.ref)
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    window.addEventListener('hashchange', fromHash)
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onMessage)
      window.removeEventListener('hashchange', fromHash)
    }
  }, [])
}

function Main({ me, conn, reloadMe }: { me: PhoneMe; conn: Conn; reloadMe: () => void }) {
  const view = useApp((s) => s.view)
  const tab = usePhoneNav((s) => s.tab)
  const setTab = (t: PhoneTab): void => usePhoneNav.setState({ tab: t })
  const [theme, setThemeState] = useState<ThemePref>(readTheme)
  const resolved = useThemeEffect(theme)
  const setTheme = (t: ThemePref): void => {
    setThemeState(t)
    try {
      localStorage.setItem(THEME_KEY, t)
    } catch {
      // A per-phone convenience only.
    }
  }
  useOpenFromPush()
  // Leaving a chat: its live changes stop coming.
  useEffect(() => {
    if (view !== 'session') phone.unwatch()
  }, [view])

  const inChat = view === 'session'
  return (
    <div className="flex h-dvh flex-col bg-background pt-[env(safe-area-inset-top)]">
      {conn === 'offline' && (
        <div className="flex items-center gap-2 bg-warning-soft px-4 py-1.5 text-xs" role="status">
          <WifiOff className="size-3.5" /> Can’t reach your PC right now. Retrying…
        </div>
      )}
      {me.readOnly && (
        <div className="flex items-center gap-2 bg-secondary px-4 py-1.5 text-xs" data-read-only>
          <Eye className="size-3.5" /> Read-only: you can look and download. Change it on the PC.
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ErrorBoundary resetKey={`${view}:${tab}`}>
          {inChat ? (
            <ChatView />
          ) : tab === 'gallery' ? (
            <GalleryScreen readOnly={me.readOnly} />
          ) : tab === 'settings' ? (
            <SettingsScreen
              me={me}
              conn={conn}
              theme={theme}
              setTheme={setTheme}
              reloadMe={reloadMe}
              push={<PushSection allowed={me.pushAllowed} />}
            />
          ) : (
            <ChatsScreen readOnly={me.readOnly} />
          )}
        </ErrorBoundary>
      </div>
      {!inChat && (
        <nav
          className="flex shrink-0 border-t border-border bg-chrome pb-[env(safe-area-inset-bottom)]"
          aria-label="Sections"
        >
          {(
            [
              ['chats', 'Chats', MessageSquare],
              ['gallery', 'Gallery', Images],
              ['settings', 'Settings', Settings]
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                'flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px]',
                tab === id ? 'text-primary' : 'text-muted-foreground'
              )}
              aria-current={tab === id ? 'page' : undefined}
              data-phone-tab={id}
            >
              <Icon className="size-5" />
              {label}
            </button>
          ))}
        </nav>
      )}
      <ProjectChooserDialog />
      <Toaster
        theme={resolved}
        position="top-center"
        toastOptions={{
          classNames: {
            toast: '!bg-popover !text-popover-foreground !border-border !shadow-xl !text-[13px]',
            description: '!text-muted-foreground'
          }
        }}
      />
    </div>
  )
}

export function PhoneApp() {
  const [paired, setPaired] = useState(phone.paired())
  const [me, setMe] = useState<PhoneMe | null>(null)
  const [conn, setConn] = useState<Conn>(phone.connection())
  const storeLoaded = useApp((s) => s.loaded)

  useEffect(
    () =>
      phone.onAuth((on) => {
        // Unpaired (here, or revoked on the PC): back to the pairing screen, nothing kept.
        if (!on) {
          setMe(null)
          useApp.getState().set({ loaded: false })
        }
        setPaired(on)
      }),
    []
  )
  useEffect(() => phone.onConnection(setConn), [])
  useEffect(() => phone.onToast((t) => toast(t.title, { description: t.body })), [])

  const applyMe = useCallback((m: PhoneMe): void => {
    setPhonePolicy({ confirmOnPc: m.confirmOnPc })
    setPhoneReadOnly(m.readOnly)
    setMe(m)
  }, [])
  const reloadMe = useCallback((): void => {
    void phone.me().then(applyMe, () => undefined)
  }, [applyMe])

  useEffect(() => {
    if (!paired) return
    void phone.syncToken()
    phone.connect()
    const boot = bootstrap({
      run: async () => applyMe(await loadPhone()),
      loaded: () => useApp.getState().loaded,
      onError: () => undefined
    })
    boot.load()
    const offs = [
      api.onChatChanged(applyChatChange),
      api.onPartial(applyPartial),
      api.onModelsChanged(applyModelsEvent),
      api.onSessionsChanged(() => {
        void Promise.all([api.listProjects(), api.listSessions()]).then(([projects, sessions]) =>
          useApp.getState().set({ projects, sessions })
        )
        void loadActivity().catch(() => undefined)
      }),
      // Read-only, Confirm on PC or push changed on the PC.
      phone.on('policy', reloadMe),
      // Reconnected (or back on screen): the open chat in full, replacing the old copy.
      phone.onResync((sid) => loadChat(sid))
    ]
    return () => {
      boot.cancel()
      offs.forEach((off) => off())
    }
  }, [paired, applyMe, reloadMe])

  if (!paired) return <PairScreen />
  const loaded = storeLoaded && !!me
  return (
    <TooltipProvider delayDuration={400}>
      <div data-loaded={loaded || undefined} data-phone-app>
        {loaded && me ? (
          <Main me={me} conn={conn} reloadMe={reloadMe} />
        ) : (
          <div className="flex h-dvh items-center justify-center bg-background text-sm text-muted-foreground">
            Connecting to your PC…
          </div>
        )}
      </div>
    </TooltipProvider>
  )
}
