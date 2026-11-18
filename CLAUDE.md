# Image Studio: Build Spec

A Windows desktop app for generating and editing images (and later animated images) with OpenAI's API, organized like ChatGPT, Claude desktop or the Codex desktop app:
- **projects** that hold **chat sessions**;
- every image saved, browsable and reusable;
- usable from my phone over Tailscale.

Billing goes through my **OpenAI API key**, so image generation uses my monthly API credit, not my ChatGPT plan.

Repo: https://github.com/Beaulewis1977/image-studio · Platform: **Windows 10/11** · Owner: Beau Lewis

---

## Hard rules

1. **Never delete my files without asking.**
   - Deleting a session, project or image moves it to the app's **Trash**, which I can restore from.
   - Emptying the Trash, or deleting permanently, always asks first.
   - Nothing outside the app's own data folders is ever deleted.
2. **API keys** are stored with Electron `safeStorage` (async API).
   - Never in plain text, never logged.
   - Never sent to the phone or anywhere except OpenAI.
   - Shown masked in the UI.
3. **Network:** only `https://api.openai.com`, plus the opt-in local phone companion (localhost or my Tailscale tailnet only).
   - No telemetry and no other services.
   - No runtime downloads, except an explicitly approved one-time download such as ffmpeg (see Phase 7).
4. **Spending safety:**
   - Show the estimated cost before anything expensive (high quality, many images, animations).
   - Enforce my budget limits (see Billing & budget).
   - **Tests and fixtures mode never call the real API.**
5. **No native Node modules**, so `npm install` works on Windows without build tools. Use pure JS or WASM, e.g. `sql.js` if a database is needed, or JSON/NDJSON files written atomically.
6. **Git workflow:**
   - One feature per branch, a PR into `main`, and the agent never merges or pushes to `main`.
   - GitHub Actions and checks are allowed (approved 2026-11-17). `.github/workflows/ci.yml` runs the checks on every PR into `main`; keep them passing and up to date.
   - Releases are built locally with `npm run dist` and published with `gh release create`.
7. **Use the latest stable versions** of dependencies (check with `npm view <pkg> version`, no betas), pinned exactly.
8. **Never invent API details.** Check OpenAI's current API docs and the models list for:
   - endpoints, parameters, model names and limits;
   - prices, and which products the monthly API credit covers.

   Design for models and options changing: read the available models from the API where possible.

---

## Reuse from my Claude Session Dashboard (read-only reference)

My other app, built with the same stack and rules, is at **`C:\Users\kngpnn\claude-session-daschboard`** (note the spelling). Its repo is https://github.com/Beaulewis1977/claude-session-dashboard (MIT, same author).

- **Read it, never change it.**
  - Don't edit, commit, build or run anything in that folder.
  - Don't run `npm install`, git commands or tests there; reading files only.
  - Never read its app data or any credentials.
