// One list of actions, shown as a ⋯ menu or a right-click menu (or both), so
// the sidebar, the chat header and the gallery offer the same items in the
// same order. An action that starts an inline edit (Rename) keeps the focus
// where it put it: the menu doesn't take it back when it closes.

import { Fragment, useRef, type ReactElement, type ReactNode } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from './ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from './ui/dropdown-menu'

export interface MenuAction {
  key: string
  label: string
  icon: ReactNode
  onSelect: () => void
  shortcut?: string
  destructive?: boolean
  disabled?: boolean
  /** It starts an inline edit: the menu leaves the focus where the edit put it. */
  keepFocus?: boolean
  /** A separator above it. */
  separator?: boolean
}

/**
 * Runs the chosen action. One that starts an inline edit runs once the menu
 * has closed (its focus trap would take the focus back from the new field),
 * and the menu doesn't put the focus back on its trigger.
 */
function useKeepFocus() {
  const pending = useRef<MenuAction | null>(null)
  return {
    choose: (a: MenuAction) => {
      if (a.keepFocus) pending.current = a
      else a.onSelect()
    },
    onCloseAutoFocus: (e: Event) => {
      const a = pending.current
      pending.current = null
      if (!a) return
      e.preventDefault()
      a.onSelect()
    }
  }
}

/** A ⋯ (or any) button that opens the actions. */
export function DropdownActions({
  actions,
  trigger,
  align = 'end',
  onOpenChange,
  ...rest
}: {
  actions: MenuAction[]
  trigger: ReactElement
  align?: 'start' | 'end'
  onOpenChange?: (open: boolean) => void
} & Record<`data-${string}`, string | boolean | undefined>) {
  const k = useKeepFocus()
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} onCloseAutoFocus={k.onCloseAutoFocus} {...rest}>
        {actions.map((a) => (
          <Fragment key={a.key}>
            {a.separator && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onSelect={() => k.choose(a)}
              shortcut={a.shortcut}
              destructive={a.destructive}
              disabled={a.disabled}
              data-action={a.key}
            >
              {a.icon} {a.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Right-click (or the menu key, or Shift+F10) on `children` opens the actions. */
export function ContextActions({
  actions,
  children,
  disabled,
  onOpenChange,
  ...rest
}: {
  actions: MenuAction[]
  children: ReactElement
  /** The right-click does nothing here for now (e.g. while renaming). */
  disabled?: boolean
  onOpenChange?: (open: boolean) => void
} & Record<`data-${string}`, string | boolean | undefined>) {
  const k = useKeepFocus()
  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild disabled={disabled}>
        {children}
      </ContextMenuTrigger>
      {actions.length > 0 && (
        <ContextMenuContent onCloseAutoFocus={k.onCloseAutoFocus} {...rest}>
          {actions.map((a) => (
            <Fragment key={a.key}>
              {a.separator && <ContextMenuSeparator />}
              <ContextMenuItem
                onSelect={() => k.choose(a)}
                shortcut={a.shortcut}
                destructive={a.destructive}
                disabled={a.disabled}
                data-action={a.key}
              >
                {a.icon} {a.label}
              </ContextMenuItem>
            </Fragment>
          ))}
        </ContextMenuContent>
      )}
    </ContextMenu>
  )
}
