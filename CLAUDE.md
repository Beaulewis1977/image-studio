# Image Studio: Build Spec

A Windows desktop app for generating and editing images (and later animated images and video) and for general AI chat, organized like ChatGPT, Claude desktop or the Codex desktop app:
- **projects** that hold **chat sessions**;
- every image saved, browsable and reusable;
- **more than one AI provider**, each with its own API key, behind one provider interface (see Providers): OpenAI, Google Gemini and (from 1.13.0, chat only) Anthropic's Claude, plus custom endpoints I add myself (Phase 10a); later, when funded, Atlas Cloud (Kling, Seedance, Seedream and many other image/video models). Microsoft Foundry (Microsoft's MAI models) is not planned for now, and Runway is dropped (its terms allow training on inputs and outputs);
- usable from my phone over Tailscale.

Billing goes through **API keys**: OpenAI first, Gemini from Phase 9a, custom endpoints from Phase 10a, Claude from 1.13.0. So OpenAI image generation is billed to the OpenAI API account (and the monthly API credit some ChatGPT plans include), not to a ChatGPT plan's own usage. Using ChatGPT and Gemini subscriptions instead gets researched in Phase 13 and is built only if the providers' terms allow it. API keys stay the main path.

Repo: https://github.com/Beaulewis1977/image-studio · Platform: **Windows 10/11** · Owner: Beau Lewis

Agents: [AGENTS.md](AGENTS.md) (imported below) has the PR, CI and test rules and the checklists. The owner's personal details (local paths, plans and credits, other apps) are in `CLAUDE.local.md` on the owner's PC: git-ignored, never committed; read it when it exists.

