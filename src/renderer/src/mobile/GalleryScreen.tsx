// The phone's gallery: search, favorites, and a 3-column grid of thumbnails
// (shown in pages, so a large library stays quick). Tapping one opens it.

import { useCallback, useEffect, useState } from 'react'
import { Heart, Search } from 'lucide-react'
import type { GalleryCard } from '@shared/gallery'
import { api } from '@/lib/api'
import { imageUrl } from '@/lib/image-url'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ImageScreen } from './ImageScreen'
import { usePhoneNav } from '@/lib/phone-nav'

const PAGE = 90

export function GalleryScreen({ readOnly }: { readOnly: boolean }) {
  const [search, setSearch] = useState('')
  const [favorites, setFavorites] = useState(false)
  const [cards, setCards] = useState<GalleryCard[] | null>(null)
  const [shown, setShown] = useState(PAGE)
  // The image open here (a chat's "Show in gallery" opens one too).
  const open = usePhoneNav((s) => s.image)
  const setOpen = (id: string | null): void => usePhoneNav.setState({ image: id })

  const load = useCallback(() => {
    void api
      .queryGallery({ search, filters: favorites ? { favorites: true } : {}, sort: 'newest' })
      .then(
        (r) => setCards(r.cards),
        () => setCards([])
      )
  }, [search, favorites])
  useEffect(() => {
    const t = window.setTimeout(load, search ? 250 : 0)
    return () => window.clearTimeout(t)
  }, [load, search])
  useEffect(() => api.onGalleryChanged(load), [load])

  if (open)
    return (
      <ImageScreen
        id={open}
        readOnly={readOnly}
        onClose={() => {
          setOpen(null)
          load()
        }}
      />
    )
  return (
    <div className="flex h-full flex-col" data-phone-gallery>
      <h1 className="px-4 pt-3 pb-2 text-[22px] font-semibold tracking-[-0.015em]">Gallery</h1>
      <div className="flex items-center gap-2 px-4 pb-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setShown(PAGE)
            }}
            placeholder="Search prompts, names, tags"
            className="h-10 pl-9 text-[15px]"
            aria-label="Search the gallery"
            type="search"
          />
        </div>
        <Button
          variant={favorites ? 'primary' : 'outline'}
          className="h-10"
          aria-pressed={favorites}
          aria-label="Favorites only"
          onClick={() => {
            setFavorites((f) => !f)
            setShown(PAGE)
          }}
        >
          <Heart className={cn(favorites && 'fill-current')} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {cards && !cards.length && (
          <div className="px-6 pt-16 text-center text-sm text-muted-foreground">
            {search || favorites ? 'Nothing matches.' : 'No images yet.'}
          </div>
        )}
        <div className="grid grid-cols-3 gap-0.5" data-phone-grid>
          {(cards ?? []).slice(0, shown).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setOpen(c.id)}
              className="relative aspect-square overflow-hidden bg-secondary"
              aria-label={c.name}
              data-phone-tile={c.id}
            >
              <img
                src={imageUrl(
                  c.id,
                  c.format === 'svg' && !c.animated ? 'full' : 'thumb-256',
                  c.version
                )}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
              {c.favorite && (
                <Heart className="absolute right-1 bottom-1 size-3.5 fill-white text-white drop-shadow" />
              )}
            </button>
          ))}
        </div>
        {cards && cards.length > shown && (
          <div className="p-4 text-center">
            <Button variant="outline" onClick={() => setShown((n) => n + PAGE)}>
              Show more ({cards.length - shown})
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
