// The composer: a multiline input, the two model pickers (Chat, with the
// reasoning effort, and Create with Image / Video tabs), an options popover
// for the image model (drawn from its capability map), Chat / Direct mode, the estimated cost next to Send, and
// Send (Ctrl+Enter) / Stop. While a reply is under way you can keep sending:
// messages wait in the queue under the composer.
//
// Images: attach (the paperclip), paste or drop them, or add them from an
// image card. They're copied into the app's data folder (your files are only
// read) and shown in the tray, which says exactly how each will be sent. A
// copy the model needs (a PNG copy, a smaller copy) is made only after you OK
// it when you send.

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ArrowUp,
  ChevronDown,
  Loader2,
  Paperclip,
  SlidersHorizontal,
  Sparkles,
  Square,
  TriangleAlert,
  X,
  FileText,
  FolderOpen
} from 'lucide-react'
import {
  DOC_EXTENSIONS,
  MAX_FILES_PER_MESSAGE,
  tooLargeText,
  uploadLimit,
  type MessageFile
} from '@shared/documents'
import { FileTray } from './FileTray'
import { useAnimateInbox, useDrawingFlag, type AnimatePick } from '@/lib/animate'
import { useReuseInbox, type ReusePick } from '@/lib/reuse'
import type { Draft, Estimate, InputPlan, SendOptions } from '@shared/chat'
import { ANIMATE_WHILE_DRAWING, drawsCode, withPreset, type SendOptionsPatch } from '@shared/chat'
import type { StylePreset } from '@shared/entities'
import { coerceEffort, coerceImageOptions, optionLabel } from '@shared/options'
import type { ModelKind, ModelRef } from '@shared/providers/types'
import { api, errorMessage } from '@/lib/api'
import type { AttachResult } from '@shared/api'
import { cleanNote, hasRole, imageNotesBlock } from '@shared/edits'
import {
  ASSET_DRAG,
  copyWords,
  fileBytes,
  fromAsset,
  fromResult,
  imageUrl,
  makeCopy,
  roleOf,
  setEditTarget,
  toAttachments,
  useComposerInbox,
  withTemplate,
  type InboxItem,
  type TrayItem
} from '@/lib/attachments'
import { drafts, fileTrays, trays } from '@/lib/composer-drafts'
import { NEW_CHAT, openFiles, useFoldersOnShow } from '@/lib/files'
import { ConfirmDialog } from '../ConfirmDialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { AttachmentTray, type TrayActions } from './AttachmentTray'
import { StylePicker } from './StylePicker'
import { SkillsChip } from './SkillsChip'
import { Input } from '../ui/input'
import { MaskEditor } from '../edit/MaskEditor'
import { imageCapsOf, modelInfo, useCatalog } from '@/lib/models'
import { useApp } from '@/lib/store'
import { onPhone } from '@/lib/platform'
import { cn, MOD } from '@/lib/utils'
import { formatCost } from '@/lib/cost'
import { ModelPicker } from '../models/ModelPicker'
import { VideoOptionsFields } from '../settings/VideoSettings'
import { Button } from '../ui/button'
import { Kbd } from '../ui/kbd'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Segmented } from '../ui/segmented'
import { Tooltip } from '../ui/tooltip'
import {
  BackgroundControl,
  CountControl,
  ExtrasControls,
  FormatControl,
  GifNote,
  PartialsControl,
  QualityControl,
  SizeControl
} from '../settings/GenerationControls'
import { PrintControl } from '../print/PrintControl'

function OptionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // On a narrow screen (the phone) the control goes under its label.
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
      <span className="text-[12.5px] text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

/** A warning shown before? (Then no toast again; it stays in the estimate line.) */
function seenWarning(key: string): boolean {
  try {
    const k = `studio.warned.${key}`
    if (localStorage.getItem(k)) return true
    localStorage.setItem(k, '1')
    return false
  } catch {
    return false
  }
}

/** Drafts that already got their project's "always" reference images (until they're sent). */
const prefilled = new Set<string>()

/**
 * "Write the prompt"'s images (Phase 14b): never a mask or markup (General
 * mode never carries one); only a flag saying Image 1 has one, for its words.
 */
function helperImages(tray: TrayItem[]): Pick<Draft, 'attachments' | 'helperLayer'> {
  const edit = tray.find((x) => x.role === 'edit')
  const layer = edit?.maskId ? 'mask' : edit?.markupId ? 'markup' : undefined
  return {
    ...(tray.length
      ? { attachments: toAttachments(tray).map(({ maskId: _m, markupId: _k, ...a }) => a) }
      : {}),
    ...(layer ? { helperLayer: layer } : {})
  }
}

