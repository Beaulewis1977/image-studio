// The skill store (Phase 14a): the built-in image skills (from the build) and
// your own (%APPDATA%\ImageStudio\skills\<name>\SKILL.md, written by the app
// from Settings → Skills, atomically). Turned-off skills are in Settings
// (skills.off). Nothing here runs a skill, follows a link or reads any other
// file: a skill is its SKILL.md text (CLAUDE.md hard rule 10).

import { lstat, mkdir, readdir, readFile, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  copyName,
  inputProblem,
  nameProblem,
  parseSkill,
  SKILL_FILE_MAX,
  skillFile,
  skillTitle,
  type ParsedSkill,
  type SkillInfo,
  type SkillInput,
  type SkillProblem,
  type SkillsList
} from '@shared/skills'
import type { SkillRecord } from '@shared/entities'
import { writeFileAtomic } from '../core/json-store'
import { writeNewFile } from '../core/file-moves'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import { BUILTIN_SKILL_FILES } from './builtin'
import { sha256 } from './texts'

export const SKILLS_DIR = 'skills'

interface Entry {
  parsed: ParsedSkill
  text: string
  sha256: string
}

export interface SkillStoreDeps {
  dataDir: string
  /** Settings → Skills: the names turned off. */
  off(): readonly string[]
  /** Turn a skill on or off (saved in Settings; 1.9.2: resolves once it's saved). */
  setOff(off: string[]): void | Promise<unknown>
  /** Built-in skills' SKILL.md texts (tests may give others). */
  builtins?: ReadonlyMap<string, string>
}

function entry(text: string, folder: string): Entry | string {
  const r = parseSkill(text, folder)
  return r.ok ? { parsed: r.skill, text, sha256: sha256(r.skill.body) } : r.problem
}

