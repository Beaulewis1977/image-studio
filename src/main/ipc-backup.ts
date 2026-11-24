// Settings → Data: back up and import (Phase 8). The PC only: none of these
// are in the phone's allow-list. Files are picked in Windows' own dialogs
// here in the main process; the window never sends a path.

import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import type { BackupChoice, BackupDone } from '@shared/api'
import { handle } from './ipc-guard'
import { log } from './core/logger'
import { backupSize, createBackup, prepareImport, unpackBackup } from './services/backup'

export interface BackupDeps {
  dataDir: string
  libraryDir: () => string
  window: () => BrowserWindow | undefined
  fixtures: boolean
  /**
   * Stop new paid requests from starting (they're told `why`). False, and
   * nothing is stopped, when one is under way already.
   */
  freeze: (why: string) => boolean
  unfreeze: () => void
  /** Restart the app (after an import is ready). */
  relaunch: () => void
}

export function registerBackupIpc(d: BackupDeps): void {
  /** Backups you picked to import, by a one-time token (the window never holds the path). */
  const chosen = new Map<string, string>()

  handle('backup:size', () => backupSize(d.dataDir, d.libraryDir()))

  handle('backup:create', async (_e, includeLibrary: unknown): Promise<BackupDone | null> => {
    const day = new Date().toISOString().slice(0, 10)
    const win = d.window()
    const opts = {
      title: 'Back up Image Studio',
      defaultPath: join(app.getPath('documents'), `Image Studio backup ${day}.zip`),
      filters: [{ name: 'Image Studio backup', extensions: ['zip'] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    // Nothing paid runs while the files are read, so the records and the
    // images in the backup belong together (no image arrives in between).
    if (!d.freeze('A backup is being made. Send again when it’s done.'))
      throw new Error(
        'A paid request, a backup or an import is under way. Wait for it to finish, then try again.'
      )
    let made: Awaited<ReturnType<typeof createBackup>>
    try {
      made = await createBackup({
        dataDir: d.dataDir,
        libraryDir: d.libraryDir(),
        includeLibrary: includeLibrary === true,
        target: r.filePath,
        appVersion: app.getVersion()
      })
    } finally {
      d.unfreeze()
    }
    const { file, manifest } = made
    log.info(`Backed up ${manifest.files + manifest.libraryFiles} files`)
    return {
      name: basename(file),
      files: manifest.files + manifest.libraryFiles,
      bytes: manifest.bytes + manifest.libraryBytes
    }
  })

  handle('backup:chooseImport', async (): Promise<BackupChoice | null> => {
    const win = d.window()
    const opts = {
      title: 'Import an Image Studio backup',
      properties: ['openFile' as const],
      filters: [{ name: 'Image Studio backup', extensions: ['zip'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    const manifest = await unpackBackup(path, '', { manifestOnly: true })
    const token = randomUUID()
    chosen.clear()
    chosen.set(token, path)
    return { token, name: basename(path), manifest }
  })

  handle('backup:import', async (_e, token: unknown) => {
    const path = typeof token === 'string' ? chosen.get(token) : undefined
    if (!path) throw new Error('Pick the backup again.')
    // Never while a paid request is under way: the backup's records wouldn't
    // have its chat, and its result would have nowhere to go.
    // From here until the app restarts, no paid request can start (one being
    // submitted right now counts as under way).
    if (!d.freeze('A backup is being imported; the app is about to restart.'))
      throw new Error(
        'A paid request, a backup or an import is under way. Wait for it to finish, then try again.'
      )
    chosen.clear()
    const note = await prepareImport({
      zipPath: path,
      dataDir: d.dataDir,
      libraryDir: d.libraryDir()
    }).catch((err: unknown) => {
      d.unfreeze()
      throw err
    })
    log.info(
      `A backup is ready to import; the current data will be kept as ${basename(note.keepAs)}`
    )
    // The swap happens at the next start, before anything is opened.
    setTimeout(() => d.relaunch(), 300)
    return { keepAs: basename(note.keepAs) }
  })
}
