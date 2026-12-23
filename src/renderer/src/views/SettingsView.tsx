// Settings: one scrolling page of sections (shared/settings-registry.ts has
// the map), with the sidebar's Settings menu for moving around and
// searching. This file lays the sections out and runs the page: scroll-spy,
// links to a setting, search highlighting, ↑ Top, Home / End and Ctrl+F.
// Page mechanics adapted from Claude Session Dashboard (MIT, Copyright (c)
// 2026 Beau Lewis).

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ArrowUp, ExternalLink, FolderOpen, Monitor, Moon, Sun, Trash2 } from 'lucide-react'
import type { ProviderDates, ProviderNote } from '@shared/api'
import { formatDay, retirementNote } from '@shared/dates'
import {
  alphaFormats,
  canPreview,
  coerceEffort,
  defaultEffortLabel,
  effortLabel,
  coerceImageOptions,
  optionLabel
} from '@shared/options'
import { refKey, type Catalog, type ModelKind, type ModelRef } from '@shared/providers/types'
import { matchSetting, resolveTarget, SECTIONS, settingDef } from '@shared/settings-registry'
import { formatBytes, plural } from '@shared/format'
import { REFERENCE_EDGE_OPTION } from '@shared/edits'
import { renderPattern } from '@shared/naming'
import { EXPORT_FIELDS, EXPORT_FIELD_LABEL, GALLERY_SIZE, type ExportField } from '@shared/gallery'
import type {
  AppSettings,
  ChatModelSettings,
  ExportSettings,
  GenerationDefaults,
  SpendingSettings,
  StorageUsage
} from '@shared/types'
import { imageCapsOf, modelInfo } from '@/lib/models'
import { api, errorMessage } from '@/lib/api'
import { PrintSizesSettings } from '@/components/print/PrintSizesSettings'
import { useApp } from '@/lib/store'
import { testConnection } from '@/lib/account'
import { useHotkeys } from '@/lib/hotkeys'
import { cn, reducedMotion } from '@/lib/utils'
import {
  readLastSection,
  saveLastSection,
  settingsIn,
  settingsUi,
  useMatchCounts,
  useSettingsUi,
  visibleSettingIds
} from '@/lib/settings-ui'
import { useSearchHighlight } from '@/lib/settings-highlight'
import { applySettingsPatch, SECTION_HEADER_PX, SUB_HEADER_PX } from '@/lib/settings-actions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox, Switch } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Slider } from '@/components/ui/slider'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FfmpegRow } from '@/components/settings/FfmpegSettings'
import { GoogleVideoNotes, VideoOptionsFields } from '@/components/settings/VideoSettings'
import { ConvertControls } from '@/components/media/ConvertControls'
import { ImportDialog } from '@/components/gallery/FileDialogs'
import { ModelPicker } from '@/components/models/ModelPicker'
import { PresetList } from '@/components/PresetList'
import { PreviewInstructions, SkillsSettings } from '@/components/settings/SkillsSettings'
import { PhoneSettingsSection } from '@/components/settings/PhoneSettings'
import { BatchFolder } from '@/components/settings/BatchSettings'
import { AccessLogView, ApprovedFolders } from '@/components/settings/FileAccessSettings'
import {
  BatchBudgetField,
  BudgetFields,
  CostsProjectField,
  CreditFields,
  TimeZoneField,
  WarnAtField
} from '@/components/settings/BillingSettings'
import { BackupFields } from '@/components/settings/BackupSettings'
import { CustomEndpoints } from '@/components/settings/CustomEndpoints'
import { PriceTableField } from '@/components/settings/PriceTableSettings'
import {
  ConnectionTest,
  KeyField,
  ModelsAvailable,
  OPENAI_KEYS_PAGE,
  ProviderConnectionTest,
  ProviderKeyList
} from '@/components/settings/Account'
import {
  BackgroundControl,
  CountControl,
  ExtraControl,
  ExtrasControls,
  GifNote,
  FormatControl,
  PartialsControl,
  QualityControl,
  SizeControl
} from '@/components/settings/GenerationControls'
import { Row, SeeAlso, SettingItem, SettingsSection, SettingsSub } from '@/components/settings/page'
import { SettingsSearchField } from '@/components/settings/SettingsMenu'

// ─── Scrolling ───────────────────────────────────────────────────────────

/** Where on the page (scrollTop) a target's heading or setting sits under the sticky headers. */
function targetTop(container: HTMLElement, target: string): number | null {
  const r = resolveTarget(target)
  if (!r) return null
  const cTop = container.getBoundingClientRect().top - container.scrollTop
  if (r.kind === 'section') {
    const el = container.querySelector<HTMLElement>(`[data-settings-section="${r.id}"]`)
    if (!el || el.closest('[hidden]')) return null
    return (
      el.getBoundingClientRect().top - cTop + parseFloat(getComputedStyle(el).paddingTop || '0')
    )
  }
  if (r.kind === 'sub') {
    const el = container.querySelector<HTMLElement>(`[data-settings-sub-group="${r.id}"]`)
    if (!el || el.closest('[hidden]')) return null
    return el.getBoundingClientRect().top - cTop - SECTION_HEADER_PX
  }
  const el = container.querySelector<HTMLElement>(`[data-setting-id="${r.id}"]`)
  if (!el || el.closest('[hidden]')) return null
  const def = settingDef(r.id)
  const under = SECTION_HEADER_PX + (def?.sub ? SUB_HEADER_PX : 0) + 16
  return el.getBoundingClientRect().top - cTop - under
}

// ─── Saving ──────────────────────────────────────────────────────────────

async function saveSettings(patch: Partial<AppSettings>, what?: string): Promise<boolean> {
  try {
    await applySettingsPatch(patch)
    return true
  } catch (e) {
    toast.error(what ? `Couldn’t save ${what}` : 'Couldn’t save the setting', {
      description: errorMessage(e)
    })
    return false
  }
}

/** The settings as they are now (not as of a section's last render). */
const current = (): AppSettings => useApp.getState().settings

function updateGen(patch: Partial<GenerationDefaults>): void {
  void saveSettings({ generation: { ...current().generation, ...patch } })
}

function updateChat(patch: Partial<ChatModelSettings>): void {
  void saveSettings({ chat: { ...current().chat, ...patch } })
}

function updateSpending(patch: Partial<SpendingSettings>): void {
  void saveSettings({ spending: { ...current().spending, ...patch } })
}

function updateEdits(patch: Partial<AppSettings['edits']>): void {
  void saveSettings({ edits: { ...current().edits, ...patch } })
}

function pickCreateModel(kind: ModelKind, ref: ModelRef): void {
  if (kind === 'video') {
    updateGen({ videoModel: ref })
    return
  }
  const catalog = useApp.getState().models.catalog
  const generation = current().generation
  const info = modelInfo(catalog, ref)
  const { value, changes } = coerceImageOptions(generation, imageCapsOf(catalog, ref), info?.label)
  void saveSettings({ generation: { ...generation, ...value, imageModel: ref } }).then((ok) => {
    if (ok && changes.length)
      toast(`Adjusted for ${info?.label ?? ref.model}`, { description: changes.join(' · ') })
  })
}

function pickChatModel(_kind: ModelKind, ref: ModelRef): void {
  const chat = current().chat
  const info = modelInfo(useApp.getState().models.catalog, ref)
  const { value, changes } = coerceEffort(chat.reasoningEffort, info?.chat)
  void saveSettings({ chat: { ...chat, model: ref, reasoningEffort: value } }).then((ok) => {
    if (ok && changes.length)
      toast(`Adjusted for ${info?.label ?? ref.model}`, { description: changes.join(' · ') })
  })
}

/** Your custom endpoints (Phase 10a) that you can use (a key, or a server on this PC). */
function customProvidersOf(catalog: Catalog | null) {
  return (catalog?.providers ?? []).filter((p) => p.kind === 'custom' && p.hasKey)
}

// ─── The page ────────────────────────────────────────────────────────────

