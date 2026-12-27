# Changelog

All notable changes to Image Studio. Versions follow the build phases in
CLAUDE.md (each phase is one pull request).

## 1.14.0: Code art

The chat model can draw: pictures and animations written as SVG code, which
you change by asking ("make the sun bigger"). Any chat model that can use the
app's tools does it; Claude is good at it. It costs text tokens only. Checked
on 2026-12-23 against Anthropic's, OpenAI's and Google's docs. No new
dependencies.

### Added

- **Create → Code drawing (SVG).** A row at the top of the Image tab, saved per
  chat. While it's picked, the chat model draws and no image or video model is
  used; the ones you picked stay as they are.
- **Changes keep the rest.** The current drawing's code goes with your message,
  and the chat model replaces only the parts it changes. Each change is a new
  image with the earlier one in Versions; the original never changes. The
  current drawing is the newest one drawn this way in the chat, or the one you
  pick with **Change this drawing…** on its card; never an SVG you attached. It's
  chosen when the message's turn comes and kept with it, for a Retry too.
- **Animations** with CSS or SMIL, with Pause and Play on the card. They start
  paused with reduce motion on, are still in the gallery, and the Animated
  filter finds them.
- **View code** (the card's menu and the gallery's details, on the PC): the
  SVG's code as text, with Copy.
- **Save for print takes SVGs:** drawn at the print's own pixels, sharp at any
  size, without ffmpeg. An SVG with another shape is trimmed evenly, and asks
  first when more than a little is cut off.
- **A new built-in skill, `code-art`**, added by itself to code drawings only.
  Any other chat gets it only if you pin it there by hand; without that, its
  instructions are the same as before.
- The phone can ask for drawings under the usual rules, and shows them.

### Spending

- The estimate, the spending gate and the daily cap count a drawing's worst
  case: 32,000 output tokens (thinking included), also sent as the request's
  limit, so it can't use more. Most drawings use far less.
- One request per drawing: the reply ends with it. One that couldn't be made
  says why on its card, and is never tried again by itself.

### Changed

- **No SVG can freeze the app.** An SVG is drawn in the app, or on the phone,
  only when it asks for a reasonable amount of drawing and a hidden window drew
  it in time. Before, a 1.6 KB SVG with a million nested copies passed the
  cleaning and could hang the window. Any other SVG is kept exactly as it is
  and shows **Too complex to preview**, with View code and Show in folder. This
  covers new drawings, Animate SVG, SVGs from OpenAI's image API and every SVG
  already in your library. To attach an SVG or paint on it, the app's window
  gets a PNG the hidden window drew, never the SVG.
- Animate SVG refuses an animation that's too complex, or that a browser can't
  read, and says why.
- **Animate** isn't available while Create is Code drawing: ask the drawing to
  move instead.
- "Regenerate", masks, variations and "Remove background" aren't offered for
  drawings the chat model wrote: no image model made them.

### Fixed

- **An SVG in a chat was sent to chat models as a picture** with later messages,
  a type none of them documents. It goes as a line that describes it now, and
  Claude no longer says it's "over Claude's limits".
- **Gemini got a whole animated SVG again with every later message**, billed but
  not in the estimate. It's sent once now, in chats from before this version
  too.
- **Animate SVG put the SVG's code in the app's own instructions.** It goes with
  your message now, marked as data.
- **An older animated SVG could play with reduce motion on** the first time it
  was shown. Its still picture shows until the app knows whether it moves.
  Compare shows the still too.
- **A conversion of an SVG with a size but no `viewBox`** was mostly empty at a
  larger size. A size in inches, millimetres and the like keeps its shape now,
  and a background set on the `<svg>` itself is kept.
- **An older SVG with no size on its record was planned as a square** before a
  conversion, so a wide one could be refused as too large. Its own shape counts
  now, in the Convert panel too.
- **On the phone, an SVG couldn't be painted on or attached as a copy.** It gets
  the PNG the PC checked and drew.
- **An older SVG with no size on its record couldn't be attached or painted
  on:** its copy or mask was refused as the wrong size.
- **Two Animate SVG calls in one answer saved two images.** Only the first runs.
- **With a PDF in the chat, Animate SVG was counted at the model's longest
  reply**, not at the limit that's sent.
- **Claude's long answers to a tool arrive as they're written.** Minutes of
  writing an SVG looked like silence, which the app ends at 290 seconds.

### Known limits

- A drawing that needs more than 32,000 tokens or 100 KB is cut off or refused.
  What was used is charged, and nothing is saved. A high reasoning effort uses
  part of the same limit.
- One drawing per message: a second one in the same answer is refused. A refused
  drawing, or a change that doesn't fit the code, needs a new message.
- A code drawing is SVG only: no JavaScript or canvas, no embedded pictures, no
  outside fonts. Letters use the fonts of the device that shows them, so text
  can look different on the phone, in another app or in print.
- The chat model doesn't see its drawing. It works from the code, so look at the
  result and say what to change.
- With Code drawing on, the chat model can't make images or videos, read your
  folders, load other skills or convert. Use **Convert…** on the card for PNG,
  JPEG, WebP, GIF, MP4 or WebM (up to 8,192 pixels wide and 40 megapixels).
- Only a chat's own SVGs can be changed, up to 100 KB. You can't edit the code
  by hand or bring in your own SVG.
- An SVG is tried when it's first shown, so an older one can take a moment. The
  count is on the safe side: a rare SVG that would draw fine can be called too
  complex (one with more than 50,000 elements, over 256 KB of CSS, or a pattern
  that fills the group it's written in, say).
- An SVG that's too complex can still be converted or saved for print; that
  runs in the hidden window and stops if it takes too long.
- Save for print doesn't take animated SVGs.
- If the app closes in the second a drawing is being saved, it can be lost. It's
  never drawn twice by itself.
- Kept: the Known limits of 1.9.1 to 1.13.0.

### Behind the scenes

- `src/main/media/svg-limits.ts` counts what an SVG draws, copies included,
  without drawing it: at most 50,000 elements, 2,000,000 points and letters,
  64 levels, 500 SMIL animations (copies too) and 256 KB of CSS. Measured with Electron 45:
  34,000 elements took 0.3 s, 340,000 took 3.3 s, and a million copies weren't
  drawn after 25 s. The count itself takes under 0.2 s on a 20 MB file.
  `src/main/media/svg-show.ts` keeps what the test draw (10 s at most) found on
  the image's record.
- `src/main/tools/draw-tools.ts` has `draw_svg` and `edit_svg`. Every result is
  cleaned and checked whole, and a drawing's code goes to the model as marked
  data.
- Each guard was undone once on purpose and a test failed.

## 1.13.0: Claude chat models

Anthropic is a provider now, for chat: Claude makes no images itself, so in
Chat mode it uses the image and video models you pick. Checked on 2026-12-22
against Anthropic's docs (platform.claude.com/docs). No new dependencies.

### Added

- **Claude chat models** (Fable, Opus, Sonnet and Haiku) in Chat and General
  mode, with their effort levels. They read your images, text files and PDFs,
  make and edit images and videos with the app's own tools, read skills, and
  use the file tools with the same cards and the same Send and Cancel.
- **Settings → Providers & accounts → Anthropic:** keys (saved encrypted, as
  the others), a connection test, and the models your key can use. A Claude
  model the app doesn't know yet shows as New until you enter its prices.
- **Settings → Billing & budget:** the monthly API credit of a Claude plan
  (entered by hand: Anthropic has no API for the balance), an Anthropic
  budget, and the Claude price table.
- **One more host the app talks to:** `https://api.anthropic.com/v1`, only its
  messages and models list, only with your Anthropic key. A custom endpoint
  you already have there keeps working; a new one is refused.
- **Prompt caching** asked for on every Claude request. With a prompt over the
  model's minimum (512 to 4,096 tokens), a reply's next step or a quick
  follow-up costs less (the cache lasts at least 5 minutes from its last
  use), and a single message costs up to 25% more for its input. A shorter
  prompt isn't cached and costs the normal price.
- **Animate SVG** works with Claude models, with its worst case in the
  estimate as before.
- `PRIVACY.md` and the file cards say what Anthropic keeps.

### Changed

- Animate SVG suggests a cheaper chat model only when you have a key for it.
- The price table says "Cache write (short)" and "(long)": the times differ
  between OpenAI and Anthropic.
- **A key from another provider is refused** in every built-in provider's
  field, before it's saved or used (an Anthropic key, an Admin key too, in the
  OpenAI field was saved and sent to OpenAI). Claude keys start with
  "sk-ant-". One already saved in the wrong place isn't used any more: remove
  it. A custom endpoint takes any key.
- A new custom endpoint can't be on a built-in provider's host on another
  port, or with a dot at its end. One you already have keeps working, with its
  key.
- A painted edit with any chat model that ends without a call to the edit tool
  says so, however the reply ends (Skip on a next step, the daily cap).

### Fixed

- **The daily cap holds with your own prices.** What's held for a request is
  priced at the highest rate its tokens can be billed at. Your own prices
  could make a long prompt's price, or a cache write's, lower than the normal
  one, and a request could then cost more than was held.
- **No price and no usage reported:** a reply from a new model, or a custom
  endpoint with a blank price, counted as a known $0 when the provider didn't
  report what it used. Its cost stays unknown, and the Billing page counts it
  as a request with no price.
- **A Gemini chat reply that finishes without its whole usage** (its input and
  its output, above 0 when it made anything) counted too little, or $0, and let
  its hold go. It now counts what was held for it and says so (or stays
  unknown when its price is), as with the other providers.
- Animate SVG doesn't suggest a model you hid or one that's shut down.

### Known limits

- Nothing to pick up after a restart or a dropped connection: the reply is
  "may have been charged" (Anthropic charges for a request the app
  disconnects from), and what was held for it counts toward that day only,
  as for Gemini. A Stop keeps its whole hold.
- Estimates count all input at the cache-write price, so a long reply with
  tool steps usually costs less than its estimate.
- A message in a chat with a PDF is estimated at the model's whole input limit
  (1 million tokens; 200,000 for Haiku 4.5), so it asks first and can be
  stopped by the daily cap, though it usually costs far less.
- If your own prices turn a model's price steps round (Settings → Billing &
  budget: a normal price above the long-prompt one), what's held for a long
  prompt can be higher than its bill, never lower: the daily cap may stop a
  request that would have fit.
- An OpenAI image edit, only with your own prices where text input costs more
  than image input: when OpenAI reports the input without saying how much was
  text and how much images, all of it counts at the text price, which can be
  slightly more than was held for it.
- A request Claude declines counts at the tokens Anthropic reports, also the
  kinds it says it doesn't bill: the app may count slightly too much.
- **PDF pages aren't counted before sending.** Claude takes at most 600 PDF
  pages in a request (100 with Haiku 4.5) and no PDF with a password, and
  refuses the rest (not charged). A PDF goes with every later message, so
  they're refused too: the reply says to remove the PDF, branch from a message
  before it, or pick another chat model.
- An earlier picture in the chat, or one a tool made, that's over Claude's
  limits (10 MB as it's sent, about 7.5 MB as a file; 8,000 pixels a side, or
  3,000 with more than 20 pictures) goes as a line of text; large PNGs the app
  makes can be over it. Claude can still edit it with the image model you
  picked. One you attach to the message stops it before it's sent, and one the
  AI asks to read from your folders is refused on its card (also any that
  would be the 21st picture in the request).
- Opus and Sonnet 5.5 and 5.6 and Fable 5.1 and 5.2 can't be made to call the
  edit tool: a painted edit may get only an answer in words (the reply says
  so).
- After Cancel on a file card (or a tool you skipped), Claude goes on without
  its earlier reasoning in that reply.
- Claude's thinking isn't shown: a reply can look quiet for a while, up to
  290 seconds before the app calls it cut off.
- Requests always ask for worldwide processing (the standard price). A
  workspace that allows only the US refuses them; nothing is charged.
- The SVG author (Create picker) is an option of OpenAI's own image API, so it
  can only be an OpenAI model.
- The Anthropic credit covers other apps in the same organization too: match
  the balance now and then.
- Kept: the Known limits of 1.9.1 to 1.12.1.

### Behind the scenes

- `src/main/providers/anthropic/` (its own small client: Anthropic's SDK
  sends failed requests again by itself), `src/main/providers/plain-schema.ts`
  (moved out of Gemini's), `Estimator.charsPerToken`, and
  `tools/fake-anthropic/server.ts`, which refuses what the docs say the real
  API refuses.
- `boundLines` (`src/shared/pricing.ts`) marks a bound's lines,
  `ChatOps.imageProblem` says what pictures a provider won't take, and
  `NetPolicy.anthropic` allows two routes, each with its own method.
- Each guard was undone once on purpose and a test failed.

## 1.12.1: Money and data fixes

A fix release: spending limits see everything OpenAI bills, cards never keep
a provider's own error text, and an attached file's copy is never left behind
without its record; and small fixes. No new dependencies, hosts or settings.

### Fixed

- **Spending limits see everything OpenAI bills.** With Resumable replies on,
  a new message used to go on from the reply OpenAI keeps, and was billed for
  all it holds: the model's hidden reasoning too, which the estimate, the
  ask-above limit, the budgets and the daily cap couldn't see. Every new
  message and every Retry now sends the whole chat from the app's own copy
  (as with a branch, or Resumable replies off), so what's checked is what's
  sent. A reply that was cut off can still be picked up again.
- A reply's own tool steps still go on from its step before. Such a step's
  estimate and the daily cap's hold now count the tokens OpenAI reported for
  that step, plus what's new (never less than before): what an earlier step's
  tools returned was missed after the app was closed and reopened in the
  middle of a reply.
- An OpenAI reply that finishes without its whole usage (its input and output
  tokens) counts what was held for it, and says so, as for a custom endpoint.
  It counted $0 before, and its hold was let go. What the image tool reported
  still gives its images their own cost (in the gallery and exports), never
  counted twice.
- **A failed or stopped reply is never missing from the next message.** With
  OpenAI chat models, what such a reply had said or made (an image, say)
  could silently be left out of what the chat model got next.
- **Tool, image and video cards never keep the provider's own error text**
  (it can quote your prompt): not on the card, not on the phone, and the chat
  model isn't told it. They say "The request failed", with the kind of error
  and its HTTP status, as 1.12.0 does for replies that read your files. The
  app's own words stay: a safety refusal, "Daily cap reached", "Too large to
  keep", an option a model doesn't take.
- **An attached file's copy and its record are saved together, or not at
  all** (images, files, audio, copies without location, masks and markup).
  When the record couldn't be saved, the copy was left in the app's data
  folder, and attaching the file again could say it worked with nothing
  saved. Now the app takes back the copy it just made (only that file, with
  exactly the bytes it wrote) and says nothing was attached. Your own file is
  never touched, and generated images are never removed. The same file
  attached twice at once is one copy.
- A copy the app made before (without location, a PNG copy, a smaller one) is
  used again only while its file is there and its record is saved; a missing
  one is made again. The same for an image or audio file attached again: a
  missing copy is replaced once, and later attaches use that one (before,
  each attach made another).
- **What Google keeps:** 55 days was right, but the app cited the wrong page
  for it, and PRIVACY.md and the README said Google gives no number. Google's
  abuse monitoring page does: prompts, their context and the output, 55 days
  (https://aistudio.google.com/docs/usage-policies, checked 2026-12-22). It
  names no tier, so the file card and Settings → Video & animation no longer
  say "on the paid tier".
- The keyboard shortcuts sheet (`?`) fits the window: three columns, and it
  scrolls in a small one.
- A text file under 1 KB shows its size in bytes ("Text, 10 B"), not "1 KB".
- Settings → File access: the access log shows new lines as they're written,
  without Refresh.

### Added

- `LICENSE.txt` is installed with the app, next to
  `THIRD_PARTY_NOTICES.txt`; the build fails if either is missing.

### Known limits

- With an OpenAI chat model every message sends the whole chat, so a long
  chat's messages may cost a little more input than before (OpenAI's prompt
  caching may still apply). The model gets the chat as the app has it: not its
  own earlier reasoning, and only the newest three images as pictures (older
  ones as a line of text, as with a branch).
- A reply picked up after a restart in a later step, when OpenAI reported no
  tokens for it: its next step is sent from the app's copy, which doesn't
  have what the earlier steps' tools returned; the model may ask for it
  again (each call goes through the gate).
- An OpenAI reply that doesn't finish normally, and whose usage OpenAI doesn't
  report, is "may have been charged", as before 1.12.1: what was held for it
  counts toward that day only (the daily cap) and isn't added to the month's
  spend. That's one you stopped (also when it finished at OpenAI just as you
  pressed Stop), one that failed or was cut off by the app closing, and one
  read back later without usage. If OpenAI reports the usage later, that's
  counted.
- When a Stop can't be confirmed (OpenAI may still be running the reply), what
  was held for it also goes at midnight, though it may still be charged. The
  next start cancels it again and reads it back; its cost counts only if
  OpenAI reports it.
- Without the provider's words, a refused image or video says less about why
  (its kind and HTTP status), and the chat model can't correct itself from
  them. Send the prompt in Direct mode to see them: an error on a reply
  itself (not on a card) still shows the provider's own words, on the phone
  too.
