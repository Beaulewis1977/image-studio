// The one ffmpeg build the app may download (CLAUDE.md hard rule 3: an
// explicitly approved one-time download). Checked on 2026-11-21 with the
// GitHub API: FFmpeg-Builds (formerly BtbN/FFmpeg-Builds, linked from
// ffmpeg.org's Windows downloads) keeps "the last build of each month for two
// years"; this is the October 2026 month-end build of the 9.0 release branch,
// LGPL (configured with --enable-version3: LGPLv3; no x264/x265, nothing
// nonfree), the "shared" variant (ffmpeg.exe + its DLLs). The app never
// downloads anything else, never updates it by itself, and checks the size
// and SHA-256 before anything is unpacked.

export const FFMPEG_PIN = {
  version: 'n9.0.2-39-g7adfbe40dc',
  tag: 'autobuild-2026-10-31-12-59',
  file: 'ffmpeg-n9.0.2-39-g7adfbe40dc-win64-lgpl-shared-9.0.zip',
  url: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/ffmpeg-n9.0.2-39-g7adfbe40dc-win64-lgpl-shared-9.0.zip',
  /** github.com answers with a redirect to a signed address on this host. */
  redirectHosts: ['release-assets.githubusercontent.com'],
  bytes: 76_576_818,
  sha256: 'e907b01fa4783913151237e37df2a10fa97d99a1598a021bf59d4ae62ffed4c0',
  license: 'LGPL-3.0-or-later',
  /** FFmpeg's source at the build's commit, and the scripts that built it. */
  sourceUrl: 'https://github.com/FFmpeg/FFmpeg/commit/7adfbe40dc',
  buildUrl: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/autobuild-2026-10-31-12-59',
  licenseUrl: 'https://www.gnu.org/licenses/lgpl-3.0.html',
  checked: '2026-11-21'
} as const

/** The only ffmpeg pages the app opens (its license, source, build scripts, FFmpeg's legal page). */
export const FFMPEG_LINKS: readonly string[] = [
  FFMPEG_PIN.licenseUrl,
  FFMPEG_PIN.sourceUrl,
  FFMPEG_PIN.buildUrl,
  'https://ffmpeg.org/legal.html'
]

export type FfmpegPin = {
  readonly [K in keyof typeof FFMPEG_PIN]: (typeof FFMPEG_PIN)[K] extends readonly string[]
    ? readonly string[]
    : (typeof FFMPEG_PIN)[K] extends number
      ? number
      : string
}
