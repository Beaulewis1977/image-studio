// The window: title bar, sidebar (or the Settings menu), the screen, and the
// overlays (command palette, shortcuts sheet, toasts). Global shortcuts live
// here; Back / Forward in lib/navigation.ts.

import { lazy, Suspense, useEffect } from 'react'
import { Toaster, toast } from 'sonner'
import { api } from '@/lib/api'
import { applyModelsEvent, loadAll, loadBillingAlert, reloadLists, useApp } from '@/lib/store'
import { applyChatChange, applyPartial, loadActivity } from '@/lib/chat'
import { useNavigation } from '@/lib/navigation'
import { useHotkeys } from '@/lib/hotkeys'
import { useThemeEffect } from '@/lib/theme'
import { settingsUi, useSettingsUi } from '@/lib/settings-ui'
import { TitleBar } from '@/components/TitleBar'
import { SidebarSlot } from '@/components/SidebarSlot'
import { CommandPalette } from '@/components/CommandPalette'
import { ShortcutsDialog } from '@/components/ShortcutsDialog'
import { ProjectChooserDialog } from '@/components/ProjectChooser'
import { PresetEditorDialog } from '@/components/PresetEditor'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { HomeView } from '@/views/HomeView'
import { TrashView } from '@/views/TrashView'
import { ArchivedView } from '@/views/PlaceholderViews'
import { ProjectView } from '@/views/ProjectView'
import { GalleryView } from '@/views/GalleryView'
import { BillingView } from '@/views/BillingView'
import { BatchView } from '@/views/BatchView'
import { FilesView } from '@/views/FilesView'
import { ChatView } from '@/views/ChatView'

const SettingsView = lazy(() =>
  import('@/views/SettingsView').then((m) => ({ default: m.SettingsView }))
)

function Screen() {
  const view = useApp((s) => s.view)
  switch (view) {
    case 'settings':
      return (
        <Suspense fallback={<div className="h-full bg-background" />}>
          <SettingsView />
        </Suspense>
      )
    case 'trash':
      return <TrashView />
    case 'gallery':
      return <GalleryView />
    case 'billing':
      return <BillingView />
    case 'batch':
      return <BatchView />
    case 'files':
      return <FilesView />
    case 'session':
      return <ChatView />
    case 'project':
      return <ProjectView />
    case 'archived':
      return <ArchivedView />
    default:
      return <HomeView />
  }
}

export function App() {
  const loaded = useApp((s) => s.loaded)
  const theme = useApp((s) => s.settings.theme)
  const view = useApp((s) => s.view)
  const set = useApp((s) => s.set)
  const resolved = useThemeEffect(theme)

  useEffect(
    () =>
      // A refresh in the main process (e.g. the one at start) tells the window when it ends.
      api.onModelsChanged?.(applyModelsEvent),
    []
  )

  // Chats: messages as they arrive, partial previews, and the sessions list
  // with each session's activity (busy, waiting for you, finished).
  useEffect(() => {
    const offs = [
      api.onChatChanged?.(applyChatChange),
      api.onPartial?.(applyPartial),
      api.onSessionsChanged?.(() => {
        void reloadLists().catch(() => undefined)
        void loadActivity().catch(() => undefined)
        void loadBillingAlert()
      })
    ]
    void loadActivity().catch(() => undefined)
    void loadBillingAlert()
    // Phone access may have something to say once (its address changed).
    void api.phoneStatus?.().then(
      (s) => {
        if (s?.notice)
          toast.warning('The phone address changed', { description: s.notice, duration: 30_000 })
      },
      () => undefined
    )
    return () => offs.forEach((off) => off?.())
  }, [])

  useEffect(() => {
    void loadAll()
    // Settings' code loads in the background, so it opens without waiting.
    const t = window.setTimeout(() => void import('@/views/SettingsView'), 1500)
    return () => window.clearTimeout(t)
  }, [])

  useNavigation()
  useHotkeys([
    {
      combo: 'mod+k',
      allowInInput: true,
      handler: () => set({ paletteOpen: !useApp.getState().paletteOpen })
    },
    {
      combo: 'mod+,',
      allowInInput: true,
      handler: () => {
        if (useApp.getState().view === 'settings') settingsUi.focusSearch()
        else set({ view: 'settings' })
      }
    },
    {
      combo: 'mod+n',
      allowInInput: true,
      handler: () => set({ view: 'home', paletteOpen: false })
    },
    {
      combo: 'mod+b',
      allowInInput: true,
      handler: () => set({ sidebarOpen: !useApp.getState().sidebarOpen })
    },
    { combo: '?', handler: () => set({ shortcutsOpen: true }) },
    {
      combo: 'escape',
      when: () => useApp.getState().view === 'settings' && !useApp.getState().paletteOpen,
      handler: () => {
        if (useSettingsUi.getState().query) settingsUi.setQuery('')
      }
    }
  ])

  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full flex-col" data-loaded={loaded || undefined}>
        <TitleBar />
        <div className="flex min-h-0 flex-1">
          <SidebarSlot />
          <div className="min-w-0 flex-1">
            {loaded ? (
              <ErrorBoundary resetKey={view}>
                <Screen />
              </ErrorBoundary>
            ) : (
              <div className="h-full bg-background" aria-busy="true" />
            )}
          </div>
        </div>
      </div>
      <CommandPalette />
      <ProjectChooserDialog />
      <PresetEditorDialog />
      <ShortcutsDialog />
      <Toaster
        theme={resolved}
        position="bottom-right"
        toastOptions={{
          classNames: {
            toast: '!bg-popover !text-popover-foreground !border-border !shadow-xl !text-[13px]',
            description: '!text-muted-foreground',
            actionButton: '!bg-primary !text-primary-foreground'
          }
        }}
      />
    </TooltipProvider>
  )
}
