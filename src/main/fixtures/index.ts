// Fixtures mode (`npm run dev -- --fixtures`): sample projects, chats, images
// and Trash items, the fake OpenAI server instead of the real API, and fake
// names and paths only. Nothing here can reach a real key or api.openai.com:
//  - the data lives in `.fixtures-data/` (never %APPDATA%\ImageStudio);
//  - keys are only accepted in the fake forms (`sk-fake-…`, `sk-ant-fake-…`,
//    `AIza-fake-…`);
//  - the API base must be the local fake server (checkApiBase).
//
// Sample data is written once, only where nothing exists yet (never
// overwriting). STUDIO_FIXTURES_DIR points it elsewhere (the screenshot
// script's temp folder); STUDIO_FIXTURES_EMPTY=1 starts without sample data
// (the first-run setup).

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Message } from '@shared/chat'
import type { Asset, Project, Session, TrashItem } from '@shared/entities'
import { sampleChats } from './chats'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { keyFingerprint, MAX_KEYS, type KeyBox, type SecretsService } from '../services/secrets'
import { encodePng, sampleImage } from './png'
import { prepareSampleFolders } from './files'
import { perfLibrary } from './perf'
import { longChat } from './long-chat'
import { BUILTIN_SKILL_FILES } from '../skills/builtin'
import { parseSkill } from '@shared/skills'

/** The key fixtures mode starts with (the fake server answers "ok" to it). */
export const FIXTURES_KEY = 'sk-fake-ok-fixtures4b7Q2mZx9Lp'
/** What the fake Costs API reports in fixtures mode: the last 40 days, a little each day. */
export function fixtureCosts(now: number): { day: number; usd: number; projectId?: string }[] {
  const out: { day: number; usd: number; projectId?: string }[] = []
  for (let i = 0; i < 40; i++) {
    const day = Math.floor(now / 1000) - i * 86_400
    const usd = Math.round((0.6 + ((i * 37) % 23) / 10) * 100) / 100
    out.push({ day, usd: Math.round(usd * 0.7 * 100) / 100, projectId: 'proj_imagestudio' })
    out.push({ day, usd: Math.round(usd * 0.3 * 100) / 100, projectId: 'proj_other' })
  }
  return out
}

/** The fake Admin key (the fake server's Costs API takes it; nothing else does). */
export const FIXTURES_ADMIN_KEY = 'sk-fake-admin-fixtures8Hq3Wn5'

export interface FixturesLayout {
  root: string
  dataDir: string
  libraryDir: string
}

/** The app runs from a read-only archive (the packaged app): nothing can be written next to it. */
export function isPackagedRoot(appRoot: string): boolean {
  return /\.asar([\\/]|$)/i.test(appRoot)
}

/**
 * Where fixtures mode keeps its data: STUDIO_FIXTURES_DIR if set; else
 * `.fixtures-data` in the checkout; or, in the packaged app (whose app.asar
 * is read-only), `packagedDir` (a folder of its own, never the real data).
 */
export function fixturesLayout(
  appRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  packagedDir?: string
): FixturesLayout {
  const root =
    env.STUDIO_FIXTURES_DIR ||
    (isPackagedRoot(appRoot)
      ? (packagedDir ?? join(dirname(dirname(appRoot)), 'fixtures-data'))
      : join(appRoot, '.fixtures-data'))
  return { root, dataDir: join(root, 'appdata'), libraryDir: join(root, 'library') }
}

/**
 * Fixtures mode's stand-in for Windows encryption: reversible, so it only
 * ever accepts fake keys (a real key pasted in fixtures mode is refused, as
 * it would otherwise be saved without real encryption).
 */
export const fixturesKeyBox: KeyBox = {
  available: () => true,
  encrypt: async (plain) => {
    if (!/^(sk-|sk-ant-|AIza-)fake-/.test(plain))
      throw new Error(
        'Fixtures mode only takes fake keys (sk-fake-…, sk-ant-fake-…, AIza-fake-…), never a real one.'
      )
    return Buffer.from(`fixtures:${[...plain].reverse().join('')}`, 'utf8')
  },
  decrypt: async (data) => {
    const s = data.toString('utf8')
    if (!s.startsWith('fixtures:')) throw new Error('Not a fixtures key')
    return { result: [...s.slice('fixtures:'.length)].reverse().join('') }
  }
}

