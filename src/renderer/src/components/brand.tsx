// Image Studio's mark: a rounded tile with an aperture-like spark.
export function StudioMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id="studio-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7c7cf0" />
          <stop offset="1" stopColor="#4a3fc9" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="url(#studio-mark-bg)" />
      <path
        d="M16 7.5c.6 3.9 2.6 5.9 6.5 6.5-3.9.6-5.9 2.6-6.5 6.5-.6-3.9-2.6-5.9-6.5-6.5 3.9-.6 5.9-2.6 6.5-6.5Z"
        fill="#fff"
      />
      <circle cx="22.5" cy="22" r="2.2" fill="#fff" opacity=".75" />
    </svg>
  )
}

const PROJECT_COLORS: Record<string, string> = {
  violet: 'bg-proj-violet',
  amber: 'bg-proj-amber',
  sky: 'bg-proj-sky',
  rose: 'bg-proj-rose',
  emerald: 'bg-proj-emerald',
  slate: 'bg-proj-slate'
}

/** A project's color as a small dot. */
export function ProjectDot({ color, className }: { color?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-full ${PROJECT_COLORS[color ?? ''] ?? 'bg-proj-slate'} ${className ?? ''}`}
    />
  )
}