/**
 * The Settings page. Opening it takes two steps, each its own task: first an
 * empty page (all the click itself has to do), then the page proper, whose
 * sections go on one per task (see RevealSections). No one step blocks for long.
 */
export function SettingsView() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 0)
    return () => window.clearTimeout(t)
  }, [])
  if (!ready) return <main aria-label="Settings" className="relative h-full bg-background" />
  return <SettingsPage />
}

/**
 * The page itself: scrolling, links and search. It reads no settings: each
 * section reads its own (see The sections).
 */
function SettingsPage() {
  const set = useApp((s) => s.set)
  const query = useSettingsUi((s) => s.query)
  // Every section is on the page (they arrive in steps): data-all-sections says so.
  const allSections = useSettingsUi((s) => s.revealed >= SECTIONS.length)
  const [showTop, setShowTop] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const spyLockUntil = useRef(0)
  const saveTimer = useRef<number | undefined>(undefined)

  const spy = useCallback((): void => {
    const c = scrollRef.current
    if (!c) return
    setShowTop(c.scrollTop > 480)
    if (performance.now() < spyLockUntil.current) return
    const top = c.getBoundingClientRect().top
    const sections = [...c.querySelectorAll<HTMLElement>('[data-settings-section]:not([hidden])')]
    if (!sections.length) return
    let active = sections[0]
    for (const s of sections)
      if (s.getBoundingClientRect().top - top <= SECTION_HEADER_PX + 8) active = s
    if (c.scrollTop + c.clientHeight >= c.scrollHeight - 2 && c.scrollTop > 0) {
      const shown = sections.filter((s) => s.getBoundingClientRect().top - top < c.clientHeight)
      active = shown[shown.length - 1] ?? active
    }
    let sub: string | null = null
    for (const g of active.querySelectorAll<HTMLElement>('[data-settings-sub-group]:not([hidden])'))
      if (g.getBoundingClientRect().top - top <= SECTION_HEADER_PX + SUB_HEADER_PX + 8)
        sub = g.dataset.settingsSubGroup ?? null
    const section = active.dataset.settingsSection as Parameters<typeof settingsUi.setActive>[0]
    settingsUi.setActive(section, sub)
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => saveLastSection(sub ?? section), 400)
  }, [])

  const scrollToTarget = useCallback((target: string, smooth: boolean): void => {
    const r = resolveTarget(target)
    const c = scrollRef.current
    if (!r || !c) return
    const ui = useSettingsUi.getState()
    if (ui.query.trim()) {
      const shown = visibleSettingIds(ui.query)
      const hidden =
        r.kind === 'setting'
          ? !matchSetting(settingDef(r.id)!, ui.query).match
          : settingsIn(shown, r.kind === 'sub' ? { sub: r.id } : { section: r.section }).length ===
            0
      if (hidden) settingsUi.setQuery('')
    }
    if (ui.collapsed[r.section]) settingsUi.toggleCollapsed(r.section, false)
    const def = r.kind === 'setting' ? settingDef(r.id) : undefined
    const go = (to: string, kind: 'section' | 'sub' | 'setting'): void => {
      const y = targetTop(c, to)
      if (y === null) return
      settingsUi.setActive(
        r.section,
        kind === 'sub' ? to : kind === 'setting' ? (def?.sub ?? null) : null
      )
      const behavior: ScrollBehavior = smooth && !reducedMotion() ? 'smooth' : 'auto'
      spyLockUntil.current = performance.now() + (behavior === 'smooth' ? 900 : 50)
      c.scrollTo({ top: Math.max(0, Math.round(y)), behavior })
      if (kind === 'setting') settingsUi.highlight(to)
      saveLastSection(kind === 'setting' ? (def?.sub ?? r.section) : to)
    }
    const started = performance.now()
    const token = settingsUi.startLink()
    const tick = (): void => {
      if (!settingsUi.linkCurrent(token)) return
      if (targetTop(c, r.id) !== null) return go(r.id, r.kind)
      // Sections still going on the page can hold the target; give them time.
      if (
        performance.now() - started < 1500 ||
        useSettingsUi.getState().revealed < SECTIONS.length
      ) {
        requestAnimationFrame(tick)
        return
      }
      if (r.kind === 'setting')
        go(
          def?.sub && targetTop(c, def.sub) !== null ? def.sub : r.section,
          def?.sub ? 'sub' : 'section'
        )
    }
    requestAnimationFrame(tick)
  }, [])

  const target = useApp((s) => s.settingsSection)
  const firstRender = useRef(true)
  useLayoutEffect(() => {
    const first = firstRender.current
    firstRender.current = false
    if (target) {
      scrollToTarget(target, !first)
      set({ settingsSection: null })
      return
    }
    if (first) {
      const last = readLastSection()
      if (last) scrollToTarget(last, false)
    }
  }, [target, set, scrollToTarget])

  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current)
      settingsUi.cancelLink()
    },
    []
  )

  useSearchHighlight(pageRef, query)
  useEffect(() => {
    requestAnimationFrame(spy)
  }, [query, spy])

  useHotkeys([
    { combo: 'mod+f', allowInInput: true, handler: () => settingsUi.focusSearch() },
    {
      combo: 'home',
      handler: () =>
        scrollRef.current?.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })
    },
    {
      combo: 'end',
      handler: () => {
        // The real end: every section on the page first (as a search does), then go there.
        settingsUi.cancelLink()
        settingsUi.revealAll()
        const go = (): void => {
          const c = scrollRef.current
          if (!c) return
          if (!c.closest('main[data-all-sections]')) return void requestAnimationFrame(go)
          c.scrollTo({ top: c.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' })
        }
        requestAnimationFrame(go)
      }
    }
  ])

  const searching = query.trim() !== ''

  return (
    <main
      aria-label="Settings"
      className="relative h-full bg-background"
      data-all-sections={allSections || undefined}
    >
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto"
        data-nav-scroll="main"
        onScroll={spy}
        onWheel={() => settingsUi.cancelLink()}
        onPointerDown={() => settingsUi.cancelLink()}
        id="settings-scroll"
      >
        <div ref={pageRef} className="mx-auto max-w-[780px] px-10 pt-8 pb-[40vh]">
          <h1 className="text-[20px] font-semibold tracking-[-0.015em]">Settings</h1>
          <SettingsIntro />
          <PageSearchField />
          {searching && <NoResults />}

          <RevealSections />
          <GeneralSection />
          <AccountSection />
          <GenerationSection />
          <ChatSection />
          <PresetsSection />
          <SkillsSection />
          <BillingSection />
          <LibrarySection />
          <FilesSection />
          <GallerySection />
          <PhoneSection />
          <BatchSection />
          <VideoSection />
          <DataSection />
          <AdvancedSection />
          <SeeAlsoFooter />
        </div>
      </div>
      <button
        type="button"
        onClick={() =>
          scrollRef.current?.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })
        }
        aria-label="Back to the top"
        tabIndex={showTop ? 0 : -1}
        aria-hidden={!showTop}
        className={cn(
          'absolute right-6 bottom-6 z-30 flex h-8 items-center gap-1.5 rounded-full border border-border bg-popover px-3 text-xs font-medium text-foreground shadow-md transition-[opacity,transform] duration-150 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none motion-reduce:transition-none',
          showTop ? 'opacity-100' : 'pointer-events-none translate-y-2 opacity-0'
        )}
        data-top-button
      >
        <ArrowUp className="size-3.5" /> Top
      </button>
    </main>
  )
}

// ─── The sections ────────────────────────────────────────────────────────
// One component each, memoized and without props: each reads only the settings
// it shows, so a change in one section renders that section again, not the
// whole page. Saves read the settings as they are now (current()), never as of
// a section's last render.

