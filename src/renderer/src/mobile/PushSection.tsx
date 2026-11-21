// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Push alerts on this phone (opt-in here, and allowed on the PC): when an
// image is ready, a chat waits for your OK on the PC, or a generation stops
// with an error. An alert holds only that, never a prompt or an image.

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Bell, BellOff, Send } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { phone, type PushState } from './web-api'

export function PushSection({ allowed }: { allowed: boolean }) {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const reload = useCallback((): void => {
    void phone.pushState().then(setState, () => setState('unknown'))
  }, [])
  useEffect(reload, [reload])

  const on = async (): Promise<void> => {
    setBusy(true)
    const r = await phone.enablePush()
    setBusy(false)
    reload()
    if (r.ok) toast.success('Push alerts on')
    else toast.error('Couldn’t turn push alerts on', { description: r.error })
  }
  const off = async (): Promise<void> => {
    setBusy(true)
    try {
      await phone.disablePush()
      toast.success('Push alerts off')
    } catch (e) {
      toast.error('Couldn’t turn them off', { description: errorMessage(e) })
    } finally {
      setBusy(false)
      reload()
    }
  }

  return (
    <section className="px-4 pt-5" data-phone-push={state ?? 'loading'}>
      <h2 className="pb-2 text-xs font-medium tracking-wide text-subtle-foreground uppercase">
        Push alerts
      </h2>
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-[14px]">
        <p className="text-xs leading-relaxed text-muted-foreground">
          “Your image is ready”, “waiting for your OK on the PC”, or “stopped with an error”: never
          a prompt, a title or an image. Tap one to open the chat.
        </p>
        {!allowed ? (
          <p className="text-xs">
            Push alerts are off on the PC (Settings → Phone &amp; remote → Push alerts).
          </p>
        ) : state === 'unsupported' ? (
          <p className="text-xs">
            Not here: on iPhone and iPad, add this app to the Home Screen first (Share → Add to Home
            Screen), then open it from there.
          </p>
        ) : state === 'denied' ? (
          <p className="text-xs">
            Notifications are blocked for this site. Allow them in the browser’s settings.
          </p>
        ) : state === 'on' ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void phone
                  .testPush()
                  .then((n) => (n ? toast.success('Test alert sent') : toast.error('Not sent')))
                  .catch((e: unknown) => toast.error('Not sent', { description: errorMessage(e) }))
              }
            >
              <Send /> Send a test
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void off()}>
              <BellOff /> Turn off
            </Button>
          </div>
        ) : (
          <Button variant="primary" disabled={busy || state === null} onClick={() => void on()}>
            <Bell /> Turn on push alerts
          </Button>
        )}
      </div>
    </section>
  )
}
