// Phase 14a: image skills, load_skill, the instructions, file names and
// "What was sent". Everything runs against the fake servers in temp folders:
// no real API, no cost.

import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import {
  AUTO_SKILLS,
  copyName,
  inputProblem,
  nameProblem,
  parseSkill,
  pickSkills,
  skillFile,
  SKILL_BODY_MAX
} from '../src/shared/skills'
import { cleanFileName, givenName } from '../src/shared/naming'
import { drawTools } from '../src/main/tools/draw-tools'
import { BUILTIN_SKILL_FILES } from '../src/main/skills/builtin'
import { SkillStore } from '../src/main/skills/store'
import { sha256, TextStore } from '../src/main/skills/texts'
import {
  buildInstructions,
  HOW_TO_USE_SKILLS,
  NAME_RULE,
  NO_LIST_LINE,
  READ_FIRST,
  SKILLS_IN_USE_HEAD,
  SKILLS_LIST_HEAD
} from '../src/main/skills/instructions'
import { LOAD_SKILL_DESCRIPTION } from '../src/main/tools/skill-tools'
import { toolGuidance } from '../src/main/tools/image-tools'
import { BACKUP_ITEMS } from '../src/main/services/backup'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

type Json = Record<string, unknown>

let h: ChatHarness | undefined
const temps: string[] = []
afterEach(async () => {
  await h?.close()
  h = undefined
  for (const d of temps.splice(0)) await removeTemp(d)
})

async function temp(name: string): Promise<string> {
  const d = await makeTemp(name)
  temps.push(d)
  return d
}

function store(dataDir: string, off: string[] = []): SkillStore {
  return new SkillStore({
    dataDir,
    off: () => off,
    setOff: (next) => {
      off.splice(0, off.length, ...next)
    }
  })
}

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const toolCards = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const toolNames = (body: Json): string[] =>
  ((body.tools as Json[] | undefined) ?? []).map((t) =>
    t.type === 'function' ? String(t.name) : String(t.type)
  )
const instructionsOf = (body: Json): string => {
  const first = (body.input as Json[])[0]
  return first?.role === 'developer' ? String(first.content) : String(body.instructions ?? '')
}

async function chatWithSkills(name: string, off: string[] = []): Promise<SkillStore> {
  const dir = await temp(`${name}-skills`)
  const s = store(dir, off)
  await s.load()
  h = await chatHarness(name, {}, { skills: s })
  return s
}

// ─── The format ─────────────────────────────────────────────────────────

describe('SKILL.md', () => {
  it('the 13 built-in skills are valid, each named after its folder', () => {
    expect([...BUILTIN_SKILL_FILES.keys()]).toHaveLength(13)
    for (const [name, text] of BUILTIN_SKILL_FILES) {
      const r = parseSkill(text, name)
      expect(r.ok, name).toBe(true)
      if (r.ok) {
        // Phase 14c: precise-edits and print-and-merch got their 14c lines.
        expect(r.skill.version).toBe(
          name === 'precise-edits' || name === 'print-and-merch' ? '1.1' : '1.0'
        )
        expect(r.skill.body.length).toBeLessThanOrEqual(SKILL_BODY_MAX)
      }
    }
  })

  it('refuses what the standard or the app doesn’t allow, in words', () => {
    const ok = skillFile({ name: 'my-skill', description: 'Does a thing.', body: '# Hi\n\nText' })
    expect(parseSkill(ok, 'my-skill').ok).toBe(true)
    const problem = (t: string, folder?: string): string => {
      const r = parseSkill(t, folder)
      return r.ok ? '' : r.problem
    }
    expect(problem(ok, 'other')).toMatch(/isn’t the folder’s name/)
    expect(problem('# no front matter')).toMatch(/front matter/)
    expect(problem('---\nname: x\n')).toMatch(/isn’t closed/)
    for (const bad of ['My-Skill', '-x', 'x-', 'a--b', 'é-x', 'a'.repeat(65)])
      expect(problem(`---\nname: ${bad}\ndescription: d\n---\nbody`), bad).not.toBe('')
    expect(problem('---\nname: a\n---\nbody')).toMatch(/no description/)
    expect(problem(`---\nname: a\ndescription: ${'d'.repeat(1025)}\n---\nbody`)).toMatch(
      /over 1,024/
    )
    expect(problem('---\nname: a\ndescription: >\n  folded\n---\nbody')).toMatch(/one line/)
    expect(problem('---\nname: a\ndescription: d\n---\n')).toMatch(/no instructions/)
    expect(problem(`---\nname: a\ndescription: d\n---\n${'x'.repeat(SKILL_BODY_MAX + 1)}`)).toMatch(
      /over 20,000/
    )
    expect(problem('---\nname: a\ndescription: d\n---\nbad \u0001 byte')).toMatch(/control/)
  })

  it('reads quoted values and metadata, and writes what it reads', () => {
    const t = skillFile(
      { name: 'q', description: 'Says "hi": twice', version: '2.1', body: 'Body' },
      'You'
    )
    const r = parseSkill(t, 'q')
    expect(r.ok && r.skill).toMatchObject({
      description: 'Says "hi": twice',
      version: '2.1',
      metadata: { author: 'You' }
    })
    expect(inputProblem({ name: 'q', description: 'one\ntwo', body: 'b' })).toMatch(/one line/)
  })

  it('a copy’s name is never taken', () => {
    const taken = new Set(['exact-text-mine'])
    expect(copyName('exact-text', (n) => taken.has(n))).toBe('exact-text-mine-2')
  })
})