const GeneralSection = memo(function GeneralSection() {
  const theme = useApp((s) => s.settings.theme)
  const restoreLastView = useApp((s) => s.settings.restoreLastView)
  const openAtLogin = useApp((s) => s.settings.openAtLogin)
  return (
    <SettingsSection id="general">
      <SettingItem id="general.theme">
        <Row label="Theme">
          <Segmented
            ariaLabel="Theme"
            value={theme}
            onChange={(t) => void saveSettings({ theme: t })}
            options={[
              { value: 'light', label: 'Light', icon: <Sun /> },
              { value: 'dark', label: 'Dark', icon: <Moon /> },
              { value: 'system', label: 'System', icon: <Monitor /> }
            ]}
          />
        </Row>
      </SettingItem>
      <SettingItem id="general.restore">
        <Row
          label="Reopen where I left off"
          hint="Start on the screen that was open when the app closed."
        >
          <Switch
            checked={restoreLastView}
            onCheckedChange={(v) => void saveSettings({ restoreLastView: v })}
            aria-label="Reopen where I left off"
          />
        </Row>
      </SettingItem>
      <SettingItem id="general.login">
        <Row
          label="Open when I sign in to Windows"
          hint="Off by default. Windows starts the app for you when you sign in (the installed or portable app)."
        >
          <Switch
            checked={openAtLogin}
            onCheckedChange={(v) => void saveSettings({ openAtLogin: v })}
            aria-label="Open when I sign in to Windows"
          />
        </Row>
      </SettingItem>
      <SettingItem id="general.language">
        <Row label="Language" hint="More languages may come later.">
          <span className="text-[13px] text-muted-foreground">English</span>
        </Row>
      </SettingItem>
    </SettingsSection>
  )
})

const AccountSection = memo(function AccountSection() {
  const set = useApp((s) => s.set)
  return (
    <SettingsSection id="account">
      <SettingsSub id="account-keys">
        <SettingItem id="account.api-key">
          <Row
            stack
            label="API keys"
            hint="The key in use is used for every request. Save several (e.g. one per OpenAI project) and switch between them. Saved encrypted with Windows; shown masked, never logged, and only ever sent to api.openai.com."
          >
            <ProviderKeyList
              provider="openai"
              label="OpenAI"
              placeholder="sk-proj-…"
              keysPage={OPENAI_KEYS_PAGE}
              keysPageLabel="Create a key on platform.openai.com"
              onKeyInUseChanged={async (has) => {
                if (has) await testConnection()
                else useApp.getState().set({ connection: null, models: await api.models() })
              }}
            />
          </Row>
        </SettingItem>
        <SettingItem id="account.admin-key">
          <Row
            stack
            label="Admin key (optional)"
            hint="Lets Billing read your organization’s actual spend from OpenAI’s Costs API. It’s a powerful key (OpenAI’s Admin keys can manage your whole organization), so the app only ever sends it to that one read-only request, never to generate images. Create it with an expiry date. Not needed: Billing → Match my balance works without it."
          >
            <KeyField kind="admin" />
          </Row>
        </SettingItem>
        <SettingItem id="account.test">
          <Row
            stack
            label="Test connection"
            hint="Lists the models your key can use. Free: no image is generated."
          >
            <ConnectionTest />
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="account-models">
        <SettingItem id="account.models">
          <Row
            stack
            label="Models available"
            hint="Read from OpenAI and matched to what the app knows about each model. A chat model it doesn’t know yet shows as New: until you enter its prices, every request asks first, and the daily cap stops it."
          >
            <ModelsAvailable />
          </Row>
        </SettingItem>
        <SettingItem id="account.notes">
          <ProviderNotes />
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="account-google">
        <SettingItem id="account.google-keys">
          <Row
            stack
            label="Google Gemini API keys"
            hint="Use a key from a Google Cloud project with billing (the paid tier): on the free tier Google uses your prompts and images to improve its products. Saved encrypted with Windows; shown masked, never logged, and only ever sent to generativelanguage.googleapis.com. The app never uses your Google sign-in or subscription."
          >
            <ProviderKeyList
              provider="google"
              label="Google"
              placeholder="AIza…"
              keysPage="https://aistudio.google.com/api-keys"
              keysPageLabel="Create a key in Google AI Studio"
              onKeyInUseChanged={async () => {
                set({ models: await api.models() })
              }}
            />
          </Row>
        </SettingItem>
        <SettingItem id="account.google-models">
          <Row
            stack
            label="Google models available"
            hint="Test the connection (free), and the Gemini chat and Nano Banana image models the app knows that your key can use. A chat model it doesn’t know yet shows as New: until you enter its prices, every request asks first, and the daily cap stops it. Google’s terms: aistudio.google.com/docs/terms."
          >
            <div className="space-y-3">
              <ProviderConnectionTest provider="google" label="Google" />
              <ModelsAvailable provider="google" label="Google" />
            </div>
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="account-anthropic">
        <SettingItem id="account.anthropic-keys">
          <Row
            stack
            label="Anthropic API keys"
            hint="Use a key tied to one workspace (its own, with a spend limit, is best): the Claude Console asks for its scope when you create it. Saved encrypted with Windows; shown masked, never logged, and only ever sent to api.anthropic.com. The app never uses your Claude sign-in or subscription."
          >
            <ProviderKeyList
              provider="anthropic"
              label="Anthropic"
              placeholder="sk-ant-…"
              keysPage="https://platform.claude.com/keys/api-keys"
              keysPageLabel="Create a key in the Claude Console"
              onKeyInUseChanged={async () => {
                set({ models: await api.models() })
              }}
            />
          </Row>
        </SettingItem>
        <SettingItem id="account.anthropic-models">
          <Row
            stack
            label="Claude models available"
            hint="Test the connection (free), and the Claude chat models the app knows that your key can use. Claude makes no images: in Chat mode it uses the image and video models you pick. A chat model it doesn’t know yet shows as New: until you enter its prices, every request asks first, and the daily cap stops it. Anthropic deletes what’s sent within 30 days and doesn’t train on it by default: privacy.claude.com."
          >
            <div className="space-y-3">
              <ProviderConnectionTest provider="anthropic" label="Anthropic" />
              <ModelsAvailable provider="anthropic" label="Anthropic" />
            </div>
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="account-custom">
        <SettingItem id="account.custom-endpoints">
          <Row
            stack
            label="Custom endpoints"
            hint="OpenAI-compatible servers you add yourself: an aggregator (OpenRouter, Groq, Together…) or a model server on this PC (LM Studio, Ollama…). Chat and new images, one image per send. Your prompts and images go to that server, under its own terms. Prices can’t be read from it: enter them (blank is unknown, and the daily cap stops an unknown price)."
          >
            <CustomEndpoints />
          </Row>
        </SettingItem>
      </SettingsSub>
    </SettingsSection>
  )
})

