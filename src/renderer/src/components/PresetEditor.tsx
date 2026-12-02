// The style preset editor (one dialog for the whole window, opened with
// editPreset()): name, the snippet and where it goes, global or a project's,
// and, when made from the composer, whether to keep the current options.
// Phase 14b: the reference images it attaches (with their use and note) and
// the skills it pins for the message it's picked for.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ImagePlus, X } from 'lucide-react'
import { PRESET_MAX_IMAGES, type PresetReference } from '@shared/entities'
import type { SkillInfo } from '@shared/skills'
import { api } from '@/lib/api'
import { ASSET_DRAG, assetUrl } from '@/lib/attachments'
import { RoleFields } from './chat/RoleFields'
import { MaskEditor } from './edit/MaskEditor'
import type { PresetDraft } from '@/lib/presets'
import { savePreset, usePresetEditor } from '@/lib/presets'
import { useApp } from '@/lib/store'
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
  // A template (one image to edit, with its saved mask): Phase 14b.
  const [painting, setPainting] = useState<string | null>(null)
  const template = refs.find((r) => r.role === 'edit')
  const [maskProblem, setMaskProblem] = useState<string | null>(null)
  // The mask fits the file that goes: the copy its mask was painted on, or the image.
  const maskKey = template?.maskId
    ? `${template.sendAssetId ?? template.assetId}|${template.maskId}`
    : ''
  useEffect(() => {
    let live = true
    const [imageId, maskId] = maskKey ? maskKey.split('|') : []
    if (!maskId) {
      void Promise.resolve().then(() => live && setMaskProblem(null))
      return
    }
    void Promise.all([api.getAsset(imageId), api.getAsset(maskId)]).then(([img, m]) => {
      if (!live) return
      setMaskProblem(
        !img || !m
          ? 'The mask isn’t there any more: paint it again.'
          : m.layerFor !== img.id || m.width !== img.width || m.height !== img.height
            ? 'The mask doesn’t fit this image: paint it again (it isn’t sent until then).'
            : null
      )
    })
    return () => {
      live = false
    }
  }, [maskKey])
  /** One template at most: making one the template makes the others references. */
  const setTemplate = (id: string, on: boolean): void =>
    setRefs(
      refs.map((x) => {
        const { role: _r, maskId: _m, sendAssetId: _s, ...rest } = x
        if (x.assetId === id && on) {
          const { purpose: _p, ...noUse } = rest
          return { ...noUse, role: 'edit' as const }
        }
        return x.assetId === id || x.role === 'edit' ? rest : x
      })
    )
  const project = projects.find((p) => p.id === (draft.projectId ?? projectId))
  const kept = keepOptions ? (draft.current ?? draft.options) : undefined
  const { skills: _skills, ...rest } = kept ?? {}
  const merged = { ...rest, ...(skills.length ? { skills } : {}) }
  const options = Object.keys(merged).length ? merged : undefined
  const close = (): void => usePresetEditor.setState({ draft: null })
  const ok = !!name.trim() && (!!text.trim() || !!options || refs.length > 0)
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
          ...(options ? { options } : {}),
          references: refs.filter((r) => !missing.has(r.assetId))
        }).then((saved) => {
          setBusy(false)
          if (saved) close()
        })
      }}
    >
      <div className="space-y-3 px-5 py-3 text-[13px]">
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
                <label className="mt-1 flex items-center gap-1.5 text-2xs">
                  <Checkbox
                    checked={r.role === 'edit'}
                    onCheckedChange={(v) => setTemplate(r.assetId, v === true)}
                    aria-label={`Image ${i + 1} is the template to edit`}
                  />
                  Template: edit this one
                </label>
                {r.role === 'edit' && (
                  <div className="mt-1 space-y-0.5 text-2xs" data-preset-template>
                    <button
                      type="button"
                      className="underline hover:text-foreground"
                      onClick={() => setPainting(r.assetId)}
                      disabled={missing.has(r.assetId)}
                      data-preset-paint-mask
                    >
                      {r.maskId ? 'Change the mask…' : 'Paint a mask…'}
                    </button>
                    {maskProblem && (
                      <div className="text-warning" data-preset-mask-problem>
                        {maskProblem}
                      </div>
                    )}
                  </div>
                )}
                <RoleFields
                  purpose={r.purpose}
                  note={r.note}
                  noPurpose={r.role === 'edit'}
                  onChange={({ purpose, note }) =>
                    setRefs(
                      refs.map((x) =>
                        x.assetId === r.assetId
                          ? {
                              assetId: x.assetId,
                              ...(x.role ? { role: x.role } : {}),
                              ...(x.sendAssetId ? { sendAssetId: x.sendAssetId } : {}),
                              ...(x.maskId ? { maskId: x.maskId } : {}),
                              ...(purpose && !x.role ? { purpose } : {}),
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
        {painting && (
          <MaskEditor
            open
            // On the file that goes (the copy its mask was painted on, if any).
            assetId={template?.assetId === painting ? (template.sendAssetId ?? painting) : painting}
            kind="mask"
            {...(template?.assetId === painting && template.maskId
              ? { layerId: template.maskId }
              : {})}
            name="the template"
            onClose={() => setPainting(null)}
            onSaved={(layerId) => {
              setRefs(refs.map((x) => (x.assetId === painting ? { ...x, maskId: layerId } : x)))
              setPainting(null)
            }}
          />
        )}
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
      </div>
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
