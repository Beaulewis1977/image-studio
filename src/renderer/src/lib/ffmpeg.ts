// ffmpeg's state in the window (Settings, the Convert dialog), kept up to date.

import { useEffect, useState } from 'react'
import type { FfmpegStatus } from '@shared/ffmpeg'
import { api } from './api'

export function useFfmpeg(): [FfmpegStatus | null, (s: FfmpegStatus) => void] {
  const [s, setS] = useState<FfmpegStatus | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void => {
      void api.ffmpegStatus().then(
        (x) => live && setS(x),
        () => undefined
      )
    }
    load()
    const off = api.onFfmpegChanged(load)
    return () => {
      live = false
      off()
    }
  }, [])
  return [s, setS]
}
