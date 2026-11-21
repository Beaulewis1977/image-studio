// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion's service worker:
//  - keeps the app shell for when the PC can't be reached (API answers are
//    never cached);
//  - images: the page asks for /api/image/<id>/<size> with a plain <img>,
//    and this worker adds the phone's token as an Authorization header (the
//    token is never in an address). It reads the token from the page's
//    IndexedDB store (src/renderer/src/mobile/token.ts);
//  - push alerts (opt-in): only the kind and the chat's id arrive, never a
//    prompt, title or image; tapping one opens that chat, which loads from
//    the PC over Tailscale.
// Only on the phone app (the PC's window never registers it).

const CACHE = 'studio-shell-v1'

/** Same wording as PUSH_TEXT in src/shared/phone.ts. */
const PUSH_TEXT = {
  finished: 'Your image is ready',
  waiting: 'Image Studio is waiting for your OK on the PC',
  failed: 'A generation stopped with an error',
  test: 'Push alerts work on this phone'
}
const REF_RE = /^[A-Za-z0-9_-]{8,64}$/
const IMAGE_RE = /^\/api\/image\/[A-Za-z0-9-]{1,80}\/(thumb-256|thumb-512|full|download)$/

let token

function readToken() {
  if (token !== undefined) return Promise.resolve(token)
  return new Promise((resolve) => {
    const r = indexedDB.open('studio-phone', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('auth')
    r.onerror = () => resolve(null)
    r.onsuccess = () => {
      const db = r.result
      const tx = db.transaction('auth', 'readonly')
      const get = tx.objectStore('auth').get('token')
      get.onsuccess = () => {
        token = typeof get.result === 'string' ? get.result : null
        db.close()
        resolve(token)
      }
      get.onerror = () => {
        db.close()
        resolve(null)
      }
    }
  })
}

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'token-changed') token = undefined
})

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (IMAGE_RE.test(url.pathname)) {
    e.respondWith(
      readToken().then((t) =>
        fetch(url.pathname + url.search, {
          headers: t ? { Authorization: `Bearer ${t}` } : {},
          credentials: 'omit',
          cache: 'default'
        })
      )
    )
    return
  }
  if (url.pathname.startsWith('/api/')) return
  const shell =
    url.pathname === '/' ||
    url.pathname === '/mobile.html' ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/')
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (shell && res.ok) {
          const copy = res.clone()
          void caches.open(CACHE).then((c) => c.put(e.request, copy))
        }
        return res
      })
      .catch(() => caches.match(e.request).then((r) => r || Response.error()))
  )
})

/** Only `{v: 1, kind, ref?}` is accepted; anything else gets a generic text. */
function readNotice(data) {
  let n
  try {
    n = data ? data.json() : undefined
  } catch {
    return undefined
  }
  if (!n || typeof n !== 'object' || n.v !== 1 || !Object.hasOwn(PUSH_TEXT, n.kind))
    return undefined
  const ref = typeof n.ref === 'string' && REF_RE.test(n.ref) ? n.ref : undefined
  return { kind: n.kind, ref }
}

self.addEventListener('push', (e) => {
  const n = readNotice(e.data)
  // A push must always show something (browsers require it).
  e.waitUntil(
    self.registration.showNotification('Image Studio', {
      body: n ? PUSH_TEXT[n.kind] : 'Something on your PC needs a look',
      tag: (n && (n.ref || n.kind)) || 'studio',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: n ? { kind: n.kind, ref: n.ref } : {}
    })
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const data = e.notification.data || {}
  const ref = typeof data.ref === 'string' && REF_RE.test(data.ref) ? data.ref : undefined
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).origin === location.origin)
      if (open) {
        open.postMessage({ type: 'studio-open-chat', ref })
        return open.focus()
      }
      return self.clients.openWindow(ref ? `/#chat=${encodeURIComponent(ref)}` : '/')
    })
  )
})