// ─── Which skills a request gets ────────────────────────────────────────

describe('the auto-include table and the limit of 4', () => {
  const all = [...BUILTIN_SKILL_FILES.keys()]
  const none = { layered: false, images: 0 }

  it('follows the table, from your settings and the message’s images only', () => {
    expect(AUTO_SKILLS.map((r) => r.skill)).toEqual([
      'precise-edits',
      'transparent-cutouts',
      'animated-gifs',
      'logos-and-icons',
      'multiple-references',
      'code-art'
    ])
    const names = (i: Parameters<typeof pickSkills>[1]): string[] =>
      pickSkills(all, i).inUse.map((u) => u.name)
    expect(names(none)).toEqual([])
    expect(names({ ...none, layered: true })).toEqual(['precise-edits'])
    expect(names({ ...none, background: 'transparent' })).toEqual(['transparent-cutouts'])
    expect(names({ ...none, format: 'gif' })).toEqual(['animated-gifs'])
    expect(names({ ...none, format: 'svg' })).toEqual(['logos-and-icons'])
    expect(names({ ...none, images: 1 })).toEqual([])
    expect(names({ ...none, images: 2 })).toEqual(['multiple-references'])
    expect(names({ ...none, draw: true })).toEqual(['code-art'])
  })

  it('code-art is for code drawings only: never listed in another chat, still yours to pin (1.14.0)', () => {
    expect(all).toContain('code-art')
    const plain = pickSkills(all, none)
    expect(plain.listed).toEqual(all.filter((n) => n !== 'code-art'))
    expect(pickSkills(all, none, ['code-art']).inUse).toEqual([{ name: 'code-art', how: 'pinned' }])
    expect(pickSkills(all, { ...none, draw: true }, ['code-art']).inUse).toHaveLength(1)
  })

  it('a turned-off skill is never used, listed or auto-included', () => {
    const on = all.filter((n) => n !== 'transparent-cutouts')
    const p = pickSkills(on, { ...none, background: 'transparent' }, ['transparent-cutouts'])
    expect(p.inUse).toEqual([])
    expect(p.listed).not.toContain('transparent-cutouts')
    expect(p.missing).toEqual(['transparent-cutouts'])
  })

  it('auto first, at most 4 in full; extra pinned ones are listed; in use is never listed', () => {
    const p = pickSkills(all, { layered: true, background: 'transparent', images: 2 }, [
      'exact-text',
      'print-and-merch',
      'precise-edits'
    ])
    expect(p.inUse.map((u) => `${u.how}:${u.name}`)).toEqual([
      'auto:precise-edits',
      'auto:transparent-cutouts',
      'auto:multiple-references',
      'pinned:exact-text'
    ])
    expect(p.overflow).toEqual(['print-and-merch'])
    expect(p.listed).toContain('print-and-merch')
    for (const u of p.inUse) expect(p.listed).not.toContain(u.name)
  })
})

// ─── The texts ──────────────────────────────────────────────────────────

describe('the instructions', () => {
  it('in order, with the design’s texts word for word', () => {
    const text = buildInstructions({
      system: 'SYSTEM',
      project: 'Project instructions:\nPROJECT',
      guidance: toolGuidance('native', undefined, true, false, true),
      extra: ['FORCED'],
      inUse: [{ name: 'exact-text', body: 'BODY' }],
      listed: [{ name: 'print-and-merch', description: 'DESC' }],
      canLoad: true
    })
    const at = (s: string): number => text.indexOf(s)
    expect(at('SYSTEM')).toBe(0)
    expect(at('PROJECT')).toBeGreaterThan(at('SYSTEM'))
    expect(at(READ_FIRST.native)).toBeGreaterThan(at('PROJECT'))
    expect(at('FORCED')).toBeGreaterThan(at(READ_FIRST.native))
    expect(at(SKILLS_IN_USE_HEAD)).toBeGreaterThan(at('FORCED'))
    expect(text).toContain('Skill: exact-text\nBODY')
    expect(at(SKILLS_LIST_HEAD)).toBeGreaterThan(at('BODY'))
    expect(text).toContain('- print-and-merch: DESC')
    expect(text.endsWith(HOW_TO_USE_SKILLS)).toBe(true)
    expect(text).not.toContain(NO_LIST_LINE)
    expect(SKILLS_IN_USE_HEAD).toBe(
      "Skills in use for this request. Follow them where they apply; the user's own words and the app's rules come first."
    )
    expect(LOAD_SKILL_DESCRIPTION).toContain('never in the same step as the image tool')
  })

  it('without load_skill: only the skills in use, and the "not available" line', () => {
    const text = buildInstructions({
      system: '',
      project: '',
      guidance: 'G',
      extra: [],
      inUse: [{ name: 'exact-text', body: 'BODY' }],
      listed: [{ name: 'print-and-merch', description: 'DESC' }],
      canLoad: false
    })
    expect(text).toContain(NO_LIST_LINE)
    expect(text).not.toContain(SKILLS_LIST_HEAD)
    expect(text).not.toContain('print-and-merch')
  })

  it('the "read first" sentence only with the native and tools paths, never in General mode', () => {
    expect(toolGuidance('native', undefined, true, false, true)).toContain(READ_FIRST.native)
    expect(toolGuidance('tools', undefined, true, false, true)).toContain(READ_FIRST.tools)
    expect(toolGuidance('tools', undefined, true, false, false)).not.toContain(READ_FIRST.tools)
    expect(toolGuidance('tools', undefined, true)).toContain(NAME_RULE)
    expect(toolGuidance('native', undefined, true)).not.toContain(NAME_RULE)
    expect(toolGuidance('none', undefined, true, true, true)).not.toMatch(/load_skill/)
  })
})

