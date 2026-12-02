// A reference image's Use and Note (Phase 14b), for a project's reference
// images and a preset's: the same choices as the composer's tray.

import { useState } from 'react'
import { NOTE_MAX, PURPOSE_LABEL, REF_PURPOSES, cleanNote, type RefPurpose } from '@shared/edits'

export function RoleFields({
  purpose,
  note,
  onChange,
  noPurpose
}: {
  purpose?: RefPurpose
  note?: string
  onChange(patch: { purpose?: RefPurpose; note?: string }): void
  /** The image to edit has no use (only a note). */
  noPurpose?: boolean
}) {
  const [text, setText] = useState(note ?? '')
  // A note changed elsewhere (saved, or another image) shows here.
  const [shown, setShown] = useState(note)
  if (shown !== note) {
    setShown(note)
    setText(note ?? '')
  }
  const save = (): void => {
    const n = cleanNote(text)
    if (n !== (note || undefined)) onChange({ purpose, note: n })
  }
  return (
    <div className="mt-1.5 space-y-1" data-role-fields>
      {!noPurpose && (
        <select
          aria-label="Use"
          value={purpose ?? ''}
          onChange={(e) =>
            onChange({ purpose: (e.target.value || undefined) as RefPurpose | undefined, note })
          }
          className="h-7 w-full rounded-md border border-border bg-background px-1.5 text-[12px]"
          data-role-use
        >
          <option value="">Use: not set</option>
          {REF_PURPOSES.map((u) => (
            <option key={u} value={u}>
              {PURPOSE_LABEL[u]}
            </option>
          ))}
        </select>
      )}
      <input
        aria-label="Note"
        value={text}
        maxLength={NOTE_MAX}
        placeholder="Note (optional)"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="h-7 w-full rounded-md border border-border bg-background px-1.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-role-note
      />
    </div>
  )
}