const GenerationSection = memo(function GenerationSection() {
  const gen = useApp((s) => s.settings.generation)
  const edits = useApp((s) => s.settings.edits)
  const catalog = useApp((s) => s.models.catalog)
  const now = new Date()
  const imageInfo = modelInfo(catalog, gen.imageModel)
  const imageCaps = imageCapsOf(catalog, gen.imageModel)
  const imageLabel = imageInfo?.label ?? gen.imageModel.model
  const videoInfo = modelInfo(catalog, gen.videoModel)
  const imageProvider = catalog?.providers.find((p) => p.id === gen.imageModel.provider)
  return (
    <SettingsSection id="generation">
      <SettingsSub id="generation-model">
        <SettingItem id="generation.image-model">
          <Row
            label="Image and video model"
            hint={
              <>
                {imageInfo?.blurb ?? 'Not in the models list yet'}
                {imageProvider ? ` · ${imageProvider.label}` : ''}.
                {retirementNote(imageInfo?.shutdownDate, now) && (
                  <span className="ml-1 text-warning">
                    {retirementNote(imageInfo?.shutdownDate, now)}.
                  </span>
                )}
                {imageProvider?.fetchedAt && !imageInfo && (
                  <span className="ml-1 text-destructive">Your key can’t use this model.</span>
                )}
                {videoInfo && <span className="ml-1">Video: {videoInfo.label}.</span>}
              </>
            }
          >
            <ModelPicker
              kinds={['image', 'video']}
              ariaLabel="Image model"
              value={{ image: gen.imageModel, video: gen.videoModel }}
              onPick={pickCreateModel}
              align="end"
              className="w-[280px]"
            />
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="generation-output">
        <SettingItem id="generation.size">
          <Row
            label="Size"
            hint={
              imageCaps.sizes.custom
                ? 'Auto, a standard size, or a custom size up to 4K.'
                : 'The sizes this model takes.'
            }
          >
            <SizeControl
              key={refKey(gen.imageModel)}
              value={gen.size}
              caps={imageCaps}
              label={imageLabel}
              onChange={(size) => updateGen({ size })}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.quality">
          <Row
            label="Quality"
            hint="Higher quality takes longer and costs more. Auto lets the model choose."
          >
            <QualityControl
              value={gen.quality}
              caps={imageCaps}
              label={imageLabel}
              onChange={(quality) => updateGen({ quality })}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.count">
          <Row
            label="Images per message"
            hint={
              imageCaps.singleImageFormats?.includes(gen.format)
                ? `${optionLabel(gen.format)} output is one image per request.`
                : imageCaps.maxCount === 1
                  ? 'This model makes one image per message.'
                  : `Each image is billed separately (up to ${imageCaps.maxCount}).`
            }
          >
            <CountControl
              value={gen.count}
              max={imageCaps.singleImageFormats?.includes(gen.format) ? 1 : imageCaps.maxCount}
              onChange={(count) => updateGen({ count })}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.format">
          <Row
            label="File format"
            hint={
              gen.format === 'gif'
                ? 'Animated GIF (2–16 frames). May need preview access on your OpenAI account.'
                : gen.format === 'svg'
                  ? 'Editable vector graphics, one per request. May need preview access on your account.'
                  : 'PNG keeps every detail; JPEG and WebP are smaller.'
            }
          >
            <FormatControl
              value={gen.format}
              caps={imageCaps}
              label={imageLabel}
              onChange={(format) => {
                const patch: Partial<GenerationDefaults> = { format }
                if (imageCaps.singleImageFormats?.includes(format)) patch.count = 1
                if (gen.background === 'transparent' && !alphaFormats(imageCaps).includes(format)) {
                  patch.background = 'auto'
                  toast('Background set to Auto', {
                    description: `${optionLabel(format)} has no transparency.`
                  })
                }
                updateGen(patch)
              }}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.background">
          <Row label="Background" hint="Transparent needs PNG or WebP.">
            <BackgroundControl
              value={gen.background}
              format={gen.format}
              caps={imageCaps}
              label={imageLabel}
              onChange={(background) => updateGen({ background })}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.extras">
          <Row
            stack
            label={`${imageLabel} options`}
            hint={
              imageCaps.extras.length
                ? 'Options only this model has (from its provider’s docs).'
                : 'This model has no extra options.'
            }
          >
            <div className="space-y-2">
              <ExtrasControls
                values={gen}
                caps={imageCaps}
                provider={gen.imageModel.provider}
                onChange={(id, v) => updateGen({ extras: { ...gen.extras, [id]: v } })}
                row={(spec, control) => (
                  <div
                    key={spec.id}
                    className="flex items-center justify-between gap-4"
                    data-extra={spec.id}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px]">{spec.label}</div>
                      {spec.help && (
                        <div className="text-2xs text-muted-foreground">{spec.help}</div>
                      )}
                    </div>
                    {control}
                  </div>
                )}
              />
            </div>
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="generation-mode">
        <SettingItem id="generation.mode">
          <Row
            label="Mode for new chats"
            hint={
              gen.mode === 'chat'
                ? 'The chat model improves your prompt and keeps the conversation’s context, so follow-ups edit the right image.'
                : gen.mode === 'general'
                  ? 'A text chat with the chat model: no images or videos are made unless you switch modes.'
                  : 'Your exact prompt goes to the image model, with no rewriting.'
            }
          >
            <Segmented
              ariaLabel="Mode"
              value={gen.mode}
              onChange={(mode) => updateGen({ mode })}
              options={[
                { value: 'chat', label: 'Chat' },
                { value: 'direct', label: 'Direct' },
                { value: 'general', label: 'General' }
              ]}
            />
          </Row>
        </SettingItem>
        <SettingItem id="generation.streaming">
          <Row
            label="Show previews while generating"
            hint={
              canPreview(gen.format, imageCaps)
                ? 'Partial images while it renders. Each preview adds a little to the cost.'
                : imageCaps.maxPartialImages === 0
                  ? `${imageLabel} doesn’t send previews.`
                  : `${optionLabel(gen.format)} output doesn’t stream previews.`
            }
          >
            <div className="flex items-center gap-3">
              <PartialsControl
                value={gen.stream ? gen.partialImages : 0}
                caps={imageCaps}
                format={gen.format}
                onChange={(n) => updateGen({ partialImages: n, stream: n > 0 })}
              />
            </div>
          </Row>
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="generation-edits">
        <SettingItem id="edits.location">
          <Row
            label="Remove location before sending"
            hint="When an image you attach has GPS or place data, the app sends a copy without it. Your file is never changed; other metadata is listed in the tray’s Details."
          >
            <Switch
              checked={edits.removeLocation}
              onCheckedChange={(v) => updateEdits({ removeLocation: v })}
              aria-label="Remove location before sending"
            />
          </Row>
        </SettingItem>
        <SettingItem id="edits.reference-size">
          <Row
            label={`Send references at most ${REFERENCE_EDGE_OPTION} px`}
            hint="Offers a smaller copy of larger references (you OK it when you send), to save on input tokens. Off: images are only made smaller when they’re over the model’s limits."
          >
            <Switch
              checked={edits.maxReferenceEdge !== null}
              onCheckedChange={(v) =>
                updateEdits({ maxReferenceEdge: v ? REFERENCE_EDGE_OPTION : null })
              }
              aria-label={`Send references at most ${REFERENCE_EDGE_OPTION} px`}
            />
          </Row>
        </SettingItem>
        <SettingItem id="edits.variations">
          <Row
            label="Variations"
            hint="How many “Variations…” makes by default. Each one is billed; the estimate shows first."
          >
            <Select
              value={String(edits.variationCount)}
              onValueChange={(v) => updateEdits({ variationCount: Number(v) })}
            >
              <SelectTrigger aria-label="Variations" className="w-[120px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
        </SettingItem>
      </SettingsSub>
    </SettingsSection>
  )
})