// ─── File names ─────────────────────────────────────────────────────────

describe('file names from the chat model and the Name box', () => {
  it('made safe: no folders, no "..", no extension, not reserved, at most 60 characters', () => {
    expect(cleanFileName('cards/046_grays_monitor.png')).toBe('046_grays_monitor')
    expect(cleanFileName('..\\..\\Windows\\evil')).toBe('evil')
    expect(cleanFileName('..')).toBe('')
    expect(cleanFileName('../')).toBe('')
    expect(cleanFileName('CON')).toBe('_CON')
    expect(cleanFileName('a:b*c?')).toBe('a b c')
    expect(cleanFileName('x'.repeat(80))).toHaveLength(60)
    expect(cleanFileName(42)).toBe('')
    expect(cleanFileName('  ')).toBe('')
  })

  it('the Name box wins; several images are numbered', () => {
    expect(givenName('box', 'model', 1, 1)).toEqual({ value: 'box', from: 'box' })
    expect(givenName('', 'model', 2, 3)).toEqual({ value: 'model_2', from: 'model' })
    expect(givenName(undefined, undefined, 1, 1)).toBeNull()
  })
})

// ─── Your skills on disk ────────────────────────────────────────────────

describe('the skill store', () => {
  it('saves yours atomically; a built-in’s name and bad input are refused, nothing half-saved', async () => {
    const dir = await temp('skills-store')
    const off: string[] = []
    const s = store(dir, off)
    await s.load()
    await expect(
      s.save({ name: 'exact-text', description: 'd', body: 'b' }, 'new')
    ).rejects.toThrow(/built-in/)
    await expect(s.save({ name: 'Bad Name', description: 'd', body: 'b' }, 'new')).rejects.toThrow()
    expect(await readdir(dir).catch(() => [])).toEqual([])
    const saved = await s.save(
      { name: 'my-cards', description: 'Card art.', version: '1.1', body: '# Cards\n\nDo it.' },
      'new'
    )
    expect(saved).toMatchObject({ builtin: false, enabled: true, title: 'Cards', version: '1.1' })
    const text = await readFile(join(dir, 'skills', 'my-cards', 'SKILL.md'), 'utf8')
    expect(parseSkill(text, 'my-cards').ok).toBe(true)
    await expect(s.save({ name: 'my-cards', description: 'd', body: 'b' }, 'new')).rejects.toThrow(
      /already/
    )
    // Read again from disk (a new start).
    const again = store(dir, off)
    await again.load()
    expect(again.get('my-cards')?.body).toBe('# Cards\n\nDo it.')
  })

  it('a broken file is listed with its problem and never used', async () => {
    const dir = await temp('skills-broken')
    await mkdir(join(dir, 'skills', 'broken'), { recursive: true })
    await writeFile(join(dir, 'skills', 'broken', 'SKILL.md'), '---\nname: other\n---\nx')
    await mkdir(join(dir, 'skills', 'exact-text'), { recursive: true })
    await writeFile(
      join(dir, 'skills', 'exact-text', 'SKILL.md'),
      skillFile({ name: 'exact-text', description: 'd', body: 'b' })
    )
    const s = store(dir)
    await s.load()
    expect(
      s
        .list()
        .problems.map((p) => p.name)
        .sort()
    ).toEqual(['broken', 'exact-text'])
    expect(s.get('broken')).toBeUndefined()
    expect(s.get('exact-text')?.builtin).toBe(true)
  })

  it('a link in place of a skill folder is never followed', async () => {
    const dir = await temp('skills-link')
    const outside = await temp('skills-outside')
    await writeFile(
      join(outside, 'SKILL.md'),
      skillFile({ name: 'sneaky', description: 'd', body: 'secret' })
    )
    await mkdir(join(dir, 'skills'), { recursive: true })
    const linked = await symlink(outside, join(dir, 'skills', 'sneaky'), 'junction').then(
      () => true,
      () => false
    )
    if (!linked) return
    const s = store(dir)
    await s.load()
    expect(s.get('sneaky')).toBeUndefined()
  })

  it('duplicate makes yours and turns a built-in off; on/off is saved in Settings', async () => {
    const dir = await temp('skills-dup')
    const off: string[] = []
    const s = store(dir, off)
    await s.load()
    const copy = await s.duplicate('exact-text')
    expect(copy.name).toBe('exact-text-mine')
    expect(off).toEqual(['exact-text'])
    expect(s.enabledNames()).not.toContain('exact-text')
    expect(s.enabledNames()).toContain('exact-text-mine')
    s.setEnabled('exact-text', true)
    expect(off).toEqual([])
  })

  it('a new skill never goes over a folder or file that’s there (even one that isn’t a skill)', async () => {
    const dir = await temp('skills-no-overwrite')
    const s = store(dir)
    await mkdir(join(dir, 'skills', 'cards'), { recursive: true })
    await writeFile(join(dir, 'skills', 'cards', 'SKILL.md'), 'my own notes, not a skill')
    await writeFile(join(dir, 'skills', 'loose'), 'a file named like a skill')
    await s.load()
    await expect(s.save({ name: 'cards', description: 'd', body: 'b' }, 'new')).rejects.toThrow(
      /already/
    )
    await expect(s.save({ name: 'loose', description: 'd', body: 'b' }, 'new')).rejects.toThrow(
      /already/
    )
    expect(await readFile(join(dir, 'skills', 'cards', 'SKILL.md'), 'utf8')).toBe(
      'my own notes, not a skill'
    )
    expect(await readFile(join(dir, 'skills', 'loose'), 'utf8')).toBe('a file named like a skill')
  })

  it('restoring never writes over another file: a taken name comes back as <name>-restored', async () => {
    const dir = await temp('skills-restore-name')
    const s = store(dir)
    await s.load()
    await s.save({ name: 'gone', description: 'd', body: 'Old text' }, 'new')
    const rec = s.record('gone')
    expect(() => s.record('exact-text')).toThrow(/can’t be deleted/)
    expect(await s.freeName('gone')).toBe('gone-restored')
    await mkdir(join(dir, 'skills', 'gone-restored'))
    expect(await s.freeName('gone')).toBe('gone-restored-2')
    expect(await s.freeName('brand-new')).toBe('brand-new')
    // A different file where it would go is never written over.
    await expect(s.restore(rec, 'gone')).resolves.toBe('gone')
    await writeFile(join(dir, 'skills', 'gone', 'SKILL.md'), 'edited by hand')
    await expect(s.restore(rec, 'gone')).rejects.toThrow(/already/)
    expect(await readFile(join(dir, 'skills', 'gone', 'SKILL.md'), 'utf8')).toBe('edited by hand')
  })

  it('one size limit: a 20,000-character skill in any script saves and loads again', async () => {
    const dir = await temp('skills-size')
    const s = store(dir)
    await s.load()
    const body = '漢'.repeat(SKILL_BODY_MAX)
    await s.save({ name: 'wide', description: 'Wide text.', body }, 'new')
    const again = store(dir)
    await again.load()
    expect(again.list().problems).toEqual([])
    expect(again.get('wide')?.body).toBe(body)
  })

  it('the text store keeps each text once, and only gives back what matches its SHA', async () => {
    const dir = await temp('texts')
    const t = new TextStore(dir)
    const sha = await t.put('hello')
    expect(sha).toBe(sha256('hello'))
    expect(await t.put('hello')).toBe(sha)
    expect(await readdir(join(dir, 'texts'))).toEqual([`${sha}.txt`])
    expect(await t.get(sha)).toBe('hello')
    expect(await t.get('../settings')).toBeNull()
    await writeFile(join(dir, 'texts', `${sha}.txt`), 'changed')
    expect(await t.get(sha)).toBeNull()
  })

  it('backups hold your skills and the sent texts (never keys)', () => {
    expect(BACKUP_ITEMS).toContain('skills')
    expect(BACKUP_ITEMS).toContain('texts')
    expect(BACKUP_ITEMS).not.toContain('secrets.json')
  })
})

