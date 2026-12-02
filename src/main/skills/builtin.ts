/// <reference types="vite/client" />
// The built-in image skills (Phase 14a): skills/builtin/<name>/SKILL.md in the
// repo, built into the app as text (no files are read at run time, so
// packaging doesn't change). Read-only.

const files = import.meta.glob<string>('../../../skills/builtin/*/SKILL.md', {
  query: '?raw',
  import: 'default',
  eager: true
})

/** Each built-in skill's SKILL.md text, by its folder's name. */
export const BUILTIN_SKILL_FILES: ReadonlyMap<string, string> = new Map(
  Object.entries(files)
    .map(([path, text]) => [/\/([^/]+)\/SKILL\.md$/.exec(path)?.[1] ?? '', text] as const)
    .filter(([name]) => !!name)
    .sort(([a], [b]) => a.localeCompare(b))
)