/**
 * A provider's fake key in use, unless one that works already is (the
 * fixtures folder is kept between runs, so it may hold keys of any name, or a
 * fake key in an older form that isn't taken any more): the same key saved
 * before is used again, and a name that's taken gets a number. With as many
 * keys as a provider can have, none is added: one there that works is used,
 * and with none the provider just has no working key (the app still starts).
 */
export async function seedFixtureKey(
  secrets: Pick<SecretsService, 'get' | 'keyRef' | 'use' | 'add' | 'status'>,
  provider: string,
  name: string,
  key: string
): Promise<void> {
  if (await secrets.get('api', provider)) return
  const same = secrets.keyRef(provider, keyFingerprint(key).slice(0, 16))
  if (same) return void (await secrets.use(provider, same.id))
  const { keys = [], active } = secrets.status().providers[provider] ?? {}
  if (keys.length >= MAX_KEYS) {
    // The one in use last: with none that works, it's in use again.
    for (const k of [...keys].sort((a, b) => Number(a.id === active) - Number(b.id === active))) {
      await secrets.use(provider, k.id)
      if (await secrets.get('api', provider)) return
    }
    return
  }
  const taken = keys.map((k) => k.name.toLowerCase())
  let free = name
  for (let n = 2; taken.includes(free.toLowerCase()); n++) free = `${name} ${n}`
  await secrets.add(provider, free, key)
}

/** Write a file only if it doesn't exist (never overwrite). */
async function writeNew(path: string, data: string | Buffer): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, data, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err
  })
}

const DAY = 86_400_000
const HOUR = 3_600_000

export interface SampleData {
  projects: Project[]
  sessions: Session[]
  assets: Asset[]
  trash: (TrashItem & { trashRoot: string })[]
  /** Image files to write: path → bytes. */
  files: [string, Buffer][]
  /** Sample chats' messages (by session id). */
  messages: Record<string, Message[]>
}

