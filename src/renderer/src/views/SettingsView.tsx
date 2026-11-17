// Settings: one scrolling page of sections (shared/settings-registry.ts has
// the map), with the sidebar's Settings menu for moving around and
// searching. This file lays the sections out and runs the page: scroll-spy,
// links to a setting, search highlighting, ↑ Top, Home / End and Ctrl+F.
// Page mechanics adapted from Claude Session Dashboard (MIT, Copyright (c)
// 2026 Beau Lewis).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ArrowUp, ExternalLink, FolderOpen, Monitor, Moon, Sun, Trash2 } from 'lucide-react'
import { CAPABILITIES_CHECKED, CAPABILITIES_SOURCES } from '@shared/openai/capabilities'
import { chatCapsFor, imageCapsFor, retirementNote } from '@shared/openai/models'
import { canStream, coerceChat, coerceGeneration, optionLabel } from '@shared/openai/options'
import { matchSetting, resolveTarget, settingDef } from '@shared/settings-registry'
import { formatBytes, plural } from '@shared/format'
import { renderPattern } from '@shared/naming'
import type {
  AppSettings,
  ChatModelSettings,
  GenerationDefaults,
  StorageUsage
} from '@shared/types'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { useHotkeys } from '@/lib/hotkeys'
import { cn, reducedMotion } from '@/lib/utils'
import {
  readLastSection,
  saveLastSection,
  settingsIn,
  settingsUi,
  useSettingsUi,
  visibleSettingIds
} from '@/lib/settings-ui'
import { useSearchHighlight } from '@/lib/settings-highlight'
import { applySettingsPatch, SECTION_HEADER_PX, SUB_HEADER_PX } from '@/lib/settings-actions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ModelSelect } from '@/components/models/ModelSelect'
import { ConnectionTest, KeyField, ModelsAvailable } from '@/components/settings/Account'
import {
  BackgroundControl,
  ComplexityControl,
  CountControl,
  FormatControl,
  ModerationControl,
  PartialsControl,
  QualityControl,
  SizeControl
} from '@/components/settings/GenerationControls'
import {
  LaterNote,
  Row,
  SeeAlso,
  SettingItem,
  SettingsSection,
  SettingsSub
} from '@/components/settings/page'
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

function useSave(): (patch: Partial<AppSettings>, what?: string) => Promise<boolean> {
  return useCallback(async (patch, what) => {
    try {
      await applySettingsPatch(patch)
      return true
    } catch (e) {
      toast.error(what ? `Couldn’t save ${what}` : 'Couldn’t save the setting', {
        description: errorMessage(e)
      })
      return false
    }
  }, [])
}

// ─── The page ────────────────────────────────────────────────────────────

