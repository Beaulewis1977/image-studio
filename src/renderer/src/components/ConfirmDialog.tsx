import { useState, type ReactNode } from 'react'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from './ui/dialog'

/** "Are you sure?" with a clear consequence. The confirm button names the action. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  destructive,
  icon,
  onConfirm
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  confirmLabel: string
  destructive?: boolean
  icon?: ReactNode
  onConfirm: () => Promise<void> | void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-md" role="alertdialog">
        <DialogHeader icon={icon} title={title} description={description} />
        {children && <div className="px-5 py-3 text-[13px]">{children}</div>}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'primary'}
            size="sm"
            disabled={busy}
            data-confirm
            onClick={() => {
              setBusy(true)
              void Promise.resolve(onConfirm()).finally(() => {
                setBusy(false)
                onOpenChange(false)
              })
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
