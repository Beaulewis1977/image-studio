# Security

Image Studio is a Windows desktop app that holds your AI providers' API keys and spends money on your behalf, so security problems matter. Thank you for reporting them privately.

## Reporting a problem

- Use GitHub's private vulnerability reporting: on the repository's **Security and quality** tab (or its **Advisories** page), click **Report a vulnerability** ([how it works](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)). If that button isn't there, open an issue that only asks for a private way to report, with no details of the problem.
- Please don't open a public issue, discussion or pull request for a security problem.
- Include the app version (Settings → Advanced → About), what you did, what happened and what you expected. Use fixtures mode (`npm run dev -- --fixtures`) or test keys for anything you show: never send a real API key.
- It's a personal project: expect a reply within about a week. There's no bug bounty.

Only the latest release gets security fixes.

## What counts

Anything that breaks a promise below, for example:

- An API key leaving the PC for anything but its own provider, shown unmasked, written in plain text, or written to a log.
- A request to a host that isn't on the allow-list (see [Privacy](PRIVACY.md)), a redirect being followed, or a key sent along with a result download.
- A paid request sent without the estimate and OK the app promises, past a hard stop or the daily cap (which doesn't count video or Batch: they have their own budgets), or paid twice by a retry.
- Reading outside an approved folder (through `..`, links, junctions, shortcuts, 8.3 short names, alternate data streams, device names…), anything written, renamed, moved or deleted in one, anything the AI's file tools read sent to a provider without its card's **Send**, or what a file card held reaching the phone.
- The phone companion answering without a pairing, a token that still works after it's revoked or expired, or the phone getting a key, a file path, what a file card held, or an OK that only the PC may give.
- A script or an outside link surviving the SVG clean-up.
- Anything deleted outside the app's own folders, or deleted for good without asking.

## How keys and data are handled

- **Keys** are encrypted with Electron's [`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage) (its asynchronous API; DPAPI on Windows). If Windows can't encrypt, no key is saved at all. Keys are decrypted only in the app's main process: every saved key once at startup, used or not, so the log's redaction can recognize it, and they stay in that process's memory while the app runs. A key is in the window only while you type or paste it in to save it; after that the window gets only its masked form. Every saved key is registered with the log's redaction, so it's never logged. A key goes only to its own provider's host (a custom endpoint's key is tied to the base address you added it for), never to the phone, and never into a backup.
- **Network:** every request is checked against an allow-list before it's sent, redirects are never followed by themselves, and there's no telemetry and no update check. The hosts are listed in [PRIVACY.md](PRIVACY.md).
- **The app's windows** run sandboxed with context isolation and no Node.js; they can't navigate away or open other windows (a link to a provider's site opens in your browser). The packaged app has Electron's [fuses](https://www.electronjs.org/docs/latest/tutorial/fuses) set: no "run as Node", no `NODE_OPTIONS` or inspector arguments, and it only runs its own, integrity-checked `app.asar`.
- **Spending:** an estimate before every paid request, monthly budgets with warnings and an optional hard stop, a daily cap that can't be passed (it doesn't count video or Batch, which have their own monthly budgets), and a final check of your limits as the very last step before each paid request is sent. An OK counts only for the card it was given on.
- **Your folders** (from 1.11): only folders you approve with the Windows folder picker, read-only, checked at the moment of every access (`src/main/files/guard.ts`). The AI's file tools (from 1.12) work only in folders where you turned **The AI may read** on. The app reads a file the AI asks for on the PC to show its card; nothing from it goes to a provider until you press **Send** on that card, on the PC. While the tools are offered, the chat model's instructions name those folders, and later requests in the chat say which files were read or cancelled (names and search words, never content). A file you attach yourself (the Files page's **Attach**) goes with the chat like any attachment, with no card.
- **Phone companion** (off by default): the PC listens on `127.0.0.1` only and `tailscale serve` publishes it to your own tailnet (never Funnel, never a router port). Pairing uses a single-use code that expires after 5 minutes, with at most 5 wrong tries. Each phone gets its own random token: the PC stores only its SHA-256, and the phone keeps the token itself in its browser storage to stay paired. You can revoke it, and it's forgotten after 30 days unused. Read-only mode and "Confirm on PC" limit what a phone can do.
- **ffmpeg** (optional): one pinned download, checked by size and SHA-256 before it's unpacked, or your own `ffmpeg.exe`. It runs as a separate program with a fixed list of arguments built from an allow-listed recipe: never a command line from you or the AI, never through a shell.
- **Tests and fixtures mode** use local fake servers only and never call a real provider.

## Known limits

- **DPAPI protects keys from other Windows users, not from other programs you run.** Electron's docs say content is protected "from other users on the same machine, but not from other apps running in the same userspace" (checked 2026-12-19). Malware running under your Windows account could ask Windows to decrypt the keys. Keep a spending limit on each key at your provider too.
- **Folder swaps:** without native code, the folder guard can't stop a program already running on the PC from swapping a folder for a link (or another folder) and back while it's being read. Every lasting change is caught, and an attach is always tied to the SHA-256 of what its preview showed.
- **Prompt injection** can't be fully prevented: a file's text can make a chat model say something wrong or ask for more. Every file read, image or video it asks for still has its own card and goes through your limits.
- **Key and credential files** are recognized by their names only (`.env`, `id_rsa`, `*.pem`, `.ssh`, `.git`…). A secret in a file with an ordinary name shows on its card like any text: press Cancel.
- **The app isn't code-signed**, so Windows SmartScreen may warn about it. Check each download's SHA-256 against its release notes.

More detail is in each release's Known limits in [CHANGELOG.md](CHANGELOG.md).