export function SettingsView() {
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const set = useApp((s) => s.set)
  const sidebarOpen = useApp((s) => s.sidebarOpen)
  const catalog = useApp((s) => s.models.catalog)
  const trashCount = useApp((s) => s.trashCount)
  const query = useSettingsUi((s) => s.query)
  const [showTop, setShowTop] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const spyLockUntil = useRef(0)
  const saveTimer = useRef<number | undefined>(undefined)
  const save = useSave()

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
      const shown = visibleSettingIds(ui.mounted, ui.query)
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
      if (performance.now() - started < 1500) {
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
        const c = scrollRef.current
        if (c) c.scrollTo({ top: c.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' })
      }
    }
  ])

  const searching = query.trim() !== ''
  const gen = settings.generation
  const imageCaps = imageCapsFor(gen.imageModel)
  const chatCaps = chatCapsFor(settings.chat.model)
  const now = new Date()
  const imageOption = catalog?.image.find((m) => m.id === gen.imageModel)
  const chatOption = catalog?.chat.find((m) => m.id === settings.chat.model)

  const updateGen = (patch: Partial<GenerationDefaults>): void => {
    void save({ generation: { ...settings.generation, ...patch } })
  }
  const pickImageModel = (id: string): void => {
    const { value, changes } = coerceGeneration(
      { ...settings.generation, imageModel: id },
      imageCapsFor(id)
    )
    void save({ generation: value }).then((ok) => {
      if (ok && changes.length)
        toast(`Adjusted for ${imageCapsFor(id).label}`, { description: changes.join(' · ') })
    })
  }
  const updateChat = (patch: Partial<ChatModelSettings>): void => {
    void save({ chat: { ...settings.chat, ...patch } })
  }
  const pickChatModel = (id: string): void => {
    const { value, changes } = coerceChat({ ...settings.chat, model: id }, chatCapsFor(id))
    void save({ chat: value }).then((ok) => {
      if (ok && changes.length)
        toast(`Adjusted for ${chatCapsFor(id).label}`, { description: changes.join(' · ') })
    })
  }

  return (
    <main aria-label="Settings" className="relative h-full bg-background">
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
          <p className="mt-1 text-[13px] text-muted-foreground">
            Everything stays on this PC. The app only talks to api.openai.com, with your key.
          </p>
          {!sidebarOpen && (
            <div className="mt-4 max-w-sm">
              <SettingsSearchField />
            </div>
          )}
          {searching && <NoResults />}

          <SettingsSection id="general">
            <SettingItem id="general.theme">
              <Row label="Theme">
                <Segmented
                  ariaLabel="Theme"
                  value={settings.theme}
                  onChange={(theme) => void save({ theme })}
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
                  checked={settings.restoreLastView}
                  onCheckedChange={(v) => void save({ restoreLastView: v })}
                  aria-label="Reopen where I left off"
                />
              </Row>
            </SettingItem>
            <SettingItem id="general.language">
              <Row label="Language" hint="More languages may come later.">
                <span className="text-[13px] text-muted-foreground">English</span>
              </Row>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="account">
            <SettingsSub id="account-keys">
              <SettingItem id="account.api-key">
                <Row
                  stack
                  label="API key"
                  hint="Used for every request. Saved encrypted with Windows; shown masked, never logged, and only ever sent to api.openai.com."
                >
                  <KeyField kind="api" />
                </Row>
              </SettingItem>
              <SettingItem id="account.admin-key">
                <Row
                  stack
                  label="Admin key (optional)"
                  hint="Read-only: lets Billing (Phase 5) pull your actual spend from OpenAI’s Costs API. Never used to generate images."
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
                  hint="Read from OpenAI and matched to what the app knows about each model."
                >
                  <ModelsAvailable />
                </Row>
              </SettingItem>
            </SettingsSub>
          </SettingsSection>

          <SettingsSection id="generation">
            <SettingsSub id="generation-model">
              <SettingItem id="generation.image-model">
                <Row
                  label="Image model"
                  hint={
                    <>
                      {imageOption?.blurb ?? imageCaps.blurb}.
                      {retirementNote(imageOption?.shutdownDate ?? imageCaps.shutdownDate, now) && (
                        <span className="ml-1 text-warning">
                          {retirementNote(imageOption?.shutdownDate ?? imageCaps.shutdownDate, now)}
                          .
                        </span>
                      )}
                      {catalog && !imageOption && (
                        <span className="ml-1 text-destructive">
                          Your key can’t use this model.
                        </span>
                      )}
                    </>
                  }
                >
                  <ModelSelect
                    kind="image"
                    ariaLabel="Image model"
                    value={gen.imageModel}
                    catalog={catalog}
                    onChange={pickImageModel}
                  />
                </Row>
              </SettingItem>
            </SettingsSub>
            <SettingsSub id="generation-output">
              <SettingItem id="generation.size">
                <Row
                  label="Size"
                  hint={
                    imageCaps.customSize
                      ? 'Auto, a standard size, or a custom size up to 4K.'
                      : 'Auto or a standard size.'
                  }
                >
                  <SizeControl
                    key={gen.imageModel}
                    value={gen.size}
                    caps={imageCaps}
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
                    onChange={(quality) => updateGen({ quality })}
                  />
                </Row>
              </SettingItem>
              <SettingItem id="generation.count">
                <Row
                  label="Images per message"
                  hint={
                    gen.format === 'svg'
                      ? 'SVG output is one image per request.'
                      : `Each image is billed separately (up to ${imageCaps.maxCount}).`
                  }
                >
                  <CountControl
                    value={gen.count}
                    max={gen.format === 'svg' ? 1 : imageCaps.maxCount}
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
                  <div className="flex flex-col items-end gap-2">
                    <FormatControl
                      value={gen.format}
                      caps={imageCaps}
                      onChange={(format) => {
                        const patch: Partial<GenerationDefaults> = { format }
                        if (format === 'svg') patch.count = 1
                        if (
                          gen.background === 'transparent' &&
                          format !== 'png' &&
                          format !== 'webp'
                        ) {
                          patch.background = 'auto'
                          toast('Background set to Auto', {
                            description: `${optionLabel(format)} has no transparency.`
                          })
                        }
                        updateGen(patch)
                      }}
                    />
                    {(gen.format === 'jpeg' || gen.format === 'webp') && (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        Compression
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={gen.compression}
                          onChange={(e) => updateGen({ compression: Number(e.target.value) })}
                          className="w-32 accent-[var(--primary)]"
                          aria-label="Compression"
                        />
                        <span className="w-9 text-right tabular-nums">{gen.compression}%</span>
                      </label>
                    )}
                  </div>
                </Row>
              </SettingItem>
              <SettingItem id="generation.background">
                <Row
                  label="Background"
                  hint={
                    imageCaps.transparentPreview
                      ? `Transparent is a preview feature on ${imageCaps.label}.`
                      : 'Transparent needs PNG or WebP.'
                  }
                >
                  <BackgroundControl
                    value={gen.background}
                    format={gen.format}
                    caps={imageCaps}
                    onChange={(background) => updateGen({ background })}
                  />
                </Row>
              </SettingItem>
              <SettingItem id="generation.complexity">
                <Row
                  label="Complexity"
                  hint={
                    imageCaps.complexity
                      ? 'How much the model plans before rendering. No extra fee.'
                      : `${imageCaps.label} doesn’t use it (only GPT-Image 2.5 and 2.6).`
                  }
                >
                  <ComplexityControl
                    value={gen.complexity}
                    caps={imageCaps}
                    onChange={(complexity) => updateGen({ complexity })}
                  />
                </Row>
              </SettingItem>
              <SettingItem id="generation.moderation">
                <Row
                  label="Moderation"
                  hint="Auto is OpenAI’s standard filtering; Low is less restrictive."
                >
                  <ModerationControl
                    value={gen.moderation}
                    onChange={(moderation) => updateGen({ moderation })}
                  />
                </Row>
              </SettingItem>
            </SettingsSub>
            <SettingsSub id="generation-mode">
              <SettingItem id="generation.mode">
                <Row
                  label="Mode"
                  hint={
                    gen.mode === 'chat'
                      ? 'A GPT model improves your prompt and keeps the conversation’s context, so follow-ups edit the right image.'
                      : 'Your exact prompt goes to the Images API, with no rewriting.'
                  }
                >
                  <Segmented
                    ariaLabel="Mode"
                    value={gen.mode}
                    onChange={(mode) => updateGen({ mode })}
                    options={[
                      { value: 'chat', label: 'Chat' },
                      { value: 'direct', label: 'Direct' }
                    ]}
                  />
                </Row>
              </SettingItem>
              <SettingItem id="generation.streaming">
                <Row
                  label="Show previews while generating"
                  hint={
                    canStream(gen.format)
                      ? 'Partial images while it renders. Each preview adds a little to the cost.'
                      : `${optionLabel(gen.format)} output doesn’t stream previews.`
                  }
                >
                  <div className="flex items-center gap-3">
                    <PartialsControl
                      value={gen.stream ? gen.partialImages : 0}
                      max={imageCaps.maxPartialImages}
                      format={gen.format}
                      onChange={(n) => updateGen({ partialImages: n, stream: n > 0 })}
                    />
                  </div>
                </Row>
              </SettingItem>
            </SettingsSub>
          </SettingsSection>

          <SettingsSection id="chat">
            <SettingItem id="chat.model">
              <Row
                label="Chat model"
                hint={
                  <>
                    {chatOption?.blurb ?? chatCaps.blurb}.
                    {retirementNote(chatOption?.shutdownDate ?? chatCaps.shutdownDate, now) && (
                      <span className="ml-1 text-warning">
                        {retirementNote(chatOption?.shutdownDate ?? chatCaps.shutdownDate, now)}.
                      </span>
                    )}
                    {catalog && !chatOption && (
                      <span className="ml-1 text-destructive">Your key can’t use this model.</span>
                    )}
                  </>
                }
              >
                <ModelSelect
                  kind="chat"
                  ariaLabel="Chat model"
                  value={settings.chat.model}
                  catalog={catalog}
                  onChange={pickChatModel}
                />
              </Row>
            </SettingItem>
            <SettingItem id="chat.effort">
              <Row
                label="Reasoning effort"
                hint={`Values ${chatCaps.label} accepts, per OpenAI’s docs. The default is ${optionLabel(chatCaps.defaultEffort)}.`}
              >
                <Select
                  value={settings.chat.reasoningEffort}
                  onValueChange={(v) =>
                    updateChat({ reasoningEffort: v as ChatModelSettings['reasoningEffort'] })
                  }
                >
                  <SelectTrigger aria-label="Reasoning effort" className="w-[200px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">
                      Model default ({optionLabel(chatCaps.defaultEffort)})
                    </SelectItem>
                    {chatCaps.efforts.map((e) => (
                      <SelectItem key={e} value={e}>
                        {optionLabel(e)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
            </SettingItem>
            <SettingItem id="chat.instructions">
              <InstructionsField
                key={settings.chat.systemInstructions}
                value={settings.chat.systemInstructions}
                onSave={(systemInstructions) => updateChat({ systemInstructions })}
              />
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="presets">
            <SettingItem id="presets.later">
              <LaterNote>
                Saved prompt snippets and option sets (“Product photo”, “Pixel art”, “Brand style”),
                global or per project, arrive with projects in Phase 5.
              </LaterNote>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="billing">
            <SettingItem id="billing.later">
              <LaterNote>
                Phase 5 adds your monthly API credit (balance and renewal day), spend this period,
                burn rate, budget warnings at 75% and 90%, a hard stop, and the bundled, dated price
                table. Images count against the monthly API credit (OpenAI help article “API credits
                benefit for eligible ChatGPT subscriptions”).
              </LaterNote>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="library">
            <SettingItem id="library.folder">
              <LibraryFolder />
            </SettingItem>
            <SettingItem id="library.pattern">
              <PatternField
                key={settings.library.namePattern}
                value={settings.library.namePattern}
                onSave={(namePattern) =>
                  save({ library: { ...settings.library, namePattern } }, 'the pattern')
                }
              />
            </SettingItem>
            <SettingItem id="library.autosave">
              <Row
                label="Save images automatically"
                hint="Save every generated image to the library folder as it arrives."
              >
                <Switch
                  checked={settings.library.autoSave}
                  onCheckedChange={(v) =>
                    void save({ library: { ...settings.library, autoSave: v } })
                  }
                  aria-label="Save images automatically"
                />
              </Row>
            </SettingItem>
            <SettingItem id="library.metadata">
              <Row
                label="Metadata with exports"
                hint="Prompt, model and options with each exported image."
              >
                <Segmented
                  ariaLabel="Metadata with exports"
                  value={settings.library.metadata}
                  onChange={(metadata) => void save({ library: { ...settings.library, metadata } })}
                  options={[
                    { value: 'none', label: 'None' },
                    { value: 'sidecar', label: 'Sidecar .json' },
                    { value: 'png-text', label: 'In the PNG' }
                  ]}
                />
              </Row>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="gallery">
            <SettingItem id="gallery.later">
              <LaterNote>
                The gallery’s default view and thumbnail size arrive with the gallery in Phase 4.
              </LaterNote>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="phone">
            <SettingItem id="phone.later">
              <LaterNote>
                Phase 6: the Tailscale setup wizard, pairing with a QR code, paired devices, push
                when a generation finishes, read-only mode and confirm-on-PC. Off by default; your
                keys never leave this PC.
              </LaterNote>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="video">
            <SettingItem id="video.status">
              <Row
                stack
                label="Video generation"
                hint="OpenAI shut down the Sora 2 models and the Videos API on September 24, 2026, with no replacement, so the app can’t generate video."
              >
                <LaterNote>
                  Phase 7: animated GIFs from the image models, and converting frames to GIF,
                  animated WebP or MP4 locally with ffmpeg.
                </LaterNote>
              </Row>
            </SettingItem>
          </SettingsSection>

          <SettingsSection id="data">
            <SettingItem id="data.storage">
              <StorageRow />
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
              <Row
                label="Backup and import"
                hint="Export and import of your data arrive with a later phase."
              />
            </SettingItem>
          </SettingsSection>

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
            <SettingItem id="advanced.capabilities">
              <Row
                stack
                label="Model information"
                hint={`What each model can do comes from OpenAI’s docs, checked on ${CAPABILITIES_CHECKED}. The models list itself is read from your account.`}
              >
                <ul className="space-y-0.5">
                  {CAPABILITIES_SOURCES.map((u) => (
                    <li key={u}>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                        onClick={() => void api.openExternal(u).catch(() => undefined)}
                      >
                        {u.replace('https://', '')} <ExternalLink className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              </Row>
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
            </SettingItem>
          </SettingsSection>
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

function SeeAlsoFooter() {
  return (
    <div className="mt-10 border-t border-border pt-4 text-xs text-muted-foreground">
      Looking for your key? <SeeAlso to="account.api-key">OpenAI account › API key</SeeAlso>
    </div>
  )
}

/** "No settings match": shown when a search hides everything. */
function NoResults() {
  const query = useSettingsUi((s) => s.query)
  const mounted = useSettingsUi((s) => s.mounted)
  const any = Object.keys(mounted).some((id) => {
    const d = settingDef(id)
    return d && matchSetting(d, query).match
  })
  if (any) return null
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
  const settings = useApp((s) => s.settings)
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
      hint={
        settings.library.folder ? 'A folder you chose.' : 'The default: Pictures\\Image Studio.'
      }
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
  const settings = useApp((s) => s.settings)
  const [pending, setPending] = useState<number | null>(null)
  const save = useSave()
  const days = settings.data.trashRetentionDays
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
