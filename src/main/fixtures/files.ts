// Fixtures mode's approved folders (Phase 12a): two sample folders, Art and
// Notes, in the fixtures folder (`files\`, never in its app data folder), shown
// as C:\Users\alex\Pictures\Art and C:\Users\alex\Documents\Notes (display.ts).
// Made once, never over anything: sample images (one over 40 MP), a GIF, text
// files, a PDF, a HEIC the app can't preview, a key file that stays hidden, a
// shortcut and a junction that are listed but never followed. No folder of
// yours is ever picked in fixtures mode.

import { existsSync } from 'node:fs'
import { lstat, mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { pngChunk } from '../edits/png'
import { identityOf } from '../files/guard'
import { FILE_ACCESS_FILE } from '../files/store'
import { FILE_ACCESS_LOG } from '../files/access-log'
import { sampleGif } from './gif'
import { sampleImage } from './png'

/** The sample folders' ids (the browser tests' stub uses the same). */
export const ART_ID = 'a1b2c3d4e5f60718'
export const NOTES_ID = '0f1e2d3c4b5a6978'

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/**
 * A plain RGB PNG of w × h (a soft vertical gradient): cheap to make and
 * small on disk even when it's over 40 MP, each row one color.
 */
export function gradientPng(w: number, h: number): Buffer {
  const rowLen = 1 + w * 3
  const raw = Buffer.alloc(rowLen * h)
  for (let y = 0; y < h; y++) {
    const o = y * rowLen
    const t = y / h
    raw[o + 1] = Math.round(48 + 150 * t)
    raw[o + 2] = Math.round(96 + 90 * (1 - t))
    raw[o + 3] = 168
    // The row's first pixel, copied along it (doubling each time).
    for (let filled = 3; filled < w * 3; ) {
      const n = Math.min(filled, w * 3 - filled)
      raw.copyWithin(o + 1 + filled, o + 1, o + 1 + n)
      filled += n
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bits per sample
  ihdr[9] = 2 // RGB
  return Buffer.concat([
    SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 1 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** A one-page PDF with a line of text. */
function samplePdf(): Buffer {
  const body = [
    '%PDF-1.7',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >> endobj',
    '%%EOF'
  ]
  return Buffer.from(body.join('\n'), 'latin1')
}

async function writeNew(path: string, data: string | Buffer): Promise<void> {
  await writeFile(path, data, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err
  })
}

/** Make the sample folders (once) and approve them in the fixtures' data folder. */
export async function prepareSampleFolders(root: string, dataDir: string, now: number): Promise<void> {
  const files = join(root, 'files')
  const art = join(files, 'Art')
  const notes = join(files, 'Notes')
  await mkdir(join(art, 'Cards'), { recursive: true })
  await mkdir(notes, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  await writeNew(join(art, 'fox.png'), sampleImage(768, [214, 120, 52], [250, 214, 160], 1))
  await writeNew(join(art, 'heron.png'), sampleImage(640, [70, 110, 150], [200, 220, 230], 2))
  await writeNew(join(art, 'sunrise.gif'), sampleGif('sunrise', 9, 200, 96))
  await writeNew(join(art, 'big 8k.png'), gradientPng(6480, 6480))
  await writeNew(join(art, 'notes.md'), '# Card ideas\n\n- A fox at dawn\n- A heron in the reeds\n')
  await writeNew(join(art, 'readme.heic'), Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1'))
  await writeNew(join(art, '.env'), 'NOT_A_REAL_KEY=sample\n')
  await writeNew(join(art, 'Old cards.lnk'), Buffer.concat([Buffer.from([0x4c, 0, 0, 0]), Buffer.alloc(72)]))
  await writeNew(join(art, 'Cards', 'card-1.png'), sampleImage(512, [40, 70, 40], [180, 210, 150], 3))
  await writeNew(join(notes, 'todo.txt'), 'Print the fox card\nOrder card stock\n')
  await writeNew(join(notes, 'recipes.csv'), 'recipe_id,title\nRS-1,Tomato soup\nRS-2,Pancakes\n')
  await writeNew(join(notes, 'data.json'), '{ "cards": 3, "printed": 1 }\n')
  await writeNew(join(notes, 'brief.pdf'), samplePdf())
  // A junction to the other folder: listed, never followed.
  if (!existsSync(join(art, 'Shared')))
    await symlink(notes, join(art, 'Shared'), 'junction').catch(() => undefined)

  const list = join(dataDir, FILE_ACCESS_FILE)
  if (!existsSync(list)) {
    const folder = async (id: string, name: string, path: string, at: number) => ({
      id,
      name,
      path,
      real: await realpath(path),
      ...identityOf(await lstat(path, { bigint: true })),
      addedAt: at
    })
    await writeNew(
      list,
      JSON.stringify(
        {
          version: 1,
          folders: [
            await folder(ART_ID, 'Art', art, now - 3 * 86_400_000),
            await folder(NOTES_ID, 'Notes', notes, now - 2 * 86_400_000)
          ],
          // Phase 12b: the AI may read Notes (Art stays off, as every folder starts).
          ai: [NOTES_ID]
        },
        null,
        2
      )
    )
    await writeNew(
      join(dataDir, FILE_ACCESS_LOG),
      [
        { t: now - 3 * 86_400_000, by: 'you', action: 'approve', folderId: ART_ID, folder: 'Art', path: art },
        { t: now - 2 * 86_400_000, by: 'you', action: 'approve', folderId: NOTES_ID, folder: 'Notes', path: notes },
        { t: now - 3_600_000, by: 'you', action: 'preview', folderId: ART_ID, folder: 'Art', names: ['fox.png'] },
        {
          t: now - 3_500_000,
          by: 'you',
          action: 'refused',
          tried: 'preview',
          code: 'link',
          folderId: ART_ID,
          folder: 'Art',
          names: ['Shared']
        },
        { t: now - 3_400_000, by: 'you', action: 'ai-on', folderId: NOTES_ID, folder: 'Notes' },
        {
          t: now - 3_300_000,
          by: 'ai',
          action: 'read',
          folderId: NOTES_ID,
          folder: 'Notes',
          names: ['todo.txt'],
          sent: true,
          chars: 170,
          sha256: '3f'.repeat(32),
          to: 'OpenAI · GPT-6 Luna',
          chat: 'Fox card ideas'
        },
        {
          t: now - 3_200_000,
          by: 'ai',
          action: 'list',
          folderId: NOTES_ID,
          folder: 'Notes',
          names: [],
          sent: false,
          chat: 'Fox card ideas'
        }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    )
  }
}
