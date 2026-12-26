import type { RenameEffect } from '../../src/shared/gallery'

/** How the in-memory window.studio starts (see stub-api.ts). */
export interface StubOptions {
  /** Start without a key (the first-run setup). */
  noKey?: boolean
  /** A code drawing in the "Cozy reading nook" chat (1.14.0); heavy: it isn't drawn live; moving: animated. */
  codeDrawing?: 'ok' | 'heavy' | 'moving' | 'unchecked'
  /**
   * Batch (Phase 15): a main folder and a job "Recipe test A" with 120
   * recipes, 6 of them done (see stub-batch.ts).
   */
  batchJob?: boolean
  /** File access (Phase 12a): two approved folders, Art and Notes, with sample files (stub-files.ts). */
  fileFolders?: boolean
  /** "Product photo" has a template (img-1 with mask-1; Phase 14c). */
  presetTemplate?: boolean
  /** “Cozy reading nook” has a video still being made in the background (Phase 9b). */
  clipCard?: boolean
  /**
   * “Cozy reading nook” ends with a reply still under way (picked up after a
   * restart) that carries this note (1.7.2: queued at OpenAI); the chat is busy.
   */
  queuedReply?: string
  onboarded?: boolean
  /** The main process is refreshing the models list at start; it ends after ~2 s. */
  startRefreshing?: boolean
  /**
   * The refresh at start ends (event) while the window's first models() call is
   * still on its way with the older "refreshing" snapshot.
   */
  raceRefresh?: boolean
  /** Deleting for good can't remove the files (e.g. open in another app): every item stays. */
  deleteFails?: boolean
  /** The fake second provider (Fakeco) is there too, as with `--fixtures --fake-providers`. */
  fakeProviders?: boolean
  /** A custom endpoint you saved, with a key ("My server", id custom-1), in the models list. */
  customProvider?: boolean
  /** Replies stream slowly (so messages can be queued behind them). */
  slowReplies?: boolean
  /** Extra generated images in the gallery (on top of the samples). */
  galleryImages?: number
  /** Renaming finds the file open in another app. */
  renameBusy?: boolean
  /** What renaming does (default: the file too). */
  renameEffect?: RenameEffect
  /** Checking what a rename does fails with this message. */
  renameEffectError?: string
  /** A rename is held until the test releases it (releaseRename in the rename tests). */
  renameHold?: boolean
  /** Settings → Phone & remote: how far Tailscale is (default: installed and signed in). */
  tailscale?: 'missing' | 'signed-out' | 'ready'
  /** Settings → Video & animation: ffmpeg set up already (default: not). */
  ffmpeg?: 'none' | 'ready'
  /** A global preset "Kit" that pins exact-text and brings img-3 for its style (Phase 14b). */
  presetKit?: boolean
  /** An older global preset "Frame" with a template (img-3, a saved mask): templates moved to 14c. */
  presetFrame?: boolean
  /** “Cozy reading nook” ends with a finished reply that made one image (img-2) (1.7.1). */
  oneImageReply?: boolean
  /** “Cozy reading nook” ends with a finished reply with this text (1.7.2). */
  replyText?: string
  /**
   * “Cozy reading nook” ends with a reply still under way whose two images
   * (layer-1, layer-2) are saved but have no cost yet, as while the app saves
   * a Google reply with several images (1.8.3); stub.finishLayers ends it.
   */
  layersReply?: boolean
}