// ─── In a chat (the fake OpenAI server) ─────────────────────────────────

describe('skills in a chat', () => {
  it('other chats’ instructions are the same with code-art on or off (1.14.0)', async () => {
    const texts: string[] = []
    for (const off of [[], ['code-art']]) {
      await chatWithSkills('skills-code-art', off)
      const s = h!.chat.createSession()
      await h!.chat.send(s.id, h!.draft('Hello, how are you?'))
      await h!.idle(s.id)
      texts.push(JSON.stringify(posts(h!)[0]))
      await h!.close()
      h = undefined
    }
    expect(texts[0]).toBe(texts[1])
    expect(texts[0]).toMatch(/exact-text/)
    expect(texts[0]).not.toMatch(/code-art/)
  })

  it('a code drawing gets code-art and your pinned skills in full; no list, no load_skill', async () => {
    const dir = await temp('skills-draw')
    const s = store(dir, [])
    await s.load()
    h = await chatHarness(
      'skills-draw',
      {},
      { skills: s, tools: drawTools({ checkSvg: async () => ({ state: 'ok' }) }) }
    )
    const c = h.chat.createSession()
    const d = h.draft('Hello', { codeDrawing: true, skills: ['exact-text'] })
    // The image model's settings don't count (they aren't used).
    d.image = { ...d.image, format: 'gif', background: 'transparent' }
    await h.chat.send(c.id, d)
    const a = reply(await h.idle(c.id))
    const b = posts(h)[0]
    const text = JSON.stringify(b.input)
    expect(text).toMatch(/Skill: code-art/)
    expect(text).toMatch(/Skill: exact-text/)
    expect(text).not.toMatch(/Skill: animated-gifs|Skill: transparent-cutouts|load_skill/)
    expect((b.tools as { name: string }[]).map((t) => t.name)).toEqual(['draw_svg'])
    expect(a.sent?.skills.filter((k) => k.how === 'auto').map((k) => k.name)).toEqual(['code-art'])
  })

  it('built-in image tool: the skill is read in step 1, the image made in step 2; max_tool_calls stays 1', async () => {
    await chatWithSkills('skills-native')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    const bodies = posts(h!)
    expect(bodies).toHaveLength(2)
    for (const b of bodies) {
      expect(b.max_tool_calls).toBe(1)
      expect(toolNames(b)).toEqual(expect.arrayContaining(['image_generation', 'load_skill']))
    }
    const ins = instructionsOf(bodies[0])
    expect(ins).toContain(READ_FIRST.native)
    expect(ins).toContain('- transparent-cutouts: ')
    expect(toolCards(a).find((t) => t.name === 'load_skill')).toMatchObject({
      status: 'done',
      summary: 'Transparent cutouts'
    })
    const img = images(a).find((i) => i.status === 'done')!
    const asset = h!.db.assets.get(img.assetId!)!
    expect(asset.sent).toMatchObject({ mode: 'chat', promptFrom: 'native', step: 1 })
    expect(asset.sent?.reply?.loaded).toEqual([
      expect.objectContaining({ name: 'transparent-cutouts', how: 'loaded', step: 0 })
    ])
    // The instructions and the skill's text are kept by their SHA.
    expect(await h!.chat.texts.get(asset.sent!.reply!.instructions)).toBe(ins)
    expect(await h!.chat.texts.get(asset.sent!.reply!.loaded![0].sha256)).toMatch(
      /^# Transparent cutouts/
    )
  })

  it('built-in image tool, read in the same step: recorded as the image’s own step', async () => {
    await chatWithSkills('skills-native-same')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a frog samestep skill:exact-text'))
    const a = reply(await h!.idle(s.id))
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.sent?.step).toBe(0)
    expect(asset.sent?.reply?.loaded?.[0]).toMatchObject({ name: 'exact-text', step: 0 })
  })

  it('the app’s image tools: an image call in the same step as load_skill is refused (free) and made next step', async () => {
    await chatWithSkills('skills-tools-same')
    const p = h!.chat.createProject('Cards', { defaults: { appImageTools: true } })
    const s = h!.chat.createSession(p.id)
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog samestep skill:exact-text', { appImageTools: true })
    )
    const a = reply(await h!.idle(s.id))
    const bodies = posts(h!)
    expect(toolNames(bodies[0])).not.toContain('image_generation')
    const cards = toolCards(a)
    expect(cards.find((t) => t.name === 'create_image' && t.status === 'refused')?.note).toMatch(
      /next step/
    )
    expect(cards.find((t) => t.name === 'create_image' && t.status === 'done')).toBeTruthy()
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
  })

  it('Direct mode sends exactly your text (apart from leading and trailing whitespace); skills never change it', async () => {
    await chatWithSkills('skills-direct')
    const s = h!.chat.createSession()
    const typed =
      '  \n A frog sticker,  exact   words\n\nline two: "quotes" & <tags> 100% — café ✓ #1 skill:exact-text \t\n'
    await h!.chat.send(
      s.id,
      h!.draft(typed, {
        mode: 'direct',
        skills: ['exact-text', 'print-and-merch'],
        image: { ...h!.draft('x').image, background: 'transparent' }
      })
    )
    const a = reply(await h!.idle(s.id))
    const gen = h!.fake.responses.bodies.find((b) => b.path === '/v1/images/generations')!
    expect(gen.body.prompt).toBe(typed.trim())
    expect(posts(h!)).toHaveLength(0)
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.sent).toMatchObject({ mode: 'direct', promptFrom: 'direct' })
    expect(asset.sent?.reply).toBeUndefined()
  })

  it('General mode: the skills in use only, no list and no load_skill', async () => {
    await chatWithSkills('skills-general')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Tell me about posters skill:exact-text', {
        mode: 'general',
        skills: ['exact-text']
      })
    )
    await h!.idle(s.id)
    const b = posts(h!)[0]
    expect(toolNames(b)).toEqual([])
    const ins = instructionsOf(b)
    expect(ins).toContain('Skill: exact-text\n# Exact text')
    expect(ins).toContain(NO_LIST_LINE)
    expect(ins).not.toContain(SKILLS_LIST_HEAD)
  })

  it('a turned-off skill can’t be read; the estimate counts the skills sent', async () => {
    await chatWithSkills('skills-off', ['transparent-cutouts'])
    const s = h!.chat.createSession()
    const without = await h!.chat.estimate(s.id, h!.draft('Make a frog'))
    const withPins = await h!.chat.estimate(
      s.id,
      h!.draft('Make a frog', { skills: ['exact-text', 'print-and-merch', 'precise-edits'] })
    )
    expect(withPins.cost.usd).toBeGreaterThan(without.cost.usd)
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    const card = toolCards(a).find((t) => t.name === 'load_skill')!
    expect(card.status).toBe('failed')
    expect(card.note).toMatch(/No enabled skill named "transparent-cutouts"/)
    expect(instructionsOf(posts(h!)[0])).not.toContain('transparent-cutouts')
  })

  it('file names: the project pattern, the chat model’s name, and the Name box winning; never overwriting', async () => {
    await chatWithSkills('skills-names')
    const p = h!.chat.createProject('Cards', {
      defaults: { appImageTools: true, namePattern: '{title}' }
    })
    const s = h!.chat.createSession(p.id)
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { appImageTools: true, fileName: 'frog card' })
    )
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { appImageTools: true, fileName: 'frog card' })
    )
    const ms = await h!.idle(s.id)
    const assets = ms
      .filter((m) => m.role === 'assistant')
      .flatMap((m) => images(m))
      .map((i) => h!.db.assets.get(i.assetId!)!)
    expect(assets.map((x) => x.name)).toEqual(['frog card', 'frog card'])
    expect(assets[0].sent?.name).toEqual({ value: 'frog card', from: 'box' })
    const files = await readdir(h!.library)
    expect(files.filter((f) => f.startsWith('frog card') && f.endsWith('.png')).sort()).toEqual([
      'frog card (2).png',
      'frog card.png'
    ])
    // The chat model's name (made safe) when the Name box is empty.
    await h!.chat.send(
      s.id,
      h!.draft('Make a toad name:../cards/toad_art.png', { appImageTools: true })
    )
    const after = await h!.idle(s.id)
    const toad = h!.db.assets.get(images(reply(after))[0].assetId!)!
    expect(toad.name).toBe('toad_art')
    expect(toad.sent?.name).toEqual({ value: 'toad_art', from: 'model' })
    expect(await readdir(h!.library)).toContain('toad_art.png')
    // The prompt is never changed by a name.
    const fnCall = ms.find((m) => m.role === 'user')!
    expect(fnCall.text).toBe('Make a frog')
  })
})