const ChatSection = memo(function ChatSection() {
  const chat = useApp((s) => s.settings.chat)
  const catalog = useApp((s) => s.models.catalog)
  const projects = useApp((s) => s.projects)
  const now = new Date()
  const chatInfo = modelInfo(catalog, chat.model)
  const efforts = chatInfo?.chat?.efforts
  const chatProvider = catalog?.providers.find((p) => p.id === chat.model.provider)
  return (
    <SettingsSection id="chat">
      <SettingItem id="chat.model">
        <Row
          label="Chat model"
          hint={
            <>
              {chatInfo?.blurb ?? 'Not in the models list yet'}
              {chatProvider ? ` · ${chatProvider.label}` : ''}.
              {retirementNote(chatInfo?.shutdownDate, now) && (
                <span className="ml-1 text-warning">
                  {retirementNote(chatInfo?.shutdownDate, now)}.
                </span>
              )}
              {chatProvider?.fetchedAt && !chatInfo && (
                <span className="ml-1 text-destructive">Your key can’t use this model.</span>
              )}
            </>
          }
        >
          <ModelPicker
            kinds={['chat']}
            ariaLabel="Chat model"
            value={{ chat: chat.model }}
            onPick={pickChatModel}
            align="end"
            className="w-[280px]"
          />
        </Row>
      </SettingItem>
      <SettingItem id="chat.effort">
        <Row
          label="Reasoning effort"
          hint={
            efforts
              ? `The default for new chats (each chat can change it in its Chat picker). Values ${chatInfo?.label ?? 'this model'} accepts${efforts.unconfirmed ? ' (not all listed in OpenAI’s docs)' : ''}${efforts.defaultUnconfirmed ? '' : `; its default is ${effortLabel(efforts.default)}`}.`
              : 'This model has no effort setting.'
          }
        >
          <Select
            value={chat.reasoningEffort}
            onValueChange={(v) => updateChat({ reasoningEffort: v })}
            disabled={!efforts}
          >
            <SelectTrigger aria-label="Reasoning effort" className="w-[200px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">
                {efforts ? defaultEffortLabel(efforts) : 'Default'}
              </SelectItem>
              {(efforts?.values ?? []).map((e) => (
                <SelectItem key={e} value={e}>
                  {effortLabel(e)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      </SettingItem>
      <SettingItem id="chat.instructions">
        <InstructionsField
          key={chat.systemInstructions}
          value={chat.systemInstructions}
          onSave={(systemInstructions) => updateChat({ systemInstructions })}
        />
      </SettingItem>
      <SettingItem id="chat.preview">
        <PreviewInstructions projects={projects.filter((p) => !p.archived)} />
      </SettingItem>
    </SettingsSection>
  )
})

const PresetsSection = memo(function PresetsSection() {
  return (
    <SettingsSection id="presets">
      <SettingItem id="presets.list">
        <PresetList projectId={null} />
      </SettingItem>
    </SettingsSection>
  )
})

const SkillsSection = memo(function SkillsSection() {
  return (
    <SettingsSection id="skills">
      <SettingItem id="skills.list">
        <SkillsSettings />
      </SettingItem>
    </SettingsSection>
  )
})

const BillingSection = memo(function BillingSection() {
  const spending = useApp((s) => s.settings.spending)
  const catalog = useApp((s) => s.models.catalog)
  const customProviders = customProvidersOf(catalog)
  return (
    <SettingsSection id="billing">
      <SettingItem id="billing.ask-above">
        <UsdField
          key={spending.askAboveUsd}
          label="Ask before sending above"
          hint="Every message and tool call shows its estimated cost. The app asks first only above this amount, when the price isn’t known, or for video."
          value={spending.askAboveUsd}
          min={0}
          onSave={(askAboveUsd) => updateSpending({ askAboveUsd })}
        />
      </SettingItem>
      <SettingItem id="billing.daily-cap">
        <DailyCapField
          key={spending.dailyCap.usd}
          value={spending.dailyCap}
          onSave={(dailyCap) => updateSpending({ dailyCap })}
        />
      </SettingItem>
      <SettingItem id="billing.credit">
        <CreditFields spending={spending} save={updateSpending} />
      </SettingItem>
      <SettingItem id="billing.google-credit">
        <CreditFields spending={spending} save={updateSpending} provider="google" label="Google" />
      </SettingItem>
      <SettingItem id="billing.anthropic-credit">
        <CreditFields
          spending={spending}
          save={updateSpending}
          provider="anthropic"
          label="Anthropic"
        />
      </SettingItem>
      <SettingItem id="billing.budgets">
        <BudgetFields
          spending={spending}
          save={updateSpending}
          providers={[
            { id: 'openai', label: 'OpenAI' },
            { id: 'google', label: 'Google Gemini' },
            { id: 'anthropic', label: 'Anthropic' },
            ...customProviders.map((p) => ({ id: p.id, label: p.label }))
          ]}
        />
      </SettingItem>
      <SettingItem id="billing.warn-at">
        <WarnAtField key={spending.warnAt.join()} spending={spending} save={updateSpending} />
      </SettingItem>
      <SettingItem id="billing.time-zone">
        <TimeZoneField key={spending.timeZone ?? ''} spending={spending} save={updateSpending} />
      </SettingItem>
      <SettingItem id="billing.prices">
        <PriceTableField spending={spending} save={updateSpending} />
      </SettingItem>
      <SettingItem id="billing.costs-project">
        <CostsProjectField
          key={spending.providers.openai?.costsProjectId ?? ''}
          spending={spending}
          save={updateSpending}
        />
      </SettingItem>
    </SettingsSection>
  )
})

const LibrarySection = memo(function LibrarySection() {
  const library = useApp((s) => s.settings.library)
  const removeLocation = useApp((s) => s.settings.edits.removeLocation)
  return (
    <SettingsSection id="library">
      <SettingItem id="library.folder">
        <LibraryFolder />
      </SettingItem>
      <SettingItem id="library.pattern">
        <PatternField
          key={library.namePattern}
          value={library.namePattern}
          onSave={(namePattern) =>
            saveSettings({ library: { ...current().library, namePattern } }, 'the pattern')
          }
        />
      </SettingItem>
      <SettingItem id="library.autosave">
        <Row
          label="Save images automatically"
          hint="Save every generated image to the library folder as it arrives."
        >
          <Switch
            checked={library.autoSave}
            onCheckedChange={(v) =>
              void saveSettings({ library: { ...current().library, autoSave: v } })
            }
            aria-label="Save images automatically"
          />
        </Row>
      </SettingItem>
      <SettingItem id="library.export">
        <ExportDefaults
          value={library.export}
          removeLocation={removeLocation}
          onChange={(exp) => void saveSettings({ library: { ...current().library, export: exp } })}
        />
      </SettingItem>
      <SettingItem id="library.print">
        <PrintSizesSettings />
      </SettingItem>
      <SettingItem id="library.import">
        <ImportRow />
      </SettingItem>
      <SettingItem id="library.missing">
        <MissingRow />
      </SettingItem>
      <SettingItem id="library.metadata">
        <Row
          label="Metadata with saved images"
          hint="Prompt, model and options saved with each image. Inside the PNG: other formats get a sidecar .json."
        >
          <Segmented
            ariaLabel="Metadata with exports"
            value={library.metadata}
            onChange={(metadata) =>
              void saveSettings({ library: { ...current().library, metadata } })
            }
            options={[
              { value: 'none', label: 'None' },
              { value: 'sidecar', label: 'Sidecar .json' },
              { value: 'png-text', label: 'In the PNG' }
            ]}
          />
        </Row>
      </SettingItem>
    </SettingsSection>
  )
})

const GallerySection = memo(function GallerySection() {
  const gallery = useApp((s) => s.settings.gallery)
  return (
    <SettingsSection id="gallery">
      <SettingItem id="gallery.view">
        <Row label="Default view" hint="Square tiles, whole images, or a list with details.">
          <Segmented
            ariaLabel="Default view"
            value={gallery.view}
            onChange={(view) => void saveSettings({ gallery: { ...current().gallery, view } })}
            options={[
              { value: 'square', label: 'Square' },
              { value: 'fit', label: 'Whole image' },
              { value: 'list', label: 'List' }
            ]}
          />
        </Row>
      </SettingItem>
      <SettingItem id="gallery.size">
        <GallerySize
          key={gallery.size}
          value={gallery.size}
          onSave={(size) => void saveSettings({ gallery: { ...current().gallery, size } })}
        />
      </SettingItem>
      <SettingItem id="gallery.sort">
        <Row label="Sort by">
          <Segmented
            ariaLabel="Sort by"
            value={gallery.sort}
            onChange={(sort) => void saveSettings({ gallery: { ...current().gallery, sort } })}
            options={[
              { value: 'newest', label: 'Newest' },
              { value: 'oldest', label: 'Oldest' },
              { value: 'name', label: 'Name' },
              { value: 'cost', label: 'Cost' },
              { value: 'rating', label: 'Rating' }
            ]}
          />
        </Row>
      </SettingItem>
      <SettingItem id="gallery.uploads">
        <Row
          label="Show uploaded images in All"
          hint="Images you attached (copies in the app’s data folder). Off: they show under the Uploaded filter only."
        >
          <Switch
            checked={gallery.includeUploads}
            onCheckedChange={(v) =>
              void saveSettings({ gallery: { ...current().gallery, includeUploads: v } })
            }
            aria-label="Show uploaded images in All"
          />
        </Row>
      </SettingItem>
    </SettingsSection>
  )
})

const FilesSection = memo(function FilesSection() {
  return (
    <SettingsSection id="files">
      <SettingsSub id="files-folders">
        <SettingItem id="files.folders">
          <ApprovedFolders />
        </SettingItem>
      </SettingsSub>
      <SettingsSub id="files-log">
        <SettingItem id="files.log">
          <AccessLogView />
        </SettingItem>
      </SettingsSub>
    </SettingsSection>
  )
})

const PhoneSection = memo(function PhoneSection() {
  return (
    <SettingsSection id="phone">
      <PhoneSettingsSection />
    </SettingsSection>
  )
})

const BatchSection = memo(function BatchSection() {
  const spending = useApp((s) => s.settings.spending)
  return (
    <SettingsSection id="batch">
      <SettingItem id="batch.folder">
        <BatchFolder />
      </SettingItem>
      <SettingItem id="batch.budget">
        <BatchBudgetField spending={spending} save={updateSpending} />
      </SettingItem>
    </SettingsSection>
  )
})

const VideoSection = memo(function VideoSection() {
  const gen = useApp((s) => s.settings.generation)
  const animation = useApp((s) => s.settings.animation)
  const catalog = useApp((s) => s.models.catalog)
  const imageCaps = imageCapsOf(catalog, gen.imageModel)
  const imageLabel = modelInfo(catalog, gen.imageModel)?.label ?? gen.imageModel.model
  const videoInfo = modelInfo(catalog, gen.videoModel)
  return (
    <SettingsSection id="video">
      <SettingItem id="video.status">
        <Row
          stack
          label="Google video (Gemini Omni)"
          hint="Videos with Gemini Omni 1.2 Flash and your Gemini key: what the composer starts with (each chat and project can change it)."
        >
          <div className="space-y-3" data-google-video>
            <VideoOptionsFields
              value={gen.video}
              model={videoInfo?.video ? videoInfo : undefined}
              offer={catalog?.models.find((m) => m.video && m.priceHint)}
              onChange={(video) => updateGen({ video })}
            />
            <GoogleVideoNotes />
          </div>
        </Row>
      </SettingItem>
      <FfmpegRow />
      <SettingItem id="video.convert">
        <Row
          stack
          label="Conversion defaults (Convert… only)"
          hint="What Convert… and Make animation… start with: converting images you already have, on this PC with ffmpeg, free. This isn’t the format new images are made in (that’s the composer’s Options, or Generation defaults)."
        >
          <div className="space-y-1" data-convert-defaults>
            <ConvertControls
              value={animation}
              onChange={(p) => void saveSettings({ animation: { ...current().animation, ...p } })}
              frames
              row={(label, control, hint) => (
                <div key={label} className="flex items-center justify-between gap-4 py-0.5">
                  <div className="min-w-0">
                    <div className="text-[13px]">{label}</div>
                    {hint && <div className="text-2xs text-muted-foreground">{hint}</div>}
                  </div>
                  {control}
                </div>
              )}
            />
          </div>
        </Row>
      </SettingItem>
      <SettingItem id="video.gif">
        <Row
          stack
          label="Animated GIF defaults"
          hint="GPT-Image 2.6 Sunburst and Flare make animated GIFs (Images API; it may need preview access on your OpenAI account). Pick GIF as the file format in the composer or under Generation defaults."
        >
          {imageCaps.extras.some((x) => x.id === 'frameCount') ? (
            <div className="space-y-2" data-gif-defaults>
              {imageCaps.extras
                .filter((x) => x.id === 'frameCount' || x.id === 'frameDuration')
                .map((spec) => (
                  <div
                    key={spec.id}
                    className="flex items-center justify-between gap-4"
                    data-extra={spec.id}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px]">{spec.label}</div>
                      {spec.help && (
                        <div className="text-2xs text-muted-foreground">{spec.help}</div>
                      )}
                    </div>
                    {spec.unavailable ? (
                      <span className="text-2xs text-muted-foreground">
                        Unavailable: {spec.unavailable}
                      </span>
                    ) : (
                      <ExtraControl
                        spec={spec}
                        value={gen.extras[spec.id]}
                        onChange={(v) => updateGen({ extras: { ...gen.extras, [spec.id]: v } })}
                      />
                    )}
                  </div>
                ))}
              <GifNote values={{ ...gen, format: 'gif' }} caps={imageCaps} />
              <div
                className="flex items-center justify-between gap-3 rounded-md bg-secondary px-2.5 py-1.5 text-2xs"
                data-gif-default-format
              >
                {gen.format === 'gif' ? (
                  <span>New images are made as GIFs by default.</span>
                ) : (
                  <>
                    <span>
                      New images are made as {optionLabel(gen.format)} by default: these apply only
                      when Format is GIF (in the composer’s Options, or here).
                    </span>
                    {imageCaps.formats.includes('gif') && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => updateGen({ format: 'gif' })}
                      >
                        Make GIF the default
                      </Button>
                    )}
                  </>
                )}
              </div>
              {imageCaps.refusedFormats?.gif && (
                <p className="text-2xs text-warning" data-gif-refused>
                  {imageCaps.refusedFormats.gif}.
                </p>
              )}
            </div>
          ) : (
            <p className="text-2xs text-muted-foreground" data-gif-defaults-none>
              {imageLabel} doesn’t make animated GIFs. Choose GPT-Image 2.6 Sunburst or Flare as the
              default image model to set GIF defaults here.
            </p>
          )}
        </Row>
      </SettingItem>
    </SettingsSection>
  )
})

const DataSection = memo(function DataSection() {
  const set = useApp((s) => s.set)
  const trashCount = useApp((s) => s.trashCount)
  return (
    <SettingsSection id="data">
      <SettingItem id="data.storage">
        <StorageRow />
      </SettingItem>
      <SettingItem id="data.thumbs">
        <ThumbsRow />
      </SettingItem>
      <SettingItem id="data.retention">
        <RetentionSetting />
      </SettingItem>
      <SettingItem id="data.trash">
        <Row
          label="Trash"
          hint="Deleted projects, chats and images, until you restore them or empty the Trash."
        >
          <Button size="sm" variant="outline" onClick={() => set({ view: 'trash' })}>
            <Trash2 /> Open Trash{trashCount ? ` (${trashCount})` : ''}
          </Button>
        </Row>
      </SettingItem>
      <SettingItem id="data.backup">
        <BackupFields />
      </SettingItem>
    </SettingsSection>
  )
})

const AdvancedSection = memo(function AdvancedSection() {
  const advanced = useApp((s) => s.settings.advanced)
  const info = useApp((s) => s.info)
  return (
    <SettingsSection id="advanced">
      <SettingItem id="advanced.folders">
        <Row
          label="App folders"
          hint="The app’s data and its log (keys are never written to the log)."
        >
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void api.openFolder('data').catch(() => undefined)}
            >
              <FolderOpen /> Data
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void api.openFolder('logs').catch(() => undefined)}
            >
              <FolderOpen /> Logs
            </Button>
          </div>
        </Row>
      </SettingItem>
      <SettingItem id="advanced.resumable">
        <Row
          stack
          label="Keep replies resumable at the provider"
          hint="On: chat replies run as background responses the provider keeps (OpenAI keeps them at least 30 days), so a reply survives the app closing or crashing and is never paid for twice, and a reply’s own tool steps don’t resend the whole chat. Off: nothing is kept at the provider, but a reply cut off by a crash is lost (and may still have been charged), and every tool step sends the whole conversation again (more input tokens). A new message sends the whole conversation either way."
        >
          <Switch
            checked={advanced.resumableChats}
            onCheckedChange={(v) =>
              void saveSettings({ advanced: { ...current().advanced, resumableChats: v } })
            }
            aria-label="Keep replies resumable at the provider"
          />
        </Row>
      </SettingItem>
      <SettingItem id="advanced.capabilities">
        <ModelInformation />
      </SettingItem>
      <SettingItem id="advanced.about">
        <Row label="About" hint={<span className="font-mono">{info?.apiBase}</span>}>
          <div className="text-right text-[13px]">
            Image Studio {info?.version}
            {info?.fixtures && (
              <Badge variant="accent" className="ml-2">
                Fixtures mode
              </Badge>
            )}
          </div>
        </Row>
        <p className="mt-2 text-2xs leading-relaxed text-muted-foreground" data-about-ffmpeg>
          Conversions use FFmpeg, a separate program under the GNU LGPL v3 that the app doesn’t
          include: it’s downloaded only if you choose “Get ffmpeg…” (or you use your own). Image
          Studio and its author don’t own FFmpeg. See THIRD_PARTY_NOTICES next to the app.
        </p>
      </SettingItem>
    </SettingsSection>
  )
})

