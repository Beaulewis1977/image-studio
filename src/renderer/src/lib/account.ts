// Testing the OpenAI connection from anywhere (Settings, the first-run setup, the palette).

import { toast } from 'sonner'
import { api, errorMessage } from './api'
import { useApp } from './store'

/** Bumped whenever a key is saved, replaced or removed here. */
let keyEpoch = 0

/** A key changed: any connection test still running is for the old key and is ignored. */
export function keyChanged(): void {
  keyEpoch++
}

/**
 * Test the connection and load the models list (after a key is saved, or on
 * demand). A result for an older key (the key changed while it ran) is never
 * shown: no toast, and the screen shows the main process's current state.
 */
export async function testConnection(quiet = false): Promise<boolean> {
  const epoch = keyEpoch
  const st = useApp.getState()
  st.set({ models: { ...st.models, refreshing: true } })
  try {
    const r = await api.testConnection()
    const [models, connection] = await Promise.all([api.models(), api.lastConnection()])
    useApp.getState().set({ models, connection })
    if (r.superseded || epoch !== keyEpoch) return false
    if (!quiet) {
      if (r.ok)
        toast.success('Connected to OpenAI', {
          description: `${r.modelCount ?? 0} models available to your key`
        })
      else toast.error(r.error?.title ?? 'Connection failed', { description: r.error?.message })
    }
    return r.ok
  } catch (e) {
    useApp.getState().set({ models: await api.models().catch(() => useApp.getState().models) })
    if (!quiet && epoch === keyEpoch)
      toast.error('Connection failed', { description: errorMessage(e) })
    return false
  }
}
