// Testing the OpenAI connection from anywhere (Settings, the first-run setup, the palette).

import { toast } from 'sonner'
import { api, errorMessage } from './api'
import { useApp } from './store'

/** Test the connection and load the models list (after a key is saved, or on demand). */
export async function testConnection(quiet = false): Promise<boolean> {
  const st = useApp.getState()
  st.set({ models: { ...st.models, refreshing: true } })
  try {
    const r = await api.testConnection()
    useApp.getState().set({ connection: r, models: await api.models() })
    if (!quiet) {
      if (r.ok)
        toast.success('Connected to OpenAI', {
          description: `${r.modelCount ?? 0} models available to your key`
        })
      else toast.error(r.error?.title ?? 'Connection failed', { description: r.error?.message })
    }
    return r.ok
  } catch (e) {
    useApp.getState().set({ models: { ...useApp.getState().models, refreshing: false } })
    if (!quiet) toast.error('Connection failed', { description: errorMessage(e) })
    return false
  }
}