/** What the app talks to (under the page's title). */
function SettingsIntro() {
  const google = useApp((s) => !!s.keys?.providers.google?.active)
  const anthropic = useApp((s) => !!s.keys?.providers.anthropic?.active)
  const catalog = useApp((s) => s.models.catalog)
  const customProviders = customProvidersOf(catalog)
  return (
    <p className="mt-1 text-[13px] text-muted-foreground">
      Everything stays on this PC. The app only talks to the providers you add (now:{' '}
      {[
        'api.openai.com',
        ...(google ? ['generativelanguage.googleapis.com/v1beta'] : []),
        ...(anthropic ? ['api.anthropic.com/v1'] : [])
      ].join(', ')}
      {customProviders.length
        ? `, and the custom endpoints you added: ${customProviders.map((p) => p.label).join(', ')}`
        : ''}
      ), each with its own key.
    </p>
  )
}

/** The search on the page itself, while the sidebar (and its menu's search) is hidden. */
function PageSearchField() {
  const sidebarOpen = useApp((s) => s.sidebarOpen)
  if (sidebarOpen) return null
  return (
    <div className="mt-4 max-w-sm">
      <SettingsSearchField />
    </div>
  )
}

/**
 * Puts the sections after the first few on the page, one per task, so opening
 * Settings never blocks for long. A component of its own: the page itself
 * doesn't render again at each step.
 */