describe('what was sent, kept right', () => {
  it('the image’s step is kept on the reply, so it survives a restart', async () => {
    await chatWithSkills('skills-step-restart')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    expect(a.step).toBe(1)
    await h!.restart()
    const chat = h!.chat as unknown as {
      open(sid: string): Promise<unknown>
      sentFor(rt: unknown, id: string, from: string, name: null): { step?: number }
    }
    const rt = await chat.open(s.id)
    expect(chat.sentFor(rt, a.id, 'tool', null).step).toBe(1)
  })

  it('records exactly the skill text load_skill returned', async () => {
    const skills = await chatWithSkills('skills-exact-body')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    const chat = h!.chat as unknown as {
      open(sid: string): Promise<unknown>
      recordLoaded(
        rt: unknown,
        id: string,
        output: string,
        step: number,
        made: unknown[]
      ): Promise<void>
    }
    const rt = await chat.open(s.id)
    // The store's text changed since: what's recorded is what the tool returned.
    await chat.recordLoaded(rt, a.id, 'Skill "exact-text" (version 1.0):\nTHE TEXT SENT', 0, [])
    const after = reply(await h!.messages(s.id))
    const last = after.sent!.loaded!.at(-1)!
    expect(last.name).toBe('exact-text')
    expect(last.sha256).toBe(sha256('THE TEXT SENT'))
    expect(last.sha256).not.toBe(skills.get('exact-text')!.sha256)
  })

  it('the app’s image tool: the image records the call’s estimate and its cost', async () => {
    await chatWithSkills('skills-tool-cost')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a frog', { appImageTools: true }))
    const ms = await h!.idle(s.id)
    const a = reply(ms)
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.cost?.usd).toBeGreaterThan(0)
    const card = toolCards(a).find((t) => t.name === 'create_image')!
    expect(card.estimate?.usd).toBeGreaterThan(0)
    // The image tool's own estimate, not the whole message's.
    expect(asset.sent?.estimate?.usd).toBe(card.estimate?.usd)
    const user = ms.find((m) => m.id === a.replyTo)!
    expect(asset.sent?.estimate?.usd).not.toBe(user.estimate?.usd)
  })

  it('the built-in image tool: the image keeps the format it was asked for', async () => {
    await chatWithSkills('skills-native-format')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { image: { ...h!.draft('x').image, format: 'webp' } })
    )
    const a = reply(await h!.idle(s.id))
    expect(toolNames(posts(h!)[0])).toContain('image_generation')
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.options?.format).toBe('webp')
  })
})