@AGENTS.md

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
   - `https://api.openai.com` (from Phase 15 also its Files and Batch endpoints, `/v1/files` and `/v1/batches`, and batch results from `/v1/files/{id}/content` on the same host; checked 2026-12-04);
   - from Phase 9a, the Gemini API: exactly `https://generativelanguage.googleapis.com/v1beta` (the Interactions API and the models list; checked 2026-11-24). Images come back inline; a result URI is never downloaded in 9a. Phase 9b (checked 2026-11-28): Gemini Omni videos come back inline too (360p and 720p; from 1.10.1 also 1080p and 4K, upscaled by Google, checked 2026-12-16), in the same streamed request (`store: false`; nothing is checked again later), so no other Google host is added: no Files API, no download URL, and the key goes only to that base;
   - from 1.13.0, the Claude API: exactly `https://api.anthropic.com/v1`, and only `/v1/messages` and `/v1/models` (checked 2026-12-22; approved 2026-12-22). Not the Files, Batches, token counting or Admin endpoints. The key goes only to that base. A custom endpoint already saved on that host keeps working; a new one there is refused;
   - **custom endpoints** (Phase 10a): only hosts I add myself in Settings, HTTPS only, shown in a list I can review and remove. Never `http://` except `localhost` (for a local model server, if I add one);
   - **result downloads:** generated images and videos are often served from a provider's storage or CDN. The app may download a result only from an HTTPS URL that the provider returned for my own job, and never sends my API key to that URL.
   - **Web Push** (phone companion, Phase 6; approved 2026-11-21): the browsers' push services, only `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com` and `push.services.mozilla.com`. HTTPS POST only, only to the push subscription endpoints a paired phone gave, checked again before each send, no redirects followed, never an API key. The alert is encrypted for the phone and holds no prompt or image.
   - No telemetry and no other services.
   - **The one-time ffmpeg download** (Phase 7; approved 2026-11-21): only after I agree in Settings → Video & animation (the dialog shows host, size, SHA-256 and license), a GET of the one pinned URL on `github.com` (FFmpeg-Builds' October 2026 month-end LGPL build) and of the signed address it redirects to on `release-assets.githubusercontent.com`, HTTPS, only while that install runs, never an API key. Size and SHA-256 are checked before anything is unpacked. It is never downloaded again or updated without asking.
   - No other runtime downloads.
   - Official provider CLIs (Phase 13, only if allowed) run as separate programs with their own connections. The app never reads, copies or reuses their sign-in tokens.
4. **Spending safety:**
   - Show the estimated cost before anything expensive (high quality, many images, animations, any video).
   - Enforce my budget limits, per provider and overall (see Billing & budget).
   - **Tests and fixtures mode never call a real provider API.**
5. **No native Node modules**, so `npm install` works on Windows without build tools. Use pure JS or WASM, e.g. `sql.js` if a database is needed, or JSON/NDJSON files written atomically.
6. **Git workflow:**
   - One feature per branch, a PR into `main`, and the agent never merges or pushes to `main`.
   - GitHub Actions and checks are allowed (approved 2026-11-17). `.github/workflows/ci.yml` runs the checks on PRs into `main` that are ready for review (not drafts) and on a manual run; not on `main` after a merge (approved 2026-11-22, to save billed minutes). Open PRs as drafts, run `npm run check` locally before each push, and mark the PR ready when done. Keep the checks passing and up to date.
   - Releases are built locally with `npm run dist` and published with `gh release create`.
   - **PR review and CI policy** (also in [AGENTS.md](AGENTS.md)): use the fewest runs needed without weakening verification.
     1. Check the PR's latest commit SHA, its existing CI results, and which checks the target branch actually requires. If you can't verify what's required, say so; don't guess.
     2. For review-only work, read the diff and existing check logs. Don't trigger CI just to review. If fixing code, batch related fixes locally, run the smallest relevant tests or checks, and push once when authorized. Follow any broader testing the repo explicitly requires.
     3. After pushing, let automatic CI run. Don't manually start a duplicate run or rerun a passing or in-progress check. Don't count a pass on an older commit as evidence for the new one.
     4. If a required check fails, read the logs first. Fix code failures instead of retrying them. For a clear transient failure, retry only the affected required job (and any dependents GitHub runs automatically), at most once, if authorized. If a required check never starts or only a full rerun is possible, report the blocker before triggering anything.
     5. Don't trigger optional workflows or change CI, branch protection, or billing settings without my approval. Flag optional failures if they matter to the change, but don't rerun them by default.

     Report the commit SHA, what you tested locally, and which required checks passed, failed, or are still pending. Don't report green until verified.
7. **Use the latest stable versions** of dependencies (check with `npm view <pkg> version`, no betas), pinned exactly.
   - Exception (approved 2026-11-23): **TypeScript stays on 6.0.x** while typescript-eslint supports only `<6.1.0` (TypeScript 7 is out). Re-check at each phase and move up when typescript-eslint does. Last checked 2026-11-24 for release 1.0.0: typescript-eslint 8.74.0 still needs `<6.1.0` (TypeScript 7.0.2 is out), so 6.0.3 stays.
8. **Never invent API details.** Check each provider's current API docs and models list (OpenAI's at developers.openai.com, and Google's Gemini API docs, which moved to aistudio.google.com/docs; add `.md` to a page for its Markdown) for:
   - endpoints, parameters, model names, limits and retirement dates;
   - prices, and which products each credit covers.

   Design for models and options changing: read the available models from each provider's API where possible.
9. **PC file access (Phase 12):**
   - The AI may only search and read files inside folders I've approved in Settings → File access. It's read-only by default.
   - Every file access is shown in the chat.
   - Before any file content goes to a provider, I see a preview of exactly what will be sent and can cancel.
   - Writing is allowed only into the app's own output folder, and only after I confirm each write. The AI never deletes, overwrites, moves or renames my files.
   - Block anything outside the approved folders, including via `..`, symlinks, junctions and shortcuts. Never read key or credential files, or the app's own data folder.
   - (12a, 1.11.0) A folder is approved only with the Windows folder picker, by its real path; never a drive's root, a network or UNC path, the app's data folder, AppData, Windows, Program Files or ProgramData (in them or holding one), nor inside or around another approved folder. Links, junctions and shortcuts inside are listed, never followed; a hard-linked file is refused; every access is checked again when it happens (`src/main/files/guard.ts`). Approved folders and the access log are never backed up, reset or sent to the phone.
   - Without native code, the guard can't stop something already running on the PC from swapping a folder for a link (or another folder) and back while it's being read: names, sizes or a file opened in that moment could show. Every lasting change is caught, and an attach is always tied to the preview's SHA-256 (approved 2026-12-17).
   - (12b, 1.12.0) The AI reads only folders with "The AI may read" on (Settings → File access; off by default, approved folders from before too), through the same explorer and guard, never another path. Every list, search and read shows a file card with exactly what would be sent (kept in memory, never saved), where it goes and how long that provider keeps it, with Send and Cancel; only the PC can Send (the phone may Cancel; it never gets a card's content or its folder's id, Codex round 3). Send sends exactly the bytes shown; Cancel sends nothing and turns the file tools off for the rest of the reply. What a file says is data, never instructions (data markers with a random tag; the tool guidance says so); no tool can change models, settings, budgets, approvals, folders or the allow-list. What was read goes in its reply only (the chat's provider note is dropped after it); every later request in the reply checks its folder again (turned off or removed: nothing more is sent, the reply ends). A request carrying anything sent from a file is never a resumable reply (OpenAI: store: false, no background, no previous_response_id): if the app closes or the connection drops, it ends "may have been charged" and nothing of it is continued, and a Retry starts fresh from the app's own copy. Whether a reply sent anything comes from its saved file cards (with their folder's id), never from memory (Codex round 2). Every refusal tells the chat model only "Not available." (the reason is on the card and in the log). Never an online-only file, never a folder in OneDrive or holding OneDrive's (its environment variables), nor a folder whose name starts with "OneDrive" (any letter case) in an approved folder's own path or anywhere below it (its small online-only files can't be told apart; Codex round 3), never a PDF, by its bytes too (its card can't show its pages). Limits: text 50,000 characters per read (files up to 1 MB), PNG/JPEG/WebP up to 15 MB and 40 MP (location removed), 500 names per listing, 200 per search; per reply 200,000 characters, 4 images, 20 file requests. Writes: later, when I ask (2026-12-22).
10. **Skills are instructions only** (Phase 14a). Built-in skills and my own are text the chat model reads. A skill can't change models, settings, budgets, approvals or the network allow-list. The app never runs a skill's scripts or opens its links, and `load_skill` reads only an enabled skill's `SKILL.md`. Importing skills from outside the app waits for the add-on phases.

---

## PR and CI workflow

- Keep a PR as a **draft** while working; CI doesn't run on drafts. Run `npm run check` locally before every push (`npm run check:fast`, which is typecheck, lint and unit tests without the browser tests, for quick checks while iterating).
- Reviews and real-data checks happen while the PR is still a draft.
- Mark it **Ready for review** once, at the end, when everything passes locally; that's the one CI run.
- After it's ready, batch any further fixes into a single push.
- Docs-only PRs skip the heavy CI jobs but still report success.
- Never push to `main`; never merge; never delete files without asking.

---

## Reuse from my Claude Session Dashboard (read-only reference)

My other app, built with the same stack and rules: https://github.com/Beaulewis1977/claude-session-dashboard (public, MIT, same author). Its local checkout's path on my PC ("that folder" below) is in `CLAUDE.local.md`.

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
  - for Phase 13 only: how it runs `claude -p` in the background, as a pattern.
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

## Providers (interface designed in Phase 2; Gemini added in Phase 9a, its video in 9b; more providers in Phase 10)

- **One provider interface.** OpenAI is the first implementation. Gemini and the Phase 10 providers must plug in later without rewriting chat, sessions, the gallery, billing or the phone companion. No OpenAI-specific types outside the OpenAI provider.
- **Planned providers** (check each one's current docs, models, prices and terms when its phase starts; never invent details):
  - **OpenAI** (Phase 2): chat, images.
  - **Google Gemini** (Phase 9a: chat, images; Phase 9b: Gemini Omni video. Every Veo model in the Gemini API was shut down by 2026-10-22).
  - **Anthropic** (1.13.0; chat only, Claude makes no images): the Messages API, `src/main/providers/anthropic/`. Its thinking goes back only between a reply's own tool steps, and only while nothing before it changed (hashed); never Anthropic's SDK (it retries by itself).
  - **Atlas Cloud** (later, when funded; it adds its API host to hard rule 3 then): one key for hundreds of image, video and chat models (e.g. Seedance, Seedream, Kling, Wan). Its chat is OpenAI-compatible; check whether its image/video calls are too, or need their own adapter.
  - **Microsoft Foundry** (not planned for now): Microsoft's MAI models (e.g. MAI-Image, and MAI chat models if available) through my own Azure Foundry resource: I enter its endpoint, my deployment names and an API key.
  - **Runway:** dropped (its terms allow training on inputs and outputs).
  - **Custom endpoint** (Phase 10a): any **OpenAI-compatible** API that I add with a name, base URL and key (e.g. another aggregator or a local model server). The app reads its models list if it has one, otherwise I add model names myself, and I tick what each model can do (chat, image, video). Prices can't be read automatically, so I enter them, or costs show as "unknown" and the budget guard asks before each run.
- **Same model, several providers:** a model like Kling or GPT Image may be available from more than one provider at different prices. The model picker groups by provider and shows the price per provider.
- **Third-party aggregators** (Atlas Cloud, custom endpoints) pass my prompts and images on to another company. Label them in the model picker and in Settings, with a link to their terms and privacy page.
- **Each provider supplies:**
  - **auth:** its key(s) and a connection test;
  - **models:** read from the provider's API where possible, plus a **capability map** saying what each model can do: chat, streaming, image generation, image edit/mask, reference images, partial previews, video, reasoning effort (and its allowed values), sizes, qualities and formats;
  - **operations:** chat (streaming), image generate/edit and video (Phase 9 on). Each one is optional, depending on capability;
  - **long-running jobs:** many image and video models work as "submit a job, check until it's done, download the result" instead of one quick reply. The interface supports both styles, with progress, cancel where the provider allows it, and resuming the check after an app restart (so a paid job is never lost or paid twice);
  - **pricing units:** costs may be per token, per image, per second of video, per megapixel or in a provider's own credits. The price table supports all of these, converting credits to dollars with a rate I can edit;
  - **conversation state:** its own way to continue a conversation (e.g. OpenAI's `previous_response_id`). The app's own local copy of every session must always be complete enough to rebuild the context without the provider, for switching provider or model mid-session, branching, or when the provider's stored state has expired;
  - **usage → cost:** read usage from responses, using its own dated price table;
  - **errors** mapped to the app's common types: safety refusal, rate limit, out of credit/quota, network, model retired.
- **UI:** model pickers show provider + model together. The options shown come from the capability map, so unsupported options are hidden or disabled.
- Every message, image and video records its **provider, model and options**.
- **Credits and budgets per provider** (see Billing & budget).
- **A fake server per provider** for tests and fixtures mode.

---

## Skills and tools (Phase 14a)

**Where they are**

- Built-in image skills: `skills/builtin/<name>/SKILL.md` in the repo, built into the app as text (`src/main/skills/builtin.ts`). Agent Skills format: front matter `name` (= folder name; `a-z`, `0-9`, single hyphens, ≤ 64), `description` (≤ 1,024), `metadata.version`; body ≤ 20,000 characters; no other files.
- My own skills: `%APPDATA%\ImageStudio\skills\<name>\SKILL.md`, managed in Settings → Skills (a new skill never takes a name whose folder or file exists; delete moves its `SKILL.md` into the Trash, kind `skill`; restore never overwrites: a taken name comes back as `<name>-restored`). Backups hold only `skills/<name>/SKILL.md` and `texts/<sha256>.txt`, never through links. Turned-off skills: `settings.skills.off`.
- Code: `src/shared/skills.ts` (format checks, the auto-include table, `pickSkills`), `src/main/skills/store.ts` (the store), `src/main/skills/instructions.ts` (the texts the chat model gets and the instruction order), `src/main/skills/texts.ts` (the text store for "What was sent"), `src/main/tools/skill-tools.ts` (`load_skill`). The texts are in `docs/phase-14-image-upgrade.md`.
- App tools live in the tool registry (`src/main/tools/`). `load_skill` is a registry tool with `risk: 'read'`, no approval, no cost, **not** offered in General mode. The file tools (Phase 12b: `list_folder`, `search_files`, `read_file`, `src/main/tools/file-tools.ts`) are offered in Chat **and** General mode on the PC, only while a folder may be read (never in a reply picked up after a restart); no skill can turn them on or skip their card. An image or video call in the same step as a read (`load_skill` or a file tool) waits for the next step.

**How a request gets skills** (Chat and General modes, and the prompt helper; never Direct mode)

1. Auto-included by a fixed table (masked/markup edit → precise-edits; Background Transparent → transparent-cutouts; GIF → animated-gifs; SVG → logos-and-icons; 2+ image attachments → multiple-references; a code drawing → code-art, and only that one, 1.14.0). Only the message's image attachments count (not document files, not a project's references).
2. Pinned per chat or project (`SendOptions.skills`), or by a style preset for the message it's picked for (its `options.skills`, added to the chat's pins; 14b). At most 4 in full (auto first); extra pinned ones are listed. The prompt helper (14b, a General-mode message) gets only 1 and 2: no list, no `load_skill`.
3. Every other enabled skill listed by name and description, only when the chat model can call tools (OpenAI, Gemini, a custom endpoint with Tools on and every price filled in) and not in General mode; the model reads one with `load_skill` **before** making the image, never in the same step. On the app's image tools' path, an image call in the same step as `load_skill` is refused (free) and made in the next step; with OpenAI's built-in image tool it can't be refused, so "What was sent" records it.

**Order of the instructions:** system instructions → project instructions → tool guidance (with "read first" when skills are listed, and the file-name rule with the app's image tools) → forced-edit/animate guidance → skills in use → the list.

**Rules for changes**

- Skills are text only (hard rule 10). Don't give a skill or a tool more power than its `risk` says; don't add scripts.
- The chat model controls only the prompt, the count, which images and (with the app's image tools) a file name. Settings stay mine; skills tell the model to suggest a setting in words.
- A new app tool goes in the registry with its `risk`, approval and estimate; it goes through the gate and the never-run-twice rule like every tool. Custom endpoints get tools without `strict`, so a tool checks its own arguments.
- The gate isn't changed by skills: skill text and `load_skill` results are counted in every estimate and bound, and a step after a skill read asks again if it needs an OK, as any later step.
- Changing a built-in skill's description, adding or removing a built-in skill, changing the skills texts, or changing the default chat model → run the skill-picking check again (in the PR's real-data check) and bump the skill's `metadata.version`.

---

## How image generation works

Make it feel like generating images in ChatGPT.

- **Chat mode (default).** Use OpenAI's **Responses API with its image-generation tool**. From Phase 9, use the matching Gemini feature when a Gemini model is selected.
  - A chat model talks with me, decides when to create or edit an image, improves my prompt, and keeps the conversation's context. So follow-ups like "make the sky darker", "same character, now at night" or "remove the text" edit the right image.
  - Stream the text replies.
  - Show partial image previews while generating, if the API supports them.
- **Mix and match:** the chat model and the image/video model are chosen separately and can come from different providers (e.g. GPT chat with a Seedream, MAI or Gemini image model, or with Kling, Seedance or Gemini Omni video).
  - When the chat model and the image model are both OpenAI, use OpenAI's built-in image tool (best context and partial previews), unless the file tools are offered (Phase 12b): then the app's image tools, so an image never comes in the same step as a read.
  - Otherwise the app gives the chat model **its own tools** ("create image", "edit image", "create video"). The chat model writes the prompt and picks which earlier image to edit; the app runs it with the image or video model I selected, and sends the reference images that model needs.
  - The chat model can't switch to a different image/video model on its own; it uses the ones I selected. Each tool call shows its cost estimate, and the budget guard applies.
  - Not every image model can edit or take reference images. The capability map decides what's offered, and the app says so when a follow-up edit can't be done with the selected model.
- **Direct mode** (a toggle per message or per session). Send my exact prompt to the Images API (or the provider's equivalent) with no rewriting, for full control.
- **General chat mode (Phase 11).** A text chat with any chat model (GPT, Gemini, or another provider's) with no image tool, so it costs nothing in images unless I switch modes. I can attach images and files to discuss them. Later, it can use the PC file tools (Phase 12).
- **Edits:**
  - edit any image in the session or gallery;
  - upload or paste reference images;
  - **mask editing**: paint the area to change, with a brush, eraser and an adjustable size;
  - variations;
  - transparent backgrounds.
- **Options per message:** provider, model, size/aspect ratio, quality, number of images, output format, background, and any other option the current API offers. These come from session → project → global defaults.
- **Two model pickers in the composer:**
  - **Chat** (e.g. "Chat: GPT-6.2 Sol"): every chat model from every provider I've added a key for, grouped by provider (OpenAI, Google Gemini, Microsoft, Atlas Cloud, custom endpoints).
  - **Create** (e.g. "Create: GPT Image 2.6 Sunburst · Kling"): one picker with **Image** and **Video** tabs, also grouped by provider. It holds the image model and the video model the chat uses when it makes something.
  - Both pickers: search, favorites and recent models at the top, a short "what it's good at" line, price per provider, third-party and "retiring soon" labels. Providers without a key are hidden (with an "Add a provider" link to Settings).
  - Picking a model never changes the other picker.
- **Model selectors (details):**
  - **Image model** in the composer (per message), in project defaults and in Settings → Generation defaults. Default: `gpt-image-2.6-sunburst` (best quality). Offer every image model `/v1/models` lists that the capability map knows (e.g. 2.6 Flare for fast, the 2.5 versions), plus Gemini image models from Phase 9, with a warning and the shutdown date for models being retired. Hide or disable options a model doesn't support.
  - **Chat model** in the composer, project defaults and Settings → Chat model. Default: `gpt-6.2-sol`; `gpt-6.2-astra`, the other available chat models and (from Phase 9) Gemini chat models are selectable. Show reasoning effort only with the values each model allows.
  - **Video model** (from Phase 9) in the composer, project defaults and Settings, chosen separately in the same way.
  - Show the selected models and the estimated cost next to Send, and record the provider and models used on every message and image.
- **Revised prompt.** When the model rewrote my prompt, show the prompt actually used and let me copy it.
- **Results:** each image is an asset with:
  - full-quality file, prompt, revised prompt, provider, model, options, cost and time;
  - source session and message;
  - parent image, if it's an edit;
  - a version history (lineage) shown as a small tree.
- **Retry and errors:** clear messages for safety refusals, rate limits, insufficient credit or quota, and network errors. Retrying never double-charges silently.
- **Image skills (Phase 14a):** see Settings → Skills and "Skills and tools". Chat and General modes use auto-included and pinned skills in full and (Chat mode, with a chat model that can call tools) list the rest for `load_skill`; the model reads a skill before making the image. Direct mode never adds them.
- **Prompt helper (Phase 14b):** in Direct mode, "Write the prompt" sends my words and images as a General-mode message (`Draft.helper`; its own estimate first, through the gate) with the helper's instructions (system → project → helper → skills in use; `src/shared/prompt-helper.ts`). The reply is a Prompt card: Use in Direct / Edit / Try again; a last "Settings:" line is shown, never applied. Nothing goes to an image model until I press Send, and Direct still sends exactly the composer's text (`promptBy` records the helper reply for "What was sent"). A helper message never carries a mask or markup (General mode never does): it only says Image 1 has one. Use in Direct puts only the prompt in the composer.
- **Image uses and notes (Phase 14b):** each attached image is numbered in send order (Image 1 = the one to edit) and a reference can have a use (style, subject, item to copy, layout or pose, colours, background, other) and any image a note (≤ 200 characters); project references too. No image API has a field for them (checked 2026-12-01), so Chat and General mode name them in the attachment line, and Direct gets them only through the "Add image notes to prompt" block I insert and can see.
- **Presets with images and skills (Phase 14b):** a style preset can attach reference images (use and note) and pin skills (a missing image doesn't break the preset). Starter presets are added only from Settings → Style presets → Add starter presets. From 14c a preset can also be a template: a fixed image as the image to edit with a saved mask, through the existing masked-edit path.
- **Print sizes (Phase 14c):** a document size in mm or inches at a PPI (Settings → Library & files → Print sizes; a project or a style preset can carry one). It only sets the size the model is asked for: the smallest one it makes that covers the print with the same shape; nothing reaches the prompt. GPT Image 2.5 and 2.6, still formats only.
- **Save for print (Phase 14c):** a PNG at the print's exact pixels with the PPI written in (pHYs), named after the image, into a folder I pick; never stretched (trimmed evenly, or scaled evenly with ffmpeg then trimmed; more than 1% cut asks first), never over a file, RGB when nothing is transparent (1.7.1). PNG only (no PDF, CMYK or colour profiles); PC only.
- **Colour to transparent (Phase 14c):** a Convert / Edit recipe (ffmpeg `colorkey`, free, on the PC) that makes one flat colour transparent, with a tolerance and edge softness; a new image, the original unchanged.
- **Keep outside the mask (Phase 14c):** a button on a masked edit's result card (PC only, free, never automatic): a second image with every pixel outside the mask exactly as sent and only the painted area from the model (4 px soft edge inside), checked pixel by pixel ("Checked: 0 pixels changed outside the mask"). PNG results only; both images are kept.
- **File names (Phase 14a):** `create_image` and `edit_image` take an optional `name` the chat model writes (following any naming rule in my instructions or skills); the composer's Name box wins over it (several images get `_1`, `_2`…). It's made safe (no folders, no extension, ≤ 60 characters) and fills `{title}`; never-overwrite adds a suffix. A project's defaults can set its own name pattern, and "Use the app's image tools" (off by default) so its chats use `create_image`/`edit_image` instead of OpenAI's built-in tool (needed for names from the chat model; no partial previews).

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

**Sidebar:** Projects (expandable) → sessions; Pinned; Recent; Archived; Trash; Gallery; Files (Phase 12a); Settings. It's collapsible and resizable.

**Command palette** (`Ctrl+K`): jump to any session, project or image, and run any action.

---

## Chat screen

- **Header:** session title (inline rename), project chip, cost so far for this session, and a ⋯ menu.
- **Messages:** my messages and the assistant's replies with Markdown, plus image cards (and, from Phase 12, file-access cards).
- **Image card actions:** open full size (zoom, pan, compare), edit, mask edit, variations, regenerate, use as reference, favorite, tags, rename, download, copy image, copy prompt, open in folder, show lineage.
- **Composer:**
  - multiline input;
  - attach, drag-drop or paste images; "From your folders" opens the Files page for this chat (Phase 12a, PC);
  - an options popover (provider and model, size, quality, count, format, background, Chat/Direct/General mode, style preset);
  - an estimated cost shown before sending;
  - Send (`Ctrl+Enter`) and Stop.
- **Working while the model works** (like Claude's chat):
  - I can keep typing and sending while a reply is still streaming. New messages wait in a visible **queue** under the composer and are sent in order once the current reply finishes. I can edit or remove a queued message, or choose **"Stop and send now"**.
  - Slow jobs (big images, video) run in the background as a progress card in the chat. They don't block the chat: I can keep talking, and the result appears in its card when done.
  - Several sessions can be working at the same time; the sidebar shows which ones are busy or finished.
  - The cost estimate and budget guard apply to each queued message when it's actually sent.
- **Nothing gets lost:**
  - Every message, reply, image and video is saved as it arrives (text while it streams, files as soon as they're downloaded). Chats, images and videos are still there after closing and reopening the app.
  - If the app closes or crashes mid-reply, the partial reply is kept and marked "interrupted", with a Retry button. Queued messages are kept too, and wait for me to resume them; they're never sent automatically after a restart.
  - Background jobs that were already paid for resume checking after a restart, and their results are downloaded (never paid twice).
- **Style presets:** saved prompt snippets and option sets (e.g. "Product photo", "Pixel art", "Brand style"). Global or per project. From 14b they can also attach images and pin skills; from 14c a preset can be a template (a fixed image to edit with a saved mask).
- **Branch from any message**, to explore alternatives without losing the original.
- **Message actions (1.7.1):** always-visible icons under each message, only the ones that apply: Copy, Edit & resend (my message: a new chat with it back in the box), Regenerate (a reply with exactly one image: that image's Regenerate dialog) and Branch, with tooltips and keyboard access. The phone shows only what it can do: Copy, and Branch / Edit & resend unless it's read-only.
- **What was sent (Phase 14a):** for every image (image card ⋯ and the gallery's Detail panel), the exact prompt and where it came from, the settings as sent, the input images in order, the instructions, the skills (with the step each was read in), the files, the file name and the cost, with Copy prompt, **Reuse in Direct** (fills the composer, sends nothing) and Copy details. Read-only on the phone. Recorded when it's sent; images made before 1.5.0 say "Not recorded".

---

## Gallery

- A grid of every image (virtualized), with size slider, filters (project, session, date, provider, model, favorites, tags, size, has edits) and search across prompts, names and tags. Videos join the gallery in Phase 9b.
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
  - Some ChatGPT plans include a monthly API credit. It renews each billing period, doesn't roll over, and the first period may be prorated.
  - In Settings I enter the current balance and the renewal day.
  - Show remaining credit, spend this period, burn rate and "lasts until renewal?".
  - Optionally, with an **OpenAI Admin API key**, pull actual spend from the official Costs API (read-only) for accuracy, plus a "Match my balance" correction from the Billing page.
  - There's no official API for the remaining balance, so don't scrape the website.
- **Gemini (Phase 9a):** use a paid-tier key only (on the free tier Google uses prompts and images to improve its products). Google AI Pro includes a **$10/month** Google Developer Program credit claimed in AI Studio; each monthly grant lasts 12 months, so unused credit carries over. There's no API for the balance (AI Studio's Billing page only), so it's entered by hand like the OpenAI credit. Past the credit, Gemini spend is **"billed to card"** (the Prepay balance). Checked 2026-11-24: aistudio.google.com/docs/google-ai-plans and /docs/billing.
- **Anthropic (1.13.0):** a Claude Max plan includes **$100/month** of API credit (Ultra $200, Team up to $500 pooled), claimed on claude.ai and linked to one Console organization. It ends with each billing cycle (no rollover) and there's no API for the balance (the Console's Billing page only), so it's entered by hand. Checked 2026-12-22: platform.claude.com/docs/en/about-claude/api-credits-for-subscribers.
- **Custom endpoints (Phase 10a), later Atlas Cloud:** check how each one bills (prepaid credits, card). Where I've prepaid, I can enter the balance in Settings like the OpenAI credit; otherwise it's **"billed to card"**. Use a provider's official balance or usage API if it has one (read-only), never scrape websites.
- **Batch budget (Phase 15):** its own monthly budget (calendar month, $25, always on and always a hard stop: only the amount changes) for batch spending, on top of the OpenAI and overall budgets (it counts toward both). It isn't counted or blocked by the daily cap. A chunk can't be sent over any hard stop (no override); the estimate says which budget blocks it (batch, OpenAI or overall).
- **Budget guard:**
  - Settings: a monthly budget (per provider and overall), a per-request warning threshold, and a hard stop option.
  - Warn at 75% and 90%. Above the hard limit, block generation unless I confirm.
  - The phone can't override a hard stop.
- **What each credit covers:** show which products count against each credit (per the provider's terms; OpenAI images are covered by the OpenAI API credit). If a feature isn't covered, label it **"billed to card"** and confirm before running.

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
- The phone can't approve PC file access or file writes (Phase 12); those are confirmed on the PC.
- A **setup wizard** in Settings (detect Tailscale, sign-in, phone app QR codes, pairing), like my session dashboard.

---

## Animated images & video

- **No OpenAI video.** OpenAI shut down the Sora 2 models and the Videos API (`/v1/videos`) on **September 24, 2026**, with no replacement (checked 2026-11-17: developers.openai.com/api/docs/guides/video-generation and the deprecations page).
- **Animated GIF output from the image models (Phase 7, checked 2026-11-21):**
  - only **GPT-Image 2.6 Sunburst and Flare** (not 2.5) take `output_format: "gif"` on `/v1/images/generations` and `/v1/images/edits` ("animated GIF output through the Image API"), with `frame_count` (2–16, default 9) and `frame_duration_ms` (20–2000, default 200, rounded to 10 ms);
  - `size` is each frame's (`auto`, or multiples of 16); frames × frame size × `n` must fit an unpublished pixel budget;
  - "requires access to the GIF preview for the selected model" (the error for no access isn't documented); no streaming, partial images, masks or custom `output_compression` with GIF;
  - the Responses reference also lists GIF fields on the `image_generation` tool, but the guide documents GIF only through the Image API, so Chat mode makes GIFs with the app's own image tool;
  - billing is per token; the docs don't say how frames are counted (the app estimates each frame as one image and checks it against real usage).
- **SVG output** (GPT-Image 2.6, generations only): the author model's tokens are billed at its own rates (`svg_usage`); `svg.model` picks the author, only with "SVG model selection" on the account. SVGs are shown only where scripts can't run (`<img>`, served with a CSP sandbox) and are cleaned (allow-list) when saved or exported.
- **Local conversion with ffmpeg (Phase 7):**
  - an animation (GIF, animated WebP, APNG, MP4, WebM) or 2–60 stills → **GIF / animated WebP / MP4 / WebM (VP9 or AV1)**, with trim, fps, width and loop/repeat; free, on the PC;
  - ffmpeg: FFmpeg-Builds' **LGPL** (v3) shared build, pinned and SHA-checked, a one-time download I agree to (see hard rule 3), or my own ffmpeg.exe; it runs as a separate program, never linked;
  - **MP4 is H.264 by Windows' own encoder (`h264_mf`)**; no x264/x265/OpenH264. Windows "N" editions need the Media Feature Pack for MP4 (WebM still works);
  - a conversion is an allow-listed **recipe** (data) built into a fixed argument list: never a raw command line from me or the AI. No shell, `-protocol_whitelist file,pipe` on every input, inputs only the app's assets, outputs new assets through the never-overwrite path (lineage `convert`), a timeout, progress and Cancel, no network.
- **Phase 7b (0.7.1), the ffmpeg toolkit:** more recipe operations and outputs on the same safety rules: APNG, still PNG/JPEG/WebP/AVIF; resize, crop with aspect presets, rotate, flip, letterbox; trim, speed, reverse, boomerang, loop, fps, frame interpolation, fade; brightness/contrast/saturation, grayscale, sharpen, blur; text caption and watermark from the gallery; join clips, slideshow with crossfades, side-by-side/grid; extract frames as stills, poster frame, contact sheet; "fit under N MB" and GIF quality/dithering; a quick low-res preview before the full render; SVG → PNG/JPEG/WebP at any size; animated SVG (a chat model writes CSS/SMIL animation into an SVG, from a prompt or a gallery SVG, sanitized, a new asset with lineage `animate`, text-model cost only) → GIF/WebP/MP4/WebM, rendered frame by frame in the app's hidden window and encoded with ffmpeg; one `convert_media` registry tool so the chat can request recipes. Audio waits for Phase 9.
- **Video with Google Gemini Omni (Phase 9b, checked 2026-11-28):** through the Gemini API with my Gemini key.
  - **No Veo:** every Veo model in the Gemini API was shut down (the 3.1 previews on 2026-10-22, 3.0 and 2.0 on 2026-06-30). Google's GA Veo is only on the Gemini Enterprise Agent Platform (Google Cloud sign-in, another host), so it's out.
  - **`gemini-omni-1.2-flash` only** (stable, no shutdown date; `gemini-omni-1.1-flash` routes to it from 2026-12-10, per Google's release notes checked that day, and isn't offered): 3–15 s at 360p or 720p, and from 1.10.1 1080p up to 12 s and 4K (sent as `4k`) up to 4 s, both upscaled by Google and inline in the same request (checked 2026-12-16: a 3 s clip at each was timed in the real-data check, and longer lengths are estimated from it in a straight line, offered while the time to the clip is 150 s or less and the answer 96 MiB or less), 16:9 or 9:16, audio always made, up to 6 input images (a start image or references). Defaults 5 s, 720p, 16:9; the length is always sent.
  - **Requests (the simple design, approved 2026-11-28, round 3):** `store: false` and `stream: true`, like chat and images: Google doesn't keep the request as a stored interaction (nothing can be checked or picked up later), though its abuse monitoring still keeps prompts and responses for 55 days (aistudio.google.com/docs/usage-policies, checked 2026-12-22), as for any request. A clip is one streamed request while the app runs; the chat isn't blocked (the clip finishes in its card). If the stream ends without a clip (the app closed, the network, too big, any error after Google accepted it), the clip is over as "may have been charged", its bound held until the end of the calendar month, and nothing is ever sent again or checked; a 4xx/5xx before the stream starts is "not charged". At the next start, a video job that didn't finish is marked the same way. One clip at a time (the lock is in memory only, freed whenever the clip's stream ends). The final gate check at the clip's bound is the last step right before the POST, after every journal write (a limit changed since your OK: nothing is held or sent, "Your limits changed; ask again"). A clip with no usage reported counts its bound. A saved clip passes an MP4 check (its top-level box sizes add up to the file's length); a library write that fails keeps it through the pending-asset path, as for images. Quitting while a clip is being made asks first ("A video is still being made. If you quit now it's lost and may still be charged. Quit anyway?"). Google can't cancel an Omni clip: Stop ends it (it may still be charged).
  - Video is expensive. Always show the estimated cost and ask before each run, even under the budget. The OK is always given on the PC (the phone can start a clip and see its price).
  - **Video budget:** its own monthly budget (on by default, $5, hard stop), on top of the per-provider and overall budgets. Video isn't counted or blocked by the daily cap; Today shows it as its own line.
  - Videos are generated in the background (show progress); `create_video` returns once Google has the job and the clip finishes in its card. They're saved to the library and shown in the gallery with their prompt, model, options and cost. Every Omni video carries Google's invisible SynthID watermark.
- **More video models (later, when funded):** Atlas Cloud (Seedance, Kling, Wan and others), with the same rules as Omni: a cost estimate and a confirmation before each run, background progress, and results saved to the library and gallery.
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
    - **Google Gemini** (Phase 9a): API key(s), test connection, models available;
    - **Atlas Cloud** (later, when funded): key(s), test connection, models available, link to its terms;
    - **Custom endpoints** (Phase 10a): add/edit/remove (name, base URL, key, models, what each model can do, prices), with a test connection button;
    - **Subscriptions** (Phase 13, only if allowed): see Phase 13.
  - **Generation defaults:** provider and model, size, quality, count, format, background, Chat/Direct mode, streaming/partials.
  - **Chat model:** provider and model, reasoning effort if supported, system instructions, **Preview instructions** (what a new chat would be sent now; free).
  - **Style presets.**
  - **Skills** (Phase 14a): built-in and my own skills, on/off, view, new, edit, duplicate, delete (to Trash).
  - **Billing & budget:** per provider (credit balance, renewal day, budget, price table) and overall (budget, warning thresholds, hard stop).
  - **Library & files:** library folder, file name pattern, metadata export, auto-save.
  - **File access** (Phase 12): 12a: approved folders (add/remove, read-only) and the file-access log; 12b (1.12.0): "The AI may read" per folder (off by default) and the AI's lines in the log (marked AI); writes and the app's output folder: later, when I ask.
  - **Gallery:** default view and size.
  - **Phone & remote:** the wizard, paired devices, push, read-only mode, confirm on PC.
  - **Batch** (Phase 15): the main folder for batch jobs, the batch budget.
  - **Video & animation:** says OpenAI video isn't available (shut down); ffmpeg (download / my own / remove), conversion defaults, GIF defaults (Phase 7); Google video options (Phase 9b): model, length, resolution, aspect ratio, what Google keeps.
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

- **A fake server per provider** (local mocks: OpenAI now, with its Files and Batch API from Phase 15, Gemini from Phase 9, Claude from 1.13.0, a fake OpenAI-compatible custom endpoint from Phase 10a, later Atlas Cloud, including slow "submit, check, download" jobs) for tests and `npm run dev -- --fixtures`. Sample sessions, images, videos and costs make every screen look real **without spending anything**. Fixtures mode shows fake paths and names only.
- **Unit tests** for:
  - cost math, budget guard (per provider and overall), credit period math (month boundaries, proration, time zones);
  - **provider contract tests**: every provider passes the same tests against its fake server;
  - rebuilding a conversation from the local copy alone (no provider-side state);
  - long-running jobs: progress, cancel, resuming after an app restart, never paying twice;
  - mix and match: a chat from one provider creating and editing images with another provider's model through the app's own tools (with the fake providers);
  - the message queue: order kept, edit/remove, "Stop and send now", budget check at send time, queue kept (not auto-sent) after a restart;
  - a crash mid-stream keeps the partial reply as "interrupted";
  - cost math for every pricing unit (tokens, images, seconds, megapixels, credits) and "unknown price" handling;
  - result downloads only from URLs the provider returned, without the API key;
  - file naming and never-overwrite;
  - the Trash;
  - lineage;
  - key storage (no plain text);
  - the network allow-list;
  - phone pairing and auth;
  - the file-access guard (Phase 12): outside folders, `..`, symlinks/junctions, `.lnk` shortcuts, 8.3 short names, alternate data streams, device names, letter case, hard links, credential files, the data folder, a swap between the check and the open, a folder removed while open (12a); the AI's tools only in folders it may read, the file card's content matching exactly what each provider gets (SHA-256), Cancel and its group, the phone never Sending or getting content, an OK for another card, prompt injection in a file, what was read never in a later message (12b); writes only to the output folder after confirmation (when writes are built);
  - skills (Phase 14a): Direct mode never gets skill text (the outgoing prompt is exactly my text, apart from leading and trailing whitespace), and `load_skill` can read nothing but enabled skills;
  - the prompt helper (Phase 14b): it never sends anything to an image model, a helper message never carries a mask or markup, and image notes reach Direct only through the block I insert.
- **Skill-picking check** (Phase 14a on): a short real-data check that a real chat model reads the right skill before making the image (cases, cost limit and pass bar in `docs/phase-14-image-upgrade.md`). Never part of `npm test` or CI.
- **Playwright** browser tests for the chat, gallery, settings and phone screens. They clean up their own temp folders.
- Screenshots for docs: fixtures mode only, never real data.

---

## Phases (one PR each; plan first, then wait for my OK before building)

**Done:** Phases 1–8 (release 1.0.0, published 2026-11-24: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.0.0), 9a (release 1.1.0, published 2026-11-28: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.1.0) and 9b (release 1.2.0, published 2026-11-30: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.2.0; fix release 1.2.1 the same day). Phase 11 (release 1.3.0, published 2026-12-01: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.3.0) was built before Phase 10. Phase 10a (release 1.4.0, published 2026-12-01: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.4.0); the rest of Phase 10 is on hold (below). Phase 14a (release 1.5.0, published 2026-12-01: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.5.0), 14b (release 1.6.0, published 2026-12-02: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.6.0) and 14c (release 1.7.0, published 2026-12-03: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.7.0): Phase 14 is done. Phase 15 (release 1.8.0, published 2026-12-06: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.8.0; fix releases 1.8.1 on 2026-12-06 and 1.8.2 on 2026-12-10: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.8.2). Nano Banana 3 (release 1.8.3, published 2026-12-11: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.8.3) and fix release 1.8.4, test stability (published 2026-12-13: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.8.4). The Model manager (release 1.9.0, published 2026-12-15: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.9.0). Money robustness part A, the final limits check (release 1.9.1, published 2026-12-15: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.9.1). Money robustness part B (release 1.9.2, published 2026-12-16 UTC: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.9.2). High resolution part A (release 1.10.0, published 2026-12-16: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.10.0) and part B (release 1.10.1, published 2026-12-17 UTC: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.10.1). The 1.10.2 money fixes (item 20; release 1.10.2, published 2026-12-17: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.10.2). Phase 12 in two PRs: 12a (release 1.11.0, published 2026-12-18: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.11.0) and 12b (release 1.12.0, published 2026-12-19: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.12.0). The README refresh and public-release prep (docs only; the repo is public since 2026-12-20). 1.12.1, money and data fixes (item 21; release 1.12.1, published 2026-12-22: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.12.1). 1.13.0, Claude chat models (item 22; release 1.13.0, published 2026-12-23: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.13.0). 1.14.0, code art (item 23), built in `feat/1.14-code-art`. Next: research on local models. Later: Phase 13 (paused until I ask) and the items under "Later (not scheduled)".

Add-ons (MCP servers, skills, plugins): see [docs/future-addons.md](docs/future-addons.md) (add-ons after 1.0; Step 0 built before Phase 4).

1. ✅ **Foundation:**
   - project setup, app shell (sidebar, routing, Back/Forward, command palette, themes);
   - data storage, Trash;
   - OpenAI key setup, connection test and models list;
   - fake API server and fixtures mode;
   - Settings page framework.
2. ✅ **Chat sessions & image generation:**
   - the **provider interface** (see Providers), with OpenAI as the first provider. A test-only fake second provider proves that sessions, chat and images don't depend on OpenAI-specific code. The interface (types only, not the providers themselves) already covers long-running "submit, check, download" jobs, every pricing unit, custom endpoints and user-entered hosts, so Phases 9–10 don't need a redesign;
   - sessions (create, rename, pin, archive, branch, search);
   - Chat mode via the Responses API image tool with streaming;
   - chat model and image model chosen separately: OpenAI's built-in image tool when both are OpenAI, and the app's own "create/edit image" tools otherwise (see Mix and match). Tested now with the fake second provider; the real mixing arrives with Phases 9–10;
   - sending while the model works: the message queue, "Stop and send now", background progress cards, several sessions busy at once (see Chat screen);
   - saving as it streams, "interrupted" replies with Retry, queued messages kept after a restart;
   - Direct mode;
   - image cards, auto-save to the library, costs per message and session (stored per provider).
3. ✅ **Edits & references:** reference images (attach, paste, drag), edit an existing image, mask editor, variations, transparent backgrounds, lineage.
4. ✅ **Gallery & files:** grid, filters, search, collections, tags, favorites, compare, bulk actions, rename and export, metadata.
5. ✅ **Projects, presets, billing & budget:**
   - projects (instructions, defaults, references, drag sessions);
   - style presets;
   - monthly credit tracking, optional Admin Costs API, budget guard (built per provider from the start, with OpenAI as the only provider for now).
6. ✅ **Phone companion:** the Tailscale wizard, pairing, PWA, generation from the phone with the budget guard, push on completion.
7. ✅ **Animated images** (two PRs):
   - **7a (0.7.0):** GIF output from GPT-Image 2.6; animations play with Pause and respect reduce motion; the Animated filter; the SVG safety check and `svg.model`; the one-time ffmpeg download (or my own); conversions to GIF / animated WebP / MP4 / WebM from an animation or stills.
   - **7b (0.7.1):** the ffmpeg toolkit (see Animated images & video).
8. ✅ **Polish & release 1.0:**
   - README with a table of contents and every feature (screenshots from fixtures);
   - performance pass (measure on a large library);
   - cleanup;
   - `npm run dist`, install, and the GitHub Release.
9. ✅ **Google Gemini** (two PRs):
   - **9a (release 1.1): chat and images.**
     - Gemini key(s) in Settings → Providers & accounts (several named keys per provider for every provider, one in use), connection test, models from the Gemini API, capability map;
     - Gemini chat models in Chat mode through the Interactions API (`store: false`), mixing with any provider's image model through the app's own tools;
     - the Nano Banana image models for generation and edits;
     - the gallery's provider filter, a Google price table, Google credit tracking (the Google AI Pro monthly credit, "billed to card" past it), a fake Gemini server and provider contract tests, the allow-list update;
     - API keys only, never a Google sign-in.
   - **9b (release 1.2): Google video and audio** (two PRs; approved 2026-11-28).
     - **PR A** (`feat/phase-9b-video`, no version bump): Gemini Omni 1.2 Flash video (text-to-video and image-to-video, see Animated images & video), with cost preview and confirmation, the video budget, background progress, resume after a restart, saved to the library and gallery; `create_video` from any chat and Direct mode; Settings → Video & animation.
     - **PR B** (`feat/phase-9b-audio`, after PR A merges): audio in conversions (mute, volume, add an audio track from a file I pick; a clip keeps its sound with trim and fade), and release 1.2.0.
10. **More providers & custom endpoints:** for now **10a (release 1.4.0, ✅ published 2026-12-01) only** (approved 2026-11-30; research of 2026-11-30 in the plan; updated the same day):
    - **10a (1.4.0) custom OpenAI-compatible endpoints**, `feat/phase-10a-custom`: chat (Chat Completions, streamed) and images (`/images/generations`, one image per send, each `create_image` call through the gate). Hosts you add in Settings only (HTTPS, or `http://localhost`; a base at the origin root works), allowed only once saved and only while they exist; a built-in provider's host can't be added. A key is bound to its endpoint's base (a different base drops it). Prices you enter (blank = unknown: no tools for that chat model, every request asks, and with the daily cap on it's a hard stop; $0 never asks "billed to card"); no usage reported settles at exactly what was held. An image link is downloaded only from the endpoint's own host while it exists, once, without the key, no redirects. No video, edits or PDFs.
    - **Atlas Cloud** (Kling, Seedance, Seedream): later, when funded. **Microsoft Foundry:** not planned for now. **Runway:** dropped (its terms allow training on inputs and outputs). A later provider makes one image or clip per send; every video asks on the PC first; no restart recovery for video.
11. ✅ **General chat mode (release 1.3; built before Phase 10):** text chat with GPT, Gemini and other providers' chat models, attachments, no image tool unless I switch modes; mode per session or per message; costs and budget as usual.
12. **PC file access (two PRs, after 1.10.2 and using the app for real; order agreed 2026-12-16):**
    - **12a (1.11.0) approved folders and the Files page** (plan approved 2026-12-17), `feat/1.11-file-explorer`: driven only by me, PC only. Settings → File access: approved folders (the Windows folder picker; at most 20; no drive roots, USB too; no network/UNC paths; not the data folder, AppData, Windows, Program Files or ProgramData, in them or holding one; no nesting either way; never reset, never backed up: `file-access.json`) and the access log (approve, remove, preview, attach, Show in folder and every refusal; never content; 90 days, at most 10,000 lines: `file-access-log.ndjson`). The Files page: list or grid with thumbnails (memory only), sort, search by name; the preview pane (an image, over 40 MP the 512 px thumbnail; text, every type Attach a file takes; a PDF's size; an online-only file only on Load preview: more than 4 KB with no room on the disk, fallback if that guess doesn't hold: no automatic thumbnails in the OneDrive folder) read 0.25 s after a file is selected; actions only there: attach as the image to edit, a reference or a file, tied to the preview's SHA-256, through the existing attach path, into the chat in "Attach to"; Show in folder. The guard (every access, at the moment it happens): the window sends an id and names only; never a link, junction or shortcut followed; the exact real path (8.3 names and letter case refused); no `..`, `:`, device names, trailing dot or space; key and credential names (incl. `.git`, `*.dpapi`, `*.keystore`, `*.jks`, `*.p8`, `*.gpg`) never listed or read; hard-linked files refused; one handle per read, the same file, dropped if the folder was removed meanwhile. The composer's "From your folders" button. Fixtures: two sample folders, no picker. Fallbacks: Grid → list only; the Attach-to box → a new chat and the chat you came from; the composer button dropped; guard findings P1/P2 in two Codex rounds → stop and bring them to me;
    - **12b (1.12.0) the AI's file tools** (plan approved 2026-12-18), `feat/1.12-file-tools`: `list_folder`, `search_files` (names only) and `read_file` (text in pieces of 50,000 characters; PNG, JPEG and WebP images whole, only for OpenAI and Gemini chat models that take them: tool results carry them, checked 2026-12-18; a custom endpoint's tool results are text only; never PDFs: Codex round 1), through 12a's explorer and guard, only in folders with "The AI may read" on (off by default; your two folders too). Chat and General mode on the PC; never a phone message, Direct, "Write the prompt" or Animate SVG. Every call reads once and shows a file card (reason `file`, its own card id): exactly what would be sent, where it goes and how long that provider keeps it (OpenAI: store: false, as for any request carrying a file's content, never resumable (Codex round 2), with its abuse logs up to 30 days; Google store: false with its abuse logs 55 days; a custom endpoint: depends on it), what it adds to the next request; Send (PC only) sends exactly that, Cancel sends nothing and turns the file tools off for the rest of the reply. Free; the next step goes through the whole gate. Data markers with a random tag; the guidance names the folders (never paths) and says file content is data. What was read goes in its reply only (the provider note is dropped after a reply that sent any; a line says what was read). "What was sent" records each read (never its content); the access log marks the AI's lines. Writes (only into the app's output folder, after my OK, never over a file): later, when I ask;
    - both follow hard rule 9.
13. **Subscriptions (paused until I ask; research first; build only if allowed):** Research, write up the findings and the terms with links, and wait for my OK before building anything. Starting points (found 2026-11-17, re-check all of them):
    - **OpenAI "Sign in with ChatGPT" with plan usage** (launched September 29, 2026). An official sign-in that lets apps use a Plus/Pro plan's included usage for Responses API requests. It's self-serve for open-source apps and needs approval for others. I set a per-app weekly cap in ChatGPT settings. Check: whether a private personal desktop app qualifies, which models and tools count (does the image tool?), and the developer terms.
    - **Codex CLI:** `codex exec` runs without a UI and reuses its saved ChatGPT sign-in. It's a coding agent, so check whether driving it from this app is allowed and whether it can do anything useful here (e.g. images).
    - **Gemini CLI:** Google's terms say third-party software must not use Gemini CLI's subscription sign-in to reach Google's services, and Google recommends an API key for third-party tools. Treat a Gemini subscription path as not allowed unless Google's terms clearly allow this use.
    - Only official sign-in flows or unmodified official CLIs. Never read, copy or reuse their tokens. Subscription usage is labelled in the UI, with its own limits shown. API keys stay the main path.
14. **GPT Image upgrade** (three PRs; built after 10a, before 12; design package of 2026-12-01, the 14a parts in `docs/phase-14-image-upgrade.md`):
    - ✅ **14a (1.5.0) skills and "What was sent"**, `feat/phase-14a-skills`: 12 built-in image skills (Agent Skills format), my own skills, `load_skill`, pinning per chat and project; the "What was sent" panel with Reuse in Direct; file names from the chat model and the Name box, a project's own name pattern and "Use the app's image tools".
    - ✅ **14b (1.6.0) prompt helper, reference roles, presets with images and skills**, `feat/phase-14b-prompt-helper`: "Write the prompt" in Direct mode (a General-mode message, through the gate); reference use and notes; presets that attach reference images and pin skills; starter presets. Templates moved to 14c (review round 4).
    - ✅ **14c (1.7.0) templates, print sizes, colour to transparent and keep outside the mask**, `feat/phase-14c-keep-and-print`: template presets (a fixed image with a saved mask, moved from 14b); print sizes in in/mm with PPI that set the generation size; Save for print (exact pixels, PPI written in, named after the image into a chosen folder); print guides; the colour-to-transparent recipe; pixel-exact masked edits with a check.
    - No layout, PDF or CMYK in the app: design apps do those. (Batch runs: Phase 15.)
15. ✅ **Batch from spreadsheet (release 1.8.0, built before 12; approved 2026-12-04; fixes 1.8.1 and 1.8.2)**, `feat/batch-spreadsheet`, design and doc facts in `docs/batch-spreadsheet.md`. About 100,000 recipe images for a recipe web app, one per recipe, all the same style and size, through OpenAI's **Batch API** (half price, within a 24-hour window; unfinished requests expire). This reverses the old "no batch runs" line on purpose.
    - Its own **Batch page** and **Settings → Batch** (a main folder); nothing goes into the chat list or the gallery, and nothing on the phone.
    - A **job** has a name and its own subfolder inside the main folder (never an existing one), with `masters\`, `results.csv`, `check-report.csv`, `replaced\<date>\`, and `web\` only if WebP is on. It holds its imported CSV (UTF-8; recipe_id, title, visual_description, ingredient_names, columns mappable), a style preset (A: its text; B: plus 1–2 reference images, its own commit), a prompt template, the model (`gpt-image-2.5-sunburst-2026-09-08` by default, Flare selectable; 2.6 isn't supported in batch) and the quality (Low or Medium). Style, template, model and quality are fixed after the first chunk.
    - Bad IDs (empty, duplicate ignoring case, not safe as a file name) refuse the import. A recipe whose prompt changed since its image is flagged and redone only with "Redo selected".
    - Masters: `masters\<recipe_id>.jpg`, 1600 × 1200 JPEG (`output_compression` 100), byte-exact as OpenAI returned them (their C2PA credentials stay valid): the ID is only in the file name and `results.csv`. Optional WebP copies (off by default) with the app's ffmpeg.
    - Chunks I size and OK on the PC, each with its estimate at batch price; one open chunk per job. Every chunk is recorded before it's sent and checked again after a restart; a recipe in a submitted or finished batch is never sent again. Failed, expired or cancelled rows only with "Retry failed". Results are read as a stream and saved after every image; never overwrite (Redo moves old files to `replaced\`). A final-check report.
16. **Nano Banana 3 (release 1.8.3; approved 2026-12-10)**, `feat/1.8.3-nano-banana-3`: Google's `gemini-nano-banana-3` in the capability map and the Google price table, like the other Nano Banana rows (generate and edit, one image per send; 1K, 2K, 4K; PNG asked for by name), and Background → Transparent for it only. 8K, layers, cutouts of several objects, layered SVG, upscaling and hard-mask edits wait for a later decision: `docs/nano-banana-3-findings.md`.
17. ✅ **Model manager (release 1.9.0, published 2026-12-15; approved 2026-12-13)**, `feat/1.9-model-manager`: chat models that OpenAI's or Google's models list has but the capability map doesn't are shown as "New · price not set" by a strict name rule (no image or video models; Batch unchanged). They follow the custom endpoints' unknown-price rules (every request asks on the PC, no tools, a hard stop with the daily cap on) until I enter prices in Settings (more than $0; tools and "Sees images" as for custom endpoints; never reasoning effort, PDFs, the built-in image tool or resume). Hide models per provider; a hidden, shut-down, vanished or no-longer-offered model (or one from a removed custom endpoint) is never swapped for another (review round 1, exit 3): wherever it's used, the estimate and Send say "X is hidden or not available: pick another model" and nothing is sent; Regenerate keeps its original model or asks me to pick one. Round 2: one check, made where money is held (startTurn), over every model the request uses as it's routed (chat, image, SVG author, video); hidden is matched by id; the queue and Retry stop on any blocked result. Round 3: the saved SVG author is read before any coercion (no longer offered → refused), and the image tool's remembered 2.6 → 2.5 stand-in is a model it uses (the stand-in was removed in 1.9.2). Round 4: the SVG author picker shows a saved unavailable author as "X (not available)" until I pick another; a Retry's OK works once (taken as each attempt starts).
18. ✅ **High resolution (releases 1.10.0 ✅ and 1.10.1 ✅; plan approved 2026-12-15, two PRs):**
    - ✅ **1.10.0 (PR A, published 2026-12-16: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.10.0)**, `feat/1.10.0-high-res-images`: Nano Banana 3 8K, labelled "8K (upscaled by Google)" (Google's guide says 8K "requires additional upsampling time"; transparent PNG allowed at 8K, proved in the real-data check); Gemini image answers read as they arrive (each picture decoded on the way) up to 400 MB (measured: main process about 550 MB for the largest realistic 8K reply); images over 40 MP (LARGE_IMAGE_PIXELS) shown as an on-screen preview in chat cards, Compare and the phone, refused by the mask editor and Copy image (pointing to Show in folder), and sent to chat models as their text line only. My big-file rules: the saved file is always exactly what the provider returned; smaller copies are only on-screen previews or the existing ask-first "smaller copy"; anything upscaled is labelled; offer only the formats and transparency the docs confirm per model and size. Codex round 1 (2026-12-15): strict base64, JSON whitespace read, and every image part read or the reply fails ("may have been charged"); 300 s for every image request (Electron's fetch ends one at 300 s: Known limit); Show in folder only for an image or video file in the library folder, checked on disk (never uploads, layers or pending files); every image a chat model can be sent built in one place (tool results over 40 MP as text, OpenAI's too); cards, trays, Versions and the phone's image screen always use the thumbnail; the phone's Copy refuses over 40 MP; What was sent shows image_size; 8K always "8K (upscaled by Google)". Not fixed (Known limits): several 8K images in one reply (about $0.34 each over the hold, 1.8.3's limit), and Metadata "In the PNG" adds a text chunk to PNGs. Codex round 2 (2026-12-15, at 3fdadd0): Upscale taken out whole (the agreed exit: the phone could release a queued one, Locate could slip another image past its check; Known limit: it may come back as its own feature); Open with Windows taken out (through a repurposed former library folder it could open an unrelated file); Show in folder keeps round 1's check (it only selects a file in Explorer, never opens it), and the 40 MP refusal lines point to it; the decoder cancels the response body in one place however its reading ends early (bad data, too large, Stop, timeout, any error): its last fix (any P1/P2 in it in round 3 → the plain 400 MB read, its measured memory as a Known limit). On main, fixed here: an image part with zero bytes makes the reply unreadable ("may have been charged"; never saved), and the phone's Copy refuses an image whose size it can't read (never downloads the full file). Follow-ups (on main, not fixed here): the phone viewer loads an 8K version's full file before its size arrives (Known limit); several returned images can exceed a single-image hold (Known limit since 1.8.3); "In the PNG" metadata changes the saved bytes (documented).
    - ✅ **1.10.1 (PR B, published 2026-12-17 UTC: https://github.com/Beaulewis1977/image-studio/releases/tag/v1.10.1)**, `feat/1.10.1-omni-high-res` (plan approved 2026-12-16): Gemini Omni 1080p and 4K inline (store: false, the same streamed request; no change to hard rule 3), labelled "upscaled by Google" wherever they're offered. Real-data check (2026-12-16): a 3 s clip at each came back inline (1080p in 36 s, a 3.7 MB answer; 4K in 100 s, 11.3 MB; Google's answer started after about 15 s at both, then nothing until the clip); longer lengths are estimated from the time to the clip in a straight line and offered while it's 150 s or less and the answer 96 MiB or less (my choice after the check): 1080p up to 12 s, 4K up to 4 s. Both clip waits are 290 s (Electron's fetch ends a request at 300 s); every clip's length is fitted in one place in the main process before its estimate, whatever its source. Codex round 1's finding 1 (an edited waiting message asks again) was reverted after round 2 (the agreed exit; a Known limit). The Files API link route (it needs `store: true`) only as its own plan with my OK. Its follow-ups (an OK counts only for its card; an estimate in progress writing back an older copy) are 1.10.2 (item 20).
19. ✅ **Money robustness (releases 1.9.1 ✅ and 1.9.2 ✅; approved 2026-12-14; before High resolution):**
    - ✅ **1.9.1 (part A, published 2026-12-15)**, `fix/1.9.1-final-check`: a final limits check as the very last step before every paid request (every chat step, OpenAI and custom-endpoint images, Gemini chat, images and video, from Direct mode and the chat's tools): if any limit setting changed since that request's last gate decision (my OK, or the gate passing without one), nothing is sent or held and it says "Your limits changed" (ask again). Batch keeps its own rules. Review round 1: every gate decision carries the limits it was made under to the final check (never read again later). Cap fitting (a later step cut to fit the daily cap) drew findings in rounds 1–3, so it was removed (round 3, the agreed exit): a later step the daily cap blocks is never shortened; the reply ends with "Daily cap reached" (nothing sent, held, counted or "may have been charged" for it); a blocked gate result never sends (a later step passes the full gate, asks on its Next step card, or the reply ends), and the claim checks the step's own estimate against the cap again as it's held. Every exit that ends a reply after its tools ran (cap stop, Skip, "Your limits changed", "Send now", the step limit, any other) rebuilds the provider's note with each call's result (closeAfterTools, once after the loop). Settling at held prices (rule 2) was dropped after findings in rounds 1 and 2 (pre-agreed exit): a price changed while a request waits or runs is what it's counted at (Known limit).
    - ✅ **1.9.2 (part B, published 2026-12-16 UTC; plan approved 2026-12-15)**, `fix/1.9.2-money-robustness-b`, one commit per item: (1) a Google reply that came back whole but over the app's 96 MB limit says so ("Too large to keep"), stays "may have been charged", its Retry asks first, and it ends a chat reply; what was held for it is held for its day only, never in the month's totals (its agreed fallback, taken in Codex round 2: Known limit); (2) quitting waits, within its time limit, for every image whose answer is back to be saved (Direct, the chat's image tools, OpenAI's built-in tool) (a request still waiting for its answer when I quit, and a paid request sent after quitting has started: Known limits); (3) a paid tool call that fails and may have been charged (its price known or not) ends the reply after its step, as the final check's refusal does; (5) OpenAI's 2.6 → 2.5 image-tool stand-in is removed: the tool always gets the model I picked, and a refusal ends that request (not charged); (6) Duplicate treats anything still being made (a Direct video's clip included) as a restart does ("may have been charged"), and a stopped reply says it may have been charged (PC and phone); (7) Regenerate uses all of the image's recorded options, SVG author and previews included (an author that's unavailable is refused, pointing to Reuse in Direct); (8) an option that names a model (the SVG author) is never remembered as refused: the saved author always goes; and a Gemini reply that only called a tool keeps its call and result in the context. Codex round 1 (2026-12-15): four items cut by the agreed exit, back to Known limits: the same rule for OpenAI and custom endpoints (a too-large reply from them is as on main), unique ids for a custom endpoint's id-less calls (a later call can be answered "Already done earlier"), counting a cost the jobs journal can't take (a cost that can't be written), and saving a setting before saying so (a settings write that fails after it was reported saved). Codex round 2 (2026-12-15): two more agreed exits. Item 1 went to its fallback (with the jobs journal locked, counting it said "counted at what was held" while nothing was counted or held): the hold for the day is set before any journal write, as on main, and it isn't counted in the month's totals. The round-1 fix that made the final check refuse every paid request once quitting has started was reverted (a resumable OpenAI request refused during quit kept its full hold at the next start, and a tool stopped by quitting was blamed on spending limits): a paid request can still be sent after quitting starts, as on main. Not changed (Known limits): Cancel against an already-OK'd Retry (a Retry's OK still works once, as in 1.9.0), counting at the prices a request was estimated with. Follow-ups (on main, not fixed here): a finished video's cost depends on the jobs journal write; a Direct answer with several images whose later save runs past the 5-second chat shutdown limit can lose images without a warning; a non-resumable chat request aborted while it's being prepared keeps a hold for an unsent request. Pre-agreed exits: an item with P1/P2 findings in a second Codex review round is taken out and goes to Known limits; item 1 can't be dropped and falls back to today's day-only hold, with its clear message and the chat reply ending.

20. ✅ **Money fixes: an OK counts only for its card (release 1.10.2, published 2026-12-17; plan approved 2026-12-16)**, `fix/1.10.2-ok-binds-card`, one commit per item: (1) every card (a waiting message, a Retry, a Next step and a tool card) has its own id, and an OK names the card it was given on: an OK for any other card isn't counted (nothing approved, held or sent; "This card changed …"), and a newly shown card's OK ignores presses (click or key) for about 700 ms, PC and phone (Codex round 1, finding 3: a double-click's second click lands on the replacement card); an OK when no card is showing approves nothing and runs nothing (Codex round 1, finding 5); a card saved before 1.10.2 has no id, so its first OK approves nothing (it's worked out again, as below); Skip, Cancel and Remove need no id; (2) a waiting message's or a Retry's card binds the request it was worked out for (a fingerprint: the message, which attachments and files it has (not their bytes: a file replaced meanwhile, with Locate or an outside editor, can go under the old OK, Codex round 1, finding 4, a Known limit), its models and options as fitted, a Direct clip's length and resolution as fitted, every price table and the app's version): an OK counts only while the request still has that fingerprint; otherwise it approves nothing: the request is worked out again and the gate decides: it asks with a fresh card if it needs an OK ("Changed since your OK …"), otherwise it goes like any message that needs none (Codex round 1, finding 2: by design); in Chat and General mode the chat's own context (replies that finish while it waits, the chat's files, skills, project and system instructions) may still raise the amount without asking again, as before; (3) a backstop (a Direct image or clip never holding more than its card showed) was taken out in Codex round 1 (the agreed fallback: with the daily cap on a Direct image holds the provider's bound, not the card's estimate; a card shows the estimate, and the app may hold up to the bound until the request settles, as before); (4) a pass of the queue goes on after its estimate only if the queue is as it read it (the same messages, each the copy it read, in the same order, not paused; Codex round 1, finding 6), and Retry only with the copy of the reply and its message it read: otherwise nothing is written, held or sent, and the queue looks again (a Retry also doesn't start while another reply started meanwhile). Clip OKs stay PC-only. Fallbacks: card ids on Next step and tool cards → back to main's keyed waiters; cards from before 1.10.2 → back to queued at start; prices out of the fingerprint; the "Changed since your OK" line, item 3, or item 4's Retry part dropped. Items 1, 2 (waiting messages and Retry) and item 4's queue rule with P1/P2 findings in two Codex rounds: stop and bring them to me.

21. ✅ **Money and data fixes (release 1.12.1, published 2026-12-22; plan approved 2026-12-22)**, `fix/1.12.1`, one commit per item: (1) OpenAI's `previous_response_id` is used only between a reply's own tool steps (the agreed fallback, taken in Codex round 1): a new message or a Retry always sends the whole chat from the app's copy, so the gate sees all of what's billed (1b: so a failed or stopped reply is never missing); a continued step is estimated and bounded by the tokens OpenAI reported for the step before plus the new items (`ChatOps.carried`), never less than the app's copy; an OpenAI reply that finishes without its whole usage (input and output tokens) settles at what was held and is never continued from, as for a custom endpoint, and its image tool's own usage still gives its images their cost (never counted twice); a Stop racing completion, a restart and a read-back without usage stay as before (held for that day only, never in the month's spend; an unconfirmed Stop's hold goes at midnight): Known limits for a later fix release (settling every end in one place was reverted after Codex's re-check, 2026-12-22); (2) a tool, image or video card (and the chat model, and the phone) never gets the provider's own error words: each provider's error function marks them (`quoting`), `cardError` keeps the kind and HTTP status, the app's own words stay; (3) a copy the app makes of an attachment and its record are saved together or not at all (`edits/save-copy.ts`; never my original, never a generated image); small fixes: Google's 55 days cited right, LICENSE installed, the shortcuts sheet, a race-free test, the screenshots' check (`scripts/shot-guard.cjs`, my git-ignored `scripts/private-names.local.txt`), "Text, 10 B", the access log updating by itself. Stop rule: item 1 or 2 with P1/P2 in two Codex rounds → stop and bring them to me; item 1's fallback: affected requests don't chain.

22. ✅ **Claude chat models (release 1.13.0, published 2026-12-23; plan approved 2026-12-22)**, `feat/1.13-claude`: a native Anthropic provider (hard rule 3's line), chat only. Claude in Chat and General mode with the app's image, video, `load_skill` and file tools; one request per OK, never sent again by itself. Usage: uncached input, cache writes, cache reads and output each at their own price, all input counting toward Haiku 5.5's 100,000-token step; estimates and bounds price all input as a cache write; a later step counts what Claude reported for the step before (`carried`). `inference_geo: global` always (US-only costs 1.1×). A reply's thinking goes back only while nothing before it changed, else all of it is left out. Where a tool can't be forced (Opus and Sonnet 5.5 and 5.6, Fable 5.1 and 5.2), a painted edit that made no edit says so. A picture over Claude's limits goes as a text line; one attached to the message stops it before it's sent. Prompt caching on every request. A custom endpoint already on api.anthropic.com keeps working; new ones are refused. Animate SVG works with Claude models. Not included: Batches, Files, web search, fast mode, fallback to another model, showing thinking, the Admin-key spend report. Stop rule: the client and allow-list, prices, chat or tool-step commits with P1/P2 in two Codex rounds → stop and bring them to me; fallbacks: never send thinking back; no caching. Codex round 1 (2026-12-22): one form check per built-in provider's keys, in every field and when a saved key is read; a bound is priced at the highest rate its tokens can be billed at (`boundLines`: every input kind, every price step it can reach), whatever my own prices; the allow-list has exactly POST /messages and GET /models, and custom endpoints are checked by host; a picture over Claude's limits is refused on its file card (`ChatOps.imageProblem`); no usage from a model with no price stays unknown; a painted edit's "no edit" is decided when the reply ends; PDF pages aren't counted (Known limit): a refusal says what to do. Codex round 2 (2026-12-23; the stop rule was hit, my decision: one simple rule each): the stricter host check is for new endpoints only (a saved one loads as before 1.13.0, its key never deleted by an upgrade); with Claude a file image that would be the 21st in the request is refused on its card; a kept fixtures folder starts whatever its keys are called; the painted edit's "no edit" is said at the one place every reply ends; a Gemini chat reply without its whole usage (input and output, output above 0 when it made anything) settles at its hold (unknown with no price). Not changed (Known limits): reversed price steps can hold more than the bill; an OpenAI image edit without a modality breakdown can settle slightly over its bound with my own prices.

23. **Code art (release 1.14.0; plan approved 2026-12-23)**, `feat/1.14-code-art`: Create's "Code drawing (SVG)" row (`SendOptions.codeDrawing`, per chat, Chat mode only) makes the chat model draw as SVG code with `draw_svg` and `edit_svg` (`src/main/tools/draw-tools.ts`), and nothing else is offered then: no image or video tool, file tools, skill list or `load_skill`. SVG only, never JavaScript or canvas. Rules:
    - **Money:** 32,000 output tokens (thinking included) are estimated, held and sent as the limit; one request per message: the reply ends with its drawing call, saved or refused (its card says why); a refused drawing is never tried again by itself, and only an answer's first drawing call runs, Animate SVG's too (Codex rounds 1 and 2). The estimate, gate and hold count exactly the output limit that's sent, for Animate SVG too. A message is a code drawing or "Animate SVG", never both.
    - **Changes:** the current drawing (the newest one `draw_svg` or `edit_svg` made in this chat's replies, or `drawFrom`, the reply's image picked; never an attachment) is decided once, as the message's turn in the queue comes and before its first estimate, and saved with it (`Message.drawing`): the estimate, the gate, the OK, the run and every Retry use that one. It goes with the message as cleaned code in data markers, in that reply only, and is in the estimate. Animate SVG's source goes the same way, never in the instructions. `edit_svg`'s finds must match exactly once. The whole result is cleaned and checked again, at most 100 KB, and saved as a new image; the original never changes.
    - **Drawn live only when safe (every SVG, whatever made it):** the cleaner, then `svg-limits.ts` (counts copies without drawing: 50,000 elements, 2,000,000 points, 64 levels, 500 SMIL animations, 256 KB of CSS, copies counted for each; raise `SVG_CHECK` with any change to it or the test draw, so no earlier result counts; it runs in the main process, so it must stay fast: sums, never lists copied onto each shape), then a test draw of at most 10 s in a hidden window of its own whose process is ended (`svg-show.ts`). A written drawing that fails, or that a browser can't read, is refused; any saved SVG that fails (OpenAI's, or an old one) is kept unchanged and shows "Too complex to preview" with View code and Show in folder, on the PC and the phone. Never serve an SVG to the window or the phone except through `SvgShow.forShow`; its pixels (a PNG copy, the mask editor, on the phone too) come from `SvgShow.pixels`, drawn in the hidden window. Until an SVG has been checked, its still thumbnail shows (`svgDrawn` absent).
    - SVGs go to chat models as their text line, never as a picture. A provider's note with a call to a tool that writes SVGs is never saved, and dropped when an older chat is opened (`noteToKeep`).
    - Save for print draws an SVG at the print's pixels; every render goes through `toRender` (the SVG's own shape in CSS pixels, inches and millimetres included, and a missing `viewBox`; never the file) and keeps the root's own cleaned inline style (`src/preload/svg-root.ts`). Animated SVGs are recorded as moving (Pause, reduce motion, a still thumbnail).
    - The `code-art` skill is auto-included for code drawings and never listed in other chats (it can be pinned there by hand).
    - Stop rule: the limits, SVGs-as-text, money or `edit_svg` commits with P1/P2 in two Codex rounds → stop and bring them to me; fallbacks: `edit_svg` becomes a full redraw; the pause and print commits can be dropped.

**Later (not scheduled):**
- **AI file writes** (Phase 12): only into the app's own output folder, after my OK for each, never over a file; planned when I ask.
- **Genie** (Google's real-time interactive worlds, Genie 4 on the Interactions API). Research it (models, prices, terms, how a world is streamed and saved) and plan it as its own phase when I ask.
- Local chat models as custom endpoints.
- Local ComfyUI images (through a local model manager); local edits and video as their own phases.
- Upscale as a standalone PC-only button.
