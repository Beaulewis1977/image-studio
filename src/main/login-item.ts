// "Open when I sign in to Windows" (Settings → General, Phase 8; off by
// default). Windows starts the app from its own per-user startup list
// (Electron's login item: the current user's Run key). Only the installed or
// portable app: never `npm run dev` (that would register electron.exe) or
// fixtures mode.

export interface LoginItem {
  openAtLogin: boolean
  /** The exe Windows starts: the portable exe itself, not its unpacked copy. */
  path: string
}

export function loginItem(open: boolean, execPath: string, env: NodeJS.ProcessEnv): LoginItem {
  return { openAtLogin: open, path: env.PORTABLE_EXECUTABLE_FILE || execPath }
}

/** Whether the app may change Windows' startup list in this run. */
export function managesLoginItem(packaged: boolean, fixtures: boolean, platform: string): boolean {
  return packaged && !fixtures && platform === 'win32'
}