describe('review 2 of PR #33', () => {
  it('a new skill is published without replacing a file that appeared after the check', async () => {
    const dir = await temp('skills-publish-new')
    const s = store(dir)
    await s.load()
    await mkdir(join(dir, 'skills', 'late'), { recursive: true })
    await writeFile(join(dir, 'skills', 'late', 'SKILL.md'), 'made by another program')
    // As if the file appeared between the check and the write.
    ;(s as unknown as { takenOnDisk: () => Promise<boolean> }).takenOnDisk = async () => false
    await expect(s.save({ name: 'late', description: 'd', body: 'b' }, 'new')).rejects.toThrow(
      /already/
    )
    expect(await readFile(join(dir, 'skills', 'late', 'SKILL.md'), 'utf8')).toBe(
      'made by another program'
    )
  })

  it('restore names stay valid when a long name is cut', async () => {
    const dir = await temp('skills-long-names')
    const s = store(dir)
    await s.load()
    const long = `${'a'.repeat(51)}-${'b'.repeat(12)}`
    expect(long).toHaveLength(64)
    await s.save({ name: long, description: 'd', body: 'b' }, 'new')
    const restored = await s.freeName(long)
    expect(restored).toBe(`${'a'.repeat(51)}-restored`)
    expect(nameProblem(restored)).toBeNull()
    const mine = copyName(`${'a'.repeat(55)}-${'b'.repeat(8)}`, () => false)
    expect(nameProblem(mine)).toBeNull()
  })

  it('the step of the call that made an image is kept, even when the reply moved on', async () => {
    await chatWithSkills('skills-job-step')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a frog skill:exact-text', { appImageTools: true }))
    const a = reply(await h!.idle(s.id))
    const call = toolCards(a).find((t) => t.name === 'create_image' && t.status === 'done')!
    const job = h!.jobs.forMessage(a.id).find((j) => j.key === call.key)!
    expect(job.step).toBe(1)
    expect(a.step).toBe(2)
    const img = images(a)[0]
    const bytes = await readFile(h!.db.assets.get(img.assetId!)!.path)
    await h!.restart()
    const chat = h!.chat as unknown as {
      open(sid: string): Promise<unknown>
      saveResults(
        sid: string,
        rt: unknown,
        id: string,
        callId: string,
        results: unknown[],
        meta: unknown
      ): Promise<{ ids: string[] }>
    }
    const rt = await chat.open(s.id)
    // Its results saved again after the restart (as a resumed call’s would be).
    const again = await chat.saveResults(
      s.id,
      rt,
      a.id,
      call.key,
      [{ kind: 'bytes', image: { bytes: new Uint8Array(bytes), mime: 'image/png' } }],
      { ref: { provider: 'openai', model: 'gpt-image-2.6-sunburst' }, prompt: 'p' }
    )
    expect(again.ids).toHaveLength(1)
    expect(h!.db.assets.get(again.ids[0])?.sent?.step).toBe(1)
  })

  it('a chat request with the built-in image tool keeps its format for recovery', async () => {
    await chatWithSkills('skills-job-format')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { image: { ...h!.draft('x').image, format: 'webp' } })
    )
    const a = reply(await h!.idle(s.id))
    const chatJob = h!.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
    expect(chatJob.format).toBe('webp')
    expect(chatJob.step).toBe(0)
  })
})

