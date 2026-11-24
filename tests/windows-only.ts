// The unit test files that need Windows (see vitest.config.ts). CI runs every
// other unit test on Linux (quicker and cheaper) and these on Windows; a local
// `npm run test:unit` runs them all. A file is listed when it fails on Linux
// or would pass there while testing less (a 'junction' link is a plain
// symlink outside Windows). tests/windows-only.test.ts checks that every
// file making a junction or asking process.platform is listed here.

export const WINDOWS_ONLY: readonly string[] = [
  // Windows names: letter-case-only renames, names Windows forbids; junctions.
  'tests/gallery-files.test.ts',
  // A drive that isn't there (offline) vs a missing file.
  'tests/gallery-thumbs.test.ts',
  // Records with Windows paths (backslashes) moved into the Trash.
  'tests/gallery-trash.test.ts',
  // file:///C:/... addresses of the app's own window.
  'tests/network.test.ts',
  // A convert-tmp folder that is a junction.
  'tests/phase7-convert.test.ts',
  // PC paths hidden from the phone (Windows paths).
  'tests/phone-server.test.ts',
  // A junction leading outside the data folder.
  'tests/storage.test.ts',
  // The Trash's junction and volume checks (and a win32-only branch).
  'tests/trash-safety.test.ts'
]

/** Which unit tests a run includes: all (unset), all but these, or only these. */
export type UnitSet = 'all' | 'portable' | 'windows'

export function unitSet(env: NodeJS.ProcessEnv = process.env): UnitSet {
  const v = env.STUDIO_UNIT_SET
  if (v === undefined || v === '') return 'all'
  if (v === 'portable' || v === 'windows') return v
  throw new Error(`STUDIO_UNIT_SET must be "portable" or "windows" (or unset for all), not "${v}"`)
}
