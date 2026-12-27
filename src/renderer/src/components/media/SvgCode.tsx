// An SVG's code, to read and copy (1.14.0): plain text, never run or drawn.
// And the line under an SVG that's too complex to draw: the picture shown in
// its place says so; the file is as it was, a click away.

import { useEffect, useState } from 'react'
import { Code, FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import type { Asset } from '@shared/entities'
import { inLibrary } from '@shared/edits'
import { api, errorMessage } from '@/lib/api'
import { onPhone } from '@/lib/platform'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader } from '../ui/dialog'

export function SvgCodeDialog({
  asset,
  onOpenChange
}: {
  asset: Asset
  onOpenChange: (open: boolean) => void
}) {
  const [got, setGot] = useState<{ code: string; cut: boolean } | { error: string } | null>(null)
  useEffect(() => {
    let live = true
    api.svgCode(asset.id).then(
      (r) => live && setGot(r),
      (e: unknown) => live && setGot({ error: errorMessage(e) })
    )
    return () => {
      live = false
    }
  }, [asset.id])
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" data-svg-code>
        <DialogHeader
          title={`Code of ${asset.name}`}
          description="The SVG as it’s saved, cleaned of anything that could run or load."
        />
        {!got ? (
          <p className="text-[13px] text-muted-foreground">Reading…</p>
        ) : 'error' in got ? (
          <p className="text-[13px] text-destructive">{got.error}</p>
        ) : (
          <>
            {/* One element per line start, so it reads as code. */}
            <pre className="selectable max-h-[60vh] overflow-auto rounded-md bg-muted/50 p-3 font-mono text-[11.5px] whitespace-pre-wrap">
              {got.code.replace(/></g, '>\n<')}
            </pre>
            <div className="flex items-center justify-between gap-2">
              <span className="text-2xs text-muted-foreground">
                {got.cut ? 'Only its start is shown: use Save a copy for all of it.' : ''}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={got.cut}
                onClick={() =>
                  void api.copyText(got.code).then(
                    () => toast.success('Code copied'),
                    (e: unknown) => toast.error('Couldn’t copy', { description: errorMessage(e) })
                  )
                }
              >
                Copy code
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Under an SVG the app doesn't draw (nothing for any other image). Whether it
 * does is found when it's first shown, so its record is read again once the
 * picture has loaded (`loaded` changes).
 */
export function TooComplexLine({
  asset: a,
  loaded
}: {
  asset: Asset | null | undefined
  loaded?: number
}) {
  const [code, setCode] = useState(false)
  const [asset, setAsset] = useState<Asset | null>(null)
  const id = a?.format === 'svg' ? a.id : undefined
  useEffect(() => {
    if (!id) return
    let live = true
    api.getAsset(id).then(
      (r) => live && setAsset(r),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [id, loaded])
  if (!id || asset?.id !== id || asset.svgDrawn?.ok !== false) return null
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground"
      data-too-complex
    >
      <span>Too complex to preview: drawing it could freeze the app. The file is as it was.</span>
      {!onPhone() && (
        <>
          <Button size="xs" variant="outline" onClick={() => setCode(true)}>
            <Code /> View code
          </Button>
          {inLibrary(asset) && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void api
                  .showImageInFolder(asset.id)
                  .catch((e: unknown) =>
                    toast.error('Didn’t work', { description: errorMessage(e) })
                  )
              }
            >
              <FolderOpen /> Show in folder
            </Button>
          )}
        </>
      )}
      {code && <SvgCodeDialog asset={asset} onOpenChange={setCode} />}
    </div>
  )
}