export class SkillStore {
  private readonly builtin = new Map<string, Entry>()
  private mine = new Map<string, Entry>()
  private problems: SkillProblem[] = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: SkillStoreDeps) {
    for (const [name, text] of d.builtins ?? BUILTIN_SKILL_FILES) {
      const e = entry(text, name)
      if (typeof e === 'string') log.error(`Built-in skill ${name} can’t be used: ${e}`)
      else this.builtin.set(name, e)
    }
  }

  private dir(): string {
    return join(this.d.dataDir, SKILLS_DIR)
  }

  /** Where a skill of yours is (or would be): skills\<name>\SKILL.md in the data folder. */
  fileOf(name: string): string {
    return join(this.dir(), name, 'SKILL.md')
  }

  private file(name: string): string {
    return this.fileOf(name)
  }

  /** A new skill's folder and file: both made new (an existing one is never written over). */
  private async writeNew(name: string, text: string): Promise<void> {
    await assertRealInside(this.file(name), [this.d.dataDir])
    await mkdir(this.dir(), { recursive: true })
    try {
      await mkdir(join(this.dir(), name))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error('You already have a skill (or a folder) with this name.', {
          cause: err
        })
      throw err
    }
    try {
      await writeNewFile(this.file(name), new TextEncoder().encode(text))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error('You already have a skill (or a folder) with this name.', {
          cause: err
        })
      throw err
    }
  }

  /** A name is taken: a skill has it, or its folder (or anything with its name) is in skills\. */
  private async takenOnDisk(name: string): Promise<boolean> {
    if (this.taken(name)) return true
    return !!(await lstat(join(this.dir(), name)).catch(() => null))
  }

  /**
   * A free name for a skill restored from the Trash: its own, else
   * <name>-restored, <name>-restored-2… (never one that's taken, on disk too).
   */
  async freeName(name: string): Promise<string> {
    if (!(await this.takenOnDisk(name))) return name
    const base = `${name.slice(0, 64 - '-restored-99'.length).replace(/-+$/, '')}-restored`
    if (!(await this.takenOnDisk(base))) return base
    for (let i = 2; i < 100; i++)
      if (!(await this.takenOnDisk(`${base}-${i}`))) return `${base}-${i}`
    throw new Error('No free name for the restored skill.')
  }

  /** One change at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** Read your skills from the data folder (at start, and when Settings → Skills opens). */
  load(): Promise<void> {
    return this.serial(async () => {
      const mine = new Map<string, Entry>()
      const problems: SkillProblem[] = []
      const names = await readdir(this.dir()).catch(() => [] as string[])
      for (const name of names.sort()) {
        if (name.startsWith('.')) continue
        const bad = (problem: string): void => {
          problems.push({ name, problem })
        }
        if (nameProblem(name)) {
          bad('The folder’s name isn’t a skill name.')
          continue
        }
        if (this.builtin.has(name)) {
          bad('A built-in skill has this name.')
          continue
        }
        const path = this.file(name)
        // Only a real file in a real folder inside the data folder: no links.
        const dst = await lstat(join(this.dir(), name)).catch(() => null)
        const st = await lstat(path).catch(() => null)
        if (!dst?.isDirectory() || dst.isSymbolicLink()) continue
        if (!st) {
          bad('There’s no SKILL.md in its folder.')
          continue
        }
        if (!st.isFile() || st.isSymbolicLink()) {
          bad('Its SKILL.md isn’t a plain file.')
          continue
        }
        if (st.size > SKILL_FILE_MAX) {
          bad('Its SKILL.md is too large (72 KB at most).')
          continue
        }
        try {
          await assertRealInside(path, [this.d.dataDir])
          const e = entry(await readFile(path, 'utf8'), name)
          if (typeof e === 'string') bad(e)
          else mine.set(name, e)
        } catch (err) {
          bad((err as Error).message)
        }
      }
      this.mine = mine
      this.problems = problems
    })
  }

  private info(name: string, e: Entry, builtin: boolean, off: ReadonlySet<string>): SkillInfo {
    return {
      name,
      description: e.parsed.description,
      ...(e.parsed.version ? { version: e.parsed.version } : {}),
      title: skillTitle(name, e.parsed.body),
      body: e.parsed.body,
      builtin,
      enabled: !off.has(name),
      sha256: e.sha256
    }
  }

  /** Every skill (built-in first, then yours), and your skills that can't be used. */
  list(): SkillsList {
    const off = new Set(this.d.off())
    return {
      skills: [
        ...[...this.builtin].map(([n, e]) => this.info(n, e, true, off)),
        ...[...this.mine].map(([n, e]) => this.info(n, e, false, off))
      ],
      problems: [...this.problems]
    }
  }

  /** A skill by its exact name (on or off). */
  get(name: string): SkillInfo | undefined {
    const off = new Set(this.d.off())
    const b = this.builtin.get(name)
    if (b) return this.info(name, b, true, off)
    const m = this.mine.get(name)
    return m ? this.info(name, m, false, off) : undefined
  }

  /** An enabled skill by its exact name. */
  enabled(name: string): SkillInfo | undefined {
    const s = this.get(name)
    return s?.enabled ? s : undefined
  }

  /** The enabled skills' names, in the order they're listed. */
  enabledNames(): string[] {
    return this.list()
      .skills.filter((s) => s.enabled)
      .map((s) => s.name)
  }

  private taken(name: string): boolean {
    return this.builtin.has(name) || this.mine.has(name)
  }

  /** Save one of your skills (new, or an edit of yours: the name stays). */
  save(input: SkillInput, mode: 'new' | 'edit'): Promise<SkillInfo> {
    return this.serial(async () => {
      const s: SkillInput = {
        name: input.name.trim(),
        description: input.description.trim(),
        ...(input.version?.trim() ? { version: input.version.trim() } : {}),
        body: input.body.trim()
      }
      const p = inputProblem(s)
      if (p) throw new Error(p)
      if (this.builtin.has(s.name))
        throw new Error('A built-in skill has this name: pick another (or duplicate it to edit).')
      // Never over anything: a new skill needs a name no skill, folder or file has.
      if (mode === 'new' && (await this.takenOnDisk(s.name)))
        throw new Error('You already have a skill (or a folder) with this name.')
      if (mode === 'edit' && !this.mine.has(s.name)) throw new Error('That skill no longer exists.')
      // An edit writes only into the skill's own file (a real file, still there).
      if (mode === 'edit') {
        const st = await lstat(this.file(s.name)).catch(() => null)
        if (!st?.isFile() || st.isSymbolicLink())
          throw new Error('That skill’s file isn’t there any more.')
      }
      const text = skillFile(s, 'You')
      const e = entry(text, s.name)
      // The written file must read back the same (never saved half-way).
      if (typeof e === 'string') throw new Error(e)
      // A new skill is published without ever replacing anything: its folder
      // is made new, and its file claimed new (writeNewFile never renames over
      // or removes a file). An edit replaces only its own file, atomically.
      if (mode === 'new') await this.writeNew(s.name, text)
      else await writeFileAtomic(this.file(s.name), text, [this.d.dataDir])
      this.mine.set(s.name, e)
      this.problems = this.problems.filter((x) => x.name !== s.name)
      return this.info(s.name, e, false, new Set(this.d.off()))
    })
  }

  /** Turn a skill on or off (resolves once it's saved). */
  async setEnabled(name: string, on: boolean): Promise<void> {
    if (!this.taken(name)) throw new Error('That skill no longer exists.')
    const off = new Set(this.d.off())
    if (on) off.delete(name)
    else off.add(name)
    await this.d.setOff([...off])
  }

  /** A copy of any skill as yours (`<name>-mine`); a built-in is turned off. */
  async duplicate(name: string): Promise<SkillInfo> {
    const src = this.get(name)
    if (!src) throw new Error('That skill no longer exists.')
    const copy = copyName(name, (n) => this.taken(n))
    const made = await this.save(
      {
        name: copy,
        description: src.description,
        ...(src.version ? { version: src.version } : {}),
        body: src.body
      },
      'new'
    )
    if (src.builtin) await this.setEnabled(name, false)
    return made
  }

  /** Your skill as a Trash record (its whole SKILL.md, so it can come back). */
  record(name: string): SkillRecord {
    const m = this.mine.get(name)
    if (!m)
      throw new Error(
        this.builtin.has(name)
          ? 'Built-in skills can’t be deleted.'
          : 'That skill no longer exists.'
      )
    return { id: name, name, text: m.text }
  }

  /**
   * Your skill went to the Trash (its SKILL.md was moved there with it): no
   * longer used. Its folder goes only if it's empty.
   */
  forget(name: string): void {
    this.mine.delete(name)
  }

  /** After a move to the Trash: the skill's folder, only if it's empty. */
  async dropEmptyFolder(name: string): Promise<void> {
    await rmdir(join(this.dir(), name)).catch(() => undefined)
  }

  /**
   * A skill is back from the Trash: written new from its record (the whole
   * text, which every backup holds) under `name`, a free name from freeName
   * (its front matter says that name). Never over anything: its folder and file
   * are made new. A file already there with this very text (a restore that
   * stopped after writing it) is taken as it is. Returns the name it has.
   */
  restore(r: SkillRecord, name = r.name): Promise<string> {
    return this.serial(async () => {
      const p = parseSkill(r.text, r.name)
      if (!p.ok) throw new Error(p.problem)
      const text =
        name === r.name
          ? r.text
          : skillFile(
              {
                name,
                description: p.skill.description,
                ...(p.skill.version ? { version: p.skill.version } : {}),
                body: p.skill.body
              },
              'You'
            )
      const path = this.file(name)
      const st = await lstat(path).catch(() => null)
      if (st) {
        if (!st.isFile() || st.isSymbolicLink())
          throw new Error('The restored skill’s file isn’t a plain file.')
        // Anything else is never written over.
        if ((await readFile(path, 'utf8')) !== text)
          throw new Error(`There’s already a skill file at ${name}.`)
      } else await this.writeNew(name, text)
      const e = entry(text, name)
      if (typeof e === 'string') throw new Error(e)
      this.mine.set(name, e)
      return name
    })
  }

  has(name: string): boolean {
    return this.taken(name)
  }
}
