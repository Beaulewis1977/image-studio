// The bulk bar (Phase 4): what you can do with the selected images at once.
// Favorite, tag, add to a collection, export, compare (2–4), move to the
// Trash (one Trash item, with Undo), or clear the selection.

import { useState } from 'react'
import { toast } from 'sonner'
import { Columns2, Download, Film, Library, Printer, Star, Tag, Trash2, X } from 'lucide-react'
import { cleanTag } from '@shared/gallery'
import { plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { trashImages, useGallery } from '@/lib/gallery'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CollectionPicker } from './Labels'
import { ConvertPanel } from '../media/ConvertPanel'

export function BulkBar({ ids, allFavorite }: { ids: string[]; allFavorite: boolean }) {
  const [tag, setTag] = useState('')
  const [converting, setConverting] = useState(false)
  const n = ids.length
  const run = (p: Promise<unknown>, done: string): void =>
    void p.then(
      () => toast.success(done),
      (e: unknown) => toast.error(errorMessage(e))
    )
  return (
    <div
      role="toolbar"
      aria-label={`${plural(n, 'image')} selected`}
      className="flex flex-wrap items-center gap-1.5 border-t border-border bg-surface px-6 py-2"
      data-bulk-bar
    >
      <span className="mr-2 text-[13px] font-medium">{plural(n, 'image')} selected</span>
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          run(
            api.updateImages(ids, { favorite: !allFavorite }),
            allFavorite ? 'Removed from favorites' : 'Added to favorites'
          )
        }
      >
        <Star /> {allFavorite ? 'Unfavorite' : 'Favorite'}
      </Button>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="outline">
            <Tag /> Tag…
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64">
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              const tags = tag.split(',').map(cleanTag).filter(Boolean)
              if (!tags.length) return
              run(api.updateImages(ids, { addTags: tags }), `Tagged ${plural(n, 'image')}`)
              setTag('')
            }}
          >
            <Input
              autoFocus
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder="Tags, comma-separated"
              aria-label="Tags to add"
              className="h-7 text-[12.5px]"
            />
            <Button size="sm" type="submit" disabled={!tag.trim()}>
              Add
            </Button>
          </form>
        </PopoverContent>
      </Popover>
      <CollectionPicker
        ids={ids}
        member={new Set()}
        trigger={
          <Button size="sm" variant="outline">
            <Library /> Add to collection…
          </Button>
        }
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => useGallery.getState().set({ exportIds: ids })}
      >
        <Download /> Export…
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={() => useGallery.getState().set({ printIds: ids })}
      >
        <Printer /> Save for print…
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={n < 2 || n > 4}
        title={n < 2 || n > 4 ? 'Select 2 to 4 images to compare' : undefined}
        onClick={() => useGallery.getState().set({ compare: ids })}
      >
        <Columns2 /> Compare
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={n > 60}
        title={
          n > 60
            ? 'Pick at most 60 images to make an animation'
            : n > 1
              ? 'Make an animation from these images (on this PC, free)'
              : 'Convert this animation (on this PC, free)'
        }
        onClick={() => setConverting(true)}
        data-bulk-convert
      >
        <Film /> {n > 1 ? 'Make animation…' : 'Convert…'}
      </Button>
      {converting && <ConvertPanel ids={ids} open onOpenChange={setConverting} />}
      <Button size="sm" variant="outline" onClick={() => void trashImages(ids)} data-bulk-trash>
        <Trash2 /> Move to Trash
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        onClick={() =>
          useGallery.getState().set({ selection: { selected: new Set(), anchor: null } })
        }
      >
        <X /> Clear
      </Button>
    </div>
  )
}