export function Composer({
  sessionId,
  busy,
  onSend,
  autoFocus
}: {
  /** null: a new chat (Home); the chat is made when you send. */
  sessionId: string | null
  busy: boolean
  onSend: (draft: Draft) => Promise<void>
  autoFocus?: boolean
}) {
  const catalog = useCatalog()
  const draftKey = sessionId ?? ''
  const [text, setTextState] = useState(() => drafts.get(draftKey) ?? '')
  const setText = (v: string): void => {
    setTextState(v)
    if (v) drafts.set(draftKey, v)
    else drafts.delete(draftKey)
  }
  const [opts, setOpts] = useState<SendOptions | null>(null)
  /** The Name box (Phase 14a): this message's images' file name (wins over the chat model's). */
  const [fileName, setFileName] = useState('')
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  /** "Animate SVG" for the next message (Phase 7b): the chat writes an animated SVG. */
  const [animate, setAnimate] = useState<AnimatePick | null>(null)
  /** A code drawing of the next message: the drawing you picked to change (1.14.0). */
  const [drawFrom, setDrawFrom] = useState<{ id: string; name?: string } | null>(null)
  useAnimateInbox(
    sessionId,
    useCallback((p: AnimatePick) => {
      if (!p.change || !p.sourceId) return setAnimate(p)
      setAnimate(null)
      setDrawFrom({ id: p.sourceId, ...(p.name ? { name: p.name } : {}) })
    }, [])
  )
  useDrawingFlag(sessionId, !!opts && drawsCode(opts))
  const drawRef = useRef<() => void>(() => undefined)
  const [sending, setSending] = useState(false)
  const [items, setItemsState] = useState<TrayItem[]>(() => trays.get(draftKey) ?? [])
  const itemsRef = useRef(items)
  const setItems = useCallback(
    (fn: (cur: TrayItem[]) => TrayItem[]): void => {
      const next = fn(itemsRef.current)
      itemsRef.current = next
      setItemsState(next)
      if (next.length) trays.set(draftKey, next)
      else trays.delete(draftKey)
    },
    [draftKey]
  )
  // "Reuse in Direct" (Phase 14a): an image's prompt, model, settings and
  // inputs, in Direct mode. Nothing is sent until you press Send. It's
  // applied once this chat's defaults are in (they'd replace it otherwise).
  const reuseRef = useRef<(p: ReusePick) => void>(() => undefined)
  /** Whose defaults the composer has (a chat's id, '' for a new chat; undefined while they load). */
  const defaultsFor = useRef<string | undefined>(undefined)
  const pendingReuse = useRef<ReusePick | null>(null)
  const onReuse = useCallback(
    (p: ReusePick) => {
      if (defaultsFor.current === (sessionId ?? '')) reuseRef.current(p)
      else pendingReuse.current = p
    },
    [sessionId]
  )
  useReuseInbox(sessionId, onReuse)
  // Files attached to discuss (Phase 11): text files and PDFs.
  const [files, setFilesState] = useState<MessageFile[]>(() => fileTrays.get(draftKey) ?? [])
  const filesRef = useRef(files)
  const setFiles = useCallback(
    (fn: (cur: MessageFile[]) => MessageFile[]): void => {
      const next = fn(filesRef.current)
      filesRef.current = next
      setFilesState(next)
      if (next.length) fileTrays.set(draftKey, next)
      else fileTrays.delete(draftKey)
    },
    [draftKey]
  )
  const [copies, setCopies] = useState<null | {
    how: 'queue' | 'steer' | 'stop'
    keys: string[]
    lines: string[]
    /** "Write the prompt" (Phase 14b). */
    helper?: boolean
  }>(null)
  /** The prompt helper's estimate (Phase 14b; Direct image mode). */
  const [helperEst, setHelperEst] = useState<Estimate | null>(null)
  /** A template preset meets your own image to edit (Phase 14c): replace it, or Cancel. */
  const [templateAsk, setTemplateAsk] = useState<null | {
    name: string
    /** The image to edit is another preset's template (not your own image). */
    template: boolean
    resolve: (useTemplate: boolean) => void
  }>(null)
  /** "Use in Direct" (Phase 14b): the helper reply the text came from (recorded when sent). */
  const [promptBy, setPromptBy] = useState<string | null>(null)
  const sendingRef = useRef(false)
  /** Approved folders (Phase 12a): the Files page's button shows only when there's one. */
  const hasFolders = (useFoldersOnShow()?.length ?? 0) > 0
  const [dragging, setDragging] = useState(false)
  /** A pick or copy is under way: both attach buttons wait, so two never overlap. */
  const attachingRef = useRef(false)
  const [attaching, setAttaching] = useState(false)
  /** The image whose mask or markup you're painting. */
  const [painting, setPainting] = useState<null | { assetId: string; kind: 'mask' | 'markup' }>(
    null
  )
  const ref = useRef<HTMLTextAreaElement>(null)

  /** Add an image (from a file, a paste, or an image card); the first one is the one to edit. */
  const addItem = useCallback(
    (it: TrayItem): void =>
      setItems((cur) => {
        if (cur.some((x) => x.assetId === it.assetId))
          return it.role === 'edit' ? setEditTarget(cur, it.assetId) : cur
        const next = [...cur, it]
        return it.role === 'edit' ? setEditTarget(next, it.assetId) : next
      }),
    [setItems]
  )
  const addResults = useCallback(
    (rs: AttachResult[]): void => {
      for (const r of rs) {
        if (!r.ok) {
          toast.error(`${r.name} wasn’t attached`, { description: r.error })
          continue
        }
        if (r.doc) {
          const doc = r.doc
          const f: MessageFile = {
            assetId: r.asset.id,
            name: r.asset.originalName ?? r.asset.name,
            kind: doc.kind,
            bytes: doc.bytes,
            ...(doc.chars !== undefined ? { chars: doc.chars } : {})
          }
          setFiles((cur) => (cur.some((x) => x.assetId === f.assetId) ? cur : [...cur, f]))
          continue
        }
        const hasEdit = itemsRef.current.some((x) => x.role === 'edit')
        const it = fromResult(r, hasEdit ? 'reference' : 'edit')
        if (it) addItem(it)
      }
    },
    [addItem, setFiles]
  )
  useComposerInbox(
    sessionId,
    useCallback(
      (it: InboxItem) => {
        if ('file' in it) {
          // A file to discuss, from the Files page (1.11.0).
          const f = it.file
          setFiles((cur) => (cur.some((x) => x.assetId === f.assetId) ? cur : [...cur, f]))
          return
        }
        addItem(it.item)
        if (it.openMask) setPainting({ assetId: it.item.assetId, kind: it.openMask })
      },
      [addItem, setFiles]
    )
  )

  // The chat's project's reference images: "always" ones go in the tray of
  // each new message (remove one for this message); "available" ones are
  // chips above the box, one click to add.
  const projectId = useApp((s) => s.sessions.find((x) => x.id === sessionId)?.projectId ?? null)
  const projectRefs = useApp((s) =>
    projectId ? s.projects.find((p) => p.id === projectId)?.references : undefined
  )
  const [sentCount, setSentCount] = useState(0)
  /** The options as they were before a preset's options were put over them (this message only). */
  const presetBase = useRef<SendOptions | null>(null)
  /** The style preset picked for this message (its text goes with it; cleared after Send). */
  const [preset, setPreset] = useState<StylePreset | null>(null)
  /**
   * Moves on whenever the preset is picked or let go: a preset's images that
   * arrive after that are let go too (never another preset's, Phase 14b).
   */
  const presetTurn = useRef(0)
  /** A preset's images on their way (Phase 14b): a Send meanwhile waits for them, then sends them. */
  const presetLoad = useRef<{ turn: number; done: Promise<void> } | null>(null)
  useEffect(() => {
    // Images another project put in the tray go when the chat moves (or the
    // project's images change); this project's "always" ones come in, once per message.
    const keep = new Set((projectRefs ?? []).map((r) => r.assetId))
    if (itemsRef.current.some((x) => x.fromProject && !keep.has(x.assetId)))
      setItems((cur) => cur.filter((x) => !x.fromProject || keep.has(x.assetId)))
    const always = (projectRefs ?? []).filter((r) => r.use === 'always')
    const key = `${draftKey}|${projectId ?? ''}`
    // Another project's prefill for this draft is over (moving back brings its images again).
    for (const k of [...prefilled])
      if (k.startsWith(`${draftKey}|`) && k !== key) prefilled.delete(k)
    if (!always.length || prefilled.has(key)) return
    prefilled.add(key)
    let live = true
    void Promise.all(always.map((r) => api.getAsset(r.assetId))).then((assets) => {
      if (!live) return
      for (const [k, a] of assets.entries())
        if (a) addItem({ ...fromAsset(a, 'reference'), ...roleOf(always[k]), fromProject: true })
    })
    return () => {
      live = false
    }
  }, [projectRefs, projectId, draftKey, addItem, setItems, sentCount])
  const available = (projectRefs ?? []).filter(
    (r) => r.use === 'available' && !items.some((x) => x.assetId === r.assetId)
  )
  const addAvailable = (id: string): void => {
    const r = projectRefs?.find((x) => x.assetId === id)
    void api.getAsset(id).then((a) => {
      if (a) addItem({ ...fromAsset(a, 'reference'), ...roleOf(r), fromProject: true })
    })
  }

  // The options: again when the chat moves to another project, or its
  // project's defaults change (a preset picked for this message is let go).
  const projectDefaults = useApp((s) =>
    projectId ? s.projects.find((p) => p.id === projectId)?.defaults : undefined
  )
  useEffect(() => {
    let live = true
    defaultsFor.current = undefined
    void api.sendDefaults(sessionId).then((o) => {
      if (live) {
        setOpts(o)
        setPreset(null)
        presetTurn.current++
        presetBase.current = null
        defaultsFor.current = sessionId ?? ''
        // A Reuse in Direct that came while they loaded goes on top of them.
        const p = pendingReuse.current
        pendingReuse.current = null
        if (p) reuseRef.current(p)
      }
    })
    return () => {
      live = false
    }
  }, [sessionId, projectId, projectDefaults])
  const dropPreset = (): void => {
    setPreset(null)
    const turn = ++presetTurn.current
    // Its images go with it (Phase 14b; a template too: yours stay as they are now).
    if (itemsRef.current.some((x) => x.fromPreset))
      setItems((cur) => cur.filter((x) => !x.fromPreset))
    const base = presetBase.current
    presetBase.current = null
    if (!base) return
    // The options from before it, at once (a preset picked next builds on
    // them, never on this one's); then the chat's saved ones, unless another
    // preset was picked (or this one let go again), or an option was changed,
    // while they loaded.
    setOpts(base)
    if (sessionId)
      void api.sendDefaults(sessionId).then(
        (o) => {
          if (turn === presetTurn.current) setOpts((cur) => (cur === base ? o : cur))
        },
        () => undefined
      )
  }
  /**
   * A preset's images (Phase 14b) into the tray after yours, with their use
   * and note (another preset's go). One that's gone is left out, and says so.
   */
  const presetImages = (p: StylePreset): Promise<void> => {
    const turn = ++presetTurn.current
    const done = loadPresetImages(p, turn).catch(() => undefined)
    presetLoad.current = { turn, done }
    return done
  }
  const loadPresetImages = async (p: StylePreset, turn: number): Promise<void> => {
    const refs = p.references ?? []
    const t = p.template
    const [assets, ta] = await Promise.all([
      Promise.all(refs.map((r) => api.getAsset(r.assetId).catch(() => null))),
      t ? api.getAsset(t.assetId).catch(() => null) : Promise.resolve(null)
    ])
    if (turn !== presetTurn.current) return
    // Its template (Phase 14c): never two images to edit (you said Replace
    // when yours was there, before anything was applied).
    const useTemplate = !!t && !!ta
    setItems((cur) => {
      const mine = cur.filter((x) => !x.fromPreset)
      const add = refs.flatMap((r, k) => {
        const a = assets[k]
        // A reference that's also the template goes in only when the template isn't used.
        return a && !(useTemplate && a.id === ta?.id) && !mine.some((x) => x.assetId === a.id)
          ? [{ ...fromAsset(a, 'reference'), ...roleOf(r), fromPreset: p.id }]
          : []
      })
      if (!useTemplate || !t || !ta) return [...mine, ...add]
      // The template first, as the image to edit, with the copy that goes and
      // its mask exactly as saved (the usual check refuses a mask that doesn't fit).
      const template: TrayItem = {
        ...fromAsset(ta, 'edit'),
        ...(t.sendAssetId ? { sendAssetId: t.sendAssetId } : {}),
        ...(t.maskId ? { maskId: t.maskId } : {}),
        ...(t.note ? { note: t.note } : {}),
        fromPreset: p.id
      }
      return [...withTemplate(mine, template), ...add]
    })
    const missing = assets.filter((a) => !a).length + (t && !ta ? 1 : 0)
    if (missing)
      toast.warning(
        `“${p.name}”: ${missing === 1 ? '1 image is' : `${missing} images are`} missing`,
        {
          description: 'Moved to the Trash or deleted. The rest of the preset applies.'
        }
      )
  }
  // Reuse in Direct (its refs are declared with the composer's state above).
  useEffect(() => {
    // "Change this drawing…" (1.14.0): Create becomes "Code drawing (SVG)".
    drawRef.current = () => {
      const on = { mode: 'chat' as const, codeDrawing: true }
      setOpts((o) => (o ? { ...o, ...on } : o))
      if (presetBase.current) presetBase.current = { ...presetBase.current, ...on }
      if (sessionId) void api.setSessionOptions(sessionId, on).catch(() => undefined)
    }
    reuseRef.current = (p: ReusePick) => {
      // A prompt helper's "Use in Direct" (Phase 14b): only the prompt goes in
      // (Direct mode); your images, masks and settings stay as they are.
      if (p.textOnly) {
        setText(p.prompt)
        setPromptBy(p.promptBy ?? null)
        setOpts((o) => (o ? { ...o, mode: 'direct', directVideo: false } : o))
        return
      }
      // The images first; then the whole draft is replaced at once: the
      // prompt, the options and the images, with no preset, files, Animate or
      // name left from before (Direct sends exactly the composer's text).
      void Promise.all(p.inputs.map((i) => api.getAsset(i.assetId))).then((assets) => {
        setPreset(null)
        presetTurn.current++
        presetBase.current = null
        setFiles(() => [])
        setAnimate(null)
        setFileName('')
        setText(p.prompt)
        setPromptBy(p.promptBy ?? null)
        setOpts((o) =>
          o
            ? {
                ...o,
                mode: 'direct',
                directVideo: false,
                ...(p.imageModel ? { imageModel: p.imageModel } : {}),
                image: { ...o.image, ...p.image }
              }
            : o
        )
        setItems(() =>
          assets.flatMap((a, k) =>
            a
              ? [
                  {
                    ...fromAsset(a, p.inputs[k].role),
                    // The copy that went (without location, a PNG copy…), checked again when sent.
                    ...(p.inputs[k].sendAssetId ? { sendAssetId: p.inputs[k].sendAssetId } : {}),
                    ...(p.inputs[k].maskId ? { maskId: p.inputs[k].maskId } : {}),
                    ...(p.inputs[k].markupId ? { markupId: p.inputs[k].markupId } : {}),
                    ...roleOf(p.inputs[k])
                  }
                ]
              : []
          )
        )
      })
    }
  })
  // … once this chat's options are in.
  const loaded = !!opts
  useEffect(() => {
    if (drawFrom && loaded) drawRef.current()
  }, [drawFrom, loaded])

  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus, sessionId])

  // A budget passing 75% / 90% (or a credit about used up) gets a toast the
  // first time it shows (once per budget period; remembered in this window).
  useEffect(() => {
    for (const w of estimate?.warnings ?? []) {
      if (!seenWarning(w.key)) toast.warning(w.message)
    }
  }, [estimate?.warnings])

  /**
   * "Write the prompt" (Phase 14b): your words (with a preset's text) and
   * images as a General-mode helper message to the chat model, with your
   * Direct settings (it writes for them). Never a mask or markup: only that
   * Image 1 has one.
   */
  const helperDraft = (tray: TrayItem[]): Draft => ({
    ...opts!,
    mode: 'general',
    directVideo: false,
    helper: true,
    reasoningEffort: coerceEffort(opts!.reasoningEffort, modelInfo(catalog, opts!.chatModel)?.chat)
      .value,
    text: withPreset(text, preset),
    ...(preset ? { preset: { id: preset.id, name: preset.name } } : {}),
    ...helperImages(tray)
  })

  // The estimate follows what you type and choose (debounced).
  useEffect(() => {
    if (!opts) return
    const t = window.setTimeout(() => {
      api
        .estimate(sessionId, {
          ...opts,
          text: withPreset(text, preset) || ' ',
          ...(items.length ? { attachments: toAttachments(items) } : {}),
          ...(files.length ? { files: files.map((f) => f.assetId) } : {}),
          // Never both: a code drawing isn't "Animate SVG" (its chip says so).
          ...(animate && opts.mode === 'chat' && !drawsCode(opts)
            ? { animate: { sourceId: animate.sourceId } }
            : {}),
          ...(drawFrom && drawsCode(opts) ? { drawFrom: drawFrom.id } : {})
        })
        .then(
          (e) => setEstimate(e),
          () => undefined
        )
      // "Write the prompt" (Phase 14b): its own estimate, shown on its button.
      if (opts.mode === 'direct' && !opts.directVideo && text.trim())
        api
          .estimate(sessionId, {
            ...opts,
            mode: 'general',
            directVideo: false,
            helper: true,
            text: withPreset(text, preset),
            ...helperImages(items)
          })
          .then(
            (e) => setHelperEst(e),
            () => setHelperEst(null)
          )
      else setHelperEst(null)
    }, 300)
    return () => window.clearTimeout(t)
  }, [opts, text, sessionId, items, files, preset, animate, drawFrom])

  if (!opts) return <div className="h-[120px]" />

  const imageInfo = modelInfo(catalog, opts.imageModel)
  const imageCaps = imageCapsOf(catalog, opts.imageModel)
  const imageLabel = imageInfo?.label ?? opts.imageModel.model
  // The video model (Phase 9b), when one is chosen and it makes videos.
  const videoInfo = opts.videoModel ? modelInfo(catalog, opts.videoModel) : undefined
  // The effort as the chat model allows it now: one OpenAI refused (remembered
  // for the model) shows, and is sent, as the nearest allowed value.
  const effort = coerceEffort(opts.reasoningEffort, modelInfo(catalog, opts.chatModel)?.chat).value

  const change = (patch: Partial<SendOptions>): void => {
    const next = { ...opts, ...patch, image: { ...opts.image, ...(patch.image ?? {}) } }
    setOpts(next)
    // A chat keeps its own choices: only what changed (the rest still follows
    // its project's defaults and the global ones). The image controls hand
    // over all the image options: only the ones that differ are saved, so a
    // preset's options for this message never stick to the chat.
    const saved: SendOptionsPatch = { ...patch }
    if (patch.image) {
      const before = opts.image as unknown as Record<string, unknown>
      const changed: Record<string, unknown> = Object.fromEntries(
        Object.entries(patch.image).filter(
          ([k, v]) => k !== 'extras' && JSON.stringify(v) !== JSON.stringify(before[k])
        )
      )
      // Extras one by one too: a preset's other extras never get saved.
      const was = (before.extras ?? {}) as Record<string, unknown>
      const extras = Object.fromEntries(
        Object.entries(patch.image.extras ?? {}).filter(
          ([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])
        )
      )
      if (Object.keys(extras).length) changed.extras = extras
      if (Object.keys(changed).length) saved.image = changed
      else delete saved.image
    }
    // A preset is on: what you change stays when its options go back.
    const base = presetBase.current
    if (base)
      presetBase.current = {
        ...base,
        ...(saved as Partial<SendOptions>),
        image: {
          ...base.image,
          ...(saved.image ?? {}),
          extras: { ...base.image.extras, ...(saved.image?.extras ?? {}) }
        }
      }
    if (sessionId && Object.keys(saved).length)
      void api.setSessionOptions(sessionId, saved).catch(() => undefined)
  }
  const drawing = drawsCode(opts)
  const pick = (kind: ModelKind, r: ModelRef): void => {
    if (kind === 'chat') {
      const e = coerceEffort(opts.reasoningEffort, modelInfo(catalog, r)?.chat)
      change({ chatModel: r, reasoningEffort: e.value })
      if (e.changes.length) toast('Adjusted', { description: e.changes.join(' · ') })
    } else if (kind === 'video') change({ videoModel: r, codeDrawing: false })
    else {
      const info = modelInfo(catalog, r)
      const c = coerceImageOptions(opts.image, imageCapsOf(catalog, r), info?.label)
      change({ imageModel: r, image: c.value, codeDrawing: false })
      if (c.changes.length)
        toast(`Adjusted for ${info?.label ?? r.model}`, { description: c.changes.join(' · ') })
    }
  }

  /**
   * While a reply is under way nothing here stops it, except "Stop and send
   * now": Ctrl+Enter queues (sent when the reply finishes), "Send now" adds it
   * at the reply's next step (between tool calls), or when it finishes.
   */
  /** What a copy a plan entry needs is ("png" at a size, "smaller" to a size): asked about once. */
  const needKeys = (p: InputPlan): string[] =>
    p.needs.map((n) => `${p.assetId}:${n.change}:${n.width ?? ''}x${n.height ?? ''}`)

  const send = async (
    how: 'queue' | 'steer' | 'stop' = 'queue',
    /** The copies you OK'd (anything else, or another size, asks again). */
    approved: string[] = [],
    /** "Write the prompt" (Phase 14b): a General-mode helper message; the composer stays as it is. */
    helper = false
  ): Promise<void> => {
    // Taken at once, before anything is awaited: a second Send (or Ctrl+Enter)
    // while this one works never sends the draft twice.
    if (!text.trim() || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    try {
      // A preset picked a moment ago may still be bringing its images: they go
      // with this message, so Send waits for them (a let-go preset's don't count).
      const loading = presetLoad.current
      if (loading && loading.turn === presetTurn.current) await loading.done
      let tray = itemsRef.current
      for (let round = 0; round < 4 && tray.length; round++) {
        const est = await api.estimate(
          sessionId,
          helper
            ? helperDraft(tray)
            : { ...opts, text: withPreset(text, preset), attachments: toAttachments(tray) }
        )
        const left = est.inputs?.filter((p) => p.needs.length) ?? []
        if (!left.length) break
        if (left.some((p) => needKeys(p).some((k) => !approved.includes(k)))) {
          setItems(() => tray)
          setCopies({
            how,
            helper,
            keys: [...approved, ...left.flatMap(needKeys)],
            lines: left.map((p) => {
              const it = tray.find((x) => x.assetId === p.assetId)
              return `${it?.name ?? 'An image'}: ${copyWords(p)}. ${p.needs.map((n) => n.why).join(' ')}`
            })
          })
          return
        }
        for (const p of left) {
          const it = tray.find((x) => x.assetId === p.assetId)
          if (!it) continue
          const next = await makeCopy(it, p)
          tray = tray.map((x) => (x.assetId === it.assetId ? next : x))
        }
        setItems(() => tray)
      }
      if (helper) {
        // The composer keeps your words, images and settings (Use in Direct fills it later).
        await onSend(helperDraft(tray))
        return
      }
      // What this message takes from the composer. Once it's sent, only what
      // is still exactly this is cleared: what you type, attach or pick while
      // the send is on its way stays for your next message (1.8.3).
      const sent = {
        text,
        trayIds: new Set(tray.map((x) => x.assetId)),
        fileIds: new Set(filesRef.current.map((f) => f.assetId)),
        animate,
        drawFrom,
        fileName,
        promptBy,
        presetTurn: presetTurn.current
      }
      const draft = {
        ...opts,
        reasoningEffort: effort,
        // Keep everything outside the mask (Phase 14c): a masked edit with the switch on.
        ...(promptBy && opts.mode === 'direct' && !opts.directVideo ? { promptBy } : {}),
        text: withPreset(text, preset),
        ...(preset ? { preset: { id: preset.id, name: preset.name } } : {}),
        ...(tray.length ? { attachments: toAttachments(tray) } : {}),
        ...(filesRef.current.length ? { files: filesRef.current.map((f) => f.assetId) } : {}),
        ...(animate && opts.mode === 'chat' && !drawing
          ? { animate: { sourceId: animate.sourceId } }
          : {}),
        ...(drawFrom && drawing ? { drawFrom: drawFrom.id } : {}),
        ...(fileName.trim() ? { fileName: fileName.trim() } : {}),
        ...(how === 'steer' && busy ? { steer: true } : {})
      }
      if (how === 'stop' && sessionId && busy) {
        // Queued, then sent at once: the reply is stopped and this goes now.
        const m = await api.send(sessionId, draft)
        await api.stopAndSendNow(sessionId, m.id)
      } else await onSend(draft)
      // The box's text right now: setText keeps this chat's draft in step.
      if ((drafts.get(draftKey) ?? '') === sent.text) setText('')
      setItems((cur) => cur.filter((x) => !sent.trayIds.has(x.assetId)))
      setFiles((cur) => cur.filter((f) => !sent.fileIds.has(f.assetId)))
      setAnimate((cur) => (cur === sent.animate ? null : cur))
      setDrawFrom((cur) => (cur === sent.drawFrom ? null : cur))
      setFileName((cur) => (cur === sent.fileName ? '' : cur))
      setPromptBy((cur) => (cur === sent.promptBy ? null : cur))
      // A preset picked or let go meanwhile is for the next message.
      if (presetTurn.current === sent.presetTurn) dropPreset()
      // The next message gets the project's "always" images again.
      for (const k of [...prefilled]) if (k.startsWith(`${draftKey}|`)) prefilled.delete(k)
      setSentCount((n) => n + 1)
    } catch (e) {
      toast.error('Not sent', { description: errorMessage(e) })
    } finally {
      sendingRef.current = false
      setSending(false)
      ref.current?.focus()
    }
  }

  const direct = opts.mode === 'direct'
  const general = opts.mode === 'general'
  // A problem nothing can fix at Send (too many images, a model that can't
  // take them): Send waits until you change the model or remove images. A copy
  // still to make isn't one: Send (and Write the prompt) asks for it.
  const blocks = (e: Estimate | null): boolean =>
    !!e?.inputProblem && !(e.inputs ?? []).some((p) => p.needs.length)
  const canHelp = direct && !opts.directVideo && !!text.trim() && !sending && !blocks(helperEst)
  const confirm = estimate?.confirm
  const inputBlocked = blocks(estimate)
  const canSend = !!text.trim() && !sending && !inputBlocked
  const trayActions: TrayActions = {
    remove: (id) => setItems((cur) => cur.filter((x) => x.assetId !== id)),
    makeEdit: (id) => setItems((cur) => setEditTarget(cur, id)),
    makeReference: (id) =>
      setItems((cur) =>
        cur.map((x) =>
          x.assetId === id ? { ...x, role: 'reference', maskId: undefined, markupId: undefined } : x
        )
      ),
    move: (id, by) =>
      setItems((cur) => {
        const i = cur.findIndex((x) => x.assetId === id)
        const j = i + by
        if (i < 0 || j < 0 || j >= cur.length) return cur
        const next = [...cur]
        ;[next[i], next[j]] = [next[j], next[i]]
        return next
      }),
    setLocation: (id, remove) => {
      const it = itemsRef.current.find((x) => x.assetId === id)
      if (!it) return
      if (!remove) {
        setItems((cur) =>
          cur.map((x) =>
            x.assetId === id ? { ...x, sendAssetId: undefined, keepLocation: true } : x
          )
        )
        return
      }
      if (it.noLocationId) {
        setItems((cur) =>
          cur.map((x) =>
            x.assetId === id ? { ...x, sendAssetId: x.noLocationId, keepLocation: false } : x
          )
        )
        return
      }
      void api.noLocationCopy(id).then(
        (r) => {
          if (r?.ok)
            setItems((cur) =>
              cur.map((x) =>
                x.assetId === id
                  ? { ...x, noLocationId: r.asset.id, sendAssetId: r.asset.id, keepLocation: false }
                  : x
              )
            )
          else if (r && !r.ok) toast.error('Location wasn’t removed', { description: r.error })
        },
        (e) => toast.error('Location wasn’t removed', { description: errorMessage(e) })
      )
    },
    paint: (id, kind) => setPainting({ assetId: id, kind }),
    clearLayer: (id) =>
      setItems((cur) =>
        cur.map((x) => (x.assetId === id ? { ...x, maskId: undefined, markupId: undefined } : x))
      ),
    setPurpose: (id, purpose) =>
      setItems((cur) =>
        cur.map((x) => (x.assetId === id ? { ...x, purpose: purpose ?? undefined } : x))
      ),
    setNote: (id, note) =>
      setItems((cur) => cur.map((x) => (x.assetId === id ? { ...x, note: cleanNote(note) } : x)))
  }
  // Direct mode (Phase 14b): the notes block goes into your text only when you
  // add it, where you see it; it's never added at Send.
  const notesBlock = direct && items.length ? imageNotesBlock(toAttachments(items)) : ''
  const trayNotes = notesBlock
    ? {
        add: () => {
          if (!text.includes(notesBlock))
            setText(
              text.trim()
                ? `${text.trimEnd()}

${notesBlock}`
                : notesBlock
            )
        },
        missing: items.some(hasRole) && !text.includes(notesBlock)
      }
    : undefined
  const whileAttaching = async (work: () => Promise<void>): Promise<void> => {
    if (attachingRef.current) return
    attachingRef.current = true
    setAttaching(true)
    try {
      await work()
    } finally {
      attachingRef.current = false
      setAttaching(false)
    }
  }
  const attachPicked = (kind: 'images' | 'files' = 'images'): Promise<void> =>
    whileAttaching(async () => {
      try {
        // Files: the picker refuses a selection bigger than the room left (of 10).
        addResults(
          await api.attachFiles(
            kind,
            kind === 'files' ? MAX_FILES_PER_MESSAGE - filesRef.current.length : undefined
          )
        )
      } catch (e) {
        toast.error(kind === 'files' ? 'Files weren’t attached' : 'Images weren’t attached', {
          description: errorMessage(e)
        })
      }
    })
  const onPaste = (e: React.ClipboardEvent): void => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void whileAttaching(async () => {
      for (const f of files.slice(0, 16))
        addResults([await api.attachBytes(await fileBytes(f), f.name || 'Pasted image')])
    }).catch((err) => toast.error('The image wasn’t attached', { description: errorMessage(err) }))
  }
  const onDrop = (e: React.DragEvent): void => {
    setDragging(false)
    const asset = e.dataTransfer.getData(ASSET_DRAG)
    if (asset) {
      e.preventDefault()
      void api.getAsset(asset).then((a) => {
        if (a)
          addItem(
            fromAsset(a, itemsRef.current.some((x) => x.role === 'edit') ? 'reference' : 'edit')
          )
      })
      return
    }
    const files = Array.from(e.dataTransfer.files)
    if (!files.length) return
    e.preventDefault()
    // Dropped files go in as their bytes (the window never sends a path to read).
    void whileAttaching(async () => {
      for (const f of files.slice(0, 16)) {
        // Documents attach only through Attach a file (the picker's safe open).
        if (DOC_EXTENSIONS.includes(f.name.split('.').pop()?.toLowerCase() ?? '')) {
          toast.error(`${f.name} wasn’t attached`, {
            description: 'Use Attach a file for documents.'
          })
          continue
        }
        if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(f.name)) {
          // Its size is checked before it's read.
          if (f.size > uploadLimit(f.name)) {
            toast.error(`${f.name} wasn’t attached`, {
              description: tooLargeText(f.size, uploadLimit(f.name))
            })
            continue
          }
          addResults([await api.attachBytes(await fileBytes(f), f.name || 'Dropped image')])
        }
      }
    }).catch((err) => toast.error('Images weren’t attached', { description: errorMessage(err) }))
  }

  return (
    <div
      className={cn(
        'rounded-2xl border bg-card shadow-card transition-colors',
        dragging ? 'border-primary ring-2 ring-primary/30' : 'border-border'
      )}
      data-composer
      onKeyDown={(e) => {
        // Ctrl+Enter sends from the message box, the Name box and the
        // composer's buttons and chips (the Style button its menu gives focus
        // back to, too): never dropped there. Not from a note field (Enter
        // saves it) or from a menu or dialog the composer opened (they're
        // outside it on the page).
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
        const target = e.target as HTMLElement
        if (!e.currentTarget.contains(target)) return
        const field = target.closest('input, textarea, select, [contenteditable]')
        if (field && field !== ref.current && !field.hasAttribute('data-name-box')) return
        e.preventDefault()
        // While busy: queued (sent when the reply finishes); never stops it.
        void send('queue')
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(ASSET_DRAG)) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={onDrop}
    >
      {available.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5 text-2xs text-muted-foreground"
          data-project-refs
        >
          <span>Project images:</span>
          {available.map((r) => (
            <button
              key={r.assetId}
              type="button"
              onClick={() => addAvailable(r.assetId)}
              title="Add to this message as a reference"
              aria-label="Add a project image as a reference"
              className="size-7 overflow-hidden rounded border border-border bg-surface hover:border-primary focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
            >
              <img
                src={imageUrl(r.assetId, 'thumb-256')}
                alt=""
                className="size-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
      {animate && drawing && (
        <div
          className="mx-3 mt-2 flex items-center gap-2 rounded-md border border-border bg-secondary/50 px-2 py-1 text-2xs"
          role="status"
          data-animate-blocked
        >
          <Sparkles className="size-3.5 text-subtle-foreground" />
          <span>{ANIMATE_WHILE_DRAWING}</span>
          <button
            type="button"
            aria-label="Close this hint"
            className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-secondary"
            onClick={() => setAnimate(null)}
          >
            <X className="size-3" />
          </button>
        </div>
      )}
      {animate && opts.mode === 'chat' && !drawing && (
        <div
          className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/50 px-2 py-1 text-2xs"
          data-animate-chip
        >
          <Sparkles className="size-3.5 text-primary" />
          <span>
            Animate SVG{animate.name ? `: ${animate.name}` : ' (from your description)'}
            {estimate?.animate?.worstUsd != null &&
              ` · up to $${estimate.animate.worstUsd.toFixed(2)} in text tokens with this chat model`}
          </span>
          {estimate?.animate?.problem && (
            <span className="basis-full text-warning" role="alert" data-animate-problem>
              {estimate.animate.problem}
            </span>
          )}
          {estimate?.animate?.cheaper && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => change({ chatModel: estimate.animate!.cheaper!.ref })}
              data-animate-cheaper
            >
              Use {estimate.animate.cheaper.label} (up to $
              {estimate.animate.cheaper.worstUsd.toFixed(2)})
            </Button>
          )}
          <button
            type="button"
            aria-label="Don’t animate"
            className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-secondary"
            onClick={() => setAnimate(null)}
          >
            <X className="size-3" />
          </button>
        </div>
      )}
      {drawFrom && drawing && (
        <div
          className="mx-3 mt-2 flex items-center gap-2 rounded-md border border-border bg-secondary/50 px-2 py-1 text-2xs"
          data-draw-chip
        >
          <Sparkles className="size-3.5 text-primary" />
          <span className="min-w-0 truncate">Change this drawing: {drawFrom.name}</span>
          <button
            type="button"
            aria-label="Don’t change this drawing"
            className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-secondary"
            onClick={() => setDrawFrom(null)}
          >
            <X className="size-3" />
          </button>
        </div>
      )}
      <FileTray
        files={files}
        {...(!items.length && estimate?.inputProblem ? { problem: estimate.inputProblem } : {})}
        onRemove={(id) => setFiles((cur) => cur.filter((f) => f.assetId !== id))}
      />
      <AttachmentTray
        items={items}
        plans={estimate?.inputs}
        problem={estimate?.inputProblem}
        max={imageCaps.maxInputImages}
        canMask={imageCaps.mask}
        canMarkup={!!imageCaps.markup}
        {...(imageCaps.noMaskFormats?.includes(opts.image.format)
          ? { layerBlock: `not with ${optionLabel(opts.image.format)} output` }
          : {})}
        actions={trayActions}
        {...(trayNotes ? { notes: trayNotes } : {})}
      />
      {painting && (
        <MaskEditor
          open
          assetId={painting.assetId}
          kind={painting.kind}
          layerId={(() => {
            const it = items.find((x) => x.assetId === painting.assetId)
            return painting.kind === 'mask' ? it?.maskId : it?.markupId
          })()}
          name={items.find((x) => x.assetId === painting.assetId)?.name ?? 'Image'}
          onClose={() => setPainting(null)}
          onSaved={(layerId) => {
            const { assetId, kind } = painting
            setPainting(null)
            // The painted image becomes the one to edit; a mask and markup never go together.
            setItems((cur) =>
              setEditTarget(cur, assetId).map((x) =>
                x.assetId === assetId
                  ? kind === 'mask'
                    ? { ...x, maskId: layerId, markupId: undefined }
                    : { ...x, markupId: layerId, maskId: undefined }
                  : x
              )
            )
          }}
        />
      )}
      <Dialog
        open={!!templateAsk}
        onOpenChange={(o) => {
          if (!o && templateAsk) {
            templateAsk.resolve(false)
            setTemplateAsk(null)
          }
        }}
      >
        <DialogContent className="max-w-md" data-template-ask>
          <DialogHeader
            title={
              templateAsk?.template
                ? 'Replace the current template with this one?'
                : 'Replace your image to edit with the template?'
            }
            description={
              templateAsk?.template
                ? `“${templateAsk.name}” brings its own template to edit.`
                : `“${templateAsk?.name ?? ''}” brings a template to edit. Your image stays as a reference; its mask is removed.`
            }
          />
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                templateAsk?.resolve(false)
                setTemplateAsk(null)
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                templateAsk?.resolve(true)
                setTemplateAsk(null)
              }}
            >
              Replace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!copies}
        onOpenChange={(o) => !o && setCopies(null)}
        title="Send copies of these images?"
        description="Your images can’t go as they are, so the app makes copies (your originals stay as they are). Copies made here keep no metadata."
        confirmLabel="Make copies and send"
        onConfirm={async () => {
          const how = copies?.how ?? 'queue'
          const keys = copies?.keys ?? []
          const helper = !!copies?.helper
          setCopies(null)
          await send(how, keys, helper)
        }}
      >
        <ul className="list-disc space-y-1 pl-4" data-copies-list>
          {copies?.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </ConfirmDialog>
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={onPaste}
        // Ctrl+Enter: the composer's own handler (it works from its buttons too).
        rows={3}
        placeholder={
          direct
            ? 'Your exact prompt goes to the image model…'
            : busy
              ? 'Keep typing: it’s sent when the reply finishes…'
              : general
                ? 'Ask anything…'
                : 'Describe an image, or ask for a change…'
        }
        aria-label="Message"
        className="block max-h-[40vh] min-h-[72px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[14px] outline-none placeholder:text-subtle-foreground"
      />
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
        <Tooltip content="Attach images (or paste or drop them)">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Attach images"
            disabled={attaching}
            onClick={() => void attachPicked()}
          >
            <Paperclip />
          </Button>
        </Tooltip>
        {!direct && (
          <Tooltip content="Attach a file to discuss: text, code, CSV or PDF (it goes with every later message in this chat)">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Attach a file"
              disabled={attaching}
              onClick={() => void attachPicked('files')}
              data-attach-file
            >
              <FileText />
            </Button>
          </Tooltip>
        )}
        {hasFolders && (
          <Tooltip content="Attach from your approved folders (the Files page; read-only)">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="From your folders"
              onClick={() => openFiles(sessionId ?? NEW_CHAT)}
              data-from-folders
            >
              <FolderOpen />
            </Button>
          </Tooltip>
        )}
        {opts.mode === 'chat' && !drawing && (
          <Tooltip content="Animate SVG: the chat writes an animated SVG (text tokens only; its worst case is in the estimate)">
            <Button
              size="icon-sm"
              variant={animate ? 'secondary' : 'ghost'}
              aria-label="Animate SVG"
              aria-pressed={!!animate}
              onClick={() => setAnimate((a) => (a ? null : { sourceId: null }))}
              data-animate-toggle
            >
              <Sparkles />
            </Button>
          </Tooltip>
        )}
        <Segmented
          ariaLabel="Mode"
          value={opts.mode}
          onChange={(mode) => change({ mode })}
          options={[
            {
              value: 'chat',
              label: 'Chat',
              title: 'The chat model talks with you and makes images'
            },
            {
              value: 'direct',
              label: 'Direct',
              title: 'Your exact prompt goes to the image model'
            },
            {
              value: 'general',
              label: 'General',
              title: 'A text chat with the chat model: no images or videos are made'
            }
          ]}
        />
        {direct && videoInfo?.video && (
          <Segmented
            ariaLabel="Direct makes"
            value={opts.directVideo ? 'video' : 'image'}
            onChange={(v) => change({ directVideo: v === 'video' })}
            options={[
              {
                value: 'image',
                label: 'Image',
                title: 'Direct: your exact prompt to the image model'
              },
              {
                value: 'video',
                label: 'Video',
                title: `Direct: your exact prompt to ${videoInfo.label} (attached images: a start image or references)`
              }
            ]}
          />
        )}
        {!onPhone() && (
          <SkillsChip
            opts={opts}
            images={items.length}
            layered={items.some((x) => !!x.maskId || !!x.markupId)}
            onPin={(skills) => {
              // A preset's skills are for this message only (Phase 14b): your
              // own pins are saved, its stay pinned until it goes.
              const base = presetBase.current
              const own = base?.skills ?? []
              const its = base
                ? (preset?.options?.skills ?? []).filter((k) => !own.includes(k))
                : []
              change({ skills: skills.filter((k) => !its.includes(k)) })
              if (its.length) setOpts((o) => (o ? { ...o, skills } : o))
            }}
          />
        )}
        <Tooltip content="File name for this message’s images (optional; several get _1, _2…). Wins over the chat model’s name.">
          <Input
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            maxLength={60}
            placeholder="Name"
            aria-label="File name"
            className="h-7 w-[110px] text-xs"
            data-name-box
          />
        </Tooltip>
        <StylePicker
          projectId={projectId}
          picked={preset}
          current={opts}
          tray={items}
          // After a pick the message box is next (Ctrl+Enter sends from there).
          afterPick={() => ref.current?.focus()}
          onPick={async (p) => {
            if (!p) return dropPreset()
            // A template preset when there's an image to edit (yours, or another
            // preset's template): Replace, or Cancel (nothing changes).
            const editing = itemsRef.current.find((x) => x.role === 'edit')
            if (p.template && editing) {
              const replace = await new Promise<boolean>((resolve) =>
                setTemplateAsk({ name: p.name, template: !!editing.fromPreset, resolve })
              )
              if (!replace) return
            }
            // A preset's options are for this message only: never saved as the chat's choices.
            const base = presetBase.current ?? opts
            presetBase.current = p.options ? base : null
            setPreset(p)
            setOpts(
              p.options
                ? {
                    ...base,
                    ...p.options,
                    image: { ...base.image, ...(p.options.image ?? {}) },
                    // Its skills are added to the chat's pins (Phase 14b).
                    ...(p.options.skills
                      ? { skills: [...new Set([...(base.skills ?? []), ...p.options.skills])] }
                      : {})
                  }
                : base
            )
            void presetImages(p)
          }}
        />
        {direct ? (
          <span
            className="text-2xs text-muted-foreground"
            data-direct-hint
            title="Direct mode sends your exact prompt to the image model; the chat model is used only by Write the prompt"
          >
            Chat &amp; reasoning: only for Write the prompt
          </span>
        ) : (
          <ModelPicker
            kinds={['chat']}
            ariaLabel="Chat model"
            prefix="Chat"
            value={{ chat: opts.chatModel }}
            onPick={pick}
            effort={{
              value: effort,
              onChange: (reasoningEffort) => change({ reasoningEffort })
            }}
            className="h-7 max-w-[280px] border-transparent bg-secondary text-[12.5px] shadow-none"
            trigger={undefined}
          />
        )}
        {/* General mode (Phase 11) makes nothing: no Create model, no image options. */}
        {!general && (
          <>
            <ModelPicker
              kinds={['image', 'video']}
              ariaLabel="Create model"
              value={{ image: opts.imageModel, video: opts.videoModel }}
              onPick={pick}
              {...(opts.mode === 'chat'
                ? {
                    codeDrawing: { on: drawing, onPick: () => change({ codeDrawing: true }) }
                  }
                : {})}
              className="h-7 max-w-[240px] border-transparent bg-secondary text-[12.5px] shadow-none"
            />
            {/* A code drawing has none of the image model's options. */}
            {!drawing && (
              <Popover>
                <Tooltip content="Options">
                  <PopoverTrigger asChild>
                    <Button size="icon-sm" variant="ghost" aria-label="Options">
                      <SlidersHorizontal />
                    </Button>
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent className="w-[420px]" align="start" data-options-popover>
                  <div className="mb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                    {imageLabel}
                  </div>
                  <OptionRow label="Size">
                    <SizeControl
                      key={opts.imageModel.model}
                      value={opts.image.size}
                      caps={imageCaps}
                      label={imageLabel}
                      width={220}
                      onChange={(size) => change({ image: { ...opts.image, size } })}
                    />
                  </OptionRow>
                  <OptionRow label="Print size">
                    <PrintControl
                      value={opts.print ?? undefined}
                      image={opts.image}
                      caps={imageCaps}
                      onChange={(print, size) =>
                        change({
                          // None is an explicit null: saved, so a project default never comes back.
                          print: print ?? null,
                          ...(size ? { image: { ...opts.image, size } } : {})
                        })
                      }
                    />
                  </OptionRow>
                  {imageCaps.qualities.length > 0 && (
                    <OptionRow label="Quality">
                      <QualityControl
                        value={opts.image.quality}
                        caps={imageCaps}
                        label={imageLabel}
                        onChange={(quality) => change({ image: { ...opts.image, quality } })}
                      />
                    </OptionRow>
                  )}
                  <OptionRow label="Images">
                    <CountControl
                      value={opts.image.count}
                      max={
                        imageCaps.singleImageFormats?.includes(opts.image.format)
                          ? 1
                          : imageCaps.maxCount
                      }
                      onChange={(count) => change({ image: { ...opts.image, count } })}
                    />
                  </OptionRow>
                  {imageCaps.formats.length > 1 && (
                    <OptionRow label="Format">
                      <FormatControl
                        value={opts.image.format}
                        caps={imageCaps}
                        label={imageLabel}
                        onChange={(format) => change({ image: { ...opts.image, format } })}
                      />
                    </OptionRow>
                  )}
                  {imageCaps.backgrounds.length > 1 && (
                    <OptionRow label="Background">
                      <BackgroundControl
                        value={opts.image.background}
                        format={opts.image.format}
                        caps={imageCaps}
                        label={imageLabel}
                        onChange={(background) => change({ image: { ...opts.image, background } })}
                      />
                    </OptionRow>
                  )}
                  {imageCaps.maxPartialImages > 0 && (
                    <OptionRow label="Previews">
                      <PartialsControl
                        value={opts.stream ? opts.image.partialImages : 0}
                        caps={imageCaps}
                        format={opts.image.format}
                        onChange={(n) =>
                          change({ stream: n > 0, image: { ...opts.image, partialImages: n } })
                        }
                      />
                    </OptionRow>
                  )}
                  <ExtrasControls
                    values={opts.image}
                    caps={imageCaps}
                    provider={opts.imageModel.provider}
                    onChange={(id, v) =>
                      change({
                        image: { ...opts.image, extras: { ...opts.image.extras, [id]: v } }
                      })
                    }
                    row={(spec, control) => (
                      <OptionRow key={spec.id} label={spec.label}>
                        {control}
                      </OptionRow>
                    )}
                  />
                  <GifNote values={opts.image} caps={imageCaps} />
                  {videoInfo?.video && (
                    <div className="mt-3 border-t pt-2" data-video-popover>
                      <div className="mb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                        Video
                      </div>
                      <VideoOptionsFields
                        value={opts.video}
                        model={videoInfo}
                        onChange={(video) => change({ video })}
                      />
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            )}
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          {direct && !opts.directVideo && (
            <Tooltip
              content={`${modelInfo(catalog, opts.chatModel)?.label ?? opts.chatModel.model} writes the prompt from your words and images, as a General-mode message${helperEst?.confirm ? ' (it asks first)' : ''}. Nothing goes to the image model until you press Send.`}
            >
              <Button
                size="sm"
                variant="outline"
                disabled={!canHelp}
                onClick={() => void send('queue', [], true)}
                data-write-prompt
              >
                <Sparkles />
                Write the prompt
                {helperEst && (
                  <span
                    className="text-2xs text-muted-foreground tabular-nums"
                    data-helper-estimate
                  >
                    ≈ {formatCost(helperEst.cost)}
                  </span>
                )}
              </Button>
            </Tooltip>
          )}
          <span
            className={cn(
              'flex items-center gap-1 text-2xs tabular-nums',
              confirm ? 'text-warning' : 'text-muted-foreground'
            )}
            data-estimate
            title={
              estimate
                ? `${estimate.models}${estimate.includesImage ? ' · includes one image (the chat may make none, or more)' : ''}${estimate.video ? ` · at most ${formatCost({ ...estimate.cost, usd: estimate.video.boundUsd })}` : ''}${confirm ? `\n${confirm.message}` : ''}`
                : undefined
            }
          >
            {!estimate ? <Loader2 className="size-3 animate-spin" /> : null}
            {confirm && <TriangleAlert className="size-3" />}
            {estimate
              ? `${estimate.atMost ? 'at most ' : '≈ '}${formatCost(estimate.cost)}${
                  confirm
                    ? confirm.blocked
                      ? confirm.reason === 'budget'
                        ? ' · over budget'
                        : confirm.reason === 'spend-unreadable'
                          ? ' · spending record can’t be read'
                          : confirm.reason === 'model-unavailable'
                            ? ' · model not available'
                            : ' · over daily cap'
                      : confirm.reason === 'budget'
                        ? ' · over budget, asks first'
                        : confirm.reason === 'billed-to-card'
                          ? ' · billed to card, asks first'
                          : confirm.reason === 'video'
                            ? ' · video, asks first'
                            : ' · asks first'
                    : ''
                }`
              : ''}
          </span>
          {estimate?.warnings?.length ? (
            <Tooltip content={estimate.warnings.map((w) => w.message).join('\n')}>
              <span className="max-w-[220px] truncate text-2xs text-warning" data-spend-warning>
                {estimate.warnings[0].message}
              </span>
            </Tooltip>
          ) : null}
          {busy && sessionId && (
            <Tooltip content="Stop the reply (its text so far is kept)">
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Stop"
                onClick={() => void api.stop(sessionId)}
              >
                <Square className="fill-current" />
              </Button>
            </Tooltip>
          )}
          {busy ? (
            <div className="flex items-center">
              <Tooltip content="Added at the reply’s next step (it keeps what it did), or when it finishes. Ctrl+Enter queues it instead.">
                <Button
                  size="sm"
                  variant="primary"
                  className="rounded-r-none"
                  disabled={!canSend}
                  onClick={() => void send('steer')}
                  aria-label="Send now"
                >
                  {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
                  Send now
                </Button>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="primary"
                    className="rounded-l-none border-l border-white/20 px-1.5"
                    disabled={!canSend}
                    aria-label="More ways to send"
                  >
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => void send('queue')}>
                    Queue: send when the reply finishes ({MOD}↵)
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void send('stop')}>
                    Stop the reply and send now
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <Button size="sm" variant="primary" disabled={!canSend} onClick={() => void send()}>
              {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              Send
              {!onPhone() && (
                <Kbd aria-hidden className="border-white/30 bg-transparent text-white/80">
                  {MOD}↵
                </Kbd>
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
