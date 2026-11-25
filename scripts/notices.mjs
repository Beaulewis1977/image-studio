// `npm run notices`: writes the notices of every package the app bundles into
// THIRD_PARTY_NOTICES. It builds the app (each part records the packages in
// its output, out/third-party/*.json), then copies each package's own license
// and notice files below the marker line. The part above the marker is kept as
// written. A normal build fails if a bundled package has no notice
// (tools/third-party.ts), so run this after adding or updating a dependency.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UPDATE_ENV, uniquePackages, writeNotices } from '../tools/third-party.ts'

const root = join(import.meta.dirname, '..')
const build = spawnSync(
  process.execPath,
  [join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'],
  { cwd: root, stdio: 'inherit', env: { ...process.env, [UPDATE_ENV]: 'update' } }
)
if (build.status !== 0) process.exit(build.status ?? 1)

const packages = ['main', 'preload', 'renderer'].flatMap((target) =>
  JSON.parse(readFileSync(join(root, 'out', 'third-party', `${target}.json`), 'utf8'))
)
const file = join(root, 'THIRD_PARTY_NOTICES')
writeFileSync(file, writeNotices(readFileSync(file, 'utf8'), packages))
console.log(`THIRD_PARTY_NOTICES: notices for ${uniquePackages(packages).length} bundled packages.`)
