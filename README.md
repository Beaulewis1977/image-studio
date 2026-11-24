# Image Studio

A Windows desktop app for generating and editing images with the OpenAI API, organized into projects and chat sessions, with a searchable gallery and an optional phone companion over Tailscale. Billed to your OpenAI API account (your monthly API credit), not your ChatGPT plan.

> **Work in progress.** Phases 1–7 are in place: the app shell and settings, chat sessions with image generation, edits and references, the gallery (search, filters, collections, compare, rename, export, Locate… and import), projects, style presets, billing and budgets (your monthly API credit, budgets with warnings and a hard stop, OpenAI's Costs API with an optional Admin key), the phone companion over Tailscale, and animated images: GIFs from GPT-Image 2.6, and a free ffmpeg toolkit on your PC (convert, edit, combine and extract animations and stills, captions and watermarks, animated SVG). Polish and 1.0 come next. See [CLAUDE.md](CLAUDE.md) for the build spec and phases and [CHANGELOG.md](CHANGELOG.md) for what each release added.

![Home](docs/screenshots/home.png)

## Develop

Requires Node 24 (see `.nvmrc`) on Windows 10/11.

```powershell
npm install
npm run dev                 # the app, with your real data (%APPDATA%\ImageStudio)
npm run dev -- --fixtures   # sample data and a fake OpenAI server: nothing real, nothing charged
```

| Command                | What it does                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `npm run check`        | typecheck, lint, formatting, all tests, build                                                                  |
| `npm run check:fast`   | typecheck, lint and unit tests (no browser tests): a quick check while working                                 |
| `npm test`             | unit tests (Vitest) and browser tests (Playwright + Chromium)                                                  |
| `npm run screenshots`  | builds, then captures `docs/screenshots/` in fixtures mode (fails if a real user name, path or key would show) |
| `npm run dist`         | NSIS installer and portable exe in `release/<version>/`                                                        |
| `npm run perf:gallery` | builds, then measures the gallery on 5,000 fake images in a temp folder (numbers only; `-- 20000` for more)    |

Pull requests into `main` that are ready for review run the same checks on GitHub Actions, plus packaging with the asar check: types, lint, formatting and most unit tests on Linux (quick), and the browser tests (in two halves side by side), the unit tests that need Windows, the build and packaging on Windows, with one "CI result" status for all of them. See [.github/workflows/ci.yml](.github/workflows/ci.yml). Drafts run nothing (run `npm run check` locally while working; marking the PR ready starts the checks), `main` isn't checked again after a merge, and a manual run checks any branch. This keeps billed runner minutes down. The checks use the fake OpenAI server only, so they need no secrets and never call a paid API.

## Phone companion

Use Image Studio from your phone over your own [Tailscale](https://tailscale.com) tailnet: Settings → Phone & remote walks you through it (Tailscale on the PC and the phone, then a pairing QR code). Off by default.

- **On the phone:** your chats and projects, the chat with streaming replies, the queue (Send now, Queue, Stop and send now) and partial previews; the composer with the Chat and Create pickers and options; attach photos (iPhone's picker converts HEIC to JPEG); edits, variations and mask editing by touch (two fingers zoom and pan); the gallery with search and favorites; an image's details, tags, rename and Save to phone; optional push alerts.
- **On the PC only:** keys, settings, budgets and billing, the Trash, export, import, folders, and every OK the phone can't give: a budget's hard stop ("Send anyway"), anything billed to your card, video and add-on approvals always; everything else too while **Confirm on PC** is on (the default). The phone shows "Confirm this on your PC". The daily cap can't be passed from anywhere.
- **How it's kept private:** the PC listens on 127.0.0.1 only and `tailscale serve` publishes it to your tailnet (never Funnel, never a router port). Each phone has its own token (only its hash is kept; revoke any time; forgotten after 30 days unused), always in a header, never in an address. The phone never gets a key, a file path or your data folder; images come by id only. Read-only mode lets phones look and download only.

|                                                   |                                                   |                                                       |
| ------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| ![Phone: chats](docs/screenshots/phone-chats.png) | ![Phone: a chat](docs/screenshots/phone-chat.png) | ![Phone: gallery](docs/screenshots/phone-gallery.png) |

![Settings: Phone & remote](docs/screenshots/settings-phone.png)

## Safety

- The app only talks to `https://api.openai.com` (every request is checked against an allow-list); fixtures mode and tests only talk to a local fake server. With phone push alerts on, it also sends encrypted alerts to your phone's push service (Google, Apple or Mozilla), only at the address your phone gave.
- API keys are encrypted with Windows (Electron `safeStorage`), shown masked, never logged.
- The optional Admin key is only ever sent to one read-only request (OpenAI's Costs API, `GET /v1/organization/costs`), never to make images.
- Spending: every request shows its estimate; monthly budgets warn at 75% and 90% and can be a hard stop ("Send anyway" on the PC only, never from the phone); the daily cap can't be confirmed past.
- Deleting moves things to the Trash; deleting for good always asks first.
- Your image files change only through what you click (rename, Move to Trash, Locate…). Export makes copies, never over a file, with location data removed by default.

## Screenshots

|                                                      |                                                                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| ![First run](docs/screenshots/first-run.png)         | ![Settings: generation defaults](docs/screenshots/settings-generation.png) |
| ![Model picker](docs/screenshots/model-picker.png)   | ![Trash](docs/screenshots/trash-light.png)                                 |
| ![Gallery](docs/screenshots/gallery.png)             | ![Gallery: an image's details](docs/screenshots/gallery-details.png)       |
| ![Billing](docs/screenshots/billing.png)             | ![A project](docs/screenshots/project.png)                                 |
| ![Style presets](docs/screenshots/style-presets.png) | ![Settings: billing & budget](docs/screenshots/settings-billing.png)       |
