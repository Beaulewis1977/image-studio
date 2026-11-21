// The phone's token for the service worker (sw.js reads the same IndexedDB
// store): it adds the token as a header to the image requests the page makes
// with plain <img src="/api/image/…">, so the token is never in an address.

const DB = 'studio-phone'
const STORE = 'auth'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

async function write(value: string | null): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const db = await open()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    if (value) tx.objectStore(STORE).put(value, 'token')
    else tx.objectStore(STORE).delete('token')
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
  // A running worker forgets the one it remembered.
  navigator.serviceWorker?.controller?.postMessage({ type: 'token-changed' })
}

export const saveSwToken = (token: string): Promise<void> => write(token)
export const clearSwToken = (): Promise<void> => write(null)
