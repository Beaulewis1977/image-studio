// The composer's Skills chip (Phase 14a): which skills this message will use
// in full (auto-included from your settings and the message's images, then
// the ones pinned for this chat), and pinning. At most 4 go in full; extra
// pinned ones are listed instead (the chip says so). Direct mode never adds
// skills (your exact words): there they go only to "Write the prompt" (14b).

import { useEffect, useState } from 'react'
import { BookOpen } from 'lucide-react'
import { pickSkills, SKILLS_IN_FULL, type SkillInfo } from '@shared/skills'
import type { SendOptions } from '@shared/chat'
import { api } from '@/lib/api'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export function SkillsChip({
  opts,
  images,
  layered,
  onPin
}: {
  opts: SendOptions
  /** Images attached to the message (never document files). */
  images: number
  /** A masked or marked-up edit. */
  layered: boolean
  onPin: (skills: string[]) => void
}) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const off = useApp((s) => s.settings?.skills?.off.join(',') ?? '')
  useEffect(() => {
    let live = true
    void api.listSkills().then(
      (l) => live && setSkills(l.skills),
      () => live && setSkills([])
    )
    return () => {
      live = false
    }
  }, [off])
  if (!skills) return null
  const direct = opts.mode === 'direct'
  const enabled = skills.filter((s) => s.enabled)
  const pinned = opts.skills ?? []
  const pick = pickSkills(
    enabled.map((s) => s.name),
    { layered, background: opts.image.background, format: opts.image.format, images },
    pinned
  )
  const title = (n: string): string => skills.find((s) => s.name === n)?.title ?? n
  // Direct mode sends your exact words: skills go only to "Write the prompt" (Phase 14b).
  const label = `${direct ? 'Skills for Write the prompt' : 'Skills'}${
    pick.inUse.length ? `: ${pick.inUse.map((u) => title(u.name)).join(', ')}` : ''
  }`
  const toggle = (name: string, on: boolean): void =>
    onPin(on ? [...pinned.filter((p) => p !== name), name] : pinned.filter((p) => p !== name))
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant={pick.inUse.length ? 'secondary' : 'ghost'}
          className="max-w-[260px]"
          aria-label="Skills"
          title={
            direct
              ? 'Direct mode sends your exact words: these skills go only to Write the prompt'
              : undefined
          }
          data-skills-chip={direct ? 'direct' : ''}
        >
          <BookOpen />
          <span className="truncate">{label}</span>
          {pick.overflow.length > 0 && (
            <span className="text-2xs text-muted-foreground">+{pick.overflow.length} listed</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0" align="start">
        <div className="border-b border-border px-3 py-2 text-2xs text-muted-foreground">
          {direct
            ? `Only for Write the prompt (Direct sends your exact words): auto-included skills first, then pinned ones (at most ${SKILLS_IN_FULL}).`
            : `In full for this chat: auto-included skills first, then pinned ones (at most ${SKILLS_IN_FULL}). The chat model can read the others with load_skill.`}
        </div>
        <ul className="max-h-[320px] overflow-auto py-1" data-skills-pins>
          {pick.inUse
            .filter((u) => u.how === 'auto')
            .map((u) => (
              <li
                key={`auto-${u.name}`}
                className="flex items-center gap-2 px-3 py-1 text-[13px]"
                data-skill-auto={u.name}
              >
                <Checkbox checked disabled aria-label={`${u.name} (auto-included)`} />
                <span className="min-w-0 flex-1 truncate">{title(u.name)}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">{u.rule}</span>
              </li>
            ))}
          {enabled
            .filter((s) => !pick.inUse.some((u) => u.how === 'auto' && u.name === s.name))
            .map((s) => {
              const on = pinned.includes(s.name)
              const listed = pick.overflow.includes(s.name)
              return (
                <li key={s.name} className="flex items-center gap-2 px-3 py-1 text-[13px]">
                  <Checkbox
                    checked={on}
                    onCheckedChange={(v) => toggle(s.name, v === true)}
                    aria-label={`Pin ${s.name}`}
                  />
                  <span
                    className={cn('min-w-0 flex-1 truncate', listed && 'text-muted-foreground')}
                  >
                    {s.title}
                  </span>
                  {listed && <span className="text-2xs text-muted-foreground">listed (limit)</span>}
                </li>
              )
            })}
          {pick.missing.map((n) => (
            <li key={`missing-${n}`} className="flex items-center gap-2 px-3 py-1 text-[13px]">
              <Checkbox
                checked
                onCheckedChange={() => toggle(n, false)}
                aria-label={`Unpin ${n}`}
              />
              <span className="min-w-0 flex-1 truncate line-through text-muted-foreground">
                {n}
              </span>
              <span className="text-2xs text-muted-foreground">off or gone</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