export function sampleData(layout: FixturesLayout, now: number): SampleData {
  const lib = layout.libraryDir
  const project = (id: string, name: string, color: string, icon: string, order: number, extra: Partial<Project> = {}): Project => ({
    id,
    name,
    color,
    icon,
    order,
    createdAt: now - 40 * DAY,
    updatedAt: now - order * HOUR,
    ...extra
  })
  const projects = [
    project('p-brand', 'Brand kit', 'violet', 'palette', 0, {
      pinned: true,
      description: 'Logo, colors and mascot for Fieldstone Coffee.',
      instructions: 'Brand colors: forest green and cream. The mascot is a friendly fox in a barista apron. Flat shapes, no gradients, no text unless asked.',
      defaults: { image: { quality: 'medium' } }
    }),
    project('p-book', 'Picture book', 'amber', 'book-open', 1, { description: 'Illustrations for “The Lantern Fox”.' }),
    project('p-shop', 'Product shots', 'sky', 'shopping-bag', 2)
  ]
  let n = 0
  const session = (title: string, projectId: string | null, ago: number, extra: Partial<Session> = {}): Session => ({
    id: `s-${++n}`,
    title,
    projectId,
    createdAt: now - ago - 2 * DAY,
    updatedAt: now - ago,
    messageCount: 4 + ((n * 7) % 19),
    costUsd: Math.round((0.04 + ((n * 13) % 40) / 100) * 100) / 100,
    ...extra
  })
  const sessions = [
    session('Mascot: friendly fox barista', 'p-brand', 2 * HOUR, { pinned: true }),
    session('Logo wordmark explorations', 'p-brand', 26 * HOUR),
    session('Seasonal cup sleeves', 'p-brand', 4 * DAY),
    session('Chapter 1: the lantern', 'p-book', 5 * HOUR),
    session('Forest at dusk, watercolor', 'p-book', 2 * DAY),
    session('Ceramic mug on linen', 'p-shop', 3 * DAY),
    session('Sneaker on transparent background', 'p-shop', 9 * DAY),
    session('Cozy reading nook', null, 40 * 60_000),
    session('Isometric city block', null, 30 * HOUR, { pinned: true }),
    session('Retro travel poster: Lisbon', null, 6 * DAY),
    session('Pixel art sword icons', null, 12 * DAY, { archived: true }),
    session('Wedding invite florals', null, 31 * DAY, { archived: true })
  ]
  const palettes: [[number, number, number], [number, number, number]][] = [
    [[38, 52, 120], [214, 120, 86]],
    [[24, 90, 96], [236, 196, 120]],
    [[92, 40, 110], [250, 160, 140]],
    [[18, 30, 48], [96, 140, 200]]
  ]
  const files: [string, Buffer][] = []
  const assets: Asset[] = []
  const image = (name: string, sessionId: string, ago: number, i: number, path: string): Asset => {
    const [a, b] = palettes[i % palettes.length]
    const bytes = sampleImage(1024, a, b, i)
    files.push([path, bytes])
    return {
      id: `a-${i}`,
      path,
      name,
      width: 1024,
      height: 1024,
      bytes: bytes.length,
      format: 'png',
      prompt: `${name}, soft light, detailed`,
      imageModel: 'gpt-image-2.6-sunburst',
      chatModel: 'gpt-6.2-sol',
      imageRef: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
      chatRef: { provider: 'openai', model: 'gpt-6.2-sol' },
      mime: 'image/png',
      sessionId,
      createdAt: now - ago
    }
  }
  assets.push(
    image('Fox barista', 's-1', 2 * HOUR, 1, join(lib, 'Brand kit', 'fox barista_1.png')),
    image('Lantern glow', 's-4', 5 * HOUR, 2, join(lib, 'Picture book', 'lantern glow_1.png')),
    image('Fox barista, green apron', 's-1', 2 * HOUR, 4, join(lib, 'Brand kit', 'fox barista green apron_1.png'))
  )
  // The green apron was made from the first fox.
  assets[2].parentId = 'a-1'
  assets[2].lineage = { kind: 'edit', parentId: 'a-1', inputIds: ['a-1'] }
  // Phase 14a: what was sent for it (its texts in the text store), with a
  // skill read in step 1 and the image made in step 2.
  const keep = (text: string): string => {
    const sha = createHash('sha256').update(text, 'utf8').digest('hex')
    files.push([join(layout.dataDir, 'texts', `${sha}.txt`), Buffer.from(text, 'utf8')])
    return sha
  }
  const precise = parseSkill(BUILTIN_SKILL_FILES.get('precise-edits') ?? '', 'precise-edits')
  assets[2].prompt = 'Change only the apron to forest green; keep the fox, pose, cup, lighting and background the same.'
  assets[2].options = { size: '1024x1024', quality: 'medium', background: 'auto', format: 'png', count: 1 }
  assets[2].sent = {
    mode: 'chat',
    promptFrom: 'tool',
    step: 1,
    reply: {
      instructions: keep(
        'Project instructions:\nBrand colors: forest green and cream. The mascot is a friendly fox in a barista apron. Flat shapes, no gradients, no text unless asked.\n\nImages in this conversation are named img_1, img_2 … in order; use these names when you refer to one.'
      ),
      skills: [],
      loaded: precise.ok
        ? [{ name: 'precise-edits', sha256: keep(precise.skill.body), how: 'loaded', step: 0, builtin: true, version: '1.0' }]
        : []
    },
    estimate: { lines: [], usd: 0.05, unknown: false },
    name: { value: 'Fox barista, green apron', from: 'model' }
  }

  // Phase 3: a photo you attached (fake location data, sent as a copy
  // without it), the mask you painted on it, the masked edit, and two
  // variations of that edit, in "Ceramic mug on linen".
  const up = join(layout.dataDir, 'uploads')
  const photoBytes = sampleImage(1024, [120, 96, 80], [230, 220, 205], 7)
  files.push([join(up, 'a-u1.png'), photoBytes], [join(up, 'a-u1c.png'), photoBytes])
  const facts = (location: boolean) => ({
    mime: 'image/png',
    width: 1024,
    height: 1024,
    bytes: photoBytes.length,
    shownWidth: 1024,
    shownHeight: 1024,
    metadata: [
      { kind: 'EXIF', label: 'Camera: PhoneCo P9' },
      ...(location ? [{ kind: 'EXIF', label: 'Location (GPS)', location: true }] : [])
    ],
    location
  })
  const upload: Asset = {
    id: 'a-u1',
    path: join(up, 'a-u1.png'),
    name: 'Mug on the kitchen table',
    width: 1024,
    height: 1024,
    bytes: photoBytes.length,
    format: 'png',
    mime: 'image/png',
    createdAt: now - 3 * DAY - HOUR,
    source: 'upload',
    originalName: 'Mug on the kitchen table.png',
    facts: facts(true)
  }
  const copy: Asset = {
    ...upload,
    id: 'a-u1c',
    path: join(up, 'a-u1c.png'),
    facts: facts(false),
    derivedFrom: { assetId: 'a-u1', changes: ['no-location'], removed: ['GPS location (EXIF)'] }
  }
  const maskBytes = encodePng(1024, 1024, (_x, y) => [0, 0, 0, y > 640 ? 0 : 255])
  files.push([join(layout.dataDir, 'layers', 'a-m1.png'), maskBytes])
  const mask: Asset = {
    id: 'a-m1',
    path: join(layout.dataDir, 'layers', 'a-m1.png'),
    name: 'mask for Mug on the kitchen table',
    width: 1024,
    height: 1024,
    bytes: maskBytes.length,
    format: 'png',
    mime: 'image/png',
    createdAt: now - 3 * DAY - 50 * 60_000,
    source: 'mask',
    layerFor: 'a-u1',
    transparentShare: 0.36
  }
  const linen = image('Mug on linen', 's-6', 3 * DAY - 40 * 60_000, 5, join(lib, 'Product shots', 'mug on linen_1.png'))
  linen.parentId = 'a-u1'
  linen.lineage = {
    kind: 'mask',
    parentId: 'a-u1',
    inputIds: ['a-u1'],
    sentIds: ['a-u1c'],
    maskId: 'a-m1'
  }
  const v1 = image('Mug on linen, variation', 's-6', 3 * DAY - 20 * 60_000, 6, join(lib, 'Product shots', 'mug on linen_2.png'))
  const v2 = image('Mug on linen, variation', 's-6', 3 * DAY - 20 * 60_000, 8, join(lib, 'Product shots', 'mug on linen_3.png'))
  for (const v of [v1, v2]) {
    v.parentId = linen.id
    v.lineage = { kind: 'variation', parentId: linen.id, inputIds: [linen.id] }
  }
  assets.push(upload, copy, mask, linen, v1, v2)
  const messages = sampleChats(now)
  for (const s of sessions) {
    const list = messages[s.id]
    if (!list) continue
    s.messageCount = list.length
    s.costUsd = Math.round(list.reduce((t, m) => t + (m.cost?.usd ?? 0), 0) * 10_000) / 10_000
    s.costByProvider = { openai: s.costUsd }
  }

  // The Trash: an image, a chat, and a project that took two chats with it.
  const trashRoot = join(lib, '.trash')
  const t1 = randomUUID()
  const harbor = image('Moonlit harbor', 's-8', 3 * DAY, 3, join(lib, 'No project', 'moonlit harbor_1.png'))
  const harborTo = join(trashRoot, t1, 'moonlit harbor_1.png')
  // Its file sits in the Trash folder, not where it came from.
  files[files.length - 1] = [harborTo, files[files.length - 1][1]]
  const oldLogo = session('Old logo ideas', 'p-brand', 8 * DAY)
  const holiday = project('p-holiday', 'Holiday cards', 'rose', 'gift', 3)
  const h1 = session('Snowy cabin card', 'p-holiday', 20 * DAY)
  const h2 = session('Gingerbread family', 'p-holiday', 21 * DAY)
  const trash: SampleData['trash'] = [
    {
      id: t1,
      entries: [{ kind: 'image', record: harbor }],
      files: [{ from: harbor.path, to: harborTo, bytes: harbor.bytes ?? 0 }],
      label: 'Image “Moonlit harbor”',
      trashedAt: now - 3 * HOUR,
      trashRoot
    },
    {
      id: randomUUID(),
      entries: [{ kind: 'session', record: oldLogo }],
      files: [],
      label: 'Chat “Old logo ideas”',
      trashedAt: now - 2 * DAY,
      trashRoot
    },
    {
      id: randomUUID(),
      entries: [
        { kind: 'project', record: holiday },
        { kind: 'session', record: h1 },
        { kind: 'session', record: h2 }
      ],
      files: [],
      label: 'Project “Holiday cards” and 2 chats',
      trashedAt: now - 6 * DAY,
      trashRoot
    }
  ]
  return { projects, sessions, assets, trash, files, messages }
}

