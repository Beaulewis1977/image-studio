// The phone's own settings: this phone's name, the theme here, what the PC
// allows (read-only, Confirm on PC; changed on the PC only), today's daily
// cap (shown, not changed), the connection, and unpairing.

import { useState } from 'react'
import { toast } from 'sonner'
import { LogOut, Monitor, Moon, Sun } from 'lucide-react'
import type { PhoneMe } from '@shared/phone'
import type { ThemePref } from '@shared/types'
import { errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { phone, type Conn } from './web-api'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="px-4 pt-5">
      <h2 className="pb-2 text-xs font-medium tracking-wide text-subtle-foreground uppercase">
        {title}
      </h2>
      <div className="space-y-3 rounded-xl border border-border bg-card p-4">{children}</div>
    </section>
  )
}

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[14px]">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
}

export function SettingsScreen({
  me,
  conn,
  theme,
  setTheme,
  reloadMe,
  push
}: {
  me: PhoneMe
  conn: Conn
  theme: ThemePref
  setTheme: (t: ThemePref) => void
  reloadMe: () => void
  /** Push alerts (Phase 6, commit 7). */
  push?: React.ReactNode
}) {
  const cap = useApp((s) => s.settings.spending?.dailyCap)
  const [name, setName] = useState(me.device.name)
  const [unpair, setUnpair] = useState(false)
  return (
    <div className="h-full overflow-y-auto pb-6" data-phone-settings>
      <h1 className="px-4 pt-3 text-[22px] font-semibold tracking-[-0.015em]">Settings</h1>
      <Section title="This phone">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void phone
              .renameDevice(name)
              .then(() => {
                reloadMe()
                toast.success('Renamed')
              })
              .catch((err: unknown) =>
                toast.error('Couldn’t rename', { description: errorMessage(err) })
              )
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            aria-label="This phone’s name"
            className="h-10 text-[15px]"
          />
          <Button
            type="submit"
            variant="outline"
            className="h-10"
            disabled={me.readOnly || name.trim() === me.device.name}
          >
            Save
          </Button>
        </form>
        <div className="flex items-center justify-between gap-3 text-[14px]">
          <span className="text-muted-foreground">Theme</span>
          <Segmented
            value={theme}
            onChange={(v) => setTheme(v)}
            ariaLabel="Theme"
            options={[
              { value: 'system', label: <Monitor className="size-4" />, title: 'Like the phone' },
              { value: 'light', label: <Sun className="size-4" />, title: 'Light' },
              { value: 'dark', label: <Moon className="size-4" />, title: 'Dark' }
            ]}
          />
        </div>
        <Line
          label="Connection"
          value={
            conn === 'live' ? 'Live' : conn === 'connecting' ? 'Connecting…' : 'Offline (retrying)'
          }
        />
      </Section>
      {push}
      <Section title="Set on the PC">
        <Line label="Read-only" value={me.readOnly ? 'On' : 'Off'} />
        <Line label="Confirm on PC" value={me.confirmOnPc ? 'On' : 'Off'} />
        <Line
          label="Daily cap"
          value={cap?.enabled ? `$${cap.usd.toFixed(2)} (a hard stop)` : 'Off'}
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          These change only in Image Studio on your PC (Settings → Phone &amp; remote, and Billing
          &amp; budget). Your API keys never leave the PC; every request is made by the PC.
        </p>
      </Section>
      <Section title="Pairing">
        <Line label="Paired" value={new Date(me.device.createdAt).toLocaleDateString()} />
        <Line label="Image Studio on the PC" value={me.appVersion} />
        <Button
          variant="outline"
          className="w-full text-destructive"
          onClick={() => setUnpair(true)}
        >
          <LogOut /> Unpair this phone
        </Button>
      </Section>
      <ConfirmDialog
        open={unpair}
        onOpenChange={setUnpair}
        title="Unpair this phone?"
        description="It’s signed out at once. Pair it again from Settings → Phone & remote on your PC."
        confirmLabel="Unpair"
        destructive
        onConfirm={() => phone.unpair()}
      />
    </div>
  )
}
