// Tags and collections (Phase 4): the tag editor (detail panel), the
// "Add to collection" picker (detail panel and bulk bar), and the collections
// dialog (new, rename, reorder; deleting moves a collection to the Trash).
// None of this touches a file: tags and collections live in the app's records.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Check, FolderPlus, Library, Pencil, Plus, X } from 'lucide-react'
import { cleanTag, uniqueTags } from '@shared/gallery'
import { api, errorMessage } from '@/lib/api'
import { useGallery } from '@/lib/gallery'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog'

export function TagEditor({
  tags,
  onChange
}: {
  tags: string[]
  onChange: (tags: string[]) => void
}) {
  const [draft, setDraft] = useState('')
  const known = useGallery((s) => s.tags)
  const add = (): void => {
    const parts = draft.split(',').map(cleanTag).filter(Boolean)
    if (parts.length) onChange(uniqueTags([...tags, ...parts]))
    setDraft('')
  }
  const listId = 'gallery-known-tags'
  return (
    <div className="flex flex-wrap items-center gap-1" data-tag-editor>
      {tags.map((t) => (
        <span
          key={t}
          className="inline-flex items-center gap-0.5 rounded-full bg-secondary py-0.5 pr-0.5 pl-2 text-[12px]"
        >
          {t}
          <button
            type="button"
            aria-label={`Remove tag ${t}`}
            onClick={() => onChange(tags.filter((x) => x !== t))}
            className="flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault()
            add()
          }
          if (e.key === 'Backspace' && !draft && tags.length) onChange(tags.slice(0, -1))
        }}
        onBlur={() => draft.trim() && add()}
        list={listId}
        placeholder={tags.length ? 'Add…' : 'Add a tag…'}
        aria-label="Add a tag"
        className="h-6 w-28 flex-1 px-2 text-[12px]"
      />
      <datalist id={listId}>
        {known
          .filter((k) => !tags.some((t) => t.toLowerCase() === k.tag.toLowerCase()))
          .slice(0, 50)
          .map((k) => (
            <option key={k.tag} value={k.tag} />
          ))}
      </datalist>
    </div>
  )
}

/**
 * Add images to collections, or take them out. `member`: collections every
 * one of `ids` is in (shown ticked). A new collection can be made right here.
 */
