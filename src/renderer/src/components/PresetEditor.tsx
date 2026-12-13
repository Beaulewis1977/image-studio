// The style preset editor (one dialog for the whole window, opened with
// editPreset()): name, the snippet and where it goes, global or a project's,
// and, when made from the composer, whether to keep the current options.
// Phase 14b: the reference images it attaches (with their use and note) and
// the skills it pins for the message it's picked for. Phase 14c: a template
// (one image to edit, with its saved mask). The template is sent only when
// you changed it here, so a save never drops one it didn't show.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ImagePlus, X } from 'lucide-react'
import { PRESET_MAX_IMAGES, type PresetReference, type PresetTemplate } from '@shared/entities'
import { MaskEditor } from './edit/MaskEditor'
import type { SkillInfo } from '@shared/skills'
import { api } from '@/lib/api'
import { ASSET_DRAG, assetUrl } from '@/lib/attachments'
import { RoleFields } from './chat/RoleFields'
import type { PresetDraft } from '@/lib/presets'
import { savePreset, usePresetEditor } from '@/lib/presets'
import { useApp } from '@/lib/store'
import { modelLabel, useCatalog } from '@/lib/models'
import { fallbackModel, unusableWhy } from '@shared/model-choice'
import { DEFAULT_CHAT_MODEL, DEFAULT_IMAGE_MODEL } from '@shared/types'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from './ui/dialog'
import { Input, Textarea } from './ui/input'
import { Segmented } from './ui/segmented'