/** Write the sample data where none exists yet. */
export async function prepareFixtures(
  layout: FixturesLayout,
  opts: { empty?: boolean; now?: number; images?: number; chatMessages?: number } = {}
): Promise<void> {
  await mkdir(layout.dataDir, { recursive: true })
  await mkdir(layout.libraryDir, { recursive: true })
  if (opts.empty) return
  const now = opts.now ?? Date.now()
  // File access (Phase 12a): two approved sample folders, outside the app data folder.
  await prepareSampleFolders(layout.root, layout.dataDir, now)
  const data = sampleData(layout, now)
  const db = join(layout.dataDir, 'db')
  // `--fixture-images=N`: a big library for measuring, made once (only when
  // there's no sample data yet; never over anything).
  if (opts.images && !existsSync(join(db, 'assets.json'))) {
    const big = await perfLibrary(layout.dataDir, layout.libraryDir, data.projects, opts.images, now)
    data.assets.push(...big.assets)
    data.sessions.push(...big.sessions)
  }
  // `--fixture-chat-messages=N`: one very long chat, made with the rest.
  if (opts.chatMessages && !existsSync(join(db, 'sessions.json'))) {
    const long = longChat(opts.chatMessages, now, ['a-1', 'a-2', 'a-4', 'a-5'])
    data.sessions.push(long.session)
    data.messages[long.session.id] = long.messages
  }
  const file = (items: unknown[]): string => JSON.stringify({ schemaVersion: 1, items }, null, 2)
  await writeNew(join(db, 'projects.json'), file(data.projects))
  // Style presets: two for every chat, one for Brand kit.
  const preset = (id: string, name: string, projectId: string | null, text: string, order: number) => ({
    id,
    name,
    projectId,
    text,
    position: 'after',
    order,
    createdAt: now - 20 * DAY,
    updatedAt: now - 20 * DAY
  })
  await writeNew(
    join(db, 'presets.json'),
    file([
      preset('pr-photo', 'Product photo', null, 'studio lighting, seamless white background, sharp focus, soft shadow', 0),
      preset('pr-pixel', 'Pixel art', null, '16-bit pixel art, limited palette, crisp edges', 1),
      preset('pr-brand', 'Brand style', 'p-brand', 'flat vector style in forest green and cream, friendly and warm', 2)
    ])
  )
  await writeNew(join(db, 'sessions.json'), file(data.sessions))
  await writeNew(join(db, 'assets.json'), file(data.assets))
  // What the sample chats spent (Billing's numbers), on their last activity.
  await writeNew(
    join(db, 'spend.ndjson'),
    data.sessions
      .filter((x) => (x.costUsd ?? 0) > 0)
      .map((x) =>
        JSON.stringify({
          at: x.updatedAt,
          day: new Date(x.updatedAt).toISOString().slice(0, 10),
          usd: x.costUsd,
          byProvider: { openai: x.costUsd },
          byCategory: { chat: 0, image: x.costUsd, video: 0 },
          sessionId: x.id,
          messageId: 'fixture',
          jobId: `fixture-${x.id}`
        })
      )
      .join('\n') + '\n'
  )
  await writeNew(join(layout.dataDir, 'trash.json'), JSON.stringify({ version: 1, items: data.trash }, null, 2))
  for (const [path, bytes] of data.files) await writeNew(path, bytes)
  for (const [sid, list] of Object.entries(data.messages))
    await writeNew(
      join(db, 'messages', `${sid}.ndjson`),
      list.map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
  const base = structuredClone(DEFAULT_SETTINGS)
  const openai = base.spending.providers.openai
  const settings: AppSettings = {
    ...base,
    onboarded: true,
    theme: 'dark',
    // Billing looks real: a credit renewing on the 15th (balance entered a
    // few days ago), an OpenAI budget and an overall one.
    spending: {
      ...base.spending,
      overall: { enabled: true, usd: 150, hardStop: false },
      providers: {
        ...base.spending.providers,
        openai: {
          ...openai,
          budget: { enabled: true, usd: 60, hardStop: true },
          credit: {
            ...openai.credit,
            enabled: true,
            renewalDay: 15,
            balance: { usd: 34.91, at: now - 3 * DAY }
          },
          costsProjectId: 'proj_imagestudio'
        }
      }
    }
  }
  await writeNew(join(layout.dataDir, 'settings.json'), JSON.stringify(settings, null, 2))
}