function RevealSections() {
  const revealed = useSettingsUi((s) => s.revealed)
  useEffect(() => {
    if (revealed >= SECTIONS.length) return
    // 1 ms: each section is its own task, with the browser free to take input between.
    const t = window.setTimeout(() => settingsUi.revealNext(), 1)
    return () => window.clearTimeout(t)
  }, [revealed])
  return null
}

function SeeAlsoFooter() {
  return (
    <div className="mt-10 border-t border-border pt-4 text-xs text-muted-foreground">
      Looking for your key?{' '}
      <SeeAlso to="account.api-key">Providers &amp; accounts › API keys</SeeAlso>
    </div>
  )
}

/** "No settings match": shown when a search hides everything. */
function NoResults() {
  const query = useSettingsUi((s) => s.query)
  const { total } = useMatchCounts()
  if (total > 0) return null
  return (
    <div className="mt-10 rounded-lg border border-dashed border-border px-4 py-8 text-center text-[13px] text-muted-foreground">
      No settings match “{query.trim()}”.{' '}
      <button
        type="button"
        className="font-medium text-primary hover:underline"
        onClick={() => settingsUi.setQuery('')}
      >
        Clear the search
      </button>
    </div>
  )
}

function InstructionsField({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  return (
    <Row
      stack
      label="System instructions"
      hint="Added to every Chat-mode request, before project instructions. Saved when you leave the field."
    >
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onSave(draft)}
        rows={4}
        placeholder="e.g. Prefer natural light and muted colors. Ask before adding text to an image."
        aria-label="System instructions"
        className="max-w-[560px]"
      />
    </Row>
  )
}

/** Settings → Gallery → Thumbnail size (saved when you let go). */
function GallerySize({ value, onSave }: { value: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(value)
  return (
    <Row label="Thumbnail size" hint={`${v} px. The slider in the gallery changes it too.`}>
      <Slider
        className="w-48"
        aria-label="Thumbnail size"
        min={GALLERY_SIZE.min}
        max={GALLERY_SIZE.max}
        step={GALLERY_SIZE.step}
        value={[v]}
        onValueChange={([x]) => setV(x ?? value)}
        onValueCommit={([x]) => onSave(x ?? value)}
      />
    </Row>
  )
}

/** Settings → Library & files → Export defaults (the Export dialog starts from these). */
function ExportDefaults({
  value,
  removeLocation,
  onChange
}: {
  value: ExportSettings
  removeLocation: boolean
  onChange: (v: ExportSettings) => void
}) {
  const toggle = (f: ExportField, on: boolean): void =>
    onChange({
      ...value,
      fields: EXPORT_FIELDS.filter((x) => (x === f ? on : value.fields.includes(x)))
    })
  return (
    <Row
      stack
      label="Export defaults"
      hint={
        <>
          Exports are copies: your images are never moved or changed. Location data is{' '}
          {removeLocation ? 'removed' : 'kept'} (Generation defaults → Edits &amp; references →
          Remove location). The Export dialog shows exactly what each file will include.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Segmented
          ariaLabel="Export metadata"
          value={value.metadata}
          onChange={(metadata) => onChange({ ...value, metadata })}
          options={[
            { value: 'none', label: 'No metadata' },
            { value: 'sidecar', label: 'Sidecar .json' },
            { value: 'png-text', label: 'In the PNG' }
          ]}
        />
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2" disabled={value.metadata === 'none'}>
          <legend className="sr-only">Metadata fields</legend>
          {EXPORT_FIELDS.map((f) => (
            <label key={f} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={value.fields.includes(f)}
                onCheckedChange={(v) => toggle(f, v === true)}
                aria-label={EXPORT_FIELD_LABEL[f]}
              />
              {EXPORT_FIELD_LABEL[f]}
            </label>
          ))}
        </fieldset>
      </div>
    </Row>
  )
}

function PatternField({
  value,
  onSave
}: {
  value: string
  onSave: (v: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(value)
  const example = renderPattern(draft || value, {
    project: 'Brand kit',
    session: 'Mascot ideas',
    title: 'friendly fox',
    model: 'gpt-image-2.6-sunburst',
    n: 1,
    date: new Date()
  })
  return (
    <Row
      stack
      label="File name pattern"
      hint={
        <>
          Use <code>{'{project}'}</code>, <code>{'{session}'}</code>, <code>{'{date}'}</code>,{' '}
          <code>{'{time}'}</code>, <code>{'{title}'}</code>, <code>{'{model}'}</code> and{' '}
          <code>{'{n}'}</code>; <code>/</code> makes folders. A name that’s taken gets a suffix,
          never overwritten.
        </>
      }
    >
      <form
        className="flex max-w-[560px] gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void onSave(draft.trim())
        }}
      >
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="File name pattern"
          className="font-mono"
        />
        <Button type="submit" size="md" variant="outline" disabled={draft.trim() === value}>
          Save
        </Button>
      </form>
      <div className="text-2xs text-muted-foreground">
        Example: <span className="font-mono text-foreground/80">{example}.png</span>
      </div>
    </Row>
  )
}

function LibraryFolder() {
  const info = useApp((s) => s.info)
  const chosen = useApp((s) => s.settings.library.folder)
  const set = useApp((s) => s.set)
  const choose = async (): Promise<void> => {
    try {
      const folder = await api.chooseLibraryFolder()
      if (folder) set({ settings: await api.getSettings(), info: await api.getInfo() })
    } catch (e) {
      toast.error('Couldn’t change the folder', { description: errorMessage(e) })
    }
  }
  return (
    <Row
      stack
      label="Library folder"
      hint={chosen ? 'A folder you chose.' : 'The default: Pictures\\Image Studio.'}
    >
      <div className="flex max-w-[620px] items-center gap-2">
        <span
          className="selectable flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-surface px-2.5 font-mono text-xs"
          data-library-path
        >
          {info?.libraryDir}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void choose()}
          disabled={info?.fixtures}
          title={info?.fixtures ? 'Fixtures mode keeps its own folder' : undefined}
        >
          Change folder…
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void api.openFolder('library').catch(() => undefined)}
        >
          <FolderOpen /> Open
        </Button>
      </div>
    </Row>
  )
}

