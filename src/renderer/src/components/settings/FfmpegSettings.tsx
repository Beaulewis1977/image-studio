// Settings → Video & animation → ffmpeg (Phase 7): whether it's set up, its
// version, license and location, and what it can make. "Get ffmpeg…" shows
// exactly what will be downloaded (host, size, SHA-256, license) and asks
// first; nothing is downloaded otherwise, or ever again by itself. "Use my
// own ffmpeg.exe…" picks one you have. Remove asks first.

import { useState } from 'react'
import { toast } from 'sonner'
import { Download, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import type { FfmpegStatus } from '@shared/ffmpeg'
import { api, errorMessage } from '@/lib/api'
import { useFfmpeg } from '@/lib/ffmpeg'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Row, SettingItem } from './page'

const MB = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`

function canMake(s: FfmpegStatus): string {
  const e = s.encoders
  if (!e) return ''
  const list = [
    e.gif && 'GIF',
    e.webp && 'animated WebP',
    e.h264 && 'MP4 (H.264)',
    e.vp9 && 'WebM (VP9)',
    e.av1 && 'WebM (AV1)'
  ].filter(Boolean)
  return list.join(', ')
}

/** An audio encoder as found (left out of older saved facts: not checked yet). */
function audioLine(has: boolean | undefined, name: string): string {
  return has === undefined ? `${name}: not checked yet` : has ? `${name} ✓` : `no ${name}`
}

export function FfmpegRow() {
  const [s, setS] = useFfmpeg()
  const [asking, setAsking] = useState(false)
  const [removing, setRemoving] = useState(false)
  if (!s)
    return (
      <SettingItem id="video.ffmpeg">
        <Row label="ffmpeg" hint="Checking…" />
      </SettingItem>
    )
  const p = s.pinned
  const run = (f: () => Promise<FfmpegStatus | null | void>, done?: string): void => {
    void f().then(
      (x) => {
        if (x) setS(x)
        if (done) toast.success(done)
      },
      (e: unknown) => toast.error('ffmpeg', { description: errorMessage(e) })
    )
  }
  const hint =
    s.state === 'ready'
      ? `${s.source === 'own' ? 'Your own ffmpeg' : 'The app’s ffmpeg'} ${s.version ?? ''} · ${s.license ?? 'license unknown'}${canMake(s) ? ` · makes ${canMake(s)}` : ''}`
      : s.state === 'installing'
        ? 'Setting it up…'
        : s.state === 'broken'
          ? (s.problem ?? 'It doesn’t run.')
          : 'Needed to convert animations (GIF, animated WebP, MP4, WebM). Conversions run on this PC and are free.'
  return (
    <SettingItem id="video.ffmpeg">
      <Row stack label="ffmpeg" hint={hint}>
        <div className="space-y-2" data-ffmpeg={s.state}>
          {s.state === 'ready' && s.path && (
            <div
              className="truncate text-2xs text-muted-foreground"
              data-ffmpeg-path
              title={s.path}
            >
              {s.path}
            </div>
          )}
          {s.state === 'ready' && s.encoders && !s.encoders.h264 && (
            <p className="text-2xs text-warning" data-ffmpeg-no-mf>
              MP4 needs Windows’ H.264 encoder (Media Foundation), which this PC doesn’t have. On
              Windows “N” editions, install Microsoft’s Media Feature Pack. GIF, WebP and WebM still
              work.
            </p>
          )}
          {s.state === 'ready' && s.encoders && (
            // Sound in conversions (Phase 9b): MP4 with ffmpeg's own AAC, WebM with Opus.
            <p className="text-2xs text-muted-foreground" data-ffmpeg-audio>
              Sound: {audioLine(s.encoders.aac, 'AAC (aac) for MP4')} ·{' '}
              {audioLine(s.encoders.opus, 'Opus (libopus) for WebM')}
            </p>
          )}
          {s.state === 'ready' && s.source === 'own' && s.license?.startsWith('GPL') && (
            <p className="text-2xs text-muted-foreground">
              This is a GPL build you installed yourself; the app only runs it.
            </p>
          )}
          {s.state === 'installing' && s.progress && (
            <div className="text-2xs tabular-nums text-muted-foreground" data-ffmpeg-progress>
              {s.progress.step === 'download'
                ? `Downloading ${MB(s.progress.received)} of ${MB(s.progress.total)}`
                : s.progress.step === 'verify'
                  ? 'Checking the SHA-256…'
                  : s.progress.step === 'unpack'
                    ? 'Unpacking…'
                    : 'Checking it runs…'}
            </div>
          )}
          {s.problem && s.state === 'none' && (
            <p className="text-2xs text-destructive" role="alert">
              {s.problem}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {s.state === 'installing' ? (
              <Button size="sm" variant="outline" onClick={() => run(() => api.ffmpegCancel())}>
                Stop
              </Button>
            ) : s.source === 'fixtures' ? null : (
              <>
                {s.state !== 'ready' && (
                  <Button size="sm" onClick={() => setAsking(true)}>
                    <Download /> Get ffmpeg…
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => run(() => api.ffmpegUseOwn())}>
                  <FolderOpen /> Use my own ffmpeg.exe…
                </Button>
                {s.state !== 'none' && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => run(() => api.ffmpegCheck())}>
                      <RefreshCw /> Check
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
                      <Trash2 /> Remove
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </Row>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Download ffmpeg?"
        confirmLabel={`Download ${MB(p.bytes)}`}
        onConfirm={() => {
          setAsking(false)
          run(() => api.ffmpegInstall(), 'ffmpeg is set up')
        }}
      >
        <div className="space-y-2 text-[12.5px]" data-ffmpeg-confirm>
          <p>
            The app downloads one file, once, and never again by itself. It’s checked before
            anything is unpacked, and kept in the app’s data folder.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-2xs">
            <dt className="text-muted-foreground">Build</dt>
            <dd>FFmpeg {p.version} (FFmpeg-Builds, LGPL, shared)</dd>
            <dt className="text-muted-foreground">From</dt>
            <dd>
              {p.host}, redirected to {p.redirectHost}
            </dd>
            <dt className="text-muted-foreground">Size</dt>
            <dd className="tabular-nums">{MB(p.bytes)}</dd>
            <dt className="text-muted-foreground">SHA-256</dt>
            <dd className="font-mono break-all">{p.sha256}</dd>
            <dt className="text-muted-foreground">License</dt>
            <dd>
              {p.license} (FFmpeg is not part of Image Studio and is not owned by its author).{' '}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => void api.openExternal(p.licenseUrl)}
              >
                The license
              </button>{' '}
              ·{' '}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => void api.openExternal(p.sourceUrl)}
              >
                Its source
              </button>
            </dd>
          </dl>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={s.source === 'own' ? 'Stop using your ffmpeg?' : 'Remove the app’s ffmpeg?'}
        description={
          s.source === 'own'
            ? 'The app forgets where it is. Your ffmpeg.exe stays where it is, untouched.'
            : 'Its folder in the app’s data folder is deleted. Nothing else is. You can download it again later.'
        }
        confirmLabel={s.source === 'own' ? 'Forget it' : 'Remove'}
        destructive={s.source !== 'own'}
        onConfirm={async () => {
          setRemoving(false)
          run(() => api.ffmpegRemove())
        }}
      />
    </SettingItem>
  )
}
