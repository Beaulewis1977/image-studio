# Image Studio: Build Spec

A Windows desktop app for generating and editing images (and later animated images and video) and for general AI chat, organized like ChatGPT, Claude desktop or the Codex desktop app:
- **projects** that hold **chat sessions**;
- every image saved, browsable and reusable;
- **more than one AI provider**: OpenAI and Google Gemini, each with its own API key, behind one provider interface (see Providers);
- usable from my phone over Tailscale.

Billing goes through my **API keys**: OpenAI first, Gemini from Phase 9. So OpenAI image generation uses my monthly OpenAI API credit, not my ChatGPT plan. Using my ChatGPT and Gemini subscriptions gets researched in Phase 12 and is built only if the providers' terms allow it. API keys stay the main path.

Repo: https://github.com/Beaulewis1977/image-studio · Platform: **Windows 10/11** · Owner: Beau Lewis

---

## Hard rules

1. **Never delete my files without asking.**
   - Deleting a session, project or image moves it to the app's **Trash**, which I can restore from.
   - Emptying the Trash, or deleting permanently, always asks first.
   - Nothing outside the app's own data folders is ever deleted.
2. **API keys** (one or more per provider) are stored with Electron `safeStorage` (async API).
   - Never in plain text, never logged.
   - Never sent to the phone, or anywhere except that key's own provider.
   - Shown masked in the UI.
3. **Network:** only these, plus the opt-in local phone companion (localhost or my Tailscale tailnet only):
   - `https://api.openai.com`;
   - from Phase 9, the Gemini API (`https://generativelanguage.googleapis.com`). Check Google's docs for the exact hosts, including where generated videos download from, and add only those to the allow-list.
   - No telemetry and no other services.
   - No runtime downloads, except an explicitly approved one-time download such as ffmpeg (see Phase 7).
   - Official provider CLIs (Phase 12, only if allowed) run as separate programs with their own connections. The app never reads, copies or reuses their sign-in tokens.
4. **Spending safety:**
   - Show the estimated cost before anything expensive (high quality, many images, animations, any video).
   - Enforce my budget limits, per provider and overall (see Billing & budget).
   - **Tests and fixtures mode never call a real provider API.**
5. **No native Node modules**, so `npm install` works on Windows without build tools. Use pure JS or WASM, e.g. `sql.js` if a database is needed, or JSON/NDJSON files written atomically.
6. **Git workflow:**
   - One feature per branch, a PR into `main`, and the agent never merges or pushes to `main`.
   - GitHub Actions and checks are allowed (approved 2026-11-17). `.github/workflows/ci.yml` runs the checks on every PR into `main`; keep them passing and up to date.
   - Releases are built locally with `npm run dist` and published with `gh release create`.
7. **Use the latest stable versions** of dependencies (check with `npm view <pkg> version`, no betas), pinned exactly.
8. **Never invent API details.** Check each provider's current API docs and models list (OpenAI's, and Google's Gemini API docs) for:
   - endpoints, parameters, model names, limits and retirement dates;
   - prices, and which products each credit covers.

   Design for models and options changing: read the available models from each provider's API where possible.
9. **PC file access (Phase 11):**
   - The AI may only search and read files inside folders I've approved in Settings → File access. It's read-only by default.
   - Every file access is shown in the chat.
   - Before any file content goes to a provider, I see a preview of exactly what will be sent and can cancel.
   - Writing is allowed only into the app's own output folder, and only after I confirm each write. The AI never deletes, overwrites, moves or renames my files.
   - Block anything outside the approved folders, including via `..`, symlinks, junctions and shortcuts. Never read key or credential files, or the app's own data folder.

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
  - the **provider refactor** as a pattern for Image Studio's provider interface (the structure, not its Claude/Codex code);
  - the **phone companion**: Tailscale wizard, `tailscale serve`, pairing and tokens, the phone web app (PWA) setup, Web Push with minimal payloads, read-only mode, confirm-on-PC;
  - fixtures mode with fake paths and screenshot capture with the "no real username/path" check;
  - test setup: Vitest and Playwright config, temp-folder cleanup, timing fixes;
  - for Phase 12 only: how it runs `claude -p` in the background, as a pattern.
- **Before copying, check what that code depends on,** and simplify. Image Studio doesn't need sessions scanning, usage logs, hooks or git links.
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

## Providers (interface designed in Phase 2; Gemini added in Phase 9)