describe('backups of skills and texts', () => {
  it('only real skills/<name>/SKILL.md and texts/<sha256>.txt; never links or other files', async () => {
    const { dataFiles, allowedEntry } = await import('../src/main/services/backup')
    const dir = await temp('skills-backup')
    const outside = await temp('skills-backup-outside')
    await mkdir(join(dir, 'skills', 'good'), { recursive: true })
    await writeFile(join(dir, 'skills', 'good', 'SKILL.md'), 'x')
    await writeFile(join(dir, 'skills', 'good', 'notes.txt'), 'not a skill file')
    await writeFile(join(dir, 'skills', 'stray.txt'), 'stray')
    await mkdir(join(dir, 'skills', 'Bad Name'), { recursive: true })
    await writeFile(join(dir, 'skills', 'Bad Name', 'SKILL.md'), 'x')
    await writeFile(join(outside, 'SKILL.md'), 'secret')
    await writeFile(join(outside, 'secrets.json'), '{"key":"sk-xyz"}')
    const linked = await symlink(outside, join(dir, 'skills', 'linked'), 'junction').then(
      () => true,
      () => false
    )
    const sha = 'a'.repeat(64)
    await mkdir(join(dir, 'texts'), { recursive: true })
    await writeFile(join(dir, 'texts', `${sha}.txt`), 'kept')
    await writeFile(join(dir, 'texts', 'other.txt'), 'no')
    const names = (await dataFiles(dir)).map((f) => f.name).sort()
    expect(names).toEqual(['skills/good/SKILL.md', `texts/${sha}.txt`])
    if (linked) expect(names.some((n) => n.includes('linked'))).toBe(false)
    expect(allowedEntry('skills/good/SKILL.md')).toBe(true)
    expect(allowedEntry('skills/good/notes.txt')).toBe(false)
    expect(allowedEntry('skills/good/sub/SKILL.md')).toBe(false)
    expect(allowedEntry(`texts/${sha}.txt`)).toBe(true)
    expect(allowedEntry('texts/other.txt')).toBe(false)
  })

  it('a skills folder that is itself a link is never followed', async () => {
    const { dataFiles } = await import('../src/main/services/backup')
    const dir = await temp('skills-backup-top')
    const outside = await temp('skills-backup-top-outside')
    await mkdir(join(outside, 'good'), { recursive: true })
    await writeFile(join(outside, 'good', 'SKILL.md'), 'x')
    const linked = await symlink(outside, join(dir, 'skills'), 'junction').then(
      () => true,
      () => false
    )
    if (!linked) return
    expect((await dataFiles(dir)).map((f) => f.name)).toEqual([])
  })
})