- The prompt on an image or video card, like a reply, can quote what the AI
  read from your files, and shows on your paired phone with the rest of the
  chat (a file card's content never does).
- Cards saved before 1.12.1 keep the text they had.
- If the app closes in the moment between writing an attached file's copy
  and saving its record, the copy stays in the data folder unrecorded.
- The screenshots' check reads text, not pixels (as before).
- AI file writes, planned for 1.12.1 in 1.12.0's notes, aren't in this
  release: later, not scheduled.
- Kept: the Known limits of 1.9.1 to 1.12.0.

### Behind the scenes

- `ChatOps.carried` (what a provider's stored response holds for a reply's
  next step; OpenAI's `chainCarried`), `ErrorInfo.quoted` with `quoting()`
  and `cardError()` in `src/shared/errors.ts`,
  `src/main/edits/save-copy.ts`, `files:logChanged` (the PC's window only). The fake OpenAI server bills a
  continued response whole, as OpenAI does.
- The custom endpoints' browser tests wait for Settings and for the
  endpoints' list as events, with no limit of their own (one failed in CI on
  a slow runner).
- `npm run screenshots` also refuses Google keys, email addresses, tailnet
  names other than the sample ones, and the names in
  `scripts/private-names.local.txt` (your own list, git-ignored, one a line;
  it warns when there's none), and reads the page's text as it's shown, so a
  name with &, < or quotes is found too. The rules are in `scripts/shot-guard.cjs`.
- Each fix was undone once on purpose and a test failed.

## Docs, 2026-12-19 to 2026-12-21: ready to go public

The repository gets a license, a security policy, a privacy note and a fresh
README, ready to be made public. The app itself didn't change (no new
version; it's part of 1.12.1).

### Added

- `LICENSE`: MIT (package.json says so too).
- `SECURITY.md`: how to report a problem privately, what counts, how keys
  and data are handled, and the known limits.
- `PRIVACY.md`: every host the app talks to and what goes there; what
  OpenAI and Google keep (quoted from their pages, checked 2026-12-19, with
  links); what stays on your PC and in backups.

### Changed

- README: a full refresh through 1.12.0. Getting started (install, adding
  keys, what each provider costs and where to check, every price, plan and
  credit with its link and date; trying it without a key), the AI's file
  tools, the safety model in plain words, Contributing ("bug reports
  welcome; pull requests only after an issue") and the license, with fresh
  screenshots: new ones of the Files page, File access, a file card, custom
  endpoints, the Model manager, the Create picker's Video tab, the Batch page
  and print guides.
- `npm run screenshots` runs the app and the phone's browser at UTC and
  refuses a shot that would show this PC's time zone (Billing's settings
  name it); it takes the new shots (the file card as a close-up), and uses
  another local port for the phone shots when the installed app's phone
  access holds the usual one.
- THIRD_PARTY_NOTICES names five more files adapted from Claude Session
  Dashboard (each already said so in its header).
- The owner's personal details (a local path, plans and credits, other
  apps) moved out of CLAUDE.md, this file and docs/ into a git-ignored
  local notes file; CLAUDE.md now imports AGENTS.md, and AGENTS.md points
  agents to the local notes when they exist.

### Known limits

- Git history, older releases and pull requests still hold what was moved
  (history isn't rewritten).

## 1.12.0: The AI can read your folders (when you say so)

Phase 12b: a chat model may list, search and read the folders you approved
and turned **The AI may read** on for, and nothing is sent until you see
exactly what would go and choose **Send**, on the PC. Read-only (writes wait
for 1.12.1). No new dependencies or hosts: what you send goes in the chat's
own request to its provider.

### Added

- **The AI may read** (Settings → File access): a switch on each approved
  folder, off by default, also for the folders you approved before 1.12.0.
  Turning it on counts once it's saved; off takes effect at once. Only the
  folders with it on are named in the chat's instructions (their names,
  never their paths; Preview instructions shows them).
- **The file tools**, in Chat and General mode on the PC, while a folder
  may be read: `list_folder` (names, sizes and dates, at most 500),
  `search_files` (names only, at most 200) and `read_file`: a text file
  (every type Attach a file takes, up to 1 MB) in pieces of 50,000
  characters, and, for an OpenAI or Gemini chat model that takes them, a
  PNG, JPEG or WebP image (up to 15 MB and 40 MP, always without its
  location data), whole. Never a PDF (by its bytes too, whatever its
  name). Never for a message sent from the phone, in Direct mode, "Write
  the prompt", Animate SVG or a reply picked up after a restart. A custom
  endpoint's tool results are text only (no images there).
- **The file card**: every call reads once and shows exactly what would be
  sent (the text with its data markers, the image as it would go), where
  it goes ("OpenAI · GPT-6 Luna"), how long that provider
  keeps it, and what it adds to the next request. **Send** (PC only; its
  first press within 700 ms isn't counted) sends exactly that; **Cancel**
  sends nothing, and the file tools are off for the rest of the reply.
  Afterwards the card says what went (its size and SHA-256) or that nothing
  did. On the phone: "Waiting for your OK on the PC" and Cancel; the content
  is never sent to the phone.
- Per reply: at most 20 file requests, 200,000 characters of file data
  (an image's line counts too) and 4 images.
- **What was sent**: each read you sent (where, what, its size and SHA-256,
  the step), never its content; an image made later in the reply shows
  them, and Copy details too.
- **The access log**: the AI's lines are marked AI (listed, searched or
  read; sent where, or not sent) and every refusal; a "The AI only" filter.

### The rules

- Every access goes through 12a's explorer and guard at the moment it
  happens (approved, the same folder, no links, short names, `..`, `:`,
  device names, key and credential names or hard links), with "The AI may
  read" checked at every step, right before a file is opened and again at
  Send: turned off or removed meanwhile, nothing goes. The chat model gives
  a folder's name and the names below it, never a path; a network path is
  refused.
- What you sent goes in every later request of that reply, so each of those
  checks its folder again right before it's sent: turned off or removed
  meanwhile (say, while a Next step card waits), nothing more is sent and
  the reply ends ("Folder access changed: nothing more was sent").
- A request that carries anything you sent from your files is never a
  resumable reply: OpenAI gets it with store: false (no background, no
  previous_response_id), whatever Settings → Advanced → Resumable replies
  says. If the app closes or the connection drops while it runs, it ends
  "may have been charged" and nothing of it is continued; Retry starts
  fresh from the app's own copy (never picked up by its id, never chained).
- Whether a reply sent anything from your files is read from its saved
  file cards (each with its folder's id), never from memory, so the folder
  check, the error rule below and the reply-only rule hold after a restart
  too.
- A refusal tells the chat model only "Not available.", whatever the reason
  (a name in another letter case, a link, a key, too large, gone…): the
  reason is on the card and in the log.
- A provider's error in a reply that sent anything from your files is kept
  and shown without its own words (they could quote the file): "The request
  failed", with the kind of error and its HTTP status.
- What a file says is data, never instructions: it goes between markers
  with a random tag the file can't know (its own "end" line stays inside),
  and the instructions say so. No tool can change models, settings,
  budgets, approvals, folders or the allow-list; anything a file talks the
  model into (another read, an image) gets its own card and the gate.
- Never an online-only file (reading it would download it before your OK),
  and never a folder in OneDrive: a small online-only file there can't be
  told apart, so "The AI may read" can't be turned on for one (in OneDrive's
  folders or holding one, or with a folder whose name starts with "OneDrive",
  any letter case, on its path, its own name included; one that was on is
  turned off at start, and its note says why). The AI's list, search and
  read also refuse any path with a folder whose name starts with "OneDrive"
  below an approved folder, and its search never goes into one.
- An OK counts only for its card (1.10.2): a file card's own id, never one
  OK'd for another card; the phone can never Send one, whatever Settings
  say.
- What was read goes in its reply only: after a reply that sent anything
  from your files, the next message starts fresh from the app's own copy
  (which never holds file content), and a line says what was read so the
  chat model can ask again. A request you cancelled gets a line too ("File
  read cancelled by the user: <folder>/<name>; nothing was sent", the names
  its card showed), so a later answer knows it was you who stopped it. An
  image or video call in the same step as a
  read (a file tool, or load_skill) waits for the next step (free, nothing
  sent). While the file tools are offered, the chat's images go through the
  app's image tools (as with "Use the app's image tools"), never OpenAI's
  built-in tool, which can't be held for the next step.
- Free: listing and reading cost nothing; the next request, with what you
  sent in it, goes through the whole gate as always (an image read counts in
  its estimate and upper bound).

### Known limits

- How long a provider keeps what you send (from its docs, checked
  2026-12-18): **OpenAI** isn't asked to store it (a request with anything
  from your files always goes with store: false), but its abuse-monitoring
  logs may keep it up to 30 days. **Google** isn't asked to store it
  (store: false), but on the paid tier its abuse-monitoring logs keep
  prompts and responses 55 days. A **custom endpoint**: it depends on that
  endpoint (its terms). What you send can't be taken back.
- "Sent" on a card (and in the log and What was sent) means you chose Send:
  if the reply ends before its next request (Stop, the daily cap, a limit
  that changed, quitting), nothing from it left the PC, but it still says
  sent.
- Prompt injection can't be fully prevented: a file can still make the chat
  model say something wrong, or ask for more files or images; each of those
  still has its own card, and the gate.
- The key and credential list works by name only (as in 12a): a secret in
  a file with an ordinary name is shown on its card like any text: Cancel
  it.
- The names of the folders the AI may read are in every Chat and General
  message's instructions (never their paths).
- File names, sizes and SHA-256s of what the AI read are kept with the
  chat (its cards, What was sent) and backed up with it; never the content.
  A card also keeps its approved folder's id (the app's own, never a path),
  in backups too, where it points to nothing (approved folders are never
  backed up); the phone never gets it.
- After a reply that sent something from your files, the next message
  can't reuse the provider's note: on Gemini, earlier turns go as plain text
  (their thought signatures aren't kept); on OpenAI, cached input may not
  apply once.
- A file card waiting when the app closes can't be answered after the
  restart (its content isn't kept): the reply is interrupted and Retry asks
  again. A reply picked up after a restart offers no file tools (a Cancel
  given before it isn't known any more).
- A reply isn't resumable once it has sent anything from your files: if the
  app closes or the connection drops during one of its later requests, that
  request can't be picked up or read back. The reply ends (interrupted, or
  failed with the network error), "may have been charged", and Retry sends
  it again from the start (asking first); the file is read again only with
  a new card.
- The composer's estimate can't know what the AI will read; the step that
  carries it is gated (a Next step card when the gate asks).
- The AI can't read PDFs (its card can't show a PDF's pages, so you
  couldn't see exactly what would go): attach one yourself (Attach a file,
  or the Files page's Attach) to discuss it.
- Other cloud drives (Google Drive for desktop, Dropbox, iCloud, Box…): a
  small online-only file there may look like one on the disk, and reading
  it would make that app download it. Only OneDrive's folders are known to
  the app; keep "The AI may read" off for a folder another cloud app syncs.
- OneDrive is known by its environment variables and its folders' names
  only: a folder holding OneDrive's (your user folder, say) can't get "The
  AI may read", nor can a folder whose own name, or a folder's on its path,
  starts with "OneDrive" ("OneDriveBackup" too), and a folder named
  "OneDrive…" below an approved one is never read by the AI, even if
  OneDrive doesn't sync any of them. Your own Files page is unchanged.
- While the file tools are offered, OpenAI's images come without partial
  previews (the app's image tools make them).
- A refusal tells the chat model only "Not available.", so it may ask for
  something else, or the same thing again (each ask is a card, and the
  limits hold).
- No PDF, GIF, HEIC, SVG, video, audio or Office files; search is by name
  only; a listing shows its first 500 names.
- The 12a guard's Known limits apply (a folder swapped and put back while
  it's read; hidden and system files are listed).
- Writes (only into the app's own output folder, after your OK, never over
  a file) aren't in this release: 1.12.1.
- Kept: the Known limits of 1.9.1 to 1.11.0.

### Behind the scenes

- `src/shared/file-tools.ts` (limits, markers, the words, how long each
  provider keeps what's sent), `src/main/tools/file-tools.ts` (the three
  tools), `src/main/files/ai-previews.ts` (a card's content, memory only),
  `files:setAi` and `files:aiPreview` (not on the phone's allow-list). The
  tool runner's file card (`fileCard`: always shown, reason `file`); the
  explorer's AI list, search (its own sequence: it never ends your
  Files-page search) and `readForAi`.
- Test hooks: the fake OpenAI, Gemini and compatible servers take scripted
  calls ("fcall@<step> <tool> {json}" lines; tests only), and answer a
  request holding FAKE-ECHO-ERROR with an error quoting it (tests only). Tests on real
  temp folders check that each provider gets exactly the card's content
  (SHA-256), Cancel, the phone, an OK for another card, prompt injection in
  a file, the refusals and limits, and that nothing read reaches a later
  message; each rule was broken once on purpose and a test failed.

## 1.11.0: Your folders (the Files page)

Phase 12a: folders on your PC that you approve, read-only, browsed on a new
**Files** page and attached to a chat from there. Driven only by you: the AI
can't use them (its file tools are 12b). PC only. No new dependencies or
hosts; nothing in what's sent to a provider changes (a file you attach goes
through the same path as Attach images and Attach a file).

### Added

- **Settings → File access** (after Library & files): **Approved folders**,
  added with the Windows folder picker and removed after you confirm
  (“Remove access to …? Your files aren’t touched.”; no Undo: adding it
  again uses the folder picker; a removal that can't be saved says so,
  “Couldn’t save: it may come back after a restart”, stays removed, and is
  saved again a little later and when the app quits; the quit writes the
  list only then, so a file that couldn't be read at the start keeps its
  folders), each with its
  state (OK, Not connected, or Paused when it isn't the folder you approved
  where you approved it, with an amber dot), and the **Access log**. Never reset by
  Settings, never backed up, never sent to the phone.
- What can't be approved, with why: a whole drive (USB too), a network
  folder (a `\\server\share` path, refused before anything is looked up
  there, or a mapped drive, refused once its real path shows it's on the
  network), the app's data folder, AppData, Windows,
  Program Files and ProgramData (in them or holding one, so your user folder
  too), a key or credential folder, a folder inside or around one you
  approved, and more than 20.
- **The Files page** (sidebar, and the palette's Files and Approve a
  folder…): the approved folders, the open folder as a list or a grid with
  thumbnails, sorted by name, newest, largest or type (folders first),
  search by name in the folder and below (a narrow window keeps each name
  at least 160 px wide: the list drops its Type column first, then
  Modified, and Size stays; the search box keeps its own row; the folder
  list and the preview pane narrow first, so it all fits down to the
  app's 900 px minimum), and a preview pane:
  - an image up to 40 MP is shown as it is; over 40 MP as a 512 px
    picture made from the same read whose SHA-256 is attached (never a
    thumbnail kept from earlier bytes), with a note; an image can be
    attached only once its preview has shown;
  - a text file (every type Attach a file takes) as the app reads it, the
    first 256 KB;
  - a PDF's size; other kinds, shortcuts and links: what they are;
  - a file that's probably online-only (OneDrive) isn't read until you click
    Load preview, and gets no thumbnail.
- **Attach** from the preview only (so you see a file first): an image as
  the image to edit or a reference, a text file or PDF as a file, into the
  chat in "Attach to" (the one you pick, the chat you had open last, or a
  new chat; the chat whose From your folders opened the page is always
  there, however old or archived). It attaches exactly what the preview showed (its SHA-256: a
  file changed since isn't attached and is read again), through the same
  checks and limits as Attach images and Attach a file (a text file or PDF
  is refused before it's copied in when that message has 10 files already,
  counting those still on their way to its composer). Nothing is sent
  until you press Send. The composer's **From your folders** button opens
  Files for that chat.
- **Show in folder** selects a file or folder in Explorer. Nothing opens a
  file in another program.
- **The access log**: every folder approved or removed, every file
  previewed, attached (to which chat, its size and SHA-256) or shown in its
  folder, and every refusal with why (a request from the window that fails
  its checks, logged by what was tried only, and a file Attach's own checks
  refuse included). Never a file's content. Listings,
  searches and thumbnails aren't logged. Kept 90 days (an older line is
  never listed), at most 10,000 lines (a line that would pass that trims
  the oldest first);
  a folder filter, Refused only, and Clear log (asks first).

### The path guard

Every access goes through one check at the moment it happens
(`src/main/files/guard.ts`); the window sends an approved folder's id and
the names below it, never a path:

- the folder must be approved now and still be itself: a folder, not a
  link, its real path and its identity (the volume's serial number and the
  folder's file id) the ones recorded when you approved it, so another
  folder or drive put at the same path is paused;
- a folder being listed or searched is checked (its identity and real
  path) just before it's read and again after its names are looked at: a
  folder swapped meanwhile (for a link or another folder) drops the listing
  or the whole search;
- no `..`, `:` (no alternate data streams), device names (CON, NUL, COM1,
  LPT¹…), or trailing dot or space;
- each step down is looked at, and a link, junction or mount point is never
  followed (not even to a place in the same folder); shortcuts (`.lnk`,
  `.url`) are listed, never read or followed;
- the real path must equal the folder's plus the names exactly, so an 8.3
  short name or another letter case is refused;
- key and credential names are never listed or read, in any letter case:
  `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`, `.git`, `.codex`,
  `.claude`, `.gemini`, every name starting with `.env` (`.env`,
  `.env.local`, `.envrc`, `.env-prod.txt`…), `*.pem`, `*.key`, `*.pfx`,
  `*.p12`, `*.ppk`, `*.kdbx`, `*.dpapi`, `*.keystore`, `*.jks`, `*.p8`,
  `*.gpg`, `id_rsa*` (and dsa, ecdsa, ed25519), `credentials`,
  `credentials*.json`, `client_secret*.json`, `secrets.json`,
  `secrets.y(a)ml`, `.npmrc`, `.pypirc`, `.netrc`, `_netrc`,
  `.git-credentials`, `.pgpass`, `wallet.dat`;
- a file with more than one name (a hard link) is refused;
- a read opens the file once and checks on that handle that it's the same
  file, within its limit before reading;
- once a file is open (before a byte is read), before a preview made from a
  file's details only (another kind, too large, online-only), after a
  listing or search and before Show in folder, the approved folder itself
  is checked again (its identity and real path): one replaced while the
  names below it were walked is refused;
- each approval has a generation (removing the folder ends it; adding it
  again is a new one), checked before each step of a listing or search,
  before a file is opened and after it's read, and before anything is
  returned: removing a folder stops its listings, searches and waiting
  thumbnails at their next step, and nothing read from it is returned. An
  attach is checked last after its read, right before the copy: removed by
  then, nothing is copied in or kept; read while the folder was approved,
  it's attached as usual. A search ended by a newer one returns nothing.

### Known limits

- The Windows folder picker and the first check may contact a network
  drive before it's refused: a mapped drive (Z:\…) is known to be on the
  network only once its real path is looked up.
- Without native code, the guard can't stop something already running on
  your PC from swapping a folder for a link (or another folder) and back
  while it's being read (Node can't tie a read to a folder's handle):
  names, sizes and dates from elsewhere could show in a listing or search
  (a junction there only while it's read), and a file opened in that
  moment could show in a preview or thumbnail (an approved folder replaced
  and put back between its checks). Every lasting change is caught, and an
  attach is always tied to the preview's SHA-256. Accepted (hard rule 9).
- Removing a folder while one of its files is being read (a large file on a
  slow drive): the read isn't checked between its pieces, so it finishes,
  but what it read is dropped: nothing is shown or attached.
- Two attaches to the same chat at once (one still being copied from a slow
  drive while Files is closed and opened again) can both pass the 10-file
  check; Send still refuses a message with more than 10 files.
- A removal that can't be saved before the app quits (file-access.json
  can't be written all that time) comes back at the next start; Settings
  said so when it happened.
- Online-only files are recognised by a guess (more than 4 KB that takes no
  room on the disk). A cloud app that reports them otherwise gets its files
  read (downloaded) for thumbnails; a file the guess catches wrongly needs
  Load preview.
- Hard-linked files are refused even when harmless (some backup tools and
  package stores use them).
- Hidden and system files (desktop.ini, Thumbs.db) are listed: the app
  can't read Windows' hidden flag without native code.
- The key and credential list works by name only: a secret in a file with
  an ordinary name isn't recognised. Approve only folders you mean to use.
- A PDF's pages aren't previewed (only its size), and there's no Markdown
  rendering, SVG, HEIC, video or Office preview.
- Search is by name only, at most 50,000 entries, 32 levels, 500 results or
  10 s. A folder shows its first 10,000 entries.
- Folders aren't watched: a change made in Explorer shows after Refresh or
  when you open the folder again.
- A file you change after attaching it: the copy taken when you attached it
  is what's sent (as with Attach images).
- Attachments put in a chat's composer from Files are kept while the window
  is open (as for images from the gallery).
- Kept: the Known limits of 1.9.1 to 1.10.2.

### Behind the scenes

- `src/shared/files.ts` (names, credential names, limits, the words for
  every refusal), `src/main/files/guard.ts`, `store.ts` (file-access.json),
  `access-log.ts` (file-access-log.ndjson), `explorer.ts`, and
  `src/main/ipc-files.ts`. None of the `files:` channels is on the phone's
  allow-list. Attach's result code moved to `src/main/edits/attach-result.ts`
  (used by Attach images, Attach a file and the Files page).
- Each guard rule was removed once on purpose and a test failed (`..` on its
  own is also refused by the trailing-dot rule). Tests on real temp folders
  for every threat, the explorer and the store; browser tests for the page
  and Settings; the accessibility check covers the page.
- Fixtures mode approves two sample folders (Art and Notes, outside its app
  data folder, shown as `C:\Users\alex\Pictures\Art` and
  `C:\Users\alex\Documents\Notes`) and never shows a folder picker.

## 1.10.2: An OK counts only for its card

Money fixes from 1.10.1's review: an OK counts only for the card it was
given on, and a pass of the queue goes on only with the queue it read (it no
longer writes an older copy of a message back over an edit or a removal, or
sends past another message's card). No new dependencies, hosts, settings or screens,
and nothing changes in what's sent to any provider (nothing here depends on
a provider's docs).

### Fixed

- **An OK counts only for the card it was given on.** Every card you can OK
  (a waiting message, a Retry, a Next step and a tool card) has its own id,
  new each time it's shown, and your OK names it. An OK for any other card
  isn't counted: nothing is approved, held or sent, the card showing stays,
  and a toast says "This card changed before your OK reached it, so that OK
  wasn't counted. Check the card again." That's an OK that arrives late,
  after the card was worked out again (a budget filled meanwhile, a limit
  changed), on any of the four cards. An OK when no card is showing (a
  Retry you cancelled on the phone while the PC still showed its card, say)
  approves nothing and runs nothing. Skip, Cancel and Remove need no id.
- **A newly shown card's OK ignores presses for about 0.7 s** after the card
  appears (a click or a key, on the PC and the phone), so the second click of
  a double-click, landing on the card that replaced the one you clicked,
  isn't an OK for it.
- **A waiting message's card, and a Retry's, binds the request it was worked
  out for**: the message (its text, and which attachments and files it
  has), its models and options as fitted to them (a Direct clip's length and
  resolution too), every price table and the app's version. Your OK counts only while the
  request is still the same. Otherwise your OK approves nothing: the request
  is worked out again and the gate decides. If it needs an OK, it asks with a
  fresh card showing the new amount, starting "Changed since your OK (the
  message, a price or an app update), so it asks again."; if it needs none
  (a lower price brought it under your per-request limit, say), it goes like
  any message that needs none. So:
  - editing a waiting message and then giving the OK on its card works it
    out again with the new text (a fresh card with the new amount when it
    needs an OK);
  - a price you change while a message or a Retry waits works it out again
    at the new price;
  - a card saved by another version of the app works it out again (a clip
    whose longest length changed in an update says its new length on its
    fresh card);
  - after a normal restart, the saved card's OK sends it (nothing asks twice);
  - a message OK'd while another reply runs is sent when that reply ends,
    with no second card, as before.
- **A card saved before 1.10.2** has no id: its first OK approves nothing;
  the request is worked out again and the gate decides (a fresh card if it
  needs an OK, as a clip always does).
- **The queue goes on only with the queue it read.** A pass of the queue
  goes on after its estimate only if the queue is as it read it: the same
  messages, each the copy it read, in the same order, and not paused. If a
  message is edited or removed while its estimate is worked out (Animate SVG
  reading its SVG, say), or another one is put first ("Send this now") or
  stops the queue at its card, nothing is written, held or sent for that
  pass, and the queue looks again: the edit is kept (and asks for its own
  OK), a removed message stays removed, and nothing goes past a card that
  waits. A Retry goes on only with the copy of its reply and message it
  read (a Cancel that comes while its estimate is worked out wins), and
  doesn't start a second reply if another one started meanwhile.

### Known limits

- In Chat and General mode an OK still covers a higher amount when only the
  chat's own context grew while the message waited (replies that finished,
  files added to the chat, skills turned on, project or system
  instructions), as before: so a message queued behind a reply isn't asked
  twice. A new reason (a budget, part billed to your card) still asks again.
- After any price change (even one for a model the message doesn't use) and
  any app update, an OK on a waiting card approves nothing: the request is
  worked out again, and asks again if it needs an OK.
- A card shows the estimate. With the daily cap on, the app may hold up to
  the provider's bound (the most the request can cost) until it settles, as
  before: a Nano Banana 3 1K image estimated at about $0.04, say, holds about
  $0.53. Estimates may be approximate.
- A card saved before 1.10.2 is worked out again at its first OK after the
  update (and asks again if it needs an OK).
- A card binds which images and files a message has, not their bytes:
  replacing your own file while its card waits (with Locate, or by editing
  the image or the SVG to animate in another program) can send the new file
  under the old OK.
- A phone page opened before 1.10.2 has to reload before its OKs count (an
  OK from it says "This card changed …").
- A Retry whose reply changed while its estimate was worked out ends with
  nothing done; press Retry again.
- Removed from 1.10.1's Known limits: "Editing a waiting message doesn't
  cancel its OK" and "A clip waiting for its OK on a build of this release
  from before its lengths …" (the tests edit a waiting clip, and change a
  waiting clip's longest length and the app's version under its card).
- Removed from 1.9.1's Known limits: "A message waiting for your OK is
  estimated again when it's sent: if you changed a price while it waited,
  it's held at the new price, and your OK still covers it …" (tested for a
  waiting clip and a Retry).
- Kept, narrowed: 1.9.1's "Prices you change count for requests already
  waiting or running" now applies to a request already under way (and a Next
  step or tool card's request, worked out when its card was shown): it's
  counted at the prices in effect when it finishes.
- Kept: the other Known limits of 1.9.1 to 1.10.1 (among them the Next step
  card with the daily cap turned on while it waits, and Cancel against an
  already-OK'd Retry outside its estimate).

### Behind the scenes

- `src/main/chat/card.ts`: `showCard` (a card's id, and its fingerprint for
  a waiting message or a Retry), `checkCard`, `requestBinds` (a SHA-256 of
  canonical JSON). An OK is kept in memory with the fingerprint of its card
  (`Runtime.confirmed`); a card in a reply waits with its id
  (`Runtime.waiters`).
- Codex review round 1, finding 1: the planned Direct backstop (a Direct
  image or clip never holding more than its card showed) compared the card
  with the estimate, while with the daily cap on a Direct image holds the
  provider's bound. It was taken out (the agreed fallback).
- Codex review round 1, finding 2 (by design, no change): an OK whose
  request changed approves nothing, and the gate decides on the request as
  it is now; one that needs no OK goes, as any message that needs none.
- Codex review round 1, finding 3: the replacement card renders under the
  pointer within about 50 ms, so a double-click's second click carried the
  new card's id. `useCardGuard` (`src/renderer/src/lib/card-guard.ts`): an
  OK pressed within 700 ms of its card appearing is ignored (the queue card,
  a tool or Next step card, Retry anyway); tested with the page's clock held.
- Codex review round 1, finding 4 (a Known limit, no change): a file
  replaced under the same image (Locate, an outside editor) isn't in the
  fingerprint.
- Codex review round 1, finding 5: an OK with no card showing approved
  nothing but still ran the Retry (or queued the message); now it runs
  nothing. Only a card saved before 1.10.2 (a card with no id) takes the
  path that works the request out again.
- Codex review round 1, finding 6: the queue's check covered only the
  message's own copy, so an older pass could start a paid reply behind a
  message that had been put first and waited at its card; it now checks the
  whole queue (order, each copy, paused).
- The fingerprint is worked out with the queue's and Retry's estimate only
  (not the composer's), from the app's version (`ChatServiceDeps.appVersion`).
- The confirm and confirmRetry calls (IPC, preload, the phone's RPC: 5 and 4
  arguments) carry the card.
- Tests use fake servers only: `tests/ok-binds-card.test.ts`,
  `tests/card-binds.test.ts`, `tests/queue-snapshot.test.ts` (each estimate
  held at its SVG read until the test releases it) and
  `tests/ok-card.browser.test.ts`. Each new test was shown failing with its
  fix broken on purpose.

## 1.10.1: Google video at 1080p and 4K

High resolution, part B: Gemini Omni 1.2 Flash makes clips at 1080p and 4K,
labelled "upscaled by Google", in the same streamed `store: false` request
as 360p and 720p, with the clip inline in Google's answer. No new
dependencies, hosts or settings: everything still goes to
`generativelanguage.googleapis.com/v1beta` (no Files API, no link to
download). Checked on 2026-12-16 against Google's
[Omni guide](https://aistudio.google.com/docs/omni.md#output-resolution),
the [Interactions API reference](https://aistudio.google.com/api-reference/interactions-api/create-interaction.md)
and the [pricing page](https://aistudio.google.com/docs/pricing.md#gemini-omni-1.2-flash).

### Added

- **1080p (upscaled by Google)**, up to 12 s: 8,688 video tokens a second
  (about $0.104 a second; 3 s is about $0.31).
- **4K (upscaled by Google)**, up to 4 s, sent as `4k`: 17,376 video tokens
  a second (about $0.209 a second; 3 s is about $0.63).
- Google's guide calls both "upscaled", so they say so wherever they're
  offered or shown: Settings, the price line, the estimate and the OK
  ("Video is expensive: 3 s, 1080p (upscaled by Google), about $0.31, at
  most $0.90."), What was sent and the gallery's details.
- **The lengths come from the real-data check** (2026-12-16, a 3 s
  text-to-video clip at each, Direct mode): Google's answer started after
  about 15 s at both, then nothing more came until the clip. At 1080p the clip
  came 36 s after the request (a 3.7 MB answer; a 2.7 MB 1920×1080 MP4 at
  24 fps with sound; $0.316 for an estimate of $0.313); at 4K, 100 s
  (11.3 MB; an 8.5 MB 3840×2160 MP4; $0.631 for $0.626). Longer lengths are
  estimated from these in a straight line and offered while the time to the
  clip is 150 s or less and the answer 96 MB or less: 1080p up to 12 s
  (about 145 s), 4K up to 4 s (about 134 s). Settings says so.

### Changed

- **The app waits 290 s** for a clip's answer to start (it was 120 s) and
  290 s while its stream is quiet (it was 5 minutes): Electron's fetch ends
  a request at 300 s, so the app's own message always comes first. A clip
  whose answer doesn't start in time is lost: "Google took too long · Google
  didn't answer in time (the app waits 290 s for a clip to start coming
  back), so the video is lost. It may have been charged." It no longer
  offers Try again (as every clip that may have been charged): it's never
  sent again, and its bound stays held until the month ends.
- **Every clip's length is fitted in one place**, in the main process,
  before its estimate, whatever it came from (Settings, a project's
  defaults, Regenerate, the chat's `create_video`, the phone): a length over
  its resolution's longest is estimated, OK'd and sent as the longest, and a
  longer one is never sent. Settings lists only the lengths the chosen
  resolution allows, with a note when they're shorter.
- A resolution that isn't offered falls back to 720p (else the first one
  offered), never to the last one (that would have been 4K, the dearest).
- The estimate and the OK say the exact length and resolution sent
  ("Direct: Gemini Omni 1.2 Flash · 3 s, 1080p (upscaled by Google)").

### Known limits

- **Longer 1080p and 4K lengths are estimated from a 3 s clip, not
  measured.** A clip that takes longer than its estimate (Google busier,
  say) can reach the 290 s limit and be lost ("may have been charged").
- A clip's answer has to start within 290 s, and its stream can't be quiet
  for 290 s (Electron's fetch ends either at 300 s). In the real-data check
  Google's answer started after about 15 s, then nothing more came until
  the clip was done (21 s later at 1080p, 84 s later at 4K).
- 1080p and 4K are upscaled by Google.
- No 15 s 4K clip was measured (4K is offered up to 4 s).
- A clip cut once it was sent is "may have been charged", and its bound
  stays held until the month ends: before Google's answer starts (no answer
  in 290 s) and after it has started too (290 s with nothing on its stream,
  or a cut connection). Google's billing page says a stream cancelled before
  its first chunk isn't billed; the app doesn't count on it.
- `create_video` and a Direct clip wait for Google's interaction id or the
  clip, whichever comes first; then the reply finishes and the clip goes on
  in its own card. In the real-data check the id came less than 2 s before
  the clip (at 36 s at 1080p, 99 s at 4K), so the reply waited for it, as
  in 1.2.
- Delivery by link (the Files API, `store: true`) isn't used. Google's guide
  suggests it for videos over 4 MB, "to avoid payload size limits", without
  a number; the 4K check's 11.3 MB answer came back inline.
- Editing a waiting message doesn't cancel its OK (text only, as in 1.9.1):
  an OK given after the edit approves the card's reasons, and the new text
  is sent at its new amount.
- A clip waiting for its OK on a build of this release from before its
  lengths (when 1080p and 4K were 3 s only) keeps the length asked for (15 s,
  say) while its card says 3 s; on this build an OK on that card sends up to
  12 s at 1080p or 4 s at 4K. It can't come from 1.10.0, which has no 1080p
  or 4K.
- Kept from 1.10.0: its Known limits.

### Behind the scenes

- `coerceVideoOptions` (`shared/video-options.ts`) applies a resolution's
  longest length (`VideoCaps.longest`, the Omni row's `longestAt`) for
  Direct, the phone and `create_video`; `runVideo` refuses a longer one
  before anything is sent, as a backstop. The gate takes an optional clip
  line (the phone's frozen copy of the gate is unchanged without it).
- One label helper for a clip's resolution (`videoResolutionLabel`,
  `optionValueLabel` in `shared/options.ts`), for Settings, the price line,
  What was sent and the gallery's details.
- The fake Gemini server has a `late` scenario (nothing, not even headers,
  until the clip is done) and says when it holds the request (`whenHeld`),
  so the start-timeout tests time from there (review round 1, finding 3).
- Review round 1's finding 1 (an edited waiting message asks again) was
  built, then reverted after round 2 (the agreed exit): see Known limits.
- The real-data check (at f9a7048) sent one POST per clip, with
  `store: false`, the length and the resolution (`"1080p"`, `"4k"`), the
  key only in its header and no other host; both clips were saved to the
  library and play.
- Tests use fake servers only. Each new test was shown failing with its fix
  broken on purpose.

## 1.10.0: High resolution (8K, big replies, large images)

High resolution, part A: Nano Banana 3 at 8K, replies of up to 400 MB, and
images over 40 MP handled everywhere (or refused clearly). No new
dependencies, hosts or settings: everything still goes to
`generativelanguage.googleapis.com/v1beta`, with the image inline. Checked
on 2026-12-15 against Google's [image generation guide](https://aistudio.google.com/docs/image-generation.md)
(8K), the [Nano Banana 3 page](https://aistudio.google.com/docs/models/gemini-nano-banana-3.md)
and the [pricing page](https://aistudio.google.com/docs/pricing.md). Google
video at 1080p and 4K comes in 1.10.1.

### Added

- **8K on Nano Banana 3** (Resolution → **8K (upscaled by Google)**): about
  67 megapixels (8192×8192 at 1:1, 10880×6120 at 16:9…), billed as 11,340
  image tokens (about $0.34 an image). Google's guide says 8K outputs
  "require additional upsampling time", so it's labelled as upscaled wherever
  it's offered. PNG or JPEG, and Background → Transparent (PNG), as at every
  other size. An 8K request waits up to 300 s for its answer, as every image
  request does (Google asks for 300 s or more: see Known limits).

### Changed

- **Big Google replies work.** A Gemini image answer is read as it arrives,
  each picture decoded into bytes on the way, so the answer's text and a
  parsed copy of it are never held; the limit for one answer goes from 96 MB
  to 400 MB (OpenAI's image answers already had 400 MB). A reply under it is
  saved and counted at its real usage, like any other. Measured with the
  largest realistic 8K reply (an 8192×8192 transparent PNG of 197 MB, a
  263 MB answer): the app's main process peaks at about 550 MB (it was about
  1.3 GB read whole, and 2.3 GB or more for several in a row).
- **Images over 40 MP** (an 8K one is 63 to 67 MP) are saved and exported
  exactly as they are; only what's shown changes:
  - a chat's image card and Compare show a smaller on-screen preview and say
    so ("Shown smaller here"); the viewer shows the full image on the PC
    (about 2 s and 1 GB of memory for 8K, measured);
  - the phone shows the preview ("Shown smaller on the phone"), and Save to
    phone gets the full file; Full size is hidden there;
  - the mask and markup editor refuses one (it paints at full size, about
    1 GB): make a smaller copy with Convert → Resize, or use Show in folder
    (for a library file) to work on it in another app;
  - Copy image refuses one, on the PC (decoding it would hold the app for
    seconds: "Use Save a copy or Show in folder") and the phone (before
    anything is downloaded; an image whose size the phone can't read is
    refused too, never downloaded whole);
  - a chat model gets its text line ("too large to send as a picture"),
    never its pixels, so a chat with an 8K image keeps working: every image
    a chat model can be sent is built in one place, the app's image tools'
    results included, and OpenAI's tool results follow it too.
- **Previews, never the full file:** a chat's image cards (every still
  image), the images a message sent, the composer's and presets' and
  projects' image tiles, Versions and the phone's image screen always show
  the image's thumbnail, even before they know its size (an SVG, which has
  no thumbnail, is its own small file). The viewer, Save, Save to phone and
  Export use the full file. Animations and videos still play from their
  file.
- **Google's image answers are read strictly:** a picture's base64 must be
  exactly base64 (its alphabet, whole groups, padding only at its end, no
  control characters), JSON whitespace around `"data"`'s colon is read as
  the compact form is, and every image part in the reply must be read: if
  one can't be, the reply fails as "may have been charged" and nothing in it
  is saved (never some pictures saved and the whole reply counted). An image
  part with no bytes (an empty data string) counts as one that can't be
  read: it's never saved as an empty file, as it could be before. However
  the reading of an answer ends early (data that isn't base64, too large,
  Stop, the timeout, any other error), the rest of it is let go at once, so
  no download or connection is left open.
- What was sent and Copy details show the settings inside `extras` too
  (`image_size`, `thinking_level`…), with 8K as "8K (upscaled by Google)".
- The viewer says when it can't show an image, and points to Show in
  folder.
- **Show in folder** shows only an image or video file in your library
  folder, checked on disk (its real path, links and junctions followed,
  outside the library's `.trash` and the app's data folder, with its
  format's own extension); an attachment, a mask or markup layer and a file
  still waiting for the library don't get it (it had no check before). It
  only selects the file in Explorer; the app never opens it.
- Nano Banana 3's description says "up to 8K (upscaled by Google)".

### Known limits

- Removed from 1.9.2's Known limits: a Google reply over 96 MB ("Too large
  to keep"). It now applies only over 400 MB, held for its day only as before.
- **8K is upscaled by Google**, by its own guide's words. Measured in this
  release's real-data check (a transparent PNG at 1:1): 8192×8192, a
  71 MB file in a 110 MB answer.
- **Upscale isn't in 1.10.0; it may come back as its own feature.** It was
  built, then taken out whole after the second review round (the agreed
  exit).
- **No Open with Windows:** it was built for large images, then taken out in
  the second review round (through a former library folder that now leads
  somewhere else, it could open an unrelated file). Use Show in folder, and
  open the file from Explorer.
- **300 s for 8K, as for every image request.** Google asks for 300 s or
  more at 4K and 8K, but Electron's fetch (Undici) ends any request whose
  answer hasn't started within 300 s, so the app promises no more. An 8K
  image that takes longer fails as "may have been charged".
  In the real-data check Google's answer started after 43 s and ended
  after 51 s. If it ever needs more, the fix is the `undici` package's own
  connection settings (a new dependency, pure JavaScript), only with your OK.
- **A reply with several 8K images can cost more than its hold** (1.8.3's
  Known limit: Google may return more than one image per request): each
  extra 8K image is about $0.34 that the daily cap's bound doesn't hold.
- **Settings → Library & files → Metadata → "In the PNG"** adds a text chunk
  to each PNG the app saves (your setting, as before; the pixels are
  unchanged): with it on, a library PNG isn't byte for byte what Google sent.
- **Quitting while an 8K image is still being made** isn't waited for: the
  next start marks it "may have been charged" (as in 1.9.2).
- On the phone, switching the viewer from a small image to an 8K version can
  load the 8K one's full file before its size arrives (as before 1.10.0).
- With the daily cap on, an 8K image needs room for its bound (the image
  plus the model's whole output limit as thinking, about $0.83): 1.8.3's
  rule.
- Backups keep their 3.9 GB limit; 8K images (about 50 to 200 MB each as
  PNG) fill it sooner.
- GPT Image 2.6's GIF and SVG at large sizes are as before (a GIF's frames
  must fit OpenAI's unpublished pixel budget).
- Kept from 1.9.2: Cancel against an OK'd Retry, a settings write that fails
  after it was reported saved, a cost that can't be written, a custom
  endpoint's calls without ids, too-large replies from OpenAI or a custom
  endpoint, a paid request sent after quitting starts, the SVG author and
  2.6 tool refusals, and 1.9.1's Known limits.

### Behind the scenes

- `reply-stream.ts`: Google answers read as they arrive (`readDecoding`:
  the JSON's strings followed to find each `"data"` key, its value decoded
  with `Base64Strict`; and `ClipBytes`, moved from `video.ts` unchanged);
  `GeminiClient.requestDecoding`; the image reader takes a decoded part or
  base64 left in the answer, and counts every image part. Round 2:
  `readDecoding` takes the request's signal (Stop and the timeout end the
  reading at once, one promise per read so no chunk is kept) and cancels the
  body in one place, its catch, however the reading ends early (measured in
  Node over a 250 MB answer: the same peak memory as round 1's reading).
- Round 1 of the review (Codex, at 0f2c74b): `libraryFile` for Show in
  folder; `contextImage` builds every image a chat model can be sent; a
  thumbnail address serves an SVG's own file and nothing else's.
- Round 2 of the review (Codex, at 3fdadd0): Upscale taken out, the agreed
  exit (its PC-only check could be passed by the phone releasing a queued
  one, and Locate could slip a different image past its size check); Open
  with Windows taken out (`assets:openFile` is gone; Show in folder keeps
  round 1's check). Two older faults in the same code: an image part with
  zero bytes makes the reply unreadable, and the phone's Copy image refuses
  an image whose size it can't read.
- `LARGE_IMAGE_PIXELS` (40,000,000) and `isLargeImage` in `shared/edits.ts`;
  `sizeLabel` (8K's label) in `shared/options.ts`.
- The fake Gemini server bills 8K (and refuses it for other models), and can
  answer every image request with a reply file streamed from disk
  (`FAKE_GEMINI_REPLY_FILE`, for measuring).
- The real-data check (at fb47c98) found two display faults, fixed here:
  Compare drew a large image's preview at the preview's own 512 px while
  the other images filled their panes (side by side they looked different
  sizes, and Swipe couldn't line them up); it's now laid out as its full
  file would be. On the phone, the viewer's "Shown smaller on the phone"
  note sat under the zoom bar, which covered its end; it's now above it.
- Tests use fake servers only. Each new test was shown failing with its fix
  broken on purpose.

## 1.9.2: Money robustness, part B

Money robustness, part B: what's charged is never lost silently, labelled
wrongly or asked for twice. No new dependencies, hosts or settings. Checked
on 2026-12-15 against Google's [billing](https://aistudio.google.com/docs/billing)
page (a request is charged depending on how it ends; it doesn't say whether a
reply the app couldn't read is) and OpenAI's
[image tool guide](https://developers.openai.com/api/docs/guides/tools-image-generation)
(it still lists only GPT-Image 2.5 for the chat's image tool).

### Changed

- **A Google reply too large to keep says so.** A reply Google made and
  sent back whole but that's over the app's 96 MB limit for one reply (as
  several 4K layers from Nano Banana 3 can be) can't be read, so nothing in
  it is saved. It used to fail with a vague "Answer too large". Now it says
  "Too large to keep" and why: "… It may have been charged, so what was held
  for it counts toward today's daily cap." It stays "may have been charged",
  so its Retry asks first, and in a chat the reply ends after that step
  (below). As before, what was held for it is held for its day only, never
  in the month's totals (a Known limit). This covers every Google image:
  Direct mode, Regenerate, variations, Remove background and the chat's
  `create_image` / `edit_image`.
- **In a chat, a request that fails and may have been charged ends the
  reply.** When an image (or video) the chat asked for fails after it may
  have reached the provider (the connection dropped, it timed out, Google
  sent no image, the reply was too large to keep), the chat model used to be
  told "Failed: …" and could ask for it again in the same reply: a second
  paid request. Now the reply ends after that step, as it does when your
  limits stop a request (1.8.3), whether its price is known or not: nothing
  else in it runs, the reply says "A request in this reply failed and may
  have been charged, so this reply stopped here …", and the card says "May
  have been charged (≈ $x)". Send a new message to try again. A failure that
  wasn't charged (refused before it ran), or a free tool's, doesn't end the
  reply.
- **No 2.6 → 2.5 stand-in in OpenAI's image tool.** When OpenAI refused
  GPT-Image 2.6 in the chat's built-in image tool, the app sent the same
  request again with 2.5 (and used 2.5 there for a week) with no estimate or
  OK of its own. Now the tool always gets the model you picked, and a refusal
  ends that request, not charged: "OpenAI refused GPT-Image 2.6 Sunburst in
  the chat's image tool (nothing was charged). Pick GPT-Image 2.5 as the
  image model, or send it in Direct mode." Nothing is remembered, and
  Settings → Providers & accounts no longer has a line for it. (2.6 has been
  accepted there so far.)
- **Regenerate keeps every option the image was made with:** the SVG author,
  GIF frames and timing, moderation, its partial previews and the rest, not
  only the size, quality, format and background (the others came from the
  chat's current options). An SVG author that's hidden or gone is refused,
  never swapped, and the dialog says to open the image's What was sent and
  use Reuse in Direct to make it with another.
- **The SVG author is never remembered as refused.** On an account without
  SVG model selection, OpenAI refuses an author (not charged). The app used
  to remember that for a week and then quietly send OpenAI's Default author
  instead of the one you saved (asking about an unknown price, never saying
  why). Now the author you saved always goes, priced as itself, and each
  send says "Pick Default as the SVG author to make it without one." With
  Default as the author, a refusal is never taken for it.

### Fixed

- **Quitting while images are being saved** lost the ones not yet written
  (Google and OpenAI keep nothing to fetch again), and the reply came back
  as "interrupted (it may have been charged)" with nothing counted. Quitting
  now waits, within its time limit, until every image whose answer is back
  is saved and counted: Direct mode, the chat's image tools and OpenAI's
  built-in image tool.
- **Duplicate while something is being made:** the copy's reply lost "may
  have been charged" (so its Retry didn't ask first), and its images and
  cards stayed spinning or "Waiting for your OK"; a Direct video's clip card
  kept running forever. The copy now gets exactly what a restart would
  leave.
- **A stopped reply says "It may have been charged."** (promised in 1.7.1;
  only interrupted and failed replies said it), on the PC and the phone.
- **A Gemini reply that only called a tool** (no text) and then ended lost
  that call and its result from the next request. They're kept now.

### Known limits

- Removed from 1.8.3's Known limits: quitting while a Direct reply saves
  its images, and the chat model asking for an image again after the
  connection dropped. A Google reply over 96 MB stays one (below).
- **Cancel against a Retry you already OK'd:** if you press "Retry anyway"
  and then Cancel on the same card (or on the phone) while its estimate is
  being worked out, the Retry still goes: it was OK'd first. (A Retry's OK
  still works once, as in 1.9.0.)
- **A settings write that fails after it was reported saved** (the disk
  full, say): the change shows as saved, and the old setting comes back at
  the next start (as in 1.9.1).
- **A cost that can't be written:** if writing a finished request's cost to
  the jobs journal fails (the file locked for a moment) and the app is then
  closed, the next start counts that request only as held for its day ("may
  have been charged"), so the month's totals can miss it (as in 1.8.3; a
  video's is held for its month).
- **A custom endpoint that sends tool calls without ids** can have a later
  call in the same reply answered "Already done earlier" (no image, not
  charged), as in 1.9.1.
- **A reply too large to keep from OpenAI or a custom endpoint** is handled
  as before ("Answer too large"; OpenAI's streamed images over their limit
  can say "Can't reach OpenAI"), held for its day only.
- **Quitting while a request still waits for its answer:** it isn't waited
  for; the next start marks it "may have been charged", as before. A disk
  slower than the quit's time limit can still lose images being saved.
- **A paid request can still be sent after quitting has started** (one
  waiting for its key as you quit, say), as in 1.9.1; the next start marks
  it "may have been charged".
- **A Google reply too large to keep** is held for the day it was sent only,
  at what was held for it (its estimate, or with the daily cap on its upper
  bound): it counts toward that day's daily cap and is never in the month's
  totals, though Google may have charged it (as in 1.8.3). Nothing in it
  can be saved. Bigger replies come with High resolution (1.10). Google
  video keeps its own handling (as in 1.2.0).
- **Without SVG model selection,** every send with a saved SVG author is
  refused (not charged) until you pick Default. A Regenerate whose author
  can't be used can't pick another in its dialog: use Reuse in Direct.
- **If OpenAI refuses GPT-Image 2.6 in the chat's image tool,** Chat-mode
  images with it fail (not charged) until you pick 2.5 or send them in
  Direct mode.
- Kept from 1.9.1: prices you change count for requests already waiting or
  running; a message waiting for your OK is estimated again when it's sent;
  a later step the daily cap blocks ends the reply; any limit change stops a
  request already checked. 1.8.3's other Known limits are unchanged.

### Behind the scenes

- A Google answer too large to keep: the HTTP layer notes its status, and
  the Gemini client gives a 2xx one its own message. Its money is handled as
  any failure that may have been charged (`PaidWork.endPaid`: the hold for
  the day is set before the jobs journal is written).
- 1.8.3's "the reply ends after this step" is now a reason
  (`Live.endsAfterStep`: 'limits' or 'charged'), so each says why.
- Quitting waits for `whileSaving` runs (`savesDone`, inside `close()`'s one
  time limit).
- `caughtMidway` (moved out of `SessionLog.open` unchanged) is the one rule
  for a reply caught while something was being made: a restart and
  Duplicate.
- `tool-fallback.ts` is gone; `openai-tool-models.json` isn't read any more
  (a copy on disk is kept and still backed up).
- Codex review round 1: four items were taken out by the agreed exit (the
  same rule for OpenAI and custom endpoints, unique ids for a custom
  endpoint's calls, counting a cost the journal can't take, and saving a
  setting before saying so): each is a Known limit above.
- Codex review round 2: two more agreed exits. Counting a Google reply too
  large to keep went back to its fallback (a hold for the day only: with
  the jobs journal locked it said "counted" while nothing was counted or
  held), and refusing paid requests once quitting has started was taken out
  (a request refused during quit kept its full hold at the next start, and
  a tool stopped by quitting was blamed on spending limits). Both are Known
  limits above.
- Tests use fake servers only; the chat harness can cap answers at a few KB
  to see one too large without building it. Each new test was shown failing
  with its fix broken on purpose.

## 1.9.1: The final limits check

Money robustness, part A: your limits are checked once more right before
every paid request. No new dependencies, hosts, settings or screens, and no
change to what's sent to any provider (nothing here depends on a provider's
docs).

### Changed

- **Your limits are checked once more as the very last step before every
  paid request is sent:** every chat step (OpenAI, Google Gemini and custom
  endpoints), OpenAI and custom-endpoint images (Direct mode, Remove
  background, variations, Regenerate and the chat's `create_image` /
  `edit_image`), and Google images and video. If a limit setting (the daily
  cap on or off and its amount, the per-request "ask above" amount, any
  budget's amount or hard stop) changed since the request was last checked
  against your limits (your OK, or the check that needed none; the limits
  of that check go with the request, never read again later), nothing is
  held or sent, and it isn't charged: "Your limits changed … Ask again."
  1.8.3 did this for Google images and video only; for OpenAI and
  custom-endpoint images it was set up but never ran.
- **A later step of a chat reply** is checked against its own step's check
  (when the chat model wants to go on, after the Next step card's OK if one
  was shown), so a limit you change while a reply works is checked again
  there. A later step stopped by the final check ends the reply where it is,
  with what it already made ("Your spending limits stopped a request right
  before it was sent …"), as a stopped tool call does since 1.8.3.
- **A later step the daily cap blocks ends the reply:** it's no longer cut
  down to what's left of the cap and sent. The reply ends there with what it
  already made and says "Daily cap reached …" with the cap's numbers;
  nothing is sent or held for that step, nothing is counted for it, and it
  isn't "may have been charged". A later step now either passes all your
  limits, asks on its Next step card, or ends the reply: a step the cap
  blocks never goes on, even when another reason (the per-request limit, a
  budget) would have asked. The same when the room under the cap shrinks
  while its Next step card waits (another chat spent meanwhile): on your OK
  the reply ends, and the card says why. Before, such a step was cut to fit
  the cap and sent without the other checks. The first step of a message is
  unchanged: the queue and Retry already stop a message the cap blocks.
- **Google video** (Direct mode and the chat's `create_video`) also stops for
  a limit setting changed since your OK (it ran the gate again only).
- A chat request whose daily cap was turned on while it was being written
  down isn't sent now (before, it was sent, held at its upper bound).

### Fixed

- **Stop pressed while a request was being prepared** (while its key was
  read): nothing was sent, so it's no longer "may have been charged" on
  OpenAI and custom endpoints, and a chat step stops there at once (it used
  to be sent first, then cancelled).
- **A Google Gemini chat after a reply that ended right after its tools**
  (you chose Skip on its Next step card, or the daily cap ended it): the next
  message failed ("The function_call … has no function_result"). Every way a
  reply can end after its tools now sends each tool call back with its
  result, as "Send now", the tool-step limit and a refused send already did.

### Known limits

- Removed from 1.9.0's Known limits: "The daily cap is checked when a chat
  request is held, not again right before it's sent" (the final check). None
  of 1.8.3's Known limits is removed here: those left are for 1.9.2 or
  later.
- **A later step the daily cap blocks ends the reply** instead of being
  shortened to fit what's left of the cap: raise the cap in Settings →
  Billing & budget, or continue in a new message. (A step that fits the cap
  is still sent with its longest possible reply limited to what's left
  today, as every chat request is, as before.)
- **Prices you change count for requests already waiting or running** (as
  in 1.9.0): if you change a model's prices while its request waits for your
  OK or is under way, it's counted at the new prices when it finishes, not
  the ones it was estimated with. (Counting it at the prices it was estimated
  with was planned for 1.9.1 and taken out after review: a later fix.)
- A message waiting for your OK is estimated again when it's sent: if you
  changed a price while it waited, it's held at the new price, and your OK
  still covers it when it asks for the same reasons (the new amount isn't
  shown first).
- If you turn the daily cap on while a Next step card that may make another
  image waits (OpenAI's own image tool), the step goes without that tool and
  its amount is worked out again after your OK, so it can differ from the
  card's.
- A reply already under way keeps the models it started with: hiding a
  model or changing its ticks applies from the next message (as in 1.9.0).
  Its limits are checked before each of its requests.
- Any limit setting changed after a request's last check stops it, even a
  change that would let it through (raising the cap, say): send it again.
- The Batch page keeps its own checks (unchanged).
- Still as in 1.8.3 and 1.9.0, for 1.9.2: quitting while images are being
  saved, replies over 96 MB, a repeated tool-call id, a cost that can't be
  written, the 2.6 → 2.5 stand-in's own OK, "may have been charged" on a
  duplicated chat and a stopped message, Regenerate's SVG author, the
  remembered SVG refusal, a settings write that fails after it was
  reported saved, and Cancel against an OK'd Retry.

### Behind the scenes

- One check (`PaidWork.finalCheck`) on every path; the OpenAI and
  custom-endpoint clients call it right after the key read, as the Gemini
  client already did, with nothing awaited from there to the request.
- Codex review round 1: the limits of a request's gate decision are carried
  to its final check.
- Cutting a later step to fit the daily cap drew findings in review rounds
  1, 2 and 3, so it was taken out, as agreed beforehand: a blocked gate
  result never sends, and the claim checks the step's own estimate against
  the cap again as it's held.
- A reply that ends right after its tools rebuilds the provider's note in
  one place, whichever way it ended.
- Counting a request at the prices it was held with (planned as this
  release's second rule) drew findings in both review rounds, so it was
  taken out, as agreed beforehand; the jobs journal is unchanged from 1.9.0.
- Tests hold each paid request at its key read (the last await before the
  check) and release it, with no clock.

## 1.9.0: Model manager

New chat models from OpenAI's and Google's models lists, and hiding models.
No new dependencies or hosts: the models lists were already read from the
same addresses, and new models are sent to the same APIs. Checked on
2026-12-12 against OpenAI's models list reference and prompt-caching guide,
and Google's models reference, Interactions guide and deprecations page.

### Added

- **New chat models** (Settings → Providers & accounts, the Chat picker and
  the phone): a chat model OpenAI's or Google's list has but the app's map
  doesn't shows as **New · Price not set**. Which ones count is a strict
  name rule: `gpt-<version>` with at most one word and no shutdown date
  announced (never pro, codex, audio, realtime, `-healthcare` and other
  configurations, or fine-tunes); `gemini-<version>-<word>` with an
  optional `-lite` that lists generateContent (never previews, aliases,
  TTS, live, embeddings, Gemma or Lyria, nor Gemini 2.5 Pro, 2.5 Flash, 3.5
  Flash and 3.7 Flash, which Google routes to other models, or 2.5
  Flash-Lite).
- **No price set** follows the custom endpoints' rules: every request asks
  first, on the PC; with the daily cap on it's a hard stop. The card says
  "Price not set: this request isn't counted in your budgets" and names any
  budget already at its hard stop.
- **Your prices** beside the model ($ per 1M input and output tokens, more
  than $0; Longest reply; Sees images; Can use tools), like a custom
  endpoint's. OpenAI's cached input counts at your input price and cache
  writes at 1.25x it (OpenAI's rate for GPT-5.6 and later). A Longest reply
  out of range says so and goes back to the saved number; after a save
  that failed it shows the number saved now (another save may have landed
  meanwhile) and names it, for custom endpoints too.
- **What a new model is sent:** only what every model of that API takes:
  no reasoning effort, PDFs or OpenAI's built-in image tool, and never
  picked up after a restart (an interrupted reply shows Retry). Images only
  with Sees images (otherwise their text line, and the reply says so); the
  app's tools only with Can use tools and both prices (on OpenAI without
  strict mode, like a custom endpoint).
- **Hide** a model in the models list (never deleted; Unhide any time). A
  model that's hidden, shut down, no longer offered, missing from a models
  list that was read, or from a custom endpoint you removed is never
  swapped for another. Every model a message uses is checked (the chat
  model, the image model and its SVG author as you saved it, the image
  model OpenAI's image tool will really use when it remembers that 2.6 was
  refused there, and the video model, as the message is routed when it's
  sent), at the moment what it may cost is held. A saved SVG author that's
  no longer offered is refused too, never turned into Default (the SVG
  author picker shows it as "X (not available)" until you pick another): wherever it's used (your default, a project, a preset, a chat, a
  queued message, the phone, Retry, Regenerate, Edit & resend, the prompt
  helper, Direct) the estimate and Send say "X is hidden or not available:
  pick another model", and nothing is sent. A queued message waits with
  that reason; a Retry leaves the reply as it was, with it. Hidden is your
  saved list, matched by id, so it holds before a models list is read.
  Where it's chosen, a line says "X is hidden: messages with it won't send
  until you pick another model". Regenerate keeps the model the image was
  made with; when it isn't available, its dialog says so, offers a picker
  and shows the model you pick, and nothing runs until you pick one. Old
  messages keep their labels.
- **One entry per new model:** a dated copy (`…-2026-12-08`) uses its
  family's prices and ticks, and a model counts as priced only with both
  prices (one alone is no price). Settings refuses an entry under a dated
  id; a settings file with one loads without it.
- **Billing:** how many requests this month had usage with no price set,
  per provider (shown only, never counted; custom endpoints too).

### Changed

- **21 OpenAI models 1.8.4 offered with guessed options aren't offered
  any more** (gpt-4o, gpt-4o mini, gpt-4.1, gpt-4.1 mini, gpt-5.1 and
  gpt-5.4 nano, all retiring, the `-healthcare` configurations and their
  snapshots; 1.8.4 sent them reasoning efforts, the built-in image tool and
  PDFs that aren't confirmed for them). GPT-6.3 Astra comes back as New. A
  chat, default, project, preset or queued message that used one is
  refused until you pick another model.
- An image model the app's map doesn't know is never offered.
- The SVG author list holds only models the app knows.
- **An unknown price is OK'd on the PC only**, even with Confirm on PC off
  (custom endpoints too).
- A chat request that can't be bounded counts as unknown under the daily
  cap (it isn't sent), instead of falling back to its estimate.
- A queued message or a Retry stops at any hard stop the estimate shows
  (it waits, or the reply says why), and never asks a price question in
  its place. Your OK for a Retry works once: a Retry that doesn't send
  (stopped, cancelled, an error, or one that can't start while another
  reply is under way) leaves none behind, and the next Retry asks again.
- A request OpenAI doesn't keep (store: false) is never picked up by its
  id: 1.8.4 wrote one down for a streamed reply, and the jobs journal now
  drops it when it's read, so after the update such a reply is marked
  interrupted and Retry asks first, as for any reply with no id.

### Known limits

- Neither models list says which models are chat models, so the name rule
  can be wrong: a listed model that isn't one fails on its first request
  (before it runs: not charged). Hide it.
- Google lists models that route to others; the ones its docs name are left
  out, and any others show as New until you hide them.
- Requests with no price set aren't counted in totals, credits or budgets,
  and entering prices later doesn't count them.
- A new model's long-context rates aren't known: with the daily cap on, a
  request past 272K input tokens (Google: 200K) isn't sent; with it off, it
  counts at your prices.
- Longest reply (4,096 tokens by default, reasoning included) may stop a
  long-thinking reply early: raise it beside the model.
- A reply already under way keeps the models and settings it started with:
  hiding a model or changing its prices or ticks applies from the next
  message.
- The daily cap is checked when a chat request is held, not again right
  before it's sent: a cap turned on in that moment doesn't stop that one
  request (as before 1.9.0; a later fix).
- If you change a model's prices while a request is under way, it's counted
  at the new prices when it finishes, not the ones it was estimated with
  (as before 1.9.0; a later fix).
- New image and video models still come in their own checked releases, and
  the Batch page's model choice ignores hiding.

### Behind the scenes

- The fake OpenAI and Gemini servers list new and never-offered models.
- Spend rows can name providers with unpriced usage (`unpriced`, additive:
  older files load as they are).

## 1.8.4: Test stability

Tests only, apart from one description: the app works exactly as in 1.8.3.
No new dependencies, hosts or settings.

### Changed

- **Nano Banana 2.1's description** in the Create picker no longer says it's
  "Google's newest image model" (Nano Banana 3 is): "Quality, text and edits
  at Flash cost, up to 4K".

### Fixed (tests)

- **The node tests wait for what they're waiting for, not for the clock.**
  The 107 `vi.waitFor` and 17 `expect.poll` waits that gave up after 1 s, and
  32 fixed sleeps, now wait for the change itself: a chat, a job, the ledger,
  an image record, the video clip lock, a request at a fake server, a phone
  socket's message, or a hold the test lets go (`until()` in
  `tests/until.ts`; it only watches, it never changes what the app does). A
  busy machine makes a test slower, never makes it fail. A broken behaviour
  still fails, at the test's own limit, and says what it was still waiting
  for. Every test keeps its own checks.
- **"Nothing happened" checks wait for the end of the work that could have
  done it** (22 of them): after a restart, until everything it started in
  the background has ended; when quitting, until the reply's run has ended;
  a stopped clip, until its stream has ended; the phone, until the PC
  acknowledges; push alerts, until every alert begun has been sent. Before,
  they slept 50–200 ms and looked, which a slow machine could fail (as on
  1.8.3's CI) or a late send could slip past.
- Three waits were too early once they stopped polling and now wait for the
  right moment (a paid result that's gone: the run's end, after the journal;
  a stopped conversion: the tool's subscription, after its start; the quit
  question: its answer taken, not just asked).
- **A wait ends with its test** (review of PR #44): every wait, an
  `afterCall` too, owns its subscriptions; one a test leaves behind stops
  checking, and every method it watched is put back exactly as it was
  (checked between tests: nothing is left). A watched call's caller gets the
  same result or the same rejection, so a background failure nobody handles
  still fails the test, and nothing reads a promise's state (async tracking
  can't fool a wait). Waiting for what a restart began waits for the whole
  run (one reply after another), not the moment between two of them.
- **Checks that couldn't fail now can:** the fake OpenAI server records each
  call's query string (the "no resumed stream" checks looked for
  `stream=true` in a path, which never has it; on main too), and "never
  picked up again" counts the provider's own resume() calls for the stopped
  reply; a dropped stream continues from exactly the resume point the
  journal had stored; Stop during a video's read is checked against a read
  the test holds;
  a stopped reply's hold is checked exactly against the times the app wrote
  down (a busy machine makes it hold more, correctly, which a fixed fraction
  failed); a Stop in those tests always lands while the reply is still going
  (the fake waits at the point the test stops at), where a busy machine
  could let the reply finish first and leave nothing to stop.
- **Browser stubs hold their work until the test lets it go**, instead of
  for a fixed time: a rename (1.2–1.5 s before) and the models refresh race
  (100 ms and 400 ms). ffmpeg's install (150 ms) now finishes at once: no
  test looks at its "installing" state.
- **New clock waits can't come back unnoticed:** `npm run lint` refuses
  the usual forms of `vi.waitFor`, `vi.waitUntil`, `expect.poll` and sleeps
  (`setTimeout` in a promise, `node:timers/promises`) in every file Vitest
  runs as a node test, and in their helpers (`tests/clock-guard.test.ts`
  checks both). The ones kept on purpose say why on the line (the clock is
  what's tested or measured, or an explicit limit kept for now).
  `tools/clock-audit.mjs` lists every clock wait in the tests.

### Known limits

- The 42 node waits with an explicit limit (10–20 s, and the chat harness's
  `idle()`, 15 s) and the browser tests' 546 `expect.poll` (10 s), 11 with
  their own limit, and 8 `page.waitForTimeout` sleeps: none has failed on
  CI. Under heavy CPU load (3 busy processes per core) one test once
  outlasted `idle()`'s 15 s.

## 1.8.3: Nano Banana 3

Google's new image model, released on December 8, 2026. No new
dependencies or hosts: it goes to the same Gemini API address as the other
Nano Banana models. Checked on 2026-12-10 against Google's model page,
pricing page and image generation guide (aistudio.google.com/docs).

### Added

- **Nano Banana 3** (`gemini-nano-banana-3`) in the Create picker, with a
  Google key whose models list has it: new images and edits (by describing
  the change), up to 14 reference images, one image per send like the other
  Nano Banana models. Resolution 1K (default), 2K or 4K, billed as 1,120,
  1,680 or 3,780 image tokens at $30 per million (about $0.034, $0.050 and
  $0.113 an image); the 14 aspect ratios; thinking Minimal, Medium (default)
  or High. Input is $1.50 and text and thinking $7.50 per million tokens.
  The app's default image model (GPT Image 2.6 Sunburst) and Google's
  "Default" badge (Nano Banana 2.1) don't change.
- **PNG on Nano Banana 3 is asked for by name.** Without it Google returns a
  JPEG for a picture with no transparency; with Format → PNG you get a PNG.
  Other Gemini models are sent exactly as before.
- **Background → Transparent on Nano Banana 3** (Google's native alpha
  transparency): a PNG with a real transparent background, at no extra cost.
  Like GPT-Image, it needs Format → PNG (Transparent with JPEG becomes Auto,
  and the app says so), and the transparent-cutouts skill is added by itself.
  **Remove background** on an image's menu works with it too. Other Gemini
  image models still don't offer Transparent.

### Changed

- **When the daily cap stops an image at Send, the message says what it
  needed and what was left**, for example: "Nano Banana 3 needs up to $0.53
  of room under your daily cap ($0.46 left today). Nothing was sent or
  charged. Raise the cap in Settings → Billing & budget." The same for every
  image model, in Direct mode and through the chat's `create_image` /
  `edit_image` tools.

### Known limits

- Nano Banana 3's other new features (8K, layers, cutouts of several objects
  in one reply, layered SVG, upscaling, painted-mask edits) aren't in the app
  yet: see `docs/nano-banana-3-findings.md` for what each would take.
- **8K** isn't offered yet: an 8K image (about 67 megapixels, $0.34) comes
  back inside the reply and may be too big for the app's limit on one reply.
- **A Google reply with several images** (for example, when you ask Nano
  Banana 3 to split a picture into layers) can cost more than the app held
  for it, which counts one image (about $0.53 for Nano Banana 3 at 1K with
  the daily cap on), so it can go a little over the daily cap or a budget.
  The app records the real usage Google reports once the reply is back. If
  Google reports no usage, the reply counts exactly what was held for it
  (with the daily cap off, its estimate), which can be less than Google
  charged.
- **With the daily cap on, a Google image request needs room for its bound**
  (one image plus the model's whole output limit as thinking and text: about
  $0.53 for Nano Banana 3 at 1K), not just its estimate. This shows only at
  Send: the request stops right before it's sent and says what it needs
  (above); the estimate doesn't warn first.
- An image that can't be written to the library folder or to the app's
  pending folder (where it waits when the library can't be reached) can
  still be lost, as in 1.8.2: Google keeps nothing to fetch again.
- A Google reply over the app's 96 MB limit for one reply (for example,
  several 4K layers) fails before any of its images is saved, though Google
  may have charged it; what was held for it stays counted for the day (as
  in 1.8.2).
- Quitting the app while a Direct-mode reply is still saving its images can
  lose the ones not yet written to disk, and Google keeps nothing to fetch
  again (as in 1.8.2).
- If the connection drops after Google has taken an image request from the
  chat's `create_image` or `edit_image`, the chat model can ask for the same
  image again in that reply, and both may be charged (as in 1.8.2).
- If writing a finished image's cost to disk fails (for example, the file is
  locked for a moment) and the app is then closed, the next start counts
  that request only as held for its day ("may have been charged"), not as
  spending, so the month's totals can miss it (as in 1.8.2).
- As in 1.8.2: pressing End within a moment of opening Settings can stop
  short while some sections are still loading their content (press End
  again), and Back into Settings can come back lower than where you left it
  while a section above (such as Phone) is still loading its content.

### Fixed

- **Google images (every Nano Banana model) check your limits once more as
  the very last step before they're sent**, after the input images are
  loaded and the request is written down, as Google video already did. If a
  limit changed since your OK, nothing is held or sent: "Your limits
  changed … Ask again." The limit settings are noted at your OK (the
  per-request "ask above" amount, the daily cap on or off and its amount,
  and every budget's amount and hard stop: overall, video, batch and each
  provider's) and compared right before the request: any change stops it
  (for example, the daily cap turned on while a large image was loading).
  (The message no longer says "clip": it's the same for video.) This covers
  Direct mode, Remove background and variations, and the chat's
  `create_image` / `edit_image` tools. (Before, and in 1.8.2, the last
  check came before the request was written down and its images were
  loaded, so a limit changed in the meantime wasn't seen.)
- **When that last check stops an image or video the chat asked for, the
  reply ends there.** The chat model can't ask for it again in the same
  reply (before, it could try again and get through under the changed
  limits without a new OK), and no other tool call in it runs. The reply
  says so; send a new message to ask again. This covers a change to your
  limits and the daily cap's room being taken by another chat meanwhile.
  Each refused call keeps its refusal as its result in the chat, so the next
  message in the same chat goes through normally (a Gemini chat model needs
  every earlier call it's sent back to come with its result).
- **A Gemini chat goes on normally after a reply cut short right after a
  tool**, when the reply reached the app's limit on tool steps or you pressed
  "Send now" while it was using a tool. Each tool call goes back with its
  result, so the next message in that chat isn't refused by Google. Before,
  and in 1.8.2, it could be.
- **A Google reply that comes back with no usage reported counts exactly
  what was held for it**, as written down before it was sent (the estimate
  with the daily cap off, the bound with it on), once, split across its
  images: never $0, and never worked out again afterwards. This applies to
  every Nano Banana model; before, such an image was counted as $0.
- **Every image in a Google reply is saved.** Google doesn't promise how
  many images one request makes (Nano Banana 3's layers and cutouts come as
  several, and Nano Banana Pro can mix text and pictures). The app kept only
  the last image of a reply while you were charged for all of them; now each
  one is saved in order, the same way as any other image, with the
  request's cost split between them, in Direct mode and through the chat's
  image tools. This applies to every Nano Banana model (the loss was in
  1.8.2 too).
- **An image card shows its cost as soon as its reply finishes.** While a
  reply with several images (such as Nano Banana 3's layers) was still
  saving, the cards already shown kept their image's record from before the
  costs were written, so "What was sent" said Cost "—" until the chat was
  opened again. Each card now reads its image again when its reply finishes.
- **A message typed while the last one is still on its way is no longer
  wiped.** The message box was cleared only when the send came back, but the
  chat could already show the reply working by then, so the next message
  typed meanwhile (to queue it, "Send now" or "Stop and send now") was wiped
  and Send stayed off. Now only what was sent is cleared, on the PC, Home and
  the phone.

## 1.8.2: CI stability (Settings opens in steps; sections render on their own)

A small fix release: some browser tests failed at random on CI's Windows
runner. No new features, settings, hosts or dependencies; saving and every
setting work as before.

### Changed

- **Settings opens in steps.** It used to put all 14 sections on the page in
  one long pass (about 1.1 s in one block at a 4× slower CPU, 12 to 19 s at
  20×), so on a slow or busy PC the click on Settings could stall or time
  out. Now the page goes up empty at once, then the first two sections, then
  one more section per step (a few milliseconds each at normal speed). A
  search puts every section on at once; a link into Settings (Ctrl+,, the
  command palette, "Add a provider", the Billing page, an amber dot, the
  menu) waits for its section and lands on its setting as before; leaving
  Settings while sections are still arriving cancels the rest, and the next
  visit starts light again.
- **The menu's sections, amber dots, "N changed" and Reset section come from
  the saved settings and the settings list**, not from which sections are on
  the page yet, so they are right from the first moment. (Reset section…
  sits in the section's own header, so it appears once the section is on the
  page; the menu or a link brings it there.)
- **A click in Settings redraws only its own section** (and the menu's dots
  and counts), not the whole page: each section reads only the settings it
  shows. Clicking a switch used to redraw all 14 sections at once. When the
  save comes back, the page redraws once, as before (its own task, after the
  click). Saving, search, links, "Changed", Reset section with Undo and the
  amber dots work as before.

### Fixed

- **The sidebar could shift 1 px sideways** when the Settings menu scrolled
  its current section into view (the menu's items, now there from the start,
  made it happen as Settings opened). The sidebar's slot now clips instead of
  scrolling, so nothing can nudge it.
- **A custom endpoint's budget now shows "Changed"** in Billing → Monthly
  budgets, counts in "N changed", and goes back to its default with Reset
  section (with Undo), like the OpenAI and Google budgets (one per custom
  endpoint you saved). Before, a changed custom budget was missed by all
  three (also in 1.8.1).
- **Undo after a reset puts back only what the reset left as it was**: a
  setting you changed again after the reset keeps your change, and nothing is
  written for a custom endpoint you removed in the meantime. (Reset section
  and a single setting's reset alike.)
- **End in Settings goes to the real end**, even while the sections are
  still arriving: it puts every section on the page first (as a search
  does).
- **Back / Forward into Settings put every section on the page at once** (as
  a search does), so the place you left is there to put back, as before the
  sections arrived in steps.
- **Searching for a phone setting while the phone status is still being
  checked** shows its row ("Checking…") instead of a match in an empty
  section.

### Known limits

- Pressing End within a moment of opening Settings can stop short while some
  sections are still loading their content; press End again.
- Back into Settings can come back lower than where you left it while a
  section above (such as Phone) is still loading its content.

### Fixed (tests)

- The phone-app test "while a reply works: Queue it, or Stop and send now"
  no longer races a fixed 3-second reply: the fake OpenAI server can hold a
  slow reply until the test releases it (`holdSlow` / `releaseSlow`).
- Settings says when every section is on the page (`data-all-sections`), and
  the browser tests that use a later section (15 files) wait for that signal
  instead of a 5-second default. No timeout raised, no retries: the only limit
  is each test's own.
- New tests: the Settings page's steps (with the browser's clock held), the
  registry-based menu, dots and reset, the links, leaving mid-way, and the
  fake server's hold; a change in one section showing in another that reads
  the same settings (Remove location → Export defaults, Make GIF the default
  → File format, a Google key → the page's list of addresses), Billing and
  Batch saving spending without putting back each other's values, and Back
  into Settings returning to the place you left.

## 1.8.1: Batch follow-ups (job Trash, clearer refusals, Billing per job)

Small fixes after 1.8.0. No new dependencies, hosts or settings.

### Added

- **Move job to Trash** on the Batch page. Only a job with nothing open goes
  (no chunk uploaded, at OpenAI or being saved; no unresolved hold; no send,
  import, estimate or cancel under way; no `results.csv` or check report
  being written; never a stopped or set-aside job); otherwise the button is
  disabled and says why. The job leaves the Batch page and shows in the
  app's Trash. Nothing in its folder is moved, renamed or deleted; its
  spending, the Billing totals and the batch budget stay as they were, and
  its recipes stay on both sent lists (a restored job never sends them again
  without the "may be paid twice" resend). Its name stays taken while it's in
  the Trash. **Restore** brings it back as it was. **Empty Trash** deletes no
  file: it only takes the job off the Trash list (hidden for good, its name
  free again); the app keeps its small records, and its folder is yours to
  delete by hand. The confirmation says all this. PC only.
- **Billing:** a "Batch jobs this month" card lists every job's batch spend
  (the list of 8 left small jobs out), named, with "(in the Trash)" or
  "(removed)". Batch spend is no longer listed among the chats. No amount
  changes.

### Changed

- **"The chunk changed since its estimate"** now says what changed: the
  setting (style, prompt template, model, quality, WebP copies), the CSV,
  other recipes, the prompts, the most it can cost, the budgets, or the
  request file; or that the estimate isn't the latest one (a newer one, or
  after a restart). A CSV import that was refused says so ("nothing in the
  job changed"). What's compared, and "any change drops the OK", are as in
  1.8.0.
- **A spending record that can't be read** (`db\spend.ndjson`, open in
  another program, say) now blocks every paid send, whatever the daily cap:
  chats, images, video, tools, Retry and the phone. Before, only the daily cap
  stopped them, and the monthly and video budgets counted $0 spent. It's a
  hard stop with no "Send anyway". Batch sending was already paused.

### Known limits

- While the spending record can't be read, requests priced at a known $0
  (a custom endpoint whose prices you set to $0, say) are blocked too: the
  rule is simply "nothing is sent until the record can be read".
- If the batch job list (`jobs.json`) can't be read, nothing changes for
  batch jobs or their Trash entries: Restore and Empty Trash leave them as
  they are. An Empty Trash the app closed in the middle of then waits for a
  start that can read the list, and until then the Trash refuses changes (as
  for any unfinished Trash operation).
- If the app closes in the middle of restoring a batch job, the job may be
  back on the Batch page while its Trash entry stays; restoring or emptying
  that entry then does nothing.
- A trashed or removed job's folder isn't checked or written: deleting or
  moving it by hand is up to you (a restored job whose folder moved pauses,
  as in 1.8.0).

### Behind the scenes

- Flaky tests made race-free, never loosened: the two "never blocks the main
  process" PNG tests measure the main thread's own CPU time (same limits;
  each still fails when the work stops yielding), and two chat tests that
  flaked once under load in PR #40 (`durable-stop` "the app quitting while a
  stopped reply's finished image is being saved", `review-pr10` "1b … a hard
  stop reached while it waited for Allow") wait for the event itself instead
  of a hidden 1-second wait.
- Tests with the fake servers and temp folders only; each new test checked
  to fail with its fix undone.

## 1.8.0: Batch from spreadsheet (Phase 15)

One image per row of a CSV, all the same style and size, made with OpenAI's
Batch API (half price, within a 24-hour window; unfinished requests expire):
about 100,000 recipe images for a recipe web app, a chunk at a time. Checked on 2026-12-04 against
OpenAI's Batch guide, the Batches and Files references, the image generation
guide and the Images references, the pricing page, the content provenance
guide and the API credits page (details in `docs/batch-spreadsheet.md`). This
reverses the old "no batch runs" line on purpose.

### Added

- **The Batch page** (sidebar and command palette). Jobs, each with its own
  folder inside the main folder you choose in **Settings → Batch** (never an
  existing folder; the main folder can't be inside the app's data folder or
  the image library). Nothing goes into the chat list, the gallery or the
  phone.
- **Import CSV** (UTF-8 with or without a BOM; quotes, `""`, commas and line
  breaks inside quotes): `recipe_id`, `title`, `visual_description` and
  `ingredient_names`, mapped to your columns. It's refused, with the rows
  listed, when an ID is empty, a duplicate (ignoring case) or not safe as a
  file name, or a row has cells but no ID; completely empty lines are ignored
  and counted. A CSV inside a job's folder is never imported. A newer CSV
  flags recipes whose prompt changed since their image ("changed since its
  image"); nothing is sent for them until **Redo selected**. Recipes no longer
  in the CSV (sent or not) are kept and marked "not in the latest CSV", and
  never sent again.
- **Style and prompt:** a style preset's text only (reference images may
  come later, in their own release). A template with `{title}`, `{visual_description}`, `{ingredient_names}` and
  `{style}`; the first 3 exact requests are shown before anything is sent.
  GPT Image 2.5 Sunburst (`2026-09-08`) by default, or Flare; GPT Image 2.6
  isn't supported in batch. Low or Medium; every image 1600 × 1200 JPEG at
  `output_compression` 100. Style, template, model and quality are fixed
  after the first chunk.
- **Chunks:** the next N recipes not sent (your size; up to 50,000 and
  200 MB), **Retry failed** or **Redo selected** (done recipes; failed ones
  go through Retry failed). Each shows its estimate at batch price, the most
  it can cost (all of it treated as billed to your card: no credit split) and
  budget warnings; it goes only after your OK on the PC, and your OK is
  the exact upload: the request file is made when the estimate is shown, and
  Send reads it once, checks its SHA-256 and uploads exactly those bytes,
  with the recipes, each prompt,
  the most it can cost and the budgets. Any change to the
  job's settings or CSV after the estimate, or anything else different: "Look
  at the estimate again". One open chunk per job, and a job does one thing at
  a time: from Send until its batch is made, no import, settings change,
  cancel or other send.
  **Cancel** asks OpenAI to stop (images already made are still charged); it
  works even while a job is paused (it touches no files).
- **The batch budget** (Settings → Batch; $25 a month, calendar month,
  always on and always a hard stop: only its amount changes): batch spending also counts toward the OpenAI and
  overall budgets, never the daily cap. A chunk that would go over any hard
  stop isn't sent (no "Send anyway"), and the estimate says which budget
  stops it (batch, OpenAI or overall). The limits are
  checked a last time as the very last step before the batch is made (after
  the upload and the folder check, with no wait in between); anything
  changed: nothing is made, "Your limits changed; ask again". A
  chunk's cost counts on the day OpenAI ended it. The Billing page shows the
  Batch line, and each job's spend as "Batch: <job name>".
- **Never charged twice:** a chunk is written to the job's log before
  anything goes to OpenAI, and after each step; its maximum is held until it's
  settled. After a crash or a restart, a chunk never uploaded is not sent, one
  whose batch id wasn't recorded is found by its metadata, and one at OpenAI
  is checked every minute. **Two permanent sent lists:** every recipe of a
  chunk is written (synced) to `sent.ndjson` in the app's data folder and to
  `.sent.ndjson` in the job's folder before its upload, read back as a union.
  Next chunk never picks a recipe on either list; Retry failed takes only
  recipes OpenAI's error file reported with an error, in each recipe's latest
  chunk (by the journal's sequence numbers, never the clock). **If in doubt, never again:** anything else sent without a result
  (a batch that can't be found, a chunk OpenAI never created, a completed
  request with no output line, results OpenAI no longer has: "paid, results
  lost") is **Unknown**, and goes again only with **Send these again** or
  Redo selected. **One resend warning:** every resend (Send these again,
  Retry failed, Redo selected) says "These recipes were sent before, so they
  may be paid twice"; "a recipe is never sent twice" only for Next chunk. An
  unknown chunk's maximum stays held, in every month, until you resolve it
  (**Resolve…**, after checking OpenAI's Batches page); a chunk you resolved
  is never held again, even after a restart. Every record file
  starts with a header line; one that's missing, empty, can't be read or has
  a damaged line, or a field that isn't exactly the expected type, stops that
  job with a clear message (never taken as empty), and **pauses batch
  sending for every job** (naming it) until it can be read again, or until
  you **Set this job aside…** (it warns that its batches already at OpenAI
  may still finish and be charged): the job is then read-only for good,
  never sends, imports or redoes, and the other jobs send again. Nothing is
  freed for it (its readable holds stay until Resolve…), its folder and
  files are left as they are, and its holds still come from the app's own
  journal. Resolve…
  also works on a stopped or set-aside job's chunk still at OpenAI (only that
  chunk's hold goes). A stopped or set-aside job writes nothing to its
  folder. A damaged `jobs.json`, or a spending record that can't be read,
  pauses batch sending (the job list is never written over). A
  record file that disappears while the app is open is never made again: the
  send stops. A batch OpenAI refused never ran and costs nothing. Every chunk
  state change goes through one writer that only moves forward.
- **One job, one key:** a job records the key it was first sent with (its
  fingerprint, never the key) and every request of it goes with that key
  only; if that key is removed, the job pauses and says so, and adding the
  same key again resumes it. A job sent by an earlier build with no key
  recorded is paused.
- **Results:** OpenAI's results files are downloaded into the data folder and
  read a line at a time (never a whole file in memory), and every image is
  saved before the next: `masters\<recipe_id>.jpg`, exactly as OpenAI made
  it (its content credentials stay valid; the recipe ID is in the file name
  and `results.csv`, never inside the file or on the picture). Never over a
  file: a name taken by a file the app didn't write sends the image to
  `clashes\` (once, even after a crash), and Redo is refused until you've
  moved that file; **Redo selected** moves the old file into
  `replaced\<date>\` (nothing is deleted). The main folder's real path is
  recorded when you choose it, and a job's when it's made: every write,
  move, append, read and folder listing in a job's folder (the final check
  and clash recovery included) checks them and refuses any link or junction
  inside it, and they're checked once more right before a batch is made; if
  the folder's real path changes, the job pauses. The
  results' thumbnails show only the bytes recorded. The app's temporary files
  in its data folder are removed once used (through the delete rule).
  **One spending rule:** a chunk settles at OpenAI's reported usage (even 0),
  as recorded when the batch ended, or at its whole maximum when none is
  reported. Each image's own cost (in `results.csv` and on the Batch page) is
  for information only.
- **`results.csv`** in the job's folder (recipe_id, master file, WebP files,
  status, cost, error, batch id): written whole from the job's log (one row
  per recipe), after every 500 images, when a chunk ends and at every start.
  A `results.csv` or `check-report.csv` there that the app didn't write is
  moved into `replaced\<date>\` first, never overwritten. It's written only
  when its contents change, always as a whole new file (never half a file
  over the old one). One that's busy (open in Excel, or the folder doesn't
  allow changes; any failure looking it up other than "not there") fails
  nothing and is left untouched: the records stay as they are, the Batch
  page says "results.csv couldn't be updated: it may be open in another
  program, or the folder may not allow changes. It will update once that's
  fixed.", and it's written again at the next chunk or start.
- **Backups never hold batch records**, and restoring one leaves them exactly
  as they are (a job's folder carries its own sent list).
- **WebP copies** (off by default): `web\<recipe_id>.webp` at 1200 × 900,
  quality 86, and optionally `web-large\` at 1600 × 1200, with the app's
  ffmpeg (free, on this PC).
- **Run final check** (and after each chunk): `check-report.csv` lists
  missing masters or copies, wrong sizes, wrong names, clashes, files no
  recipe owns, files left by an interrupted save (never deleted) and
  duplicate IDs.
- The results' thumbnails, a page at a time, and **Open folder**.

### Known limits

- Not measured yet (the real-data check does): whether 1600 × 1200 comes
  back exactly, the files' sizes, OpenAI's usage totals on a batch, and your
  batch queue limit (only on OpenAI's Limits page; a refused batch shows
  OpenAI's message and sends nothing).
- Estimates count a prompt's every character as a token, as elsewhere in
  the app, so they're above what's charged.
- Results of a batch that finished while the app was closed are saved at the
  next start; OpenAI keeps them 30 days.
- results.csv and check-report.csv belong to the app; keep your own edits in
  a copy.
- Batch spend is always treated as billed to card (no credit split, whatever
  the key); the Billing page still counts it as OpenAI spend, so chats never
  count on credit a batch may have used.
- WebP copies run ffmpeg once per image: slow for very large jobs (Google's
  cwebp on `masters\` works as well).
- Whether a ChatGPT plan's API credit covers batch isn't stated (it covers
  "paid API Platform usage", and only Codex is excluded); the Billing page
  counts batch spend against it.

### Behind the scenes

- Tests with the fake servers only, and temp folders: the fake Files and
  Batch API (batches move along only when a test says so), the CSV reader
  (100,000 rows), every point a send can stop at, restart and resume, the
  budgets (which one blocks; never the daily cap; the chat gate never asks
  about the batch budget), results (byte-exact masters, failures, expiry,
  clashes, a crash between saving and logging, a download that redirects,
  Redo, `results.csv`, WebP arguments, the final check), the Codex review's
  cases (each test checked to fail without its fix), the phone (no batch
  channel), and browser tests with held estimates and sends.
- The OpenAI client allows `/files`, `/files/{id}/content` and
  `/batches/{id}` on the same base (fixed patterns); no new host.
- No new dependencies. The CSV reader is the app's own.

## 1.7.2: Fixes (queued replies, Trash, links)

A small patch release for things the 1.7.1 real-data check found. The causes
were found from the app's own records and the code ($0). Checked against
OpenAI's background mode guide on 2026-12-03.

### Fixed

- **A reply picked up after a restart could wait at OpenAI for a long time
  with no sign of it.** After 2 minutes still queued, the card now says:
  "Still queued at OpenAI after 2 minutes: it hasn't started yet. You can
  keep waiting, or press Stop to cancel it there." The note goes as soon as
  OpenAI starts on it, and when the reply ends. OpenAI's docs give no time
  limit for a queued reply, so the app keeps checking and never cancels it by
  itself; Stop works as before (a stopped reply may have been charged).
- **Trashing an image could leave its file in the library** when an earlier
  image with the same name was already in the Trash (its file had moved
  there, freeing the name). The file now moves into the Trash, and Restore
  brings it back under its name, or a free one if that's taken (never over a
  file). Renaming such an image renames its file too. A file already left in
  place stays on disk when you empty the Trash (see below).
- **A link the app won't open** (such as `sandbox:/mnt/data/img_1.png`, which
  a model sometimes writes) did nothing when clicked. It now says "Link not
  opened", as other links the app refuses do. Which links open is unchanged.
- **Emptying the Trash is stricter** (it's the app's only permanent delete;
  this was so in every earlier version). A file is deleted for good only if:
  - it's one the Trash moved into the library's Trash folder, or the app's
    own copy (an upload or a waiting image), with each folder taken from your
    current settings, never from the Trash's own list;
  - that folder really is inside the app's data folder or the library's Trash
    folder (a link or junction can't lead a delete anywhere else); the same
    goes for a deleted chat's history and an image's thumbnails;
  - it still has exactly the contents recorded for it;
  - no image and nothing else in the Trash uses it.

  A file left in place in your library (because another image used it when
  it went to the Trash) is never deleted for good. Everything that stays on
  disk is counted once, and the Trash says how many files it left. Files
  moved to the Trash from 1.7.2 on have their contents recorded.

- **Locate…** no longer accepts a file inside the Trash folder or the app's
  data folder ("Pick the image from its own folder, not the Trash."), so an
  image is never linked to a file the Trash will delete.

### Known limits

- If you replace an image's file yourself in Explorer, renaming it in the
  app moves the file that's there now.
- Files left in place in your library when they went to the Trash stay on
  disk after you empty it (the Trash says how many); delete them yourself if
  you don't need them.
- Sidecar files (`.json` next to an image) and skill files that went to the
  Trash before 1.7.2 have no recorded contents, so emptying the Trash leaves
  them on disk (in the library's `.trash` folder). Images and uploads are
  deleted as before.

### Behind the scenes

- The Keep test "never reads or writes the chat log" could fail on a busy PC:
  the test's own delayed chat save landed while Keep ran. Keep never touches
  the chat log; the test now waits for its own save first, and a second case
  slows Keep down to prove it. No assertion was loosened.
- Tests with the fake servers only: a reply held queued until the test
  releases it (the note, Stop, the finish), the Trash with a reused name
  (moves, restore in both orders, rename, Empty Trash never deleting a file a
  live image uses, a file whose bytes changed, or one outside the library and
  data folders); browser tests for the note with Stop and for the link note.
- Tests for every permanent delete: a Trash list naming another folder, a
  file a live image or another Trash item uses (also through a junction),
  changed or unrecorded contents, uploads, chat history and thumbnail
  folders leading outside the data folder, files left in place staying, the
  count of files left, and Locate… into the Trash (also through a junction);
  each fails on the code before it.
- No new dependencies. The attachment and image-input code is unchanged.

## 1.7.1: Message icons and fixes

A small patch release: message actions you can find, and fixes for things
the 14a and 14c real-data checks found. The causes were found from the app's
own records and the code ($0). Checked against OpenAI's function-calling and
conversation-state guides on 2026-12-03.

### Added

- **Message actions are always visible:** icons under each message, only the
  ones that apply, instead of small links that showed on hover:
  **Copy**, **Edit & resend** (your message: a new chat with it back in the
  box; this chat isn't changed), **Regenerate** (a reply with exactly one
  finished image: that image's own Regenerate dialog, with its estimate
  first) and **Branch**. Each has a tooltip and a name, and Tab reaches it,
  in light and dark. The phone shows only what it can do there: Copy, and
  Branch / Edit & resend unless it's read-only (an open chat follows that
  setting at once).

### Fixed

- **One request could make two images.** When a reply went on to its next
  step, the app sent OpenAI that step's own tool calls again (OpenAI already
  had them in the reply it was continuing). The chat model then saw each
  call twice with one result, and GPT-6 Luna sometimes made the same call
  again: your records have four such replies, among them the 14c check's
  `red-umbrella_1` and `_2` ($0.0605 against an estimate of $0.0534: two
  images at $0.0296 each). A continued step now sends only the tool's
  result, as OpenAI's examples do. A chat that can't be continued (resumable
  replies off, older than 29 days, another model or other instructions) is
  sent whole, as before.
- **The chat model didn't know its image was an animated GIF.** After making
  one it was told only "Done: made img_1 with …", so in the 14a check it
  suggested switching to GIF for a result that already was one. It's now told
  each image's facts: "Done: made img_1 (animated GIF, 3 frames, 0.6 s,
  1024×1024) with …".
- **The estimate** in Chat mode with the app's image tools now counts an
  earlier image that a follow-up with nothing attached ("make the sky
  darker") may edit: one input image at the image model's own figure (1,536
  tokens for GPT Image, 1,120 for the Gemini 3.x image models and 1,032 for
  gemini-2.5-flash-image), only when the model can edit.
  Estimates only go up; each edit is still priced from the images it really
  sends, and asks when it needs to.
- **Editing an image in the Trash** from a chat said the model "can't take it
  (its type)". It now says "Image img_1 can't be sent: it's in the Trash or
  gone. Restore it, or start a new chat." Still free: nothing is sent or held.
- **Save for print** writes RGB when nothing in the image is transparent
  (smaller files; every pixel the same). Images with any transparency stay
  RGBA.

### Known limits

- **A stopped reply** always says it may have been charged, and Retry asks
  first, even when OpenAI later reports $0. What OpenAI reports still counts
  (and its hold goes); with no report (`"usage": null`, as in every check)
  the hold stays.
- Regenerate isn't offered on a text-only reply or on one with several
  images (each image card's ⋯ menu has it).

### Behind the scenes

- Tests with the fake servers for every path a continued step takes (after a
  tool call, a follow-up edit, a skill read then the image, Retry of an
  interrupted reply, a reply picked up after a restart, and the rebuilt
  request), the stopped step's read-back, the estimate, the Trash message and
  RGB prints; browser tests for the icons (both themes, keyboard) and the
  phone.
- No change to the tool guidance or the skills texts. The attachment and
  image-input code is unchanged.

## 1.7.0: Print sizes, Save for print, templates and keeping outside the mask (Phase 14c)

The last part of the GPT Image upgrade. Checked on 2026-12-03 against
OpenAI's image generation guide, its Images edit reference and image
prompting guide, the PNG specification (3rd edition, W3C Recommendation of
2025-06-24, pHYs) and ffmpeg's filter docs (colorkey). Nothing here makes a
paid request of its own: print sizes only set the size a request asks for,
and everything else runs on this PC.

### Added

- **Print sizes:** a document size in mm or inches at a PPI. Pick one in the
  composer's options (or as a project's default, or in a style preset) and
  it sets the image size: the smallest size the model makes that covers the
  print with the same shape (GPT Image 2.5 and 2.6: multiples of 16, edges up
  to 3840 px, 655,360 to 8,294,400 pixels, shapes up to 3:1). Nothing about
  the print reaches the prompt. The maths is in whole numbers, so a 69 × 94 mm
  card is exactly 1630 × 2220 px at 600 PPI (the request is 1632 × 2224) and
  815 × 1110 at 300 PPI (816 × 1120).
  - Too big for the model (a 12 × 16 in shirt at 300 PPI): the largest size
    with that shape (2480 × 3312), and the picker says Save for print will
    enlarge it ×1.45, with no new detail.
  - Settings → Library & files → **Print sizes**: add, edit, duplicate and
    remove yours (Undo brings back only the one removed); **Add starter print sizes** adds a trading card,
    sticker, photo, 8 × 10 print, shirt and A4 (only names not in use). Your
    list is never reset. Each image keeps a copy of the print size it was made
    for, so changing or removing one never changes images already made.
- **Save for print** (an image card's ⋯ menu, the gallery's right-click menu,
  bulk bar and details): a PNG at the print's exact pixels with the PPI
  written in (pHYs), named after the image, into a folder you pick (it starts
  in the last one you used for that project).
  - Never stretched: a few extra pixels are trimmed evenly; another size is
    scaled evenly with ffmpeg (fixed arguments) and then trimmed; cutting off
    more than 1% (another shape) shows a preview and needs your OK.
  - Never over a file: a name that's taken (in the folder, or twice in one
    batch) asks **Keep both** (a number is added) or Cancel. A PNG's text and EXIF chunks are left out (colour
    chunks stay); a JPEG's or WebP's location is removed as Export does.
    Metadata is never written into the PNG: a sidecar file keeps it when
    Export is set to one.
  - **Open** opens the file in Windows' default app for PNG (e.g. Photoshop);
    **Show in folder** shows it.
- **Print guides** in the viewer (on screen only): the part Save for print
  keeps (the same crop), the trim line with the bleed outside it, the safe area and the rounded corners. And **background
  swatches** for transparent images: checkerboard, white, black or a colour
  you pick.
- **Colour to transparent** (Convert / Edit, free, on this PC): one flat
  colour becomes transparent, with a tolerance and an edge softness, and a
  colour picker that reads it from the picture. Pixels that were already
  transparent stay so (each keeps the lower of its own and the key's
  transparency). A new image; the original isn't changed. Chats can ask for it with the convert tool too.
- **Template presets:** a style preset can bring one fixed image as **the
  image to edit** with a **saved mask** (a card frame with its art window,
  say). Picking the preset puts them in the tray first, exactly as if you had
  attached the image and painted the mask. When your message already has an
  image to edit, it asks first: **Replace** your image to edit with the
  template (yours stays as a reference; its mask is removed) or **Cancel**
  (nothing changes). Over another preset's template it asks "Replace the
  current template with this one?". Removing the preset or the template removes only the
  template. Never two images to edit.
  **Save current as preset…** takes your image to edit and its mask; the
  preset editor paints or changes the mask. A template in the Trash shows
  "image missing" and the rest of the preset still applies.
- **Keep outside the mask** (a button on a masked edit's result card, on
  the PC, free): a second image is saved where every pixel outside the mask
  is exactly as it was sent and only the painted area comes from the model
  (with a 4 px soft edge inside it). It's checked pixel by pixel in all four
  channels; the card shows **"Checked: 0 pixels changed outside the mask"**
  with a switch to see the model's own result (and, when a copy went
  instead of the image itself, "compared with the PNG copy that was sent"
  or "the smaller copy"; the gallery's details say the same). Both images
  are kept. Works for masked edits made in Direct mode and in Chat mode (a
  masked edit always uses the app's own edit tool). **What was sent** on the
  kept version says "Made on this PC by Keep outside the mask (free,
  nothing sent)", then shows the model's result's own.
  - It only runs when you press the button, on any saved image that went
    with a mask (a Regenerate of a masked edit too). It doesn't depend on
    the chat: it reads the exact files that were sent and saves a new image
    (written in full first, then moved into the library under a name not in
    use, so quitting midway leaves none or all of it). One keep runs at a
    time. The card finds the kept version in the gallery (by its lineage),
    so pressing again, or after a restart, shows it instead of making a
    second copy.
  - It uses only the exact image and mask that were sent (their SHA-256 is
    recorded when they're sent): if either file changed since, it says "The
    original changed after sending: not kept" ("Not recorded" for an edit
    made before this was recorded). A result that isn't PNG, or a failed
    check, says why and saves nothing extra.
- The built-in skills **precise-edits** and **print-and-merch** (version 1.1)
  mention the Keep outside the mask button, the Print size picker and Save
  for print. Their descriptions are unchanged.

### Known limits

- **Keep:** the edited area can show a seam, or light that doesn't match;
  painting a slightly bigger mask usually helps. An image that went as a
  smaller copy is kept at that smaller size (nothing is enlarged). PNG
  results only; 16-bit and interlaced PNGs, and images over 16,777,216
  pixels, can't be kept exactly (the card says so). It never runs by itself
  (press the button); if the app closes while it runs, press it again. With
  the kept version in the Trash it makes no second one: restore it from the
  Trash. The
  phone shows the model's result only, with no button.
- **Print sizes** need a model that takes custom sizes (GPT Image 2.5 and
  2.6), and still formats (not GIF or SVG). Prints bigger than the model makes
  are enlarged when saved, with no new detail. OpenAI doesn't document whether
  an image comes back at exactly the size requested; the real-data check
  measures it, and Save for print copes either way (it trims or resizes).
- **Save for print** writes PNG only (no PDF, CMYK or colour profiles: design
  apps do those), up to 40 million pixels. Anything but a small trim needs
  ffmpeg; a file ffmpeg resized has no colour profile chunks (sRGB is
  assumed). Save for print doesn't keep OpenAI's content credentials (C2PA):
  a crop would break them; the original in the gallery keeps them. An image
  with an EXIF rotation flag is refused: rotate it first in Conversions. **Open** and **Show in folder** only act on files saved in
  this session (one moved or deleted since says so); if you replace a saved
  file yourself, Open opens what's there now. Anything but a still image is
  refused at once, before it's read. The PC only, not the phone.
- **Colour to transparent** removes that colour everywhere in the picture,
  not in one area (mask it first, or erase in your design app).
- **Templates:** if the model needs a smaller copy of the template, its mask
  is scaled down with it (hard edges kept), as for any masked image.
  Removing a template preset doesn't make your image the one to edit again,
  and its mask stays removed: pick **Edit this one** on it (and paint again).

### Behind the scenes

- PNG reading and writing in pure JS (node:zlib only): every pixel as RGBA,
  the writer moved from fixtures to src/main/edits/png.ts, and pHYs. Big
  pictures are worked on in slices, so the app doesn't freeze.
- The template is its own field on a preset; a save that leaves it out
  keeps it, so no save drops a template, its mask, references or skills.
  Making a reference the template never deletes that reference (the tray
  leaves it out while the template is used).
- The attachment and image-input code (uploads, planInputs, inputs) is
  unchanged; the image store only passes two new fields through.
- New tests: print maths, Save for print (with the fake ffmpeg), colour to
  transparent, templates, keep outside the mask (including a keep step that
  throws and one cut short by a restart), and browser tests for each.

## 1.6.1: Fixes (edit estimates, images in the Trash, mask layers, presets)

A small fix release for problems found while building 1.6.0 (most were in
1.5.x too). Checked against OpenAI's image generation and vision guides and
its pricing page on 2026-12-02.

### Fixed

- **Edit estimates were too low.** In the 1.6.0 check, two-image edits with
  GPT Image 2.6 Flare cost $0.0414 and $0.0428 against estimates of $0.0329
  and $0.0378. The input images were the cause: OpenAI publishes no
  input-token rule for GPT Image 2, 2.5 and 2.6, and a 512×512 input was
  billed 1,024 tokens, more per pixel than larger ones.
  - Every input image now counts **1,536 tokens**, the most any of your edits
    was billed for one. **This figure comes from your own usage records, not
    from OpenAI's docs.** A mask or markup still counts as one.
  - A 2048×2048 input was billed **1,521 tokens** on 2026-12-02, where 1.6.0
    counted 4,916: 1.6.0 asked more often than needed for large inputs, and
    their estimates are now lower.
  - Image output tokens are rounded up (824 for Flare low at 1024×1024, as
    billed), and the prompt counts a token per character.
  - **Edit estimates are now higher on purpose**: an estimate that's too low
    could skip "ask me first". The daily cap's hard stop never counts an
    input image below 1,536 tokens either.
  - With OpenAI's built-in image tool, a follow-up that edits an earlier image
    with nothing attached ("make the sky darker") now counts one input image
    (a video clip in the chat doesn't count as one).
  - The estimate no longer learns a rate per pixel from your edits (it counted
    small images low). Its file, `input-tokens.json`, stays in your data
    folder unused.
- **An image in the Trash** (in a chat's history, or one an edit names) made
  the next request fail after it was logged, and its cost stayed held against
  your daily cap as "may have been charged" until the end of the day. Nothing
  was sent, so it's now **not charged** and holds nothing, on the PC and from
  the phone: "Image img_2 can't be sent: it's in the Trash or gone. Restore
  it, or start a new chat."
- **A mask or markup layer** could be sent as an ordinary image (crafted input
  or older data). It now loads only as the layer of the edit it belongs to,
  and it can't be copied as an image.
- **Removing a style preset and quickly picking another** could let the chat's
  options arrive late and replace the new preset's while its chip still
  showed, and the new preset was put over the removed one's options. Now it's
  put over the chat's own options, and a late answer is ignored. A late answer
  also no longer replaces an option you changed by hand after removing a
  preset.

### Known limits

- The 1,536 figure is from your usage, not a published rule. If OpenAI bills
  some input more, an estimate could still be low (the real cost is always
  what counts).
- With OpenAI's built-in image tool the chat model picks the images it edits:
  the estimate counts what you attached, or one earlier image. With the daily
  cap on, the app's own image tools are used, and each of their calls is
  estimated from the images it really sends.
- A chat with an image in the Trash can't go on until you restore it (or start
  a new chat), as with files. It isn't charged.
- **Copies made to send an image** (a PNG or smaller copy, made in the window
  or on the phone) are checked for their type, size and shape, but not that
  their pixels came from that image. Only your PC window and a paired phone
  can make them, and both can attach any picture anyway.

### Behind the scenes

- AGENTS.md: browser tests are race-free (the stub holds async work until the
  test releases it). The browser stub can now hold the chat's options.

## 1.6.0: Prompt helper, image roles, and presets with images (Phase 14b)

The second part of the GPT Image upgrade. Checked against OpenAI's Images
API and Responses references and its image prompting and image generation
guides on 2026-12-01: no API has a role or label for each input image (the
guide says to number the images and give each a purpose in the prompt), so
roles reach a model only as words you can see.

### Added

- **Write the prompt** (Direct mode): your rough idea and images go to your
  chat model as a General-mode message, with your Direct settings as facts,
  and it writes one image prompt. Its own estimate shows on the button first;
  it goes through the gate, the daily cap, the queue and restart recovery
  like any message (from the phone, only the PC can OK it). It gets the
  skills in use (added by your settings and images, and pinned; the Skills
  chip pins them in Direct mode) and no tools. It never gets a mask or
  markup: when Image 1 has one, the helper is only told so in words.
  - The reply is a **Prompt card**: the prompt, and a last "Settings:" line
    shown as a note (it's never applied). **Use in Direct** puts only the
    prompt in the composer, in Direct mode; **Edit** puts your request back;
    **Try again** sends the request again as it was stored (one at a time;
    after one that was cut off and may have been charged, use its Retry,
    which asks first). None of them
    sends anything to an image model: only your Send does, with exactly the
    composer's text.
    **Copy** copies the prompt without the "Settings:" note, and **What was
    sent** under the card shows the helper's instructions and skills.
  - What was sent says "prompt written by" the chat model (and whether you
    changed it, also while it waited in the queue), with a link to the
    helper's reply.
- **Image uses and notes:** the tray numbers each image in the order it's
  sent (Image 1 is the one to edit). A reference can have a **Use** (style,
  subject or character, an item to copy, layout or pose, colours,
  background, other) and any image a **Note** (at most 200 characters).
  Project reference images get them too.
  - Chat and General mode tell the chat model each image's number, use and
    note.
  - Direct mode sends exactly your words: **Add image notes to prompt** adds a
    block to the end of your text, where you see and can change it; a hint
    says when uses or notes aren't in it. Nothing is added when you send.
  - What was sent records them; Reuse in Direct brings them back.
- **Presets with images and skills:** a style preset can attach reference
  images (with their use and note) and pin skills for the message it's
  picked for (pinning another skill then saves only yours). Its images go in
  the tray after yours (seen, numbered, removable); one that's in the Trash
  is left out with a note, and the rest applies. **Save current as preset…**
  takes your images. What was sent records the preset.
- **Add starter presets** (Settings → Style presets): Draft, Final,
  Text-heavy, Cutout and Small edit, fitted to the models you have, only under
  names you don't use yet, and only when you press it.

### Known limits

- **Use in Direct** fills only the prompt: the images, mask and settings in
  your composer stay as they are (put back the ones the prompt was written
  for if you changed them).
- The helper's prompt is a suggestion: images from it can still differ. Each
  helper request is a small paid chat request (its estimate shows first); a
  long chat costs more, since the whole chat goes with it.
- The helper doesn't read other skills by itself (General mode has no
  tools): pin the ones you want.
- Uses and notes are words in the request, not a field the image model
  reads; in Direct mode they go only if you add the notes block.
- **Template presets** (a fixed image with a saved mask for the part that
  changes) move to 1.7.0 (Phase 14c), together with keeping everything
  outside the mask exactly. A preset saved with a template by a 1.6.0 test
  build keeps its image, as a reference (its mask isn't kept).
- If you go back to 1.5.x: the new fields are ignored, and presets keep their
  text and options.

### Fixed

- **Ctrl+Enter right after picking a style preset** sent nothing: focus went
  back to the Style button, and Ctrl+Enter worked only in the message box.
  Picking a preset now puts focus in the message box, and Ctrl+Enter also
  sends from the composer's buttons and chips (not from a note field, where
  Enter saves the note).
- **A Send right after picking a preset with images** could go without them
  while they were still loading. Send now waits for them, then sends them.

### Behind the scenes

- The fake servers read the new attachment line, and the fake OpenAI server
  answers the prompt helper (tests and fixtures only).
- `npm run screenshots` takes `SHOTS=name,…` to save only some shots.

## 1.5.0: Image skills and "What was sent" (Phase 14a)

The first part of the GPT Image upgrade (Phase 14, built before Phases 12
and 13). Checked against OpenAI's Responses reference and function-calling
guide and the Agent Skills specification on 2026-12-01.

### Added

- **Image skills:** twelve built-in skills (exact text, transparent
  cutouts, precise edits, print and merch, logos and icons, photoreal and
  product, characters and series, infographics and diagrams, sketches,
  photo restoration, several images at once, animated GIFs) in the Agent
  Skills `SKILL.md` format. Chat and General mode only: **Direct mode never
  adds anything to your words** (exactly your text, apart from leading and
  trailing whitespace, as always).
  - **Added by themselves** when your settings call for them: a masked or
    marked-up edit, Background Transparent, GIF, SVG, two or more attached
    images (document files don't count).
  - **Pinned** for a chat (the composer's **Skills** chip) or a project (its
    defaults). At most 4 go in full, the automatic ones first.
  - **Read when relevant:** in Chat mode, with a chat model that can use
    tools, every other skill is listed by name and the chat model reads one
    with the new free, read-only `load_skill` tool, **before** it makes the
    image. With the app's own image tools, an image call made in the same
    step is refused (free) and made in the next step.
- **Settings → Skills:** turn any skill off, view it, duplicate one to change
  it (a built-in's copy turns the built-in off), or write your own (saved in
  the data folder as `skills\<name>\SKILL.md`; deleting moves the file to the
  Trash, and restoring never overwrites: a taken name comes back as
  `<name>-restored`). Skills are text only: they can't change models, settings, budgets,
  approvals or the network (new hard rule 10).
- **What was sent:** for every new image (its card's ⋯ menu, and the
  gallery's details), the exact prompt and where it came from, the settings
  as sent, the images that went in order, the whole instructions, the
  skills (and which step each was read in), the document files, the file
  name and the cost. **Copy prompt**, **Reuse in Direct** (fills the composer
  in Direct mode; nothing is sent until you press Send) and **Copy details**.
  Read-only on the phone. Texts are kept once each in the data folder.
- **Preview instructions** (Settings → Chat model): what a new chat (in a
  project you pick) would be sent now. Free.
- **File names:** the composer's **Name** box names this message's images
  (several get `_1`, `_2`…); with the app's image tools the chat model can
  name them too, following a naming rule in your instructions or a skill.
  Names are made safe (no folders, no extension, at most 60 characters) and
  never overwrite.
- **Project defaults:** pinned skills, a project's own file name pattern
  (e.g. just `{title}`), and **Use the app's image tools** (off by default:
  needed for names from the chat model; no partial previews).

### Known limits

- Skills are text only: no importing from folders, zips or marketplaces
  yet, and no `references/`, `assets/` or scripts.
- With OpenAI's built-in image tool, a chat model could still read a skill
  in the same step as it makes the image (too late for that image); "What
  was sent" shows it.
- A step after a skill read asks again when the message needed your OK (the
  gate is unchanged).
- Images made before 1.5.0 show "Not recorded" for what this release adds.
- If you go back to 1.4.x: your skills stay in the data folder unused, and
  the new fields are ignored.

### Behind the scenes

- `skills` and `texts` are in backups (no keys).
- The fake OpenAI server can read a skill first (tests only).

## 1.4.0: Custom endpoints (Phase 10a)

Any OpenAI-compatible server you add yourself: an aggregator, or a model
server on this PC (Phase 10a; Atlas Cloud may follow later). Checked
against OpenAI's Chat Completions reference and eleven compatible servers'
docs on 2026-11-30.

### Added

- **Settings → Providers & accounts → Custom endpoints:** add a server by
  its name and base address (HTTPS, or `http://localhost` for a server on
  this PC; a built-in provider's address can't be added), then its key
  (none needed on this PC) and its models: read its models list (free) or
  type an id. For each model: chat or image, whether it can use the app's
  tools and whether it sees images, its longest reply, and **your prices**.
  Up to 10 endpoints.
- **Chat** with its models in Chat and General mode (streamed Chat
  Completions). A model that can use tools makes images with any image
  model you picked: mix and match both ways.
- **Images** from its image models (`/images/generations`): **one new image
  per send**, in Direct mode or through the chat's `create_image`.
- **Prices you enter** are the endpoint's price table: estimates, the gate,
  the daily cap, budgets (a budget per endpoint in Billing) and costs all
  use them. A blank price is unknown: with the daily cap on, it can't be
  sent; with the cap off, every request asks first (a chat model with a
  blank price gets no tools, so one OK is one request). $0 is a price, and
  never asks "billed to your card".
- **No usage reported:** the reply counts exactly what was held for it,
  marked as an estimate, and the reply says so.
- **Keys are bound to their endpoint's address:** if it ever differs (a
  restored or imported endpoint), the key is dropped and you enter it again.
- Its models are labelled **Third-party · added by you** in the pickers;
  your prompts and images go to that server under its own terms.
- **Remove** an endpoint (it asks first): the app stops talking to it at
  once and deletes its keys; old chats, images and costs keep its name.

### Known limits

- No video, image edits, references or masks with custom endpoints, and no
  PDFs (text files work).
- One image per send: in a chat, a second image call in the same reply is
  refused (send another message for another image).
- Prices aren't read from the server (enter them); a paid endpoint asks
  "billed to your card" before each paid request, as Gemini does without
  its credit.
- A reply can't be picked up after a restart (it shows Retry), and Stop
  keeps its whole hold (whether a closed stream stops the charges isn't
  known).
- An image link is downloaded only from the endpoint's own host; a link on
  any other host is refused (the image may still be charged).
- If you go back to 1.3.x: custom endpoints aren't there, and chats set to
  one of their models need another model.

### Changed

- **Key masks** show at most a key's last four characters (`••••a1B2`), and
  a key under 12 characters shows `••••` only.
- **Every saved key is taken out of providers' error text** (any provider),
  before it's logged, shown in the chat or sent to the phone.
- A failed reply that may have been charged says so.

### Behind the scenes

- The network allow-list reads your endpoints on every request: an
  endpoint's base address (and nothing beside it) while you have it; a
  removed one is blocked at once. Redirects are never followed.
- The key goes only in `Authorization: Bearer`, only to that endpoint.
- `endpoints.json` (no keys) is in backups.
- A fake OpenAI-compatible server for tests and fixtures mode ("Local test
  server").

## 1.3.0: General chat mode (Phase 11)

A text chat with any chat model, and files to discuss. Built before the
more providers of Phase 10. Checked against OpenAI's and Google's docs on
2026-11-30.

### Added

- **General mode**, next to Chat and Direct: a text chat with any chat model
  you have a key for (OpenAI or Gemini), with no tool at all: no image or
  video tool, no built-in image tool, no conversions. It costs only the
  chat's tokens, with the usual estimate, budgets, daily cap and phone rules,
  and works from the phone too. Switch modes for any message; the mode for
  new chats is in Settings → Generation defaults (and a project's defaults).
- **Attach a file** (Chat and General mode, never Direct): text files (TXT,
  Markdown, CSV, TSV, JSON, XML, HTML, CSS and code) up to 1 MB, and PDFs up
  to 10 MB, 10 a message, on the PC and the phone. On the PC, files attach
  only through this button (drag and drop and paste take images). Each is
  checked by its bytes and copied into the app's uploads (your file is only
  read); each attach is its own copy, checked before each send to still be
  those bytes.
  - Text goes to the model as text the app reads itself, the same for every
    provider.
  - A PDF goes as the provider's documented PDF input: OpenAI's `input_file`
    (its text and page images), Gemini's `document` block. Every OpenAI and
    Gemini chat model the app lists reads PDFs.
  - Files go with every later message in the chat (switching provider mid-chat
    too), and the estimate counts them each time.
  - Your message shows its files; branching from it brings them back.
  - Files show in the gallery only under **Uploaded**, as a file icon (the app
    never shows their contents), and go to the Trash like any upload.
- **A PDF's cost is shown as "at most $X"**: the most the request can cost,
  the model's whole input limit (at the long-context price) and its longest
  reply. The daily cap holds it at that amount, and it asks only when that's
  over your per-request limit. Real usage replaces it once the reply ends.

### Known limits

- No Office files (Word, Excel, PowerPoint) yet: save them as PDF or CSV.
- A PDF goes as it is, its own metadata (author, title) included.
- Every file goes with every message in its chat: a long chat about a big
  PDF costs more each time (the estimate shows it). Over OpenAI's 50 MB of
  files in one request, or Google's 20 MB request limit, nothing is sent:
  start a new chat.
- A file moved to the Trash stops its chat being sent (restore it, or start
  a new chat).
- If you go back to 1.2.x: files attached in 1.3 appear as uploads there and
  can be saved from a paired phone; chats or projects set to General need
  switching to Chat before sending.

### Behind the scenes

- No new network host: files go inline to `api.openai.com` and
  `generativelanguage.googleapis.com/v1beta` (no Files API).
- An attached file is never served to a window or the phone (a text file can
  be HTML); it's only read to send it.
- A tool add-on can mark itself for General mode (none does yet: room for
  the PC file tools of Phase 12).

## 1.2.1: A fix for the first save into a new folder

### Fixed

- **An image saved while its folder was being made** (the first images into
  a new library folder, say) could be refused as "outside the app's
  folders" and wait about a minute before it was moved into the library.
  The app's write check now looks up the folder it allows writes in before
  the file's own folder.
- **That check is also stricter** when the allowed folder is made during the
  check: a link made in it can't lead to a folder beside it.

### Behind the scenes

- The tests that failed now and then under load were fixed at their cause
  (no test made looser), and two test runs at once on one PC no longer fail
  each other's temp-folder checks.

## 1.2.0: Google video and sound (Phase 9b)

Video with Google's Gemini Omni 1.2 Flash, through your Gemini API key, and
sound in conversions. Checked against Google's docs on 2026-11-28.

### Added

- **Google video with Gemini Omni 1.2 Flash** (`gemini-omni-1.2-flash`):
  text-to-video, or image-to-video from up to 6 images (a start image or
  references). 3–15 s, **360p or 720p**, 16:9 or 9:16, always with sound
  Google makes; defaults 5 s, 720p, 16:9. Every clip carries Google's
  invisible SynthID watermark.
- **From any chat and Direct mode:** the chat model's `create_video` tool
  uses your length, resolution and aspect ratio (it can't change them);
  Direct mode has an Image / Video switch. A clip is made in the background,
  in its own card, while the chat goes on.
- **Every clip asks first**, on the PC ("about $X, at most $Y"), even under
  your budget. The phone can start a clip and see its price; the OK is given
  on the PC.
- **A video budget:** its own monthly budget, on by default at $5 with a
  hard stop, on top of the Google and overall budgets. Video isn't counted
  or stopped by the daily cap; Billing shows "Video today" as its own line.
- **Saved clips** go to the library and the gallery with their prompt, model,
  options, length and cost, and play with controls (starting muted). With
  ffmpeg they get a poster frame and their facts (sound included). A saved
  clip is checked to be a whole MP4 first.
- **Nothing is kept at Google** for a clip (`store: false`, as for chat and
  images); Google's abuse-monitoring logs are still kept (55 days on the paid
  tier), as for any request.
- **Settings → Video & animation → Google video:** model, length,
  resolution, aspect ratio, the price, and what Google keeps.
- **Sound in conversions** (MP4 and WebM), in Convert / Edit → **Sound** and
  in the chat's `convert_media` tool:
  - **mute**, or the clip's sound **louder or quieter** (−30 to +20 dB);
  - **an audio track** from a file you add, in place of the clip's sound:
    where in the file it starts, fade in and out (0–5 s each) and its volume,
    cut or padded with silence to the video's length;
  - a clip **keeps its own sound through trim and fade**; speed, reverse,
    boomerang, smoothing, repeats, join, side by side and grids drop it,
    and the panel and the chat's card say so;
  - MP4 sound is AAC (ffmpeg's own encoder), WebM sound is Opus (libopus).
    The app checks your ffmpeg has both and says why when one is missing;
    Settings → Video & animation shows which it found.
- **"Add audio file…"**: MP3, WAV, M4A / AAC, Ogg / Opus or FLAC, up to
  100 MB and 10 minutes. It's checked by its bytes and read with ffmpeg,
  then copied into the app's uploads (your file is only read). Audio files
  are under the gallery's **Uploaded** filter (never in All), play in the
  details panel, and go to the Trash like any upload.

### Known limits

- One video clip at a time (in every chat).
- A video still being made when the app closes is lost and may be charged;
  the app asks before quitting.
- Omni only: no Veo is left in the Gemini API (Google shut every Veo model
  down by October 22, 2026).
- 360p and 720p only (1080p and 4K need Google's Files API).
- Google can't cancel a clip: Stop ends it in the app, and it may still be
  charged.
- Sound can't be added to GIF, animated WebP, APNG or stills, and a preview
  has no sound.

### Behind the scenes

- No new network host: clips come back inline from the same
  `https://generativelanguage.googleapis.com/v1beta`.
- Conversions read only the app's own files, an audio track too: each input
  with its demuxer forced from its bytes and `-protocol_whitelist file,pipe`.

## 1.1.0: Google Gemini, chat and images (Phase 9a)

A second provider: Google's Gemini chat models and its Nano Banana image
models, with your Gemini API key (never a Google sign-in). Checked against
Google's docs on 2026-11-24.

### Added

- **Google Gemini** in **Settings → Providers & accounts** (was "OpenAI
  account"): add a Gemini API key from Google AI Studio, test the
  connection, see the models your key can use. Use a key from a project with
  billing (the paid tier): on the free tier Google uses prompts and images to
  improve its products.
- **Several keys per provider**, each with your name for it, one in use:
  add, switch, rename, remove (it asks first). Your OpenAI key becomes
  "Key 1"; an older version still finds it.
- **Gemini chat models** (Gemini 4 Carbon, Argon, Neon and Hydrogen; 3.8
  and 3.6 Flash; 3.5 and 3.1 Flash-Lite) in the Chat picker, with each
  model's thinking levels. Only stable models are offered (not 2.5
  Flash-Lite: Google refuses it for new keys). A model Google has retired
  says so ("Model retired", with Google's suggested replacement).
- **Nano Banana image models** (2.1, 2 Lite, 2, Pro, and the original 2.5,
  which Google shuts down on March 15, 2027) for new images, edits,
  references and variations, with each model's aspect ratios, resolution
  (512 px to 4K) and thinking. One image per send (variations too). Nano
  Banana 2 Lite takes up to 3 references (the others up to 14; the original
  2.5 up to 3). An estimate counts each input image as Google bills it
  (1,120 tokens), whatever its size.
  Google's image models take no painted mask and make no transparent
  backgrounds, so those aren't offered with them.
- **Mix and match:** a Gemini chat makes images with GPT-Image (or Nano
  Banana), and a GPT chat with Nano Banana. You can switch provider in the
  middle of a chat.
- **Nothing is kept at Google** for later turns: the app sends the
  conversation from its own copy each time.
- **Your Google AI Pro credit** ($10 a month of Gemini API credit, claimed
  in AI Studio) in Settings → Billing & budget: enter the balance AI Studio
  shows; unused credit carries over, and past it requests use your Prepay
  balance (billed to your card). The Billing page shows it.
- A Google **price table** (paid tier), including the price rises Google
  has announced (Gemini 4 Carbon and Argon on December 1, 2026; Gemini 3.8
  and 3.6 Flash on January 1, 2027), used from the day before.
- **Gallery:** a Provider filter once your library has images from more
  than one provider.
- A cost under a tenth of a cent shows as "<$0.001" (it showed "$0.000").

### Known limits

- No Google video yet (Veo, Gemini Omni): that's 1.2.
- Gemini image models make one image per send (variations too).
- A Gemini reply cut off when the app closes can't be picked up later
  (nothing is kept at Google): it shows Retry, and what it may have cost
  stays counted.
- Google has no API for your credit balance, or for how old the grants in
  it are: the balance you enter counts until the next renewal, so enter it
  again from AI Studio's Billing page after each renewal.
- Switching Gemini → another provider → Gemini sends Gemini's earlier
  thinking as plain text.
- The daily cap's bound for a Nano Banana image counts the model's whole
  output limit as thinking (about $0.25 for Nano Banana 2.1), because Google
  doesn't document a way to cap thinking for image models.
- If you go back to 1.0, don't edit keys there; changes made in 1.0 may not
  carry over to 1.1.

### Behind the scenes

- The network allow-list adds exactly
  `https://generativelanguage.googleapis.com/v1beta`; images come back
  inline and no other Google host is used.
- A fake Gemini server for tests and fixtures mode; the provider contract
  tests run for Gemini too.
- The rules for which images go as pixels (and the location-free copies)
  are shared by both providers.

## 1.0.0: Polish & release (Phase 8)

The first full release: everything from Phases 1–7, made safer, quicker and
easier to use, with a new README.

### Added

- **Back up and import** (Settings → Data). A backup is one `.zip` of your
  chats, projects, settings, Trash list and uploads, plus your library
  images if you tick them. It never holds your keys, phone pairings, logs or
  caches, and never writes over a file. Importing checks every file in the
  backup, then restarts: your current records are moved aside to
  `ImageStudio-before-import-<date>` (nothing is deleted), and a library
  image that differs from yours is added as " (restored)", never over it.
  Your key, phone pairings and ffmpeg stay; phone access starts off. Nothing
  paid can start while a backup or import runs, and paid jobs already under
  way are never sent twice.
- **Your own prices** (Settings → Billing & budget → Price table): the
  bundled prices with their check date and sources, searchable. You can set
  your own price for any row; only a higher price counts, so estimates,
  budgets and the daily cap never count less than the bundled price.
- **Open when I sign in to Windows** (Settings → General), off by default.
- **Branch from any message**, yours too: you get a new chat with everything
  before it, and your message back in the composer.
- **Favorite and Tags** on the chat's image card; **Compare** in the
  full-size viewer (with the version it came from).
- **Command palette:** actions for this chat or project (rename, pin,
  archive, duplicate, move, Trash), Empty the Trash… (it asks first) and
  style presets. A search hit inside a message opens the chat at that
  message, highlighted. **Search chats** in the sidebar.
- **Empty the Trash automatically** (off by default) now also checks every
  6 hours while the app is open.
- **A retired model says so:** "Model retired · … was shut down on …".
- Pinned chats come first inside a project.

### Faster

- The gallery's "All" view at 20,000 images answers in about half the time
  (125 → 60 ms), with less memory in the background process.
- New `npm run perf:chat` measures long chats (2,000 and 10,000 messages);
  they open in about 0.1–0.2 s and scroll smoothly.

### Easier to read and use

- Grey text, text on the accent colour and the green "done" text now have
  enough contrast in light and dark themes, checked with axe-core on every
  main screen and the phone's.
- Model pickers, Send and gallery tiles are named for screen readers as
  they look; status dots are announced.
- Message actions show with keyboard focus, and always on touch screens.
- "Chat" is used everywhere (no more "session"); old "Phase 4/5" badges in
  Settings are gone.

### Safer (hardening)

- The installed app loads only its own files: a development address can't
  be forced on it, reload and DevTools keys do nothing, and its pages can't
  read other files on your PC.
- No spelling-dictionary downloads and no proxy lookups at start: with
  fixtures, a start makes no network connections at all.
- Requests never follow a redirect by themselves, and only one place in the
  app can reach the network (a lint rule keeps it that way).
- SVGs: stricter cleaning of namespaces and links.
- Logs show your home folder as `~`.
- Dependencies updated to their latest stable versions (Electron 45.4.1 and
  others). TypeScript stays on 6.0 until typescript-eslint supports 7.

### Fixed

- Compare showed a broken picture for an MP4 version.
- AVIF images had no gallery thumbnail.
- The palette's and gallery's "Open the chat" never highlighted the message.

### Behind the scenes

- **Quicker checks on GitHub:** types, lint and formatting run on Linux,
  and the Windows tests run in two halves side by side, so a check takes
  about half as long, with every test still on Windows. Drafts run nothing.
- `npm run check:fast` for quick checks while working.
- A new README with a table of contents and fresh screenshots (fixtures
  only). `npm run screenshots` now fails if the Compare shot can't be taken,
  and also checks what's typed into fields for real names, paths and keys.
- **Complete third-party notices:** `THIRD_PARTY_NOTICES.txt`, installed with
  the app, now has the license of every open-source package bundled into it
  (its code, styles and the Inter and JetBrains Mono fonts), and points to
  Electron's and Chromium's license files next to it. `npm run notices`
  writes them, and the build fails if a bundled package has no notice.

### Known limits

- **Unsigned.** Windows SmartScreen may warn: More info → Run anyway, after
  checking the SHA-256 in the release notes.
- **Home Wi-Fi mode for the phone is deferred:** the phone works over
  Tailscale only.
- **HEIC photos are refused** on the PC (the iPhone's photo picker converts
  them to JPEG).
- **No conversions from the phone:** the phone plays the results;
  conversions start on the PC.
- **No audio** in conversions until Phase 9.
- **English only.**
- OpenAI is the only provider, and there's no video (OpenAI shut down its
  video API); Google Gemini with Veo video comes in 1.1.

## 0.7.1

### Added: the ffmpeg toolkit and animated SVG (Phase 7b)

- **Convert / Edit** replaces the Convert dialog, for any image (stills and
  SVGs too): in an image's menu, the gallery's details and bulk bar, and the
  full-size viewer. Free, on your PC with ffmpeg; the result is always a new
  image (the original never changes).
  - **What to make:** convert, extract stills from an animation (one frame,
    several frames as separate images, or a contact sheet), an animation from
    2–60 stills (now with cross-fades: a slideshow), join clips, side by side
    / one above the other / a grid, and draw an SVG.
  - **Formats:** GIF, animated WebP, APNG, MP4 (H.264), WebM (VP9 / AV1), and
    still PNG, JPEG, WebP and AVIF.
  - **Size & shape:** width, crop to 1:1, 9:16, 16:9 or 4:5, rotate, flip,
    letterbox (bars in a colour you pick).
  - **Timing:** trim, speed (0.25–4×), reverse, boomerang, smoothing to a
    higher frame rate (blend or motion), fade in and out (to black).
    Reverse and boomerang take clips up to 20 s.
  - **Look:** brightness, contrast, saturation, black and white, sharpen,
    blur.
  - **Text & watermark:** a caption (up to 200 characters, 3 lines; Windows'
    own fonts, emoji included; size, colour, place, an optional band behind
    it), wrapped and made smaller until it fits inside the picture, and a
    watermark from your gallery (place, size, opacity). The app draws the
    caption itself and ffmpeg only lays it over the frames: its text never
    reaches ffmpeg, and nothing in it is run (`%{…}` stays as typed).
  - **Optimize:** GIF colours and dithering, compression, and **fit under N
    MB** (up to 3 tries with less quality, colours or size; if it never fits,
    nothing is kept and it says the smallest it got).
  - **A live estimate** of size, length, picture size and frame rate; a
    **Preview** (small, first 3 s, never saved) makes the size estimate
    real; **presets** save the settings (without the images or a trim) and
    deleting one moves it to the Trash.
  - At most two conversions run at once (the rest wait, said on the card).
    Quitting stops running ones at once; nothing half-made is kept.
- **SVG → PNG / JPEG at any size** (up to 40 megapixels), drawn sharp by a
  hidden, sandboxed window (no scripts, no network), without ffmpeg. An
  animated SVG records to GIF, WebP, MP4 or WebM.
- **Animate SVG:** Animate… on an SVG (or the ✦ button in the composer, from
  a description) sends the next message as "Animate SVG": the chat model
  writes an animated SVG (CSS or SMIL), which is cleaned like every saved SVG
  and saved as a new image (Versions: "Animated"). Its cost is the chat
  model's text tokens only, but up to 256 KB of SVG can be a lot of them:
  the estimate (and so the spending gate and the daily cap) counts the worst
  case, 100,000 output tokens, and the request can't go past it. The
  composer shows that worst case and offers a cheaper chat model when it
  costs half or less.
- **In the chat:** the chat model can convert images in the chat on your PC
  (free; its card has Stop and lists every step it will do, and a stopped
  one says "Stopped"), and the results show under the image they came from.
  The phone plays the results; conversions start on the PC.
- **The chat model knows what each image is:** animated or still, its
  format, frames, length and size (it sees only one picture of an
  animation).
- **Videos keep their size, length and frame rate** (read with ffmpeg), so
  estimates, contact sheets and joins use the real numbers; an older video
  is read the first time it's converted.

### Fixed in 0.7.1 (found by the real-data check)

- **Closing the window always quits.** After an SVG had been drawn, the
  hidden drawing window kept the app running with no window (the phone still
  served, and starting the app again did nothing).
- **Smoothing a short GIF** (2–16 frames) keeps its length: a 3-frame,
  600 ms GIF came out 250 ms (motion) or 750 ms (blend).
- **A GIF's estimate is never below what it costs:** each frame is counted
  at 1.25× one image of its size (a 3-frame GIF at low 1024×640 used 1.18×;
  the old estimate and the daily cap's bound were 18 % low), and the daily
  cap's bound at 1.5×.
- **The chat's conversions do only what you asked.** A conversion asked for
  in the chat no longer comes out cropped, rotated or flipped on its own
  (settings left out are really left out).
- **Size estimates are closer to the real files** (within about 2× for the
  formats measured, and a video's repeats are counted); they say "about",
  and a Preview gives the real size.

### Fixed: stopping and quitting

- **A reply you stop is never picked up again.** Stop now shows
  "Stopping…" at once. A reply running in OpenAI's background is written
  down as stopped before it's stopped, so quitting right after Stop can't
  resume it at the next start: it shows Stopped, and its real cost is read
  back. Retry never resumes it either (it sends a new request, after asking).
- **Stop in a reply's first second.** If the reply's id hasn't arrived yet,
  Stop waits for it (up to 5 s), so it can be cancelled by it.
- **A cancel that fails is tried again**, twice more right away. If it still
  doesn't get through, the reply says so ("Stop didn't reach OpenAI…"),
  its whole hold stays, and every start cancels it again until OpenAI says
  it has ended, then counts its real cost once.
- **Quitting just after OpenAI accepts a reply** no longer loses it: the app
  waits (up to 5 s) until the reply's id is saved, so the next start picks
  it up (never sent twice).
- **Nothing is sent while the app is quitting.** A request written down at
  that moment is closed as cancelled, with nothing held for it.
- **Quitting never hangs.** The window hides at once, and the app closes
  within 10 s even if something is stuck. A settings, library, sidecar or
  export write that's already under way is finished first; one that hasn't
  started is skipped. Never half-written.

## 0.7.0: Animated images (Phase 7a)

### Added

- **Animated GIFs from GPT-Image 2.6 Sunburst and Flare.** Pick GIF as the
  file format: Frames (2–16) and Frame length (20–2000 ms) appear, with how
  long one loop is. OpenAI documents GIF only for 2.6, through the Images
  API, and it may need preview access on your account. GIFs have no masks,
  markup or previews (those controls say so). In Chat mode they're made with
  the app's own image tool (the card says why).
  - **Cost:** OpenAI doesn't publish how frames are billed, so the estimate
    counts each frame like one image of its size and quality; the real
    usage is what's charged. Gate, daily cap, budgets and the phone's rules
    apply as for any image.
  - **No GIF access** (or too many pixels for one GIF): said clearly,
    nothing charged, never retried as a still; a refused GIF isn't offered
    for that model for a week.
  - Saved GIFs (and located or imported animations) record their frames,
    length and loop.
- **Animations play, and pause.** GIF, animated WebP / PNG and videos play in
  the chat, the full-size viewer and on the phone, with a Pause / Play
  button. With reduce motion on (Windows' animation effects off) they start
  paused. Gallery thumbnails stay still, with a GIF / WebP / APNG pill.
- **Gallery: an Animated filter** (animated images and videos).
- **Conversions, on your PC and free:** Convert… on an animation (the image
  card's menu, the gallery's detail panel), or Make animation… from 2–60
  selected stills (in the order you set). To GIF, animated WebP, MP4 (H.264)
  or WebM (VP9 or AV1), with trim, frames per second, width, loop (or repeat
  for videos) and WebP quality; defaults in Settings → Video & animation.
  The result is a new image (lineage "Converted"); the original never
  changes. Nothing is sent anywhere.
- **ffmpeg, a one-time download you agree to** (Settings → Video &
  animation → Get ffmpeg…): FFmpeg-Builds' pinned LGPL build (n9.0.2, 73 MB)
  from github.com, its size and SHA-256 checked before anything is unpacked;
  never downloaded again by itself. Or "Use my own ffmpeg.exe…". Remove asks
  first (and only forgets your own). MP4 uses Windows' own H.264 encoder: on
  Windows "N" editions, install the Media Feature Pack (WebM still works).
- **SVG author** (GPT-Image 2.6 with SVG): the model that writes the SVG, for
  accounts with OpenAI's "SVG model selection".
- **Conversions show in the chat** under the image they came from (made from
  the chat or the gallery), each with the usual card and menu, and a
  progress card with Stop while one is being made.
- **Versions:** Save a copy…, Show in gallery and Show in folder for the
  picked version; a video version plays there.
- **Gallery details:** the Location path opens its folder (the file
  selected), with a button to copy it.
- **Gallery:** clicking the only selected image again deselects it.
- **Number boxes** beside the Frames, Frame length and Compression sliders,
  and clearer GIF settings ("Make GIF the default" when it isn't).

### Fixed

- **SVGs were shown safely on the PC, but not on the phone:** "Full size"
  opened the file in a new tab without a CSP, where a script in an SVG could
  have run in the phone app. Images and videos now come with a sandbox CSP
  (the PC's too), and SVGs are cleaned (no scripts, handlers, links out,
  foreignObject, entities…) when they're saved, exported or saved as a copy.
- **SVG costs were too low:** the author model's tokens (`svg_usage`) weren't
  counted. They are now, at its own rates; with the Default author its price
  isn't known, so the app asks first, and with the daily cap on an SVG isn't
  sent (its author has no documented limit).
- **Options picked on Home before a chat existed** (e.g. Direct, a format)
  applied only to the first message; the new chat now keeps them.
- **The Settings menu was blank** until you scrolled the page.
- **Phone:** the composer's Options panel ran off the screen; the full-size
  viewer squeezed the picture beside its versions (they're now above it);
  Show in gallery went back to Chats instead of the Gallery tab.
- **Older SVGs** (saved before 0.7.0) went to the phone uncleaned, and were
  saved there as `.svg+xml`.
- **Video seeking** read the whole file each time; only the bytes asked for
  are read now (PC and phone).

### Changed

- Settings → Video & animation: ffmpeg, conversion defaults and GIF
  defaults; video generation says OpenAI shut it down (Veo comes in Phase 9).
- Settings file version 5 (a backup of version 4 is kept).
- New dependency: fflate 0.8.3 (MIT) to unpack the ffmpeg download.

## 0.6.1: Stopped replies hold only what they can have cost

### Fixed

- **A stopped chat reply no longer holds its whole worst case until
  midnight.** With the daily cap on, a chat round holds the most it may cost
  while it runs (on GPT-6.2 Sol, about $0.64 of output tokens). After you
  pressed Stop, all of that stayed held against the daily cap and your
  budgets for the rest of the day, even for a reply you stopped after a
  second. Now, when a reply is stopped, the hold drops to what it can
  really have cost:
  - its input;
  - the output tokens it can have made before it stopped: the more of the
    text that came (in bytes) and the seconds it ran at 2,000 tokens a
    second, never more than it was allowed. Reasoning tokens are billed but
    never shown, so the app can't count them; 2,000 a second is the app's
    own safety margin, well above any speed OpenAI lists. It's an estimate,
    not an OpenAI limit or a guaranteed bound;
  - the built-in image tool's image only if its call had started, or if
    that can't be told. A model that doesn't stream (GPT-5.5 Pro), or a
    reply picked up after a restart, shows no image start until it's done,
    so its image stays held. A request without the image tool (any chat
    with the daily cap on) never holds one.
- **A reply in OpenAI's background** (resumable replies, on by default) is
  cancelled first, and counts as stopped only once OpenAI acknowledges the
  cancel. If it can't be cancelled, has no id yet, or is still running, the
  whole hold stays (and an image it may have started is remembered).
- **What it really cost, when OpenAI says.** After a stop the app reads the
  response back by its id (read only, nothing is sent again), and again at
  each start. If OpenAI reports its usage, that cost counts (once, on the
  day it was sent) and the rest of the hold goes, but only if it includes
  any image that started. OpenAI's cancel example returns no usage, so this
  may not happen often.
- **The app closing mid-reply.** A reply streaming outside OpenAI's
  background stops when the app quits. The journal now records how far it
  got, so the next start holds the same reduced amount. After a crash no
  such record exists, so the whole hold stays, as before.

## 0.6.0: Phone companion (Phase 6)

### New

- **Use Image Studio from your phone** over your own Tailscale tailnet. Off
  by default. Settings → Phone & remote walks you through it:
  1. Tailscale on this PC ("Install with winget…" shows the exact command
     and runs it only after you OK it).
  2. Signed in.
  3. HTTPS certificates on.
  4. The Tailscale app on your phone.
  5. Phone access on.
  6. A pairing QR code (a one-time code that lasts 5 minutes).
- **On the phone:**
  - **Chats:** projects, pinned, recent and archived, with what each is
    doing; search; New.
  - **The chat:** streaming replies and partial previews, image cards, the
    queue (Send now, Queue, Stop and send now). The same chat open on the
    PC and the phone stays in sync.
  - **The composer:** the Chat and Create pickers and the options, with
    the estimate next to Send.
  - **Attach:** photos (on iPhone the picker sends JPEG; HEIC is still
    refused, with the same message as on the PC).
  - **Images:** edits, variations and mask editing by touch (one finger
    paints, two zoom and pan).
  - **The gallery:** search and favorites, an image's details, tags,
    rename, Save to phone (the share sheet), and the chat it came from.
  - **Its own Settings:** the phone's name, its theme, Unpair, and what
    the PC set.
- **Only the PC can OK it:**
  - always: a budget's hard stop ("Send anyway"), anything billed to your
    card, video, and add-on approvals;
  - while **Confirm on PC** is on (the default): everything else too.
    With it off, the phone may OK only "over the per-request limit",
    "unknown price" and "may charge again".

  The phone shows "Confirm this on your PC" and can still Skip. The PC
  checks it on every request. The daily cap stays a hard stop
  everywhere.

- **Read-only mode:** phones can look and download, nothing else.
- **Paired phones:** last seen, rename, test alert, and revoke (signed out
  at once). A phone unused for 30 days is forgotten. There's an activity
  log (kinds of changes, never a prompt) and Copy diagnostics.
- **Push alerts (opt-in on the PC and on each phone):** when an image is
  ready, a chat waits for your OK on the PC, or a generation stops with
  an error. An alert holds only that and the chat's id (encrypted for the
  phone). Tapping it opens the chat. On iPhone, add the app to the Home
  Screen first.

### Privacy and security

- The PC listens on 127.0.0.1 only. `tailscale serve` publishes it to your
  tailnet; never Funnel, never a router port, nothing on your LAN.
  Turning phone access off removes only the serve rule the app made; any
  other rule is left as it is.
- Its own ports: HTTPS 8444 on your tailnet (Settings → Phone & remote →
  Phone address port, 1024–65535) and 127.0.0.1:47822 on the PC, never Claude
  Session Dashboard's (8443 and 47821). A port another app's serve rule uses
  is never touched: the app says whose it is and suggests the next free one.
  The app's own rule (HTTPS only) is never lost: one left on an earlier port
  is removed before a new one is added, and if that fails nothing new is
  added and it says so. The server doesn't even listen while another rule
  (Funnel or plain HTTP, say) already forwards to its local port.
- Requests are checked before anything else:
  - each phone has its own token, kept only as its hash, sent only in the
    Authorization header (one in an address is refused), never logged;
  - only the server's own host names (421 otherwise);
  - POSTs from other sites are refused;
  - pairing, requests, changes and uploads are rate-limited;
  - the WebSocket must sign in within 5 seconds, with a one-time ticket (30
    seconds) fetched with the token in the header: the token itself never goes
    in a WebSocket message.
- The phone can call only a short list of the window's own handlers. Keys,
  settings, budgets, Costs and the Admin key, the Trash, export, import,
  folders and links stay on the PC.
- Every answer is cleaned: no file path, data or library folder, user
  folder, or anything that looks like a key reaches the phone. Images
  come by id only. Uploads go through the Phase 3 checks.
- Network: push alerts go only to the push services you approved
  (fcm.googleapis.com, *.push.apple.com, updates.push.services.mozilla.com,
  push.services.mozilla.com): HTTPS POST, only to an endpoint a paired
  phone gave, checked before each send, no redirects, never a key.
  CLAUDE.md hard rule 3 lists this.

### Changed

- From the phone, a budget's hard stop now waits for the PC's "Send
  anyway" (it was refused outright). Nothing changes for the PC: its
  gate decisions and request bodies are tested to match 0.5.0 exactly.
- Settings file version 4 adds the phone group. A backup of the version 3
  file is kept.
- The renderer build has a second page (the phone's) and no module
  preload links.
- New dependencies, pinned and pure JavaScript: ws 8.23.0, qrcode 1.5.4
  (and their types).

### Not in this release

- Home Wi-Fi mode (deferred: Tailscale only for now).
- From the phone: the Trash, deleting, export, import, Locate, changing
  settings, keys or budgets, billing pages, add-ons.
- Decoding HEIC.

## 0.5.0: Projects, presets, billing & budget (Phase 5)

### New

- **Projects.** + next to Projects (or New project in the palette) makes one,
  renamed in place. Each project has a page: name, color, icon, description;
  **instructions** added to every Chat-mode message after your own (never in
  Direct mode, which sends your exact words); **defaults** (mode, chat model
  and effort, create models, size, quality, count) between the global defaults
  and a chat's own choices; **reference images**: Always (in each new
  message's tray, counted in its estimate, removable per message) or
  Available (one-click chips in the composer); its chats and what they cost.
- **Organizing:** drag a chat onto a project (onto Recent: out of it), drag a
  project onto another to reorder, Move up / Move down, Move to project… for
  chats, and the chat header's project chip (opens the project; its arrow
  moves the chat). Moving a project to the Trash takes its chats and presets
  along; its images stay in the gallery.
- **Style presets:** a text snippet (before or after your words) and options,
  for every chat or one project. Style in the composer picks one (it shows as
  a chip; its text is in the message, which records the preset); its options
  are for that message only. Save current as preset…; Settings → Style
  presets and each project's page list them.
- **A chat's own choices** keep only what you change in its composer, so its
  project's defaults and the global ones still apply to the rest; moving the
  open chat to another project loads that project's defaults and images.
- **Billing page:** your OpenAI monthly API credit (remaining, spent this
  period, burn rate, "lasts until renewal?"), Match my balance, the budgets
  with their warning marks, this month by day, the last 12 months, per
  provider and per kind (chat, image, video), and the projects and chats that
  spent most. An amber dot on Billing when a budget passes its last warning
  level or the credit won't last.
- **Monthly API credit** (Settings → Billing & budget): amount,
  renewal day (a short month renews on its last day), the balance now (the
  prorated first period), "I have paid credits or auto-recharge", and what it
  covers (all API usage in the linked organization by default). Never rolls
  over. Sources: https://developers.openai.com/api/docs/guides/chatgpt-api-credits
  and https://help.openai.com/en/articles/20001626.
- **Budgets:** overall per calendar month and OpenAI per credit period, with
  warnings at 75% and 90% (with the estimate, and a toast once per period) and
  an optional hard stop: anything that would go over waits for **Send
  anyway** on the PC (the phone can't send past it, ready for Phase 6). Each
  budget asks for itself, and an OK covers only what its card showed: a
  limit reached while a message waited asks again, an OK for $0.10 on the
  card doesn't cover $0.80, and an add-on's Allow never covers a hard stop
  or a card charge. Requests under way count against their own provider's
  budget. The daily cap stays an absolute stop.
- **Billed to card:** asks first when part of a request goes past your
  credit or isn't covered, only if you have paid credits or auto-recharge
  (otherwise OpenAI refuses once the credit is used up, and the app says so).
  A provider with no credit set up is billed to card.
- **OpenAI's Costs API (optional Admin key):** the credit counts this app's
  own spend exactly (its record) and other apps' spend from OpenAI's day
  totals (the credit is shared by all your apps), read at start, on opening
  Billing, on Refresh and hourly. Optionally Image Studio's own OpenAI
  project makes other apps' share exact and is shown next to the app's own
  record (budgets use the app's record). Spend on the renewal's or a matched
  balance's UTC day that may be from before is counted and shown as such
  (OpenAI reports whole UTC days and can report late); Match my balance makes
  it exact. The credit counts only the kinds of spend it covers. The Admin
  key goes to that one read-only request only.
- **Time zone** for days, months, renewals and the daily cap (your PC's by
  default).
- "Your monthly API credit is used up" (OpenAI's 429
  `credit_balance_exhausted`) is said plainly, not as a rate-limit wait, with
  a button for OpenAI's billing page.

### Fixed

- **Gallery memory:** tiles scrolled past are let go. Chromium kept every
  `<img>` removed while its load was pending, with its whole tile; after
  scrolling 5,000 images the window held ~74,000 detached nodes. Measured
  with `npm run perf:gallery` (window, after idle): 5,000 images 584 → 215 MB,
  20,000 images 1,609 → 378 MB; scrolling at 20,000 back to 59 fps (from 21).
- The 5,000-image search timing test no longer fails on a busy PC: the unit
  test checks results strictly and only catches big slowdowns; the 50 ms
  target (and the 400 MB memory target) are checked by `npm run perf:gallery`.

### Data

- Settings version 3 (budgets, credits, time zone): the old file is copied to
  `settings.v2-backup.json` first and never deleted. Projects only gained
  optional fields (no file upgrade); presets are in `db/presets.json`; the
  Costs API cache in `db/costs-cache.json`. Spend rows now record their split
  by kind (older rows count in totals as "not split").

## 0.4.0: Gallery & files (Phase 4)

### New

- **The gallery.** Every image you make, in a virtualized grid (only the rows
  on screen are in the page, so thousands stay quick): square tiles, whole
  images or a list, a size slider (`Ctrl` `+` / `-`), and sorting by date,
  name, cost or rating.
- **Search** (`Ctrl+F`) across prompts, revised prompts, names, tags and
  collection names (accents ignored, "quoted phrases" kept together), from an
  index of the records: no file is opened to search or filter.
- **Filters with counts:** origin (generated, edits, uploaded, tool output by
  add-on, imported), project, chat, date, model (by provider), tags (any or
  all), collection, size (shape and exact size), rating, favorites, has edits,
  missing files. Uploads stay out of All unless Settings → Gallery says
  otherwise; the Uploaded filter shows them.
- **Keyboard and screen readers:** one grid (arrows, Home/End, PageUp/Down,
  `Space` selects, `Shift` extends, `Ctrl+A`, `Enter` opens the details,
  `Esc` closes), `F` favorite, `1`–`5` stars (`0` clears), `F2` rename,
  `Delete` to the Trash, `E` export, `C` compare. Every tile says what it is.
- **Details panel:** preview, favorite, stars, tags, collections, prompt and
  revised prompt (copy), origin (an edit's kind; a tool output names its tool
  and add-on), models, options, size, cost, the file's location, the chat it
  came from (opens the chat at that message), and its versions (lineage).
  Full size, Use in a new chat, Show in folder.
- **Collections** (an image can be in several): make, rename, reorder; delete
  moves a collection to the Trash, its images untouched. Chat image cards get
  Show in gallery and Add to collection.
- **Compare** 2–4 images side by side, zoomed and moved together, or a swipe
  view for two, with what differs marked.
- **Bulk bar** for the selection: favorite, tag, add to a collection, export,
  compare, Move to Trash.
- **Command palette** finds images too.

### Files

Your image files change only through what you click; nothing is repaired,
moved or deleted by itself.

- **Rename** renames the file (and the app's own sidecar), in its library
  folder, never over another file (a taken name gets a suffix). A file open
  in another app is reported and nothing is half-renamed; a rename the app
  stopped in the middle of is put right at the next start.
- **Missing files** (moved or deleted in Explorer) show as missing, or as on
  a drive that isn't connected. **Locate…** shows what the file you picked
  is next to what was saved; inside the library it's linked, outside it's
  copied in (yours only read). Others missing from that folder are offered.
- **Import from library folder** adds images that are in the library folder
  but not the gallery, where they are (the app's sidecar gives back their
  prompt and model). Nothing is moved or changed.
- **Export** makes copies in a folder you choose, never over a file, with
  location data removed by default. The dialog shows exactly what each file
  will include (the metadata's text, what the file still carries, what was
  taken out). Metadata: none, a sidecar .json, or inside the PNG; you pick
  the fields (prompt, revised prompt, model, options and date by default).
- **"In the PNG"** for saved images now works (other formats get a sidecar).
- **Trash:** many images go as one Trash item (restore them together, or one
  at a time from inside it, or from the chat's image card). An upload's file
  (the app's own copy) stays in the data folder until you empty the Trash.
- New images record a hash of their bytes (Locate… checks against it) and,
  when a tool made them, which tool.

### Renaming is easy to find

- **Chats:** the title at the top of a chat shows a pencil on hover (click
  it to rename), and the header's ⋯ menu has **Rename**.
- **Sidebar:** every chat and project has a ⋯ button (on hover or focus) and
  a right-click menu (`Shift+F10` from the keyboard). Chats: Rename (inline,
  in the sidebar), Pin/Unpin, Archive/Unarchive, Duplicate, Move to Trash.
  Projects: Rename, Pin/Unpin, Archive/Unarchive (the rest arrives in Phase
  5). `F2` on a focused chat or project renames it; `Enter` saves, `Esc`
  keeps the old name.
- **Archived** now lists archived projects too, with Unarchive; right-click
  an archived chat for its menu.
- **Images in a chat:** the image card's ⋯ menu has **Rename…**, the same
  rename as the gallery (the file too, never over another file, and a file
  open in another app is reported with nothing renamed). It says first when
  only the name in the app will change (an image waiting for the library,
  whose file is then named by your file name pattern; a file outside it; or a
  file an image in the Trash also uses), says so if it couldn't check, and it
  can't be closed halfway through a rename.
- A rename can't run twice at once: while it works the name field is
  read-only (in the gallery's details panel too), and the main process
  refuses a second rename of the same image until the first is done.
- **Gallery:** the Rename button and `F2` stay, and right-clicking a tile
  opens its menu (Show details, Open full size, Rename…, Export…, Move to
  Trash).
- The `?` sheet lists every way to rename (and shows the mask editor's `+`
  key, which was drawn as two empty keys).

### Faster with thousands of images

- **Thumbnails** are made locally by a hidden, sandboxed window with
  Chromium's own decoders (no native modules; the main process never decodes
  pixels), cached as WebP in the data folder, and made again when a file
  changes. Settings → Data → Thumbnail cache can clear them (they're only
  copies).
- `npm run dev -- --fixtures --fixture-images=5000` makes a big fake library
  to try it, and `npm run perf:gallery` measures it (numbers in the pull
  request).

### Settings

- Gallery: default view, thumbnail size, sort, uploads in All.
- Library & files: metadata with saved images ("In the PNG" works), export
  defaults, Import from library folder, Check for missing files.
- Data: Thumbnail cache.

### The tool plug-in system (Step 0)

Groundwork for the add-ons planned after 1.0 (docs/future-addons.md). Image
generation works exactly as before; there are no new features, screens,
dependencies or network hosts.

#### Changed

- **Tools are plug-ins.** Every tool the chat model can call is one entry in a
  tool registry (name, description, strict JSON Schema, source, risk, approval
  setting, estimate, check, run, card label and icon). Create image, Edit
  image and Create video are its first entries, with the same behavior.
- **One path for every tool call.** The "never run twice" check, the spending
  gate and daily cap, approval, the journal entry written before it runs, and
  counting its cost once are in one place every tool goes through. The code
  that holds, charges and releases money moved out of the chat service into
  its own file, unchanged.
- **The built-in image tool and the app's other tools can share a request**
  (none exist yet outside tests). A later step that may make another image
  goes through the spending gate again; when it asks, a "Next step" card waits
  for Send or Skip.
- **Generic tool cards.** Each card's label and icon come from the registry; a
  tool's approval card reads "Allow" / "Skip" (cost cards keep "Send" / "Skip").

## 0.3.0: Edits & references (Phase 3)

### New

- **Attach images.** Use the paperclip, paste (`Ctrl+V`) or drop images onto the
  composer, or drag an image from the chat. Each one is copied into the app's
  data folder: your file is only ever read, never moved, changed or deleted.
  PNG, JPEG, WebP and GIF are taken; HEIC/HEIF is refused with "save it as JPEG
  or PNG first".
- **The tray shows exactly what's sent.** For each image:
  - its job: the one to edit, or a reference (switch, reorder, remove);
  - its mask or markup;
  - "contains location", with a copy without it sent by default
    (Settings → Edits & references → Remove location before sending);
  - Details: the file that goes (type, size, bytes), what a copy left out, and
    the other metadata it carries;
  - problems with the selected model (too many images, no mask support…).
    When a model can't take an image as it is (too big, GIF, a mask on a JPEG), the
    app asks before it makes a PNG or smaller copy ("Make copies and send").
- **Mask editor.** Paint where the image may change: brush, eraser, size slider
  and `[` `]`, rectangles and ellipses you can place with the keyboard alone,
  invert, clear, undo / redo, zoom and pan, and a preview of exactly what
  changes. Masks follow OpenAI's rules (a PNG with transparency, the image's own
  size, on the image being edited).
- **Markup.** Draw on an image (coloured pens) to show what to change, on
  GPT-Image 2.5 and 2.6 through the Image API. Never together with a mask.
- **Image card actions.** Edit, Mask edit, Mark up, Variations, Regenerate,
  Remove background, Use as reference, and Versions.
  - **Variations** make new versions with the image as input (OpenAI retired
    its variations endpoint and recommends edits). 2 by default (up to 10).
  - **Regenerate** repeats the same request: an edit repeats the same edit, with
    the same images, mask and prompt; a new image repeats its prompt.
  - **Remove background** is an AI edit to a transparent PNG.
  - Each shows its estimate (with the image going in) before it's sent, and goes
    through the spending gate and the daily cap like any other message.
- **Versions (lineage).** Every edit records the image it came from. A small
  tree (keyboard: ↑ ↓ → ← Home End Enter) shows the whole family, from the
  original or your photo to every edit, variation and regeneration; the
  full-size viewer shows it too.
- **Edits in every mode.**
  - Direct mode sends your images, mask or markup to OpenAI's edit endpoint.
  - In Chat mode the images you attach are named (img_N) for the chat model and
    sent with your message. A masked or marked-up edit goes through the app's
    own edit tool, so the mask goes with the image you painted it on.
  - Mix and match: another provider's chat model edits with your image model,
    using the copies you attached (without location); a mask goes only to a
    model that takes one.
- **Input images cost money too.** The estimate counts them from their size
  (and later from what your own edits actually used), the cost lines show them
  separately, and the daily cap's bound counts every input and the mask.
- Transparent images show on a checkerboard.
- The shortcuts sheet (`?`) lists the chat and mask editor shortcuts.

### Fixed

- `input_fidelity` was offered on chatgpt-image-latest, which OpenAI's docs don't
  list for it. It's now sent only where the docs list it (gpt-image-1.5,
  gpt-image-1-mini); those models, with chatgpt-image-latest, show "Retires
  Dec 1, 2026" in the Create picker.

### Checked against OpenAI's docs (2026-11-19)

- Edits take up to 16 images, each as a data URL of at most 20,971,520
  characters (about 15 MB of file).
- A mask must have an alpha channel and the image's size and format, applies
  to the first image, is "entirely prompt-based", and can't be used with GIF
  output.
- Markup is an Image API feature for GPT-Image 2.5 / 2.6 (at most 16,777,216
  pixels; never with a mask).
- Transparent backgrounds need PNG or WebP output.
- The variations endpoint is retired.
- GPT Image input images are billed at $8 per million image tokens; the docs give
  no formula for how many tokens an input image uses.

## 0.2.0: Chat sessions & image generation (Phase 2)

### New

- **Chat sessions.** Start a chat (`Ctrl+N`), rename it (it's titled from your
  first message), pin, archive, branch from any message, and search chats by
  title and by what was said (also from the command palette, `Ctrl+K`).
- **Chat mode and Direct mode.**
  - In Chat mode a chat model talks with you and makes or edits images when you
    ask, keeping the conversation's context ("make the sky darker" edits the
    right image).
  - In Direct mode your exact prompt goes straight to the image model.
- **Streaming and previews.** Replies appear as they're written, and images show
  partial previews while they're made (where the model supports it).
- **One provider interface.** OpenAI is the first provider. The interface is
  ready for more:
  - long-running "submit, check, download" jobs;
  - every pricing unit (tokens, images, seconds, megapixels, credits);
  - custom endpoints;
  - results downloaded only from the URLs a provider returns, never with your
    key.
- **Mix and match.** The chat model and the image (or video) model are chosen
  separately and can come from different providers. When they don't share a
  built-in image tool, the chat uses the app's own "create image" and "edit
  image" tools with the model you picked.
- **The Chat and Create pickers.**
  - Two pickers in the composer, grouped by provider, with search, favorites,
    recent models, prices, and "retiring soon" and third-party labels.
  - Create has Image and Video tabs.
  - Options you can't use with a model are hidden or shown as unavailable
    ("not confirmed in the docs").
- **Reasoning effort per model.** Set it in the Chat picker ("Chat: GPT-6.2 Sol ·
  High"). Each model offers only the values its OpenAI docs page lists. If OpenAI
  refuses one, the app says so, uses the nearest allowed value, and remembers that
  for a week. The Pro models are their own models (GPT-5.5 Pro replies arrive
  whole, not streamed).
- **The message queue.**
  - Send while a reply is still working. Your message waits and goes when the
    reply finishes (`Ctrl+Enter`).
  - **Send now** adds it at the reply's next step instead (after a tool call),
    keeping what was already done.
  - **Stop and send now** is in a small menu, and is the only thing (besides
    Stop) that stops a reply.
  - Queued messages can be edited or removed.
- **Nothing gets lost.**
  - Replies are saved as they stream, and images as soon as they arrive.
  - If the app closes mid-reply, the text is kept and marked "interrupted",
    with Retry.
  - Paid background replies and image jobs are picked up again after a restart,
    and never paid for twice.
  - Queued messages are kept and wait for you after a restart.
- **Auto-save to your library.**
  - Every image is saved to your library folder (`Pictures\Image Studio\` by
    default) under your file-name pattern, and never overwrites a file.
  - If the folder isn't reachable (a disconnected drive), images wait in the
    app's data folder and move there when it's back.
- **Costs.** Each message and image shows its estimated cost before sending and
  its cost afterwards, and each chat shows its total (stored per provider), all
  from a dated OpenAI price table that comes with the app.
- **Daily spending cap** (off by default; Settings → Billing & budget). It's a
  hard stop:
  - every request is checked against what's left for the day, using upper
    bounds rather than estimates;
  - requests whose price isn't known aren't sent while it's on;
  - work that may still be running stays counted;
  - while the cap is on, chat images are made with the app's own image tool, so
    each one's cost is known before it's sent (the image card says so).
- **A warning before expensive requests.** Every request shows its estimate, and
  the app asks first only above your per-request amount, when the price isn't
  known, or for video.

### Known limits

- The **Gallery** screen arrives in Phase 4 (images are saved to your library
  and shown in their chats now).
- **Editing an existing image from the gallery, reference images and mask
  editing** arrive in Phase 3 (in a chat, you can already ask for changes to an
  image).
- **Monthly budgets, credit tracking and per-provider budgets** arrive in
  Phase 5. Phase 2 has the per-request warning and the daily cap.
- OpenAI is the only real provider so far. Google Gemini comes in Phase 9, and
  more providers and custom endpoints in Phase 10.
- Costs are estimates from the bundled price table. OpenAI's usage page is the
  final word.

## 0.1.0: Foundation (Phase 1)

- The app shell: sidebar, Back/Forward navigation, the command palette, themes.
- Data storage and the Trash (nothing is deleted without asking).
- OpenAI key setup (stored encrypted), connection test and models list.
- The Settings page, fixtures mode with a fake API server, and CI.
