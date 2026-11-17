/** How the in-memory window.studio starts (see stub-api.ts). */
export interface StubOptions {
  /** Start without a key (the first-run setup). */
  noKey?: boolean
  onboarded?: boolean
  /** The main process is refreshing the models list at start; it ends after ~2 s. */
  startRefreshing?: boolean
}