function ImportRow() {
  const [open, setOpen] = useState(false)
  return (
    <Row
      label="Import from library folder"
      hint="Images in your library folder the gallery doesn’t show yet. They’re added where they are: nothing is moved or changed."
    >
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-import-open>
        Import…
      </Button>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </Row>
  )
}

function MissingRow() {
  const [busy, setBusy] = useState(false)
  return (
    <Row
      label="Check for missing files"
      hint="Images whose file was moved or deleted outside the app show as missing in the gallery, with Locate…. Nothing is repaired or deleted by itself."
    >
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void api
            .checkFiles()
            .then(
              (n) =>
                toast(
                  n ? `${plural(n, 'image')} with a missing file` : 'Every image’s file is there'
                ),
              (e: unknown) => toast.error(errorMessage(e))
            )
            .finally(() => setBusy(false))
        }}
      >
        Check now
      </Button>
    </Row>
  )
}

function ThumbsRow() {
  const [ask, setAsk] = useState(false)
  return (
    <Row
      label="Thumbnail cache"
      hint="Small copies the gallery shows, in the app’s data folder. Clearing removes only these; your images aren’t touched, and thumbnails are made again as needed."
    >
      <Button size="sm" variant="outline" onClick={() => setAsk(true)}>
        Clear…
      </Button>
      <ConfirmDialog
        open={ask}
        onOpenChange={setAsk}
        title="Clear the thumbnail cache?"
        description="Only the gallery’s small copies are removed. Your images aren’t touched."
        confirmLabel="Clear"
        onConfirm={async () => {
          try {
            const n = await api.clearThumbnails()
            toast.success(`Cleared ${plural(n, 'thumbnail')}`)
          } catch (e) {
            toast.error(errorMessage(e))
          }
        }}
      />
    </Row>
  )
}

function StorageRow() {
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  useEffect(() => {
    void api.storageUsage().then(setUsage, () => setUsage(null))
  }, [])
  const items: [string, number | undefined][] = [
    ['Image library', usage?.libraryBytes],
    ['App data', usage?.dataBytes],
    ['Trash', usage?.trashBytes],
    ['Thumbnails', usage?.thumbsBytes]
  ]
  return (
    <Row stack label="Storage used" hint="The app’s data, your image library and the Trash.">
      <div className="grid max-w-[560px] grid-cols-4 gap-2">
        {items.map(([label, bytes]) => (
          <div key={label} className="rounded-lg border border-border bg-surface px-3 py-2">
            <div className="text-2xs text-muted-foreground">{label}</div>
            <div className="text-[13px] font-medium tabular-nums">
              {bytes === undefined ? '…' : formatBytes(bytes)}
            </div>
          </div>
        ))}
      </div>
    </Row>
  )
}

const RETENTION = [0, 30, 60, 90, 180, 365]

function RetentionSetting() {
  const days = useApp((s) => s.settings.data.trashRetentionDays)
  const [pending, setPending] = useState<number | null>(null)
  const save = saveSettings
  return (
    <Row
      label="Empty the Trash automatically"
      hint={
        days
          ? `Items in the Trash for over ${plural(days, 'day')} are deleted for good when the app starts.`
          : 'Off: nothing is ever deleted unless you empty the Trash yourself.'
      }
    >
      <Select
        value={String(days)}
        onValueChange={(v) => {
          const n = Number(v)
          if (n === 0) void save({ data: { trashRetentionDays: 0 } })
          else setPending(n)
        }}
      >
        <SelectTrigger aria-label="Empty the Trash automatically" className="w-[200px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {RETENTION.map((d) => (
            <SelectItem key={d} value={String(d)}>
              {d === 0 ? 'Never (recommended)' : `After ${d} days`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title="Delete old Trash items automatically?"
        description={`Items that have been in the Trash for over ${pending} days will be deleted for good, without asking each time. Files can’t be recovered after that.`}
        confirmLabel={`Turn on (${pending} days)`}
        destructive
        onConfirm={async () => {
          if (pending) await save({ data: { trashRetentionDays: pending } })
        }}
      />
    </Row>
  )
}

function UsdField({
  label,
  hint,
  value,
  min,
  onSave
}: {
  label: string
  hint: string
  value: number
  min: number
  onSave: (v: number) => void
}) {
  const [text, setText] = useState(String(value))
  const n = Number(text)
  const bad = !Number.isFinite(n) || n < min || n > 10_000
  return (
    <Row label={label} hint={hint}>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!bad && n !== value) onSave(Math.round(n * 100) / 100)
        }}
      >
        <span className="text-[13px] text-muted-foreground">$</span>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            if (!bad && n !== value) onSave(Math.round(n * 100) / 100)
          }}
          inputMode="decimal"
          aria-label={label}
          aria-invalid={bad}
          className="h-8 w-[90px] text-right tabular-nums"
        />
      </form>
    </Row>
  )
}

function DailyCapField({
  value,
  onSave
}: {
  value: SpendingSettings['dailyCap']
  onSave: (v: SpendingSettings['dailyCap']) => void
}) {
  const [text, setText] = useState(String(value.usd))
  const n = Number(text)
  const bad = !Number.isFinite(n) || n < 0.01 || n > 100_000
  const commit = (): void => {
    if (!bad && n !== value.usd) onSave({ ...value, usd: Math.round(n * 100) / 100 })
  }
  return (
    <Row
      label="Daily spending cap"
      hint="A hard stop for the day (your calendar day, in the time zone below): above it nothing is sent, and it can’t be confirmed past (raise it here). Off by default."
    >
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-muted-foreground">$</span>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
          }}
          inputMode="decimal"
          aria-label="Daily cap amount"
          aria-invalid={bad}
          disabled={!value.enabled}
          className="h-8 w-[90px] text-right tabular-nums"
        />
        <Switch
          checked={value.enabled}
          onCheckedChange={(enabled) => onSave({ ...value, enabled })}
          aria-label="Daily spending cap"
        />
      </div>
    </Row>
  )
}

function ProviderNotes() {
  const [notes, setNotes] = useState<ProviderNote[] | null>(null)
  useEffect(() => {
    void api.providerNotes().then(setNotes, () => setNotes([]))
  }, [])
  return (
    <Row
      stack
      label="Model checks"
      hint="What the app found out about your models while using them (it checks again by itself)."
    >
      {!notes?.length ? (
        <div className="text-xs text-muted-foreground">Nothing to report yet.</div>
      ) : (
        <ul className="space-y-1.5" data-provider-notes>
          {notes.map((n) => (
            <li key={`${n.provider}:${n.title}`} className="text-xs">
              <div className="font-medium">{n.title}</div>
              <div className="text-muted-foreground">
                {n.detail}
                {n.checkedAt
                  ? ` Checked ${formatDay(new Date(n.checkedAt).toISOString().slice(0, 10))}`
                  : ''}
                {n.nextCheck
                  ? `; checked again after ${formatDay(new Date(n.nextCheck).toISOString().slice(0, 10))}.`
                  : ''}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Row>
  )
}

function ModelInformation() {
  const [dates, setDates] = useState<ProviderDates[] | null>(null)
  useEffect(() => {
    void api.providerDates().then(setDates, () => setDates([]))
  }, [])
  return (
    <Row
      stack
      label="Model information and prices"
      hint="What each model can do and costs comes from each provider’s docs (dated, bundled with the app). The models list itself is read from your account."
    >
      <div className="space-y-2">
        {(dates ?? []).map((d) => (
          <div key={d.provider}>
            <div className="text-xs font-medium">
              {d.label}: {d.capabilities ? `capabilities checked ${d.capabilities}, ` : ''}prices
              checked {d.prices}
            </div>
            <ul className="space-y-0.5">
              {d.sources.map((u) => (
                <li key={u}>
                  {u.startsWith('https://') ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => void api.openExternal(u).catch(() => undefined)}
                    >
                      {u.replace('https://', '')} <ExternalLink className="size-3" />
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground">{u}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Row>
  )
}