function Form({ draft }: { draft: PresetDraft }) {
  const projects = useApp((s) => s.projects)
  const [name, setName] = useState(draft.name)
  const [text, setText] = useState(draft.text)
  const [position, setPosition] = useState(draft.position)
  const [projectId, setProjectId] = useState<string | null>(draft.projectId)
  const [keepOptions, setKeepOptions] = useState(!!draft.options || !!draft.current)
  const [busy, setBusy] = useState(false)
  const [refs, setRefs] = useState<PresetReference[]>(draft.references ?? [])
  // The template (Phase 14c): sent only when changed here.
  const [template, setTemplateState] = useState<PresetTemplate | null>(draft.template ?? null)
  // A new preset (Save current as preset) sends the one it came with.
  const [templateTouched, setTemplateTouched] = useState(!draft.id && !!draft.template)
  const setTemplate = (t: PresetTemplate | null): void => {
    setTemplateState(t)
    setTemplateTouched(true)
  }
  const [painting, setPainting] = useState(false)
  const [templateProblem, setTemplateProblem] = useState<string | null>(null)
  const templateKey = template
    ? [template.assetId, template.sendAssetId ?? '', template.maskId ?? ''].join('|')
    : ''
  useEffect(() => {
    let live = true
    const [imageId, sendId, maskId] = templateKey ? templateKey.split('|') : []
    if (!imageId) {
      void Promise.resolve().then(() => live && setTemplateProblem(null))
      return
    }
    void Promise.all([
      api.getAsset(imageId).catch(() => null),
      sendId ? api.getAsset(sendId).catch(() => null) : Promise.resolve(null),
      maskId ? api.getAsset(maskId).catch(() => null) : Promise.resolve(null)
    ]).then(([img, send, m]) => {
      if (!live) return
      const goes = send ?? img
      const w = goes?.facts?.shownWidth ?? goes?.width
      const h = goes?.facts?.shownHeight ?? goes?.height
      setTemplateProblem(
        !img
          ? 'Image missing (in the Trash or deleted): the preset applies without it.'
          : !maskId
            ? null
            : !m
              ? 'The mask isn’t there any more: paint it again.'
              : (m.layerFor !== imageId && m.layerFor !== sendId) || m.width !== w || m.height !== h
                ? 'The mask doesn’t fit this image: paint it again (it isn’t sent until then).'
                : null
      )
    })
    return () => {
      live = false
    }
  }, [templateKey])
  const [skills, setSkills] = useState<string[]>((draft.current ?? draft.options)?.skills ?? [])
  const [allSkills, setAllSkills] = useState<SkillInfo[]>([])
  /** Its images that aren't in the app any more (in the Trash or deleted). */
  const [missing, setMissing] = useState<Set<string>>(new Set())
  useEffect(() => {
    let live = true
    void api.listSkills().then(
      (l) => live && setAllSkills(l.skills.filter((k) => k.enabled)),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])
  const refKey = refs.map((r) => r.assetId).join(',')
  useEffect(() => {
    let live = true
    const ids = refKey ? refKey.split(',') : []
    void Promise.all(ids.map((id) => api.getAsset(id).catch(() => null))).then((as) => {
      if (live) setMissing(new Set(ids.filter((_, i) => !as[i])))
    })
    return () => {
      live = false
    }
  }, [refKey])
  const project = projects.find((p) => p.id === (draft.projectId ?? projectId))
  const kept = keepOptions ? (draft.current ?? draft.options) : undefined
  const { skills: _skills, ...rest } = kept ?? {}
  const merged = { ...rest, ...(skills.length ? { skills } : {}) }
  const options = Object.keys(merged).length ? merged : undefined
  const close = (): void => usePresetEditor.setState({ draft: null })
  const ok = !!name.trim() && (!!text.trim() || !!options || refs.length > 0 || !!template)
  const pickTemplate = (): void => {
    void api.attachFiles().then((rs) => {
      const r = rs.find((x) => x.ok && !x.doc)
      for (const x of rs) if (!x.ok) toast.error(`${x.name} wasn’t added`, { description: x.error })
      if (r && r.ok) setTemplate({ assetId: r.noLocation?.id ?? r.asset.id })
    })
  }
  const addImages = (ids: string[]): void => {
    const fresh = ids.filter((id) => !refs.some((r) => r.assetId === id))
    if (refs.length + fresh.length > PRESET_MAX_IMAGES) {
      toast.error(`Up to ${PRESET_MAX_IMAGES} images per preset`)
      return
    }
    setRefs([...refs, ...fresh.map((assetId) => ({ assetId }))])
  }
  const pickImages = (): void => {
    void api.attachFiles().then((rs) => {
      for (const r of rs) if (!r.ok) toast.error(`${r.name} wasn’t added`, { description: r.error })
      addImages(rs.flatMap((r) => (r.ok && !r.doc ? [r.noLocation?.id ?? r.asset.id] : [])))
    })
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok || busy) return
        setBusy(true)
        void savePreset({
          ...(draft.id ? { id: draft.id } : {}),
          name,
          text,
          position,
          projectId,
          // Everything it shows, as shown: an image that's missing now stays
          // (you remove it with ×); no options or skills here means none.
          options: { ...(options ?? {}), skills },
          references: refs,
          // Only when changed here: a save never drops a template it didn't show.
          ...(templateTouched ? { template } : {})
        }).then((saved) => {
          setBusy(false)
          if (saved) close()
        })
      }}
    >
      <div className="max-h-[65vh] space-y-3 overflow-y-auto px-5 py-3 text-[13px]">
        <label className="block">
          <span className="mb-1 block font-medium">Name</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="e.g. Product photo"
            autoFocus
            aria-label="Preset name"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Text added to your message</span>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={10_000}
            placeholder="e.g. studio lighting, white background, sharp focus"
            aria-label="Preset text"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium">Goes</span>
          <Segmented
            ariaLabel="Where the text goes"
            value={position}
            onChange={setPosition}
            options={[
              { value: 'before', label: 'Before your words' },
              { value: 'after', label: 'After your words' }
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium">For</span>
          <Segmented
            ariaLabel="Who can use it"
            value={projectId ? 'project' : 'global'}
            onChange={(v) => setProjectId(v === 'project' ? (project?.id ?? null) : null)}
            options={[
              { value: 'global', label: 'Every chat' },
              ...(project ? [{ value: 'project' as const, label: `“${project.name}” only` }] : [])
            ]}
          />
        </div>
        <div
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(ASSET_DRAG)) e.preventDefault()
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(ASSET_DRAG)
            if (id) {
              e.preventDefault()
              addImages([id])
            }
          }}
          data-preset-images
        >
          <div className="mb-3" data-preset-template-box>
            <span className="mb-1 block font-medium">Template to edit (optional)</span>
            {template ? (
              <div className="flex items-start gap-2" data-preset-template>
                <div className="checkerboard relative h-20 w-28 shrink-0 overflow-hidden rounded-md border border-border">
                  <img src={assetUrl(template.assetId)} alt="" className="size-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setTemplate(null)}
                    aria-label="Remove the template from the preset"
                    className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                  >
                    <X className="size-3" />
                  </button>
                </div>
                <div className="space-y-1 text-2xs">
                  <div className="text-muted-foreground">
                    Picked first as the image to edit, with its mask, through the usual masked edit.
                    Never two images to edit: you choose when yours is there.
                  </div>
                  <button
                    type="button"
                    className="underline hover:text-foreground"
                    onClick={() => setPainting(true)}
                    data-preset-paint-mask
                  >
                    {template.maskId ? 'Change the mask…' : 'Paint a mask…'}
                  </button>
                  {templateProblem && (
                    <div className="text-warning" data-preset-mask-problem>
                      {templateProblem}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={pickTemplate}
                className="flex h-10 items-center gap-1.5 rounded-md border border-dashed border-border px-3 text-2xs text-muted-foreground hover:text-foreground"
                data-preset-add-template
              >
                <ImagePlus className="size-4" /> Use an image as the template…
              </button>
            )}
          </div>
          <span className="mb-1 block font-medium">Images it attaches</span>
          <div className="flex flex-wrap gap-2">
            {refs.map((r, i) => (
              <div key={r.assetId} className="w-28" data-preset-image={r.assetId}>
                <div className="checkerboard relative h-20 overflow-hidden rounded-md border border-border">
                  {missing.has(r.assetId) ? (
                    <div
                      className="flex size-full items-center justify-center p-1 text-center text-2xs text-warning"
                      data-preset-image-missing
                    >
                      Image missing (in the Trash or deleted)
                    </div>
                  ) : (
                    <img src={assetUrl(r.assetId)} alt="" className="size-full object-cover" />
                  )}
                  <button
                    type="button"
                    onClick={() => setRefs(refs.filter((x) => x.assetId !== r.assetId))}
                    aria-label={`Remove image ${i + 1} from the preset`}
                    className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                  >
                    <X className="size-3" />
                  </button>
                </div>
                <RoleFields
                  purpose={r.purpose}
                  note={r.note}
                  onChange={({ purpose, note }) =>
                    setRefs(
                      refs.map((x) =>
                        x.assetId === r.assetId
                          ? {
                              assetId: x.assetId,
                              ...(purpose ? { purpose } : {}),
                              ...(note ? { note } : {})
                            }
                          : x
                      )
                    )
                  }
                />
              </div>
            ))}
            <button
              type="button"
              onClick={pickImages}
              className="flex h-20 w-28 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border text-2xs text-muted-foreground hover:text-foreground"
            >
              <ImagePlus className="size-4" />
              Add images…
            </button>
          </div>
          <p className="mt-1 text-2xs text-subtle-foreground">
            They go in the tray after yours when you pick the preset (you can remove them there). Or
            drag an image here from a chat.
          </p>
        </div>
        {allSkills.length > 0 && (
          <div data-preset-skills>
            <span className="mb-1 block font-medium">Skills it pins</span>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {allSkills.map((k) => (
                <label key={k.name} className="flex items-center gap-2">
                  <Checkbox
                    checked={skills.includes(k.name)}
                    onCheckedChange={(v) =>
                      setSkills(
                        v === true
                          ? [...skills.filter((x) => x !== k.name), k.name]
                          : skills.filter((x) => x !== k.name)
                      )
                    }
                    aria-label={`Preset pins ${k.name}`}
                  />
                  <span className="truncate">{k.title}</span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-2xs text-subtle-foreground">
              Added to the chat’s pinned skills for the message you pick it for.
            </p>
          </div>
        )}
        {(draft.current || draft.options) && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={keepOptions}
              onCheckedChange={(v) => setKeepOptions(v === true)}
              aria-label="Also set the options"
            />
            {draft.current
              ? 'Also set the current options (mode, models, size, quality, count…)'
              : 'Also set its saved options'}
          </label>
        )}
        {keepOptions && <PresetModelNote options={draft.current ?? draft.options} />}
      </div>
      {painting && template && (
        <MaskEditor
          open
          assetId={template.sendAssetId ?? template.assetId}
          kind="mask"
          {...(template.maskId ? { layerId: template.maskId } : {})}
          name="the template"
          onClose={() => setPainting(false)}
          onSaved={(layerId) => {
            setTemplate({ ...template, maskId: layerId })
            setPainting(false)
          }}
        />
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ok || busy}>
          {draft.id ? 'Save' : 'Make preset'}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function PresetEditorDialog() {
  const draft = usePresetEditor((s) => s.draft)
  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && usePresetEditor.setState({ draft: null })}>
      <DialogContent className="max-w-lg" data-preset-editor>
        <DialogHeader
          title={draft?.id ? 'Edit preset' : 'New style preset'}
          description="A preset adds its text to your message and can set options, attach images and pin skills. Pick it with Style in the composer."
        />
        {draft && <Form key={draft.id ?? 'new'} draft={draft} />}
      </DialogContent>
    </Dialog>
  )
}

/** A preset's model that's hidden or no longer offered (1.9.0): what's used instead. */
function PresetModelNote({ options }: { options: PresetDraft['options'] }) {
  const catalog = useCatalog()
  const defaultChat = useApp((s) => s.settings.chat.model)
  const defaultImage = useApp((s) => s.settings.generation.imageModel)
  const notes = (['chat', 'image'] as const).flatMap((k) => {
    const ref = k === 'chat' ? options?.chatModel : options?.imageModel
    if (!ref || !unusableWhy(catalog, ref, k)) return []
    const to = fallbackModel(
      catalog,
      k,
      k === 'chat' ? [defaultChat, DEFAULT_CHAT_MODEL] : [defaultImage, DEFAULT_IMAGE_MODEL]
    )
    return [
      `${modelLabel(catalog, ref)} is hidden or no longer offered${to ? `: ${to.label} is used instead` : ''}.`
    ]
  })
  if (!notes.length) return null
  return (
    <p className="text-xs text-warning" data-preset-model-note>
      {notes.join(' ')}
    </p>
  )
}