- **One provider interface.** OpenAI is the first implementation. Gemini must plug in later without rewriting chat, sessions, the gallery, billing or the phone companion. No OpenAI-specific types outside the OpenAI provider.
- **Each provider supplies:**
  - **auth:** its key(s) and a connection test;
  - **models:** read from the provider's API where possible, plus a **capability map** saying what each model can do: chat, streaming, image generation, image edit/mask, reference images, partial previews, video, reasoning effort (and its allowed values), sizes, qualities and formats;
  - **operations:** chat (streaming), image generate/edit and video (Phase 9). Each one is optional, depending on capability;
  - **conversation state:** its own way to continue a conversation (e.g. OpenAI's `previous_response_id`). The app's own local copy of every session must always be complete enough to rebuild the context without the provider, for switching provider or model mid-session, branching, or when the provider's stored state has expired;
  - **usage → cost:** read usage from responses, using its own dated price table;
  - **errors** mapped to the app's common types: safety refusal, rate limit, out of credit/quota, network, model retired.
- **UI:** model pickers show provider + model together. The options shown come from the capability map, so unsupported options are hidden or disabled.
- Every message, image and video records its **provider, model and options**.
- **Credits and budgets per provider** (see Billing & budget).
- **A fake server per provider** for tests and fixtures mode.

---

## How image generation works

Make it feel like generating images in ChatGPT.

- **Chat mode (default).** Use OpenAI's **Responses API with its image-generation tool**. From Phase 9, use the matching Gemini feature when a Gemini model is selected.
  - A chat model talks with me, decides when to create or edit an image, improves my prompt, and keeps the conversation's context. So follow-ups like "make the sky darker", "same character, now at night" or "remove the text" edit the right image.
  - Stream the text replies.
  - Show partial image previews while generating, if the API supports them.
- **Direct mode** (a toggle per message or per session). Send my exact prompt to the Images API (or the provider's equivalent) with no rewriting, for full control.
- **General chat mode (Phase 10).** A text chat with any chat model (GPT or Gemini) with no image tool, so it costs nothing in images unless I switch modes. I can attach images and files to discuss them. Later, it can use the PC file tools (Phase 11).
- **Edits:**
  - edit any image in the session or gallery;
  - upload or paste reference images;
  - **mask editing**: paint the area to change, with a brush, eraser and an adjustable size;
  - variations;
  - transparent backgrounds.
- **Options per message:** provider, model, size/aspect ratio, quality, number of images, output format, background, and any other option the current API offers. These come from session → project → global defaults.
- **Model selectors:**
  - **Image model** in the composer (per message), in project defaults and in Settings → Generation defaults. Default: `gpt-image-2.6-sunburst` (best quality). Offer every image model `/v1/models` lists that the capability map knows (e.g. 2.6 Flare for fast, the 2.5 versions), plus Gemini image models from Phase 9, with a warning and the shutdown date for models being retired. Hide or disable options a model doesn't support.
  - **Chat model** in the composer, project defaults and Settings → Chat model. Default: `gpt-6.2-sol`; `gpt-6.2-astra`, the other available chat models and (from Phase 9) Gemini chat models are selectable. Show reasoning effort only with the values each model allows.
  - Show the selected models and the estimated cost next to Send, and record the provider and models used on every message and image.
- **Revised prompt.** When the model rewrote my prompt, show the prompt actually used and let me copy it.
- **Results:** each image is an asset with:
  - full-quality file, prompt, revised prompt, provider, model, options, cost and time;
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
- **Messages:** my messages and the assistant's replies with Markdown, plus image cards (and, from Phase 11, file-access cards).
- **Image card actions:** open full size (zoom, pan, compare), edit, mask edit, variations, regenerate, use as reference, favorite, tags, rename, download, copy image, copy prompt, open in folder, show lineage.
- **Composer:**
  - multiline input;
  - attach, drag-drop or paste images;
  - an options popover (provider and model, size, quality, count, format, background, Chat/Direct/General mode, style preset);
  - an estimated cost shown before sending;
  - Send (`Ctrl+Enter`) and Stop.
- **Style presets:** saved prompt snippets and option sets (e.g. "Product photo", "Pixel art", "Brand style"). Global or per project.
- **Branch from any message**, to explore alternatives without losing the original.

---

## Gallery

- A grid of every image (virtualized), with size slider, filters (project, session, date, provider, model, favorites, tags, size, has edits) and search across prompts, names and tags. Videos join the gallery in Phase 9.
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

- **Costs:** compute every request's cost from the API's usage data and that provider's current price table.
  - Each provider's price table is bundled, dated, editable and comes with a source link.
  - Chat-model tokens, image costs and video costs are shown separately.
  - Show the cost per image, message, session, project, day and month, per provider and in total.
- **Per provider:** each provider has its own optional credit (balance + renewal day) and budget. There's also an optional overall monthly budget across all providers. Anything a credit doesn't cover is labelled **"billed to card"**.
- **Monthly OpenAI API credit:**
  - My plan includes a monthly API credit. It renews each billing period, doesn't roll over, and the first period may be prorated.
  - In Settings I enter the current balance and the renewal day.
  - Show remaining credit, spend this period, burn rate and "lasts until renewal?".
  - Optionally, with an **OpenAI Admin API key**, pull actual spend from the official Costs API (read-only) for accuracy, plus a "Match my balance" correction from the Billing page.
  - There's no official API for the remaining balance, so don't scrape the website.
- **Gemini (Phase 9):** check how Gemini API billing works at that time (paid tier, any free tier, any Google Cloud credits on my account). Treat Gemini spend as **"billed to card"** unless I set up a Gemini credit in Settings.
- **Budget guard:**
  - Settings: a monthly budget (per provider and overall), a per-request warning threshold, and a hard stop option.
  - Warn at 75% and 90%. Above the hard limit, block generation unless I confirm.
  - The phone can't override a hard stop.
- **What each credit covers:** show which products count against each credit (per the provider's terms; OpenAI images are covered by my OpenAI credit). If a feature isn't covered, label it **"billed to card"** and confirm before running.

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
- The phone can't approve PC file access or file writes (Phase 11); those are confirmed on the PC.
- A **setup wizard** in Settings (detect Tailscale, sign-in, phone app QR codes, pairing), like my session dashboard.

---

## Animated images & video

- **No OpenAI video.** OpenAI shut down the Sora 2 models and the Videos API (`/v1/videos`) on **September 24, 2026**, with no replacement (checked 2026-11-17: developers.openai.com/api/docs/guides/video-generation and the deprecations page).
- **Animated GIF output from the image models (Phase 7):**
  - GPT-Image 2.5 / 2.6 (Sunburst and Flare) take `output_format: "gif"` on `/v1/images/generations` and `/v1/images/edits`, with `frame_count` (2–16) and `frame_duration_ms` (20–2000);
  - it may need preview access on the account; no streaming, partial images or mask with GIF;
  - check the current docs again before building (details may have changed).
- **Local conversion with ffmpeg (Phase 7):**
  - turn a GIF (or a sequence of generated frames) into **GIF / animated WebP / MP4**;
  - ffmpeg is a bundled binary or a one-time approved download, not a Node native module;
  - options for trim, fps, size and loop.
- **Video with Google Veo (Phase 9):** through the Gemini API with my Gemini key.
  - When Phase 9 starts, check the current Veo models, options (length, resolution, aspect ratio, audio, image-to-video), prices and retirement dates. Google retires preview models often.
  - Video is expensive. Always show the estimated cost and ask before each run, even under the budget.
  - Videos are generated in the background (show progress), saved to the library and shown in the gallery with their prompt, model, options and cost.
- Decide the details when each phase starts (plan first, as always).
- If OpenAI adds a video API again, research it first (models, prices, whether the monthly API credit covers it) and label anything not covered **"billed to card"**.

---

## Settings (one scrolling page, like my session dashboard)

- **Layout:** while Settings is open, the sidebar becomes a settings menu.
- **Navigation:** sections with sub-items, scroll-spy, sticky headers, foldable sections, ↑ Top.
- **Search** that filters as I type.
- **"Changed" markers** with per-setting and per-section reset (with Undo; keys, pairings and approved folders never reset).
- **Amber status dots** for things that need attention.
- **Sections:**
  - **General:** theme, startup, language.
  - **Providers & accounts:**
    - **OpenAI:** API key(s), Admin key (optional), test connection, models available;
    - **Google Gemini** (Phase 9): API key(s), test connection, models available;
    - **Subscriptions** (Phase 12, only if allowed): see Phase 12.
  - **Generation defaults:** provider and model, size, quality, count, format, background, Chat/Direct mode, streaming/partials.
  - **Chat model:** provider and model, reasoning effort if supported, system instructions.
  - **Style presets.**
  - **Billing & budget:** per provider (credit balance, renewal day, budget, price table) and overall (budget, warning thresholds, hard stop).
  - **Library & files:** library folder, file name pattern, metadata export, auto-save.
  - **File access** (Phase 11): approved folders (add/remove), read-only or "may suggest writes" per folder, the app's output folder for written files, and the file-access log.
  - **Gallery:** default view and size.
  - **Phone & remote:** the wizard, paired devices, push, read-only mode, confirm on PC.
  - **Video & animation:** says OpenAI video isn't available (shut down); animated-image options in Phase 7; Veo video options in Phase 9.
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

- **A fake server per provider** (local mocks: OpenAI now, Gemini from Phase 9) for tests and `npm run dev -- --fixtures`. Sample sessions, images, videos and costs make every screen look real **without spending anything**. Fixtures mode shows fake paths and names only.
- **Unit tests** for:
  - cost math, budget guard (per provider and overall), credit period math (month boundaries, proration, time zones);
  - **provider contract tests**: every provider passes the same tests against its fake server;
  - rebuilding a conversation from the local copy alone (no provider-side state);
  - file naming and never-overwrite;
  - the Trash;
  - lineage;
  - key storage (no plain text);
  - the network allow-list;
  - phone pairing and auth;
  - the file-access guard (Phase 11): outside folders, `..`, symlinks/junctions, credential files, writes only to the output folder after confirmation, and the preview matching exactly what's sent.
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
   - the **provider interface** (see Providers), with OpenAI as the first provider. A test-only fake second provider proves that sessions, chat and images don't depend on OpenAI-specific code;
   - sessions (create, rename, pin, archive, branch, search);
   - Chat mode via the Responses API image tool with streaming;
   - Direct mode;
   - image cards, auto-save to the library, costs per message and session (stored per provider).
3. **Edits & references:** reference images (attach, paste, drag), edit an existing image, mask editor, variations, transparent backgrounds, lineage.
4. **Gallery & files:** grid, filters, search, collections, tags, favorites, compare, bulk actions, rename and export, metadata.
5. **Projects, presets, billing & budget:**
   - projects (instructions, defaults, references, drag sessions);
   - style presets;
   - monthly credit tracking, optional Admin Costs API, budget guard (built per provider from the start, with OpenAI as the only provider for now).
6. **Phone companion:** the Tailscale wizard, pairing, PWA, generation from the phone with the budget guard, push on completion.
7. **Animated images:** GIF output from the image models, and local ffmpeg conversion to GIF / animated WebP / MP4 (details decided when the phase starts).
8. **Polish & release 1.0:**
   - README with a table of contents and every feature (screenshots from fixtures);
   - performance pass (measure on a large library);
   - cleanup;
   - `npm run dist`, install, and the GitHub Release.
9. **Google Gemini provider (release 1.1):**
   - Gemini key(s) in Settings, connection test, models from the Gemini API, capability map;
   - Gemini chat models in Chat mode, and Gemini image models for generation and edits;
   - **Veo video** (text-to-video and image-to-video) with cost preview and confirmation, background progress, saved to the library and gallery;
   - fake Gemini server, Gemini price table, per-provider credit and budget, network allow-list update.
10. **General chat mode (release 1.2):** text chat with GPT and Gemini models, attachments, no image tool unless I switch modes; mode per session or per message; costs and budget as usual.
11. **PC file access tools (release 1.3):**
    - Settings → File access (approved folders, read-only by default, the output folder for writes);
    - AI tools to search files and read files (text first; images and PDFs if the provider supports them), through each provider's tool/function calling;
    - a card in the chat for every file access, a preview of exactly what will be sent with Cancel, writes only to the output folder after my confirmation, and a full access log;
    - follows hard rule 9.
12. **Subscriptions (research first; build only if allowed; release 1.4):** Research, write up the findings and the terms with links, and wait for my OK before building anything. Starting points (found 2026-11-17, re-check all of them):
    - **OpenAI "Sign in with ChatGPT" with plan usage** (launched September 29, 2026). An official sign-in that lets apps use a Plus/Pro plan's included usage for Responses API requests. It's self-serve for open-source apps and needs approval for others. I set a per-app weekly cap in ChatGPT settings. Check: whether a private personal desktop app qualifies, which models and tools count (does the image tool?), and the developer terms.
    - **Codex CLI:** `codex exec` runs without a UI and reuses its saved ChatGPT sign-in. It's a coding agent, so check whether driving it from this app is allowed and whether it can do anything useful here (e.g. images).
    - **Gemini CLI:** Google's terms say third-party software must not use Gemini CLI's subscription sign-in to reach Google's services, and Google recommends an API key for third-party tools. Treat a Gemini subscription path as not allowed unless Google's terms clearly allow this use.
    - Only official sign-in flows or unmodified official CLIs. Never read, copy or reuse their tokens. Subscription usage is labelled in the UI, with its own limits shown. API keys stay the main path.