export function CollectionChecklist({
  ids,
  member,
  onChanged
}: {
  ids: string[]
  member: ReadonlySet<string>
  /** After a change (the dialog re-reads the image). */
  onChanged?: () => void
}) {
  const collections = useGallery((s) => s.collections)
  const [name, setName] = useState('')
  // Outside the gallery (a chat's image card) the list may not be loaded yet.
  useEffect(() => {
    void api.listCollections().then(
      (list) => useGallery.getState().set({ collections: list }),
      () => undefined
    )
  }, [])
  const toggle = async (id: string, on: boolean): Promise<void> => {
    try {
      await api.updateImages(ids, on ? { addCollections: [id] } : { removeCollections: [id] })
      onChanged?.()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  const create = async (): Promise<void> => {
    const n = name.trim()
    if (!n) return
    try {
      const c = await api.createCollection(n)
      await api.updateImages(ids, { addCollections: [c.id] })
      useGallery.getState().set({ collections: await api.listCollections() })
      setName('')
      onChanged?.()
      toast.success(`Added to “${c.name}”`)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  return (
    <>
      <div className="max-h-64 overflow-y-auto" role="group" aria-label="Collections">
        {!collections.length && (
          <div className="px-2 py-2 text-xs text-muted-foreground">No collections yet.</div>
        )}
        {collections.map((c) => (
          <label
            key={c.id}
            className="flex items-center gap-2 rounded px-2 py-1 text-[12.5px] hover:bg-hover"
          >
            <Checkbox
              checked={member.has(c.id)}
              onCheckedChange={(v) => void toggle(c.id, v === true)}
              aria-label={c.name}
            />
            <span className="truncate">{c.name}</span>
          </label>
        ))}
      </div>
      <form
        className="mt-1 flex gap-1 border-t border-border pt-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New collection…"
          aria-label="New collection name"
          className="h-7 text-[12px]"
        />
        <Button size="icon-sm" type="submit" aria-label="Create and add" disabled={!name.trim()}>
          <FolderPlus />
        </Button>
      </form>
    </>
  )
}

/** The checklist in a popover, with the image's collections as chips (the detail panel, the bulk bar). */
export function CollectionPicker({
  ids,
  member,
  chips,
  trigger
}: {
  ids: string[]
  member: ReadonlySet<string>
  chips?: { id: string; name: string }[]
  trigger?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {chips?.map((c) => (
        <span
          key={c.id}
          className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[12px]"
        >
          <Library className="size-3 text-muted-foreground" />
          {c.name}
        </span>
      ))}
      <Popover>
        <PopoverTrigger asChild>
          {trigger ?? (
            <Button size="xs" variant="ghost">
              <Plus /> Add to collection
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent className="w-64 p-1.5">
          <CollectionChecklist ids={ids} member={member} />
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** "Add to collection…" from a chat's image card. */
export function AddToCollectionDialog({
  assetId,
  open,
  onOpenChange
}: {
  assetId: string
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [member, setMember] = useState<Set<string>>(new Set())
  const read = useCallback(
    () =>
      api.getAsset(assetId).then(
        (a) => setMember(new Set(a?.collectionIds ?? [])),
        () => undefined
      ),
    [assetId]
  )
  useEffect(() => {
    if (open) void read()
  }, [open, read])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader title="Add to collection" />
        <div className="px-4 pt-2 pb-4">
          <CollectionChecklist ids={[assetId]} member={member} onChanged={() => void read()} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** An image's tags, from its card in a chat (Phase 8): saved as you change them. */
export function TagsDialog({
  assetId,
  open,
  onOpenChange,
  onSaved
}: {
  assetId: string
  open: boolean
  onOpenChange: (o: boolean) => void
  onSaved?: () => void
}) {
  const [tags, setTags] = useState<string[] | null>(null)
  useEffect(() => {
    // Shown only while open (mounted fresh each time), so it starts empty.
    if (!open) return
    api.getAsset(assetId).then(
      (a) => setTags(a?.tags ?? []),
      (e: unknown) => toast.error('Couldn’t load the tags', { description: errorMessage(e) })
    )
  }, [open, assetId])
  const save = (next: string[]): void => {
    const before = tags
    setTags(next)
    api.updateImages([assetId], { setTags: next }).then(
      () => onSaved?.(),
      (e: unknown) => {
        setTags(before)
        toast.error('Couldn’t save the tags', { description: errorMessage(e) })
      }
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" data-tags-dialog>
        <DialogHeader title="Tags" description="Find this image by them in the gallery." />
        <div className="px-4 pt-2 pb-4">
          {tags ? (
            <TagEditor tags={tags} onChange={save} />
          ) : (
            <p className="text-[13px] text-muted-foreground">Loading…</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** New, rename, reorder (and, with onTrash, move to the Trash) collections. */
export function CollectionsDialog({
  open,
  onOpenChange,
  onTrash
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onTrash?: (id: string) => void
}) {
  const collections = useGallery((s) => s.collections)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [name, setName] = useState('')
  const reload = async (): Promise<void> =>
    useGallery.getState().set({ collections: await api.listCollections() })
  const run = async (p: Promise<unknown>): Promise<void> => {
    try {
      await p
      await reload()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  const move = (i: number, by: -1 | 1): void => {
    const ids = collections.map((c) => c.id)
    const j = i + by
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    void run(api.reorderCollections(ids))
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader
          title="Collections"
          description="Group images; an image can be in several. Your files aren’t moved."
        />
        <div className="px-5 pt-2 pb-5">
          <ul className="flex max-h-80 flex-col gap-0.5 overflow-y-auto" data-collections-list>
            {!collections.length && (
              <li className="px-1 py-2 text-[13px] text-muted-foreground">
                No collections yet. A collection groups images; an image can be in several.
              </li>
            )}
            {collections.map((c, i) => (
              <li
                key={c.id}
                className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-hover"
              >
                {editing === c.id ? (
                  <form
                    className="flex flex-1 gap-1"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void run(api.renameCollection(c.id, draft)).then(() => setEditing(null))
                    }}
                  >
                    <Input
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) =>
                        e.key === 'Escape' && (e.stopPropagation(), setEditing(null))
                      }
                      aria-label={`New name for ${c.name}`}
                      className="h-7 text-[13px]"
                    />
                    <Button size="icon-sm" type="submit" aria-label="Save the name">
                      <Check />
                    </Button>
                  </form>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-[13px]">{c.name}</span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Rename ${c.name}`}
                      onClick={() => {
                        setEditing(c.id)
                        setDraft(c.name)
                      }}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move ${c.name} up`}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move ${c.name} down`}
                      disabled={i === collections.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    {onTrash && (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move ${c.name} to the Trash`}
                        onClick={() => onTrash(c.id)}
                      >
                        <X />
                      </Button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              if (!name.trim()) return
              void run(api.createCollection(name)).then(() => setName(''))
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="New collection"
              aria-label="New collection name"
            />
            <Button type="submit" disabled={!name.trim()}>
              <Plus /> Add
            </Button>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  )
}
