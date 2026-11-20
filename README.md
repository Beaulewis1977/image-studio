# Image Studio

A Windows desktop app for generating and editing images with the OpenAI API, organized into projects and chat sessions, with a searchable gallery and an optional phone companion over Tailscale. Billed to your OpenAI API account (your monthly API credit), not your ChatGPT plan.

> **Work in progress.** Phases 1–5 are in place: the app shell and settings, chat sessions with image generation, edits and references, the gallery (search, filters, collections, compare, rename, export, Locate… and import), and projects, style presets, billing and budgets (your monthly API credit, budgets with warnings and a hard stop, OpenAI's Costs API with an optional Admin key). The phone companion comes next. See [CLAUDE.md](CLAUDE.md) for the build spec and phases and [CHANGELOG.md](CHANGELOG.md) for what each release added.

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
| `npm test`             | unit tests (Vitest) and browser tests (Playwright + Chromium)                                                  |
| `npm run screenshots`  | builds, then captures `docs/screenshots/` in fixtures mode (fails if a real user name, path or key would show) |
| `npm run dist`         | NSIS installer and portable exe in `release/<version>/`                                                        |
| `npm run perf:gallery` | builds, then measures the gallery on 5,000 fake images in a temp folder (numbers only; `-- 20000` for more)    |

Every pull request into `main` (and `main` after a merge) runs the same checks on GitHub Actions, on Windows, plus packaging with the asar check: see [.github/workflows/ci.yml](.github/workflows/ci.yml). They use the fake OpenAI server only, so they need no secrets and never spend anything.

## Safety

- The app only talks to `https://api.openai.com` (every request is checked against an allow-list); fixtures mode and tests only talk to a local fake server.
- API keys are encrypted with Windows (Electron `safeStorage`), shown masked, never logged.
- The optional Admin key is only ever sent to one read-only request (OpenAI's Costs API, `GET /v1/organization/costs`), never to make images.
- Spending: every request shows its estimate; monthly budgets warn at 75% and 90% and can be a hard stop ("Send anyway" on the PC only); the daily cap can't be confirmed past.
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
