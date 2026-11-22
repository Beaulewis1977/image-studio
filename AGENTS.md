# Agents

Instructions for AI coding agents working in this repo. The full build spec
and the hard rules (files, keys, network, spending, git) are in
[CLAUDE.md](CLAUDE.md); follow them too.

## PR review and CI policy

Use the fewest runs needed without weakening verification.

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
