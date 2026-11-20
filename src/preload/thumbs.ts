// The thumbnail worker's preload (Phase 4): runs in a hidden, sandboxed
// window with no page, no network and no Node. It receives an image's bytes,
// decodes and scales them with Chromium's own decoders, and sends back a WebP
// thumbnail. Nothing else: it exposes nothing to any page.

import { ipcRenderer } from 'electron'

interface Job {
  id: number
  bytes: Uint8Array
  mime: string
  size: number
}

async function render(job: Job): Promise<Uint8Array> {
  const blob = new Blob([job.bytes as BlobPart], { type: job.mime })
  const full = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, job.size / Math.max(full.width, full.height))
    const w = Math.max(1, Math.round(full.width * scale))
    const h = Math.max(1, Math.round(full.height * scale))
    const small = await createImageBitmap(full, {
      resizeWidth: w,
      resizeHeight: h,
      resizeQuality: 'high'
    })
    try {
      const canvas = new OffscreenCanvas(w, h)
      const g = canvas.getContext('2d')
      if (!g) throw new Error('No 2D canvas')
      g.drawImage(small, 0, 0)
      const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })
      return new Uint8Array(await out.arrayBuffer())
    } finally {
      small.close()
    }
  } finally {
    full.close()
  }
}

ipcRenderer.on('thumb:job', (_e, job: Job) => {
  render(job).then(
    (bytes) => ipcRenderer.send('thumb:done', { id: job.id, bytes }),
    (err: unknown) =>
      ipcRenderer.send('thumb:done', { id: job.id, error: String((err as Error)?.message ?? err) })
  )
})
ipcRenderer.send('thumb:ready')