- **Reuse proven pieces** by copying and adapting code into this repo (keep the MIT notice in the copied files' headers or THIRD_PARTY_NOTICES):
  - Electron/electron-vite setup, build config (pack only `out/main`, `out/preload`, `out/renderer`, plus the asar check), `npm run dist` and the release flow;
  - atomic file writes, `safeStorage` (async) key storage, the network allow-list pattern;
  - app shell pieces: sidebar, command palette, Back/Forward navigation history, themes, toasts, shortcuts sheet;
  - the **Settings page**: sidebar menu mode, settings registry, search, scroll-spy, changed/reset, status dots;
  - the **phone companion**: Tailscale wizard, `tailscale serve`, pairing and tokens, the phone web app (PWA) setup, Web Push with minimal payloads, read-only mode, confirm-on-PC;
  - fixtures mode with fake paths and screenshot capture with the "no real username/path" check;
  - test setup: Vitest and Playwright config, temp-folder cleanup, timing fixes.
- **Before copying, check what that code depends on,** and simplify. Image Studio doesn't need sessions scanning, Claude/Codex providers, usage logs, hooks or git links.
- **In each phase plan, list what you'll reuse from the dashboard and what's new.**

---

## Stack

- Electron + TypeScript + Vite (electron-vite) + React.
- Tailwind CSS + shadcn/ui (Radix) + lucide-react icons.
- Virtualized lists for long chats and large galleries.
- Vitest for unit tests, Playwright for browser/UI tests.
- electron-builder: an NSIS installer and a portable exe.
- Data folder: `%APPDATA%\ImageStudio\`.
- Image library folder, configurable: default `Pictures\Image Studio\`.

---

## How image generation works

Make it feel like generating images in ChatGPT.

- **Chat mode (default).** Use OpenAI's **Responses API with its image-generation tool**.
  - A GPT chat model talks with me, decides when to create or edit an image, improves my prompt, and keeps the conversation's context. So follow-ups like "make the sky darker", "same character, now at night" or "remove the text" edit the right image.
  - Stream the text replies.
  - Show partial image previews while generating, if the API supports them.
- **Direct mode** (a toggle per message or per session). Send my exact prompt to the Images API with no rewriting, for full control.
- **Edits:**
  - edit any image in the session or gallery;
  - upload or paste reference images;
  - **mask editing**: paint the area to change, with a brush, eraser and an adjustable size;
  - variations;
  - transparent backgrounds.
- **Options per message:** model, size/aspect ratio, quality, number of images, output format, background, and any other option the current API offers. These come from session → project → global defaults.
- **Model selectors:**
  - **Image model** in the composer (per message), in project defaults and in Settings → Generation defaults. Default: `gpt-image-2.6-sunburst` (best quality). Offer every image model `/v1/models` lists that the capability map knows (e.g. 2.6 Flare for fast, the 2.5 versions), with a warning and the shutdown date for models being retired. Hide or disable options a model doesn't support.
  - **Chat model** in the composer, project defaults and Settings → Chat model. Default: `gpt-6.2-sol`; `gpt-6.2-astra` and the other available chat models selectable. Show reasoning effort only with the values each model allows.
  - Show the selected models and the estimated cost next to Send, and record the models used on every message and image.
- **Revised prompt.** When the model rewrote my prompt, show the prompt actually used and let me copy it.
- **Results:** each image is an asset with:
  - full-quality file, prompt, revised prompt, model, options, cost and time;
  - source session and message;
  - parent image, if it's an edit;
  - a version history (lineage) shown as a small tree.
- **Retry and errors:** clear messages for safety refusals, rate limits, insufficient credit or quota, and network errors. Retrying never double-charges silently.

---

## Organization (modeled on ChatGPT / Claude desktop / Codex desktop)

**Projects:**
- Named folders of sessions, each with an optional description, color and icon.
- **Project instructions:** style, brand or character notes added to every request.
- **Default options**, and **reference images** that are always attached or available.
- Rename, pin, archive, reorder, and drag sessions between projects.

**Sessions (chats):**
- Create (`Ctrl+N`), rename (auto-title from the first prompt, editable), pin, archive, duplicate/branch from any message, move to a project, Trash.
- Search by title and content.
- Sorted by last activity, with pinned sessions on top.

**Sidebar:** Projects (expandable) → sessions; Pinned; Recent; Archived; Trash; Gallery; Settings. It's collapsible and resizable.

**Command palette** (`Ctrl+K`): jump to any session, project or image, and run any action.

---

## Chat screen

- **Header:** session title (inline rename), project chip, cost so far for this session, and a ⋯ menu.
- **Messages:** my messages and the assistant's replies with Markdown, plus image cards.
- **Image card actions:** open full size (zoom, pan, compare), edit, mask edit, variations, regenerate, use as reference, favorite, tags, rename, download, copy image, copy prompt, open in folder, show lineage.
- **Composer:**
  - multiline input;
  - attach, drag-drop or paste images;
  - an options popover (model, size, quality, count, format, background, Chat/Direct mode, style preset);
  - an estimated cost shown before sending;
  - Send (`Ctrl+Enter`) and Stop.
- **Style presets:** saved prompt snippets and option sets (e.g. "Product photo", "Pixel art", "Brand style"). Global or per project.
- **Branch from any message**, to explore alternatives without losing the original.

---

## Gallery

- A grid of every image (virtualized), with size slider, filters (project, session, date, model, favorites, tags, size, has edits) and search across prompts, names and tags.
- **Collections and tags**, favorites and ratings.
- **Detail panel:** full metadata, lineage tree, the session it came from (click to open), cost.
- **Compare** two to four images side by side.
- **Bulk:** select many images to tag, move to a collection, export, or move to Trash.
- **Files:**
  - images are saved to the library folder automatically, with a configurable name pattern (e.g. `{project}/{date}_{title}_{n}.png`);
  - renaming in the app renames the file;
  - "Open in folder" and "Export" (copies, with optional metadata in a sidecar JSON or embedded PNG text).
  - Never overwrite: on a name clash, add a suffix.

---

## Billing & budget

- **Costs:** compute every request's cost from the API's usage data and the current price table.
  - The price table is bundled, dated, editable and comes with a source link.
  - Chat-model tokens and image costs are shown separately.
  - Show the cost per image, message, session, project, day and month.
- **Monthly API credit:**
  - My plan includes a monthly API credit. It renews each billing period, doesn't roll over, and the first period may be prorated.
  - In Settings I enter the current balance and the renewal day.
  - Show remaining credit, spend this period, burn rate and "lasts until renewal?".
  - Optionally, with an **OpenAI Admin API key**, pull actual spend from the official Costs API (read-only) for accuracy, plus a "Match my balance" correction from the Billing page.
  - There's no official API for the remaining balance, so don't scrape the website.
- **Budget guard:**
  - Settings: a monthly budget, a per-request warning threshold, and a hard stop option.
  - Warn at 75% and 90%. Above the hard limit, block generation unless I confirm.
  - The phone can't override a hard stop.
- **What the credit covers:** show which products count against the monthly API credit (per OpenAI's terms; images are covered). If a feature isn't covered, label it **"billed to card"** and confirm before running.

---

## Phone companion (opt-in, same safety model as my session dashboard)

- **Off by default.**
  - Binds to `127.0.0.1` only.
  - Published to my **Tailscale** tailnet with `tailscale serve` (HTTPS, tailnet only; never Funnel, never open router ports).
  - Optional home-Wi-Fi mode, with my confirmation.
- **Pairing:** QR code with a one-time code, a token per device (only its hash is stored), revoke, and expiry after 30 days of inactivity.
- **A PWA with the same design:**
  - browse projects, sessions and the gallery;
  - chat and generate (with the budget guard and cost preview), edit with references (mask editing if feasible on touch);
  - favorite, rename, tag, download or share images to the phone.
- **Push notification** when a generation finishes, opt-in. Minimal payload: no prompts or image content in the push; the details load over Tailscale.
- **Keys never leave the PC.** All API calls are made by the PC.
- A **setup wizard** in Settings (detect Tailscale, sign-in, phone app QR codes, pairing), like my session dashboard.

---

## Animated images (Phase 7; OpenAI's video API is gone)

- **No video generation.** OpenAI shut down the Sora 2 models and the Videos API (`/v1/videos`) on **September 24, 2026**, with no replacement (checked 2026-11-17: developers.openai.com/api/docs/guides/video-generation and the deprecations page). The app doesn't generate video; Settings → Video & animation says so.
- **Animated GIF output from the image models:**
  - GPT-Image 2.5 / 2.6 (Sunburst and Flare) take `output_format: "gif"` on `/v1/images/generations` and `/v1/images/edits`, with `frame_count` (2–16) and `frame_duration_ms` (20–2000);
  - it may need preview access on the account; no streaming, partial images or mask with GIF;
  - check the current docs again before building (details may have changed).
- **Local conversion with ffmpeg:**
  - turn a GIF (or a sequence of generated frames) into **GIF / animated WebP / MP4**;
  - ffmpeg is a bundled binary or a one-time approved download, not a Node native module;
  - options for trim, fps, size and loop.
- Decide the details when Phase 7 starts (plan first, as always).
- If OpenAI adds a video API again, research it first (models, prices, whether the monthly API credit covers it) and label anything not covered **"billed to card"**.

---

## Settings (one scrolling page, like my session dashboard)

- **Layout:** while Settings is open, the sidebar becomes a settings menu.
- **Navigation:** sections with sub-items, scroll-spy, sticky headers, foldable sections, ↑ Top.
- **Search** that filters as I type.
- **"Changed" markers** with per-setting and per-section reset (with Undo; keys and pairings never reset).
- **Amber status dots** for things that need attention.
- **Sections:**
  - **General:** theme, startup, language.
  - **OpenAI account:** API key(s), Admin key (optional), test connection, models available.
  - **Generation defaults:** model, size, quality, count, format, background, Chat/Direct mode, streaming/partials.
  - **Chat model:** model, reasoning effort if supported, system instructions.
  - **Style presets.**
  - **Billing & budget:** credit balance, renewal day, budget, warning thresholds, hard stop, price table.
  - **Library & files:** library folder, file name pattern, metadata export, auto-save.
  - **Gallery:** default view and size.
  - **Phone & remote:** the wizard, paired devices, push, read-only mode, confirm on PC.
  - **Video & animation:** says video generation isn't available (OpenAI shut it down); animated-image options in Phase 7.
  - **Data:** backup/export and import, Trash retention (never auto-empty unless I enable it), storage usage.
  - **Advanced:** logs, cache, about.
- `Ctrl+,` opens Settings.

---

## UI / UX quality (high priority)

- A modern, calm, polished look on the level of ChatGPT desktop, Claude desktop and Linear. Light and dark themes, an accessible keyboard flow, and smooth (short) animations that respect reduce-motion.
- Fast with thousands of images: virtualized grids, thumbnails generated and cached locally, lazy-loaded full-size images.
- Friendly empty states. For example, a first run with no key gets a 3-step setup.
- Back/Forward navigation: buttons, `Alt+←/→` and the mouse side buttons.
- A keyboard shortcuts sheet on `?`.

---

## Testing

- **A fake OpenAI server** (local mock) for tests and `npm run dev -- --fixtures`. Sample sessions, images and costs make every screen look real **without spending anything**. Fixtures mode shows fake paths and names only.
- **Unit tests** for:
  - cost math, budget guard, credit period math (month boundaries, proration, time zones);
  - file naming and never-overwrite;
  - the Trash;
  - lineage;
  - key storage (no plain text);
  - the network allow-list;
  - phone pairing and auth.
- **Playwright** browser tests for the chat, gallery, settings and phone screens. They clean up their own temp folders.
- Screenshots for docs: fixtures mode only, never real data.

---

## Phases (one PR each; plan first, then wait for my OK before building)

1. **Foundation:**
   - project setup, app shell (sidebar, routing, Back/Forward, command palette, themes);
   - data storage, Trash;
   - OpenAI key setup, connection test and models list;
   - fake API server and fixtures mode;
   - Settings page framework.
2. **Chat sessions & image generation:**
   - sessions (create, rename, pin, archive, branch, search);
   - Chat mode via the Responses API image tool with streaming;
   - Direct mode;
   - image cards, auto-save to the library, costs per message and session.
3. **Edits & references:** reference images (attach, paste, drag), edit an existing image, mask editor, variations, transparent backgrounds, lineage.
4. **Gallery & files:** grid, filters, search, collections, tags, favorites, compare, bulk actions, rename and export, metadata.
5. **Projects, presets, billing & budget:**
   - projects (instructions, defaults, references, drag sessions);
   - style presets;
   - monthly credit tracking, optional Admin Costs API, budget guard.
6. **Phone companion:** the Tailscale wizard, pairing, PWA, generation from the phone with the budget guard, push on completion.
7. **Animated images:** GIF output from the image models, and local ffmpeg conversion to GIF / animated WebP / MP4 (details decided when the phase starts).
8. **Polish & release 1.0:**
   - README with a table of contents and every feature (screenshots from fixtures);
   - performance pass (measure on a large library);
   - cleanup;
   - `npm run dist`, install, and the GitHub Release.
