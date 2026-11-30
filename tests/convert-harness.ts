// Phase 7b: a chat harness with a few assets and a ConvertService on the
// fake ffmpeg (tools/fake-ffmpeg), for the toolkit's service tests.

import { join } from 'node:path'
import type { Asset } from '../src/shared/entities'
import { ConvertService } from '../src/main/media/convert'
import { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import { sampleGif } from '../src/main/fixtures/gif'
import { encodePng } from '../src/main/fixtures/png'
import type { CaptionJob, CaptionRenderer } from '../src/main/media/svg-tiles'
import { chatHarness, type ChatHarness } from './chat-harness'

export const FAKE_FFMPEG = join(process.cwd(), 'tools', 'fake-ffmpeg', 'ffmpeg.mjs')

export interface ConvertHarness {
  h: ChatHarness
  /** 9 frames of 200 ms, 32 × 32. */
  gif: Asset
  /** 32 × 24 PNGs. */
  still1: Asset
  still2: Asset
  ffmpeg: FfmpegTool
  convert: ConvertService
  /** Draws captions as the app's window would (a small white PNG); what it was asked to draw. */
  captions: CaptionRenderer & { jobs: CaptionJob[] }
  save(bytes: Uint8Array, mime: string, title: string): Promise<Asset>
}

export async function convertHarness(
  name: string,
  env: Record<string, string> = {}
): Promise<ConvertHarness> {
  const h = await chatHarness(name)
  const save = (bytes: Uint8Array, mime: string, title: string): Promise<Asset> =>
    h.images.save({
      bytes,
      mime,
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: title,
      imageRef: { provider: 'openai', model: 'gpt-image-2.6-flare' }
    })
  const gif = await save(sampleGif('kite', 9, 200), 'image/gif', 'a kite looping')
  const still1 = await save(
    encodePng(32, 24, () => [200, 0, 0, 255]),
    'image/png',
    'red frame'
  )
  const still2 = await save(
    encodePng(32, 24, () => [0, 0, 200, 255]),
    'image/png',
    'blue frame'
  )
  const ffmpeg = new FfmpegTool({
    dataDir: h.dataDir,
    allowDownload: () => () => undefined,
    fixtures: {
      exe: { file: process.execPath, prefix: [FAKE_FFMPEG], env },
      path: 'C:\\fake\\ffmpeg.exe'
    }
  })
  const captions = fakeCaptions()
  const convert = new ConvertService({
    dataDir: h.dataDir,
    db: h.db,
    images: h.images,
    ffmpeg,
    caption: captions,
    timeoutMs: 10_000
  })
  // Every conversion still under way when a test ends (one it started and
  // didn't wait for) is stopped and waited for until it has really ended, as
  // the app does when it quits, so none writes after the folder is removed
  // (a late one left a studio-test-*-audio-convert-* folder behind).
  const closeChat = h.close
  h.close = async () => {
    const runs = (convert as unknown as { runs: Set<Promise<unknown>> }).runs
    await convert.close()
    await Promise.allSettled([...runs])
    await closeChat()
  }
  return { h, gif, still1, still2, ffmpeg, convert, captions, save }
}

/** A caption renderer for tests: a white PNG at most 40 × 8 (within the frame). */
export function fakeCaptions(): CaptionRenderer & { jobs: CaptionJob[] } {
  const jobs: CaptionJob[] = []
  return {
    jobs,
    caption: async (job) => {
      jobs.push(job)
      return encodePng(
        Math.min(40, job.frameWidth - 2 * job.margin),
        Math.min(8, job.frameHeight),
        () => [255, 255, 255, 255]
      )
    }
  }
}
