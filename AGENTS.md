# Agents

Instructions for AI coding agents working in this repo. The full build spec
and the hard rules (files, keys, network, spending, git) are in
[CLAUDE.md](CLAUDE.md); follow them too. If `CLAUDE.local.md` exists (the
owner's local notes: personal details such as local paths, plans and other
apps; git-ignored, never committed), read it too.

## PR and CI workflow

- Keep a PR as a **draft** while working; CI doesn't run on drafts. Run `npm run check` locally before every push (`npm run check:fast`, which is typecheck, lint and unit tests without the browser tests, for quick checks while iterating).
- Reviews and real-data checks happen while the PR is still a draft.
- Mark it **Ready for review** once, at the end, when everything passes locally; that's the one CI run.
- After it's ready, batch any further fixes into a single push.
- Docs-only PRs skip the heavy CI jobs but still report success.
- Never push to `main`; never merge; never delete files without asking.

## Tests

- Browser tests are race-free: stubs hold async work until the test releases it.
- Node tests wait for events, never the clock: `until()` from `tests/until.ts` on the change they wait for (never `vi.waitFor`, `expect.poll` or a sleep; `npm run lint` refuses the usual forms of them in every file Vitest runs as a node test and its helpers). A check that something did NOT happen waits for the end of the work that could have done it first. Where the clock itself is tested, the line says why (`eslint-disable-next-line no-restricted-syntax -- <reason>`).

## PR review and CI policy

Use the fewest runs needed without weakening verification.

CI runs only on pull requests that are ready for review (not drafts), on
every push after that, and on a manual run; `main` isn't checked again after
a merge (approved 2026-11-22, to save billed Windows minutes). So open each
PR as a **draft**, run `npm run check` locally before every push, and mark it
ready for review once the work is done (that starts the checks). A PR that's
already ready for review is checked on every push: batch its fixes and push
once per review round.

1. Check the PR's latest commit SHA, its existing CI results, and which checks
   the target branch actually requires. If you can't verify what's required,
   say so; don't guess.
2. For review-only work, read the diff and existing check logs. Don't trigger
   CI just to review. If fixing code, batch related fixes locally, run the
   smallest relevant tests or checks, and push once when authorized. Follow
   any broader testing the repo explicitly requires.
3. After pushing, let automatic CI run. Don't manually start a duplicate run
   or rerun a passing or in-progress check. Don't count a pass on an older
   commit as evidence for the new one.
4. If a required check fails, read the logs first. Fix code failures instead
   of retrying them. For a clear transient failure, retry only the affected
   required job (and any dependents GitHub runs automatically), at most once,
   if authorized. If a required check never starts or only a full rerun is
   possible, report the blocker before triggering anything.
5. Don't trigger optional workflows or change CI, branch protection, or
   billing settings without approval. Flag optional failures if they matter
   to the change, but don't rerun them by default.

Report the commit SHA, what you tested locally, and which required checks
passed, failed, or are still pending. Don't report green until verified.

## Skills and tools checklist

Read CLAUDE.md → "Skills and tools" before changing anything there. Then:

- Skills stay text only; never add scripts, links that get fetched, or settings changes.
- Built-in skill changed? Keep the front matter valid, bump `metadata.version`, and if the `description` changed, re-run the affected cases of the skill-picking check in the real-data check.
- New or changed tool? Registry entry with the right `risk`, approval and estimate; it goes through the gate; a unit test for its strict schema and for what it can't do (custom endpoints send tools without `strict`: the tool checks its own arguments).
- Direct mode must stay exact: the unit test that compares the outgoing Direct prompt with my text must keep passing.
- In the PR description, list which skills and tools changed and the skill-picking results (if run).

## File access checklist (Phase 12)

Read CLAUDE.md hard rule 9 first. Then:

- Every access to an approved folder goes through `src/main/files/guard.ts` at the moment it happens (`resolve`, then `read` on one handle); never a path checked earlier, never `fs` on a folder's path directly.
- The window sends an approved folder's id and the names below it, never a path; a folder is approved only through the main process's folder picker.
- Never follow a link, junction or shortcut; never write, rename, move or delete in an approved folder; never open a file in another program (no `shell.openPath` / `openExternal` in file access: a test checks).
- No `files:` channel on the phone's allow-list; approved folders and the access log stay out of settings, backups and the phone.
- Every refusal is a line in the access log; never a file's content.
- Accepted (hard rule 9): without native code, the guard can't stop something already running on the PC from swapping a folder for a link (or another folder) and back while it's being read: names, sizes or a file opened in that moment could show. Every lasting change is caught, and an attach is always tied to the preview's SHA-256.
- A new rule or reader gets a test on a real temp folder, and is broken once on purpose to see a test fail.
- The AI's file tools (12b): only through the explorer and the guard, in a folder with "The AI may read" on (checked at every step and again at Send); each call reads once, and what's sent is exactly what its file card showed (compare the SHA-256 with what the fake servers got); the content is never stored (chat, jobs journal, text store, access log) or sent to the phone; reason `file` can never be OK'd on the phone; no tool may change settings, models, budgets, approvals, folders or skills; a new file tool gets the prompt-injection test (a file that asks for more).