describe('deleting your skill', () => {
  async function setup(name: string) {
    const { Database } = await import('../src/main/services/db')
    const { TrashService } = await import('../src/main/services/trash')
    const dir = await temp(name)
    const data = join(dir, 'data')
    const library = join(dir, 'library')
    await mkdir(library, { recursive: true })
    const db = new Database(data, [data, library])
    await db.load()
    const s = store(data)
    await s.load()
    const trash = new TrashService({
      path: join(data, 'trash.json'),
      roots: () => [data, library],
      db,
      libraryDir: () => library,
      skills: s
    })
    await trash.load()
    return { s, trash, data, library }
  }

  it('its SKILL.md moves into the Trash with the item, and back on restore', async () => {
    const { s, trash, data, library } = await setup('skills-trash-move')
    await s.save({ name: 'card-style', description: 'Cards.', body: '# Cards\n\nKeep it.' }, 'new')
    const text = await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')
    await expect(trash.trash('skill', 'exact-text')).rejects.toThrow(/can’t be deleted/)
    const item = await trash.trash('skill', 'card-style')
    expect(item.label).toBe('Skill “card-style”')
    expect(s.get('card-style')).toBeUndefined()
    expect(await readdir(join(data, 'skills'))).toEqual([])
    // The file itself is in the Trash (the same bytes), not deleted.
    expect(item.files).toHaveLength(1)
    expect(item.files[0].to.startsWith(join(library, '.trash'))).toBe(true)
    expect(await readFile(item.files[0].to, 'utf8')).toBe(text)
    const r = await trash.restore([item.id])
    expect(r.renamed).toEqual([])
    expect(await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')).toBe(text)
    expect(s.get('card-style')?.body).toBe('# Cards\n\nKeep it.')
    expect(trash.list()).toEqual([])
  })

  it('keeps the latest text: a file changed on disk since the app read it', async () => {
    const { s, trash, data } = await setup('skills-trash-latest')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Saved in the app' }, 'new')
    const file = join(data, 'skills', 'card-style', 'SKILL.md')
    const edited = skillFile({ name: 'card-style', description: 'Cards.', body: 'Edited by hand' })
    await writeFile(file, edited)
    const item = await trash.trash('skill', 'card-style')
    expect((item.entries[0].record as { text: string }).text).toBe(edited)
    await trash.restore([item.id])
    expect(await readFile(file, 'utf8')).toBe(edited)
    expect(s.get('card-style')?.body).toBe('Edited by hand')
  })

  it('the Trash’s copy wins over the record when they differ', async () => {
    const { s, trash, data } = await setup('skills-trash-copy-wins')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Record text' }, 'new')
    const item = await trash.trash('skill', 'card-style')
    const newer = skillFile({ name: 'card-style', description: 'Cards.', body: 'Newer copy' })
    await writeFile(item.files[0].to, newer)
    await trash.restore([item.id])
    expect(await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')).toBe(newer)
  })

  it('a Trash copy that isn’t a skill any more is never lost: the restore fails and keeps it', async () => {
    const { s, trash } = await setup('skills-trash-bad-copy')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Text' }, 'new')
    const item = await trash.trash('skill', 'card-style')
    await writeFile(item.files[0].to, 'not a skill any more')
    await expect(trash.restore([item.id])).rejects.toThrow()
    expect(await readFile(item.files[0].to, 'utf8')).toBe('not a skill any more')
    expect(trash.list().map((i) => i.id)).toEqual([item.id])
  })

  it('restores from its record when the Trash’s copy is gone (a backup without the library)', async () => {
    const { s, trash, data } = await setup('skills-trash-record')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Kept in the record' }, 'new')
    const item = await trash.trash('skill', 'card-style')
    await rm(item.files[0].to)
    await trash.restore([item.id])
    expect(s.get('card-style')?.body).toBe('Kept in the record')
    expect(await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')).toContain(
      'Kept in the record'
    )
    expect(trash.list()).toEqual([])
  })

  it('a restore that fails leaves the Trash as it was, and can be tried again', async () => {
    const { s, trash } = await setup('skills-trash-retry')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Old' }, 'new')
    const item = await trash.trash('skill', 'card-style')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'New' }, 'new')
    const real = s.restore.bind(s)
    let fail = true
    s.restore = async (r, name) => {
      if (fail) {
        fail = false
        throw new Error('disk full')
      }
      return real(r, name)
    }
    await expect(trash.restore([item.id])).rejects.toThrow(/disk full/)
    expect(trash.list().map((i) => i.id)).toEqual([item.id])
    expect(await readFile(item.files[0].to, 'utf8')).toContain('Old')
    const r = await trash.restore([item.id])
    expect(r.renamed).toHaveLength(1)
    expect(s.get('card-style-restored')?.body).toBe('Old')
    expect(trash.list()).toEqual([])
  })

  it('restored while its name is taken: it comes back as <name>-restored, and says so', async () => {
    const { s, trash, data } = await setup('skills-trash-clash')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'Old' }, 'new')
    const item = await trash.trash('skill', 'card-style')
    await s.save({ name: 'card-style', description: 'Cards.', body: 'New' }, 'new')
    const mine = await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')
    const r = await trash.restore([item.id])
    expect(r.renamed).toHaveLength(1)
    expect(s.get('card-style-restored')?.body).toBe('Old')
    expect(s.get('card-style')?.body).toBe('New')
    // The skill that has the name is untouched.
    expect(await readFile(join(data, 'skills', 'card-style', 'SKILL.md'), 'utf8')).toBe(mine)
  })
})
