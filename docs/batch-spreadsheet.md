# Phase 15: Batch from spreadsheet (1.8.0)

About 100,000 recipe images for a recipe web app, one per recipe, all
the same style and size, made with OpenAI's **Batch API** (half price,
within a 24-hour window; unfinished requests expire). Its own **Batch page** and **Settings → Batch**; it
touches the rest of the app as little as possible. Plan approved 2026-12-04;
built on `feat/batch-spreadsheet` (one PR), before Phase 12 (now 1.9) and
Phase 13 (now 1.10). This reverses the old "no batch runs" line on purpose.

**A job is style text only.** Option B (a preset's reference images) was
dropped from 1.8 after review round 2 (2026-12-04); reference images may come
later as their own PR. The Batch page only reads a preset's style text; the
preset, preset-reference and template code (14b/14c) is unchanged.

## Docs checked (2026-12-04)

| Question                                   | Answer                                                                                                                                                                                                                                                                                                                                                                               | Source                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which image models work in a batch?        | **GPT Image 2.5 only:** `gpt-image-2.5-sunburst` and `gpt-image-2.5-flare`, including their `2026-09-08` snapshots, on `/v1/images/generations` and `/v1/images/edits`. The 2.6 model pages say Batch **"Not supported"** (the pricing page lists 2.6 batch rates, but the model pages and the Batch guide win). No 2.5 shutdown date. Default: `gpt-image-2.5-sunburst-2026-09-08`. | [Batch guide](https://developers.openai.com/api/docs/guides/batch), [2.5 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.5-sunburst), [2.6 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst), [Deprecations](https://developers.openai.com/api/docs/deprecations) |
| Batch prices (2.5)                         | Per 1M tokens: text input $2.50, image input $4.00, image output $15.00 (half of standard). Cached-input rates apply only to the Responses API's image tool, never to the Images API.                                                                                                                                                                                                | [Pricing](https://developers.openai.com/api/docs/pricing)                                                                                                                                                                                                                                                           |
| Tokens at 1600 × 1200                      | The guide's calculator (same formula as the app's `imageOutputTokens`): **189** output tokens at Low, **424** at Medium. With ~300 prompt tokens: ≈ $0.0036 (Low) or $0.0071 (Medium) per image; 100,000 ≈ $360 or $710.                                                                                                                                                             | [Image guide](https://developers.openai.com/api/docs/guides/image-generation)                                                                                                                                                                                                                                       |
| Size and format                            | Custom `WIDTHxHEIGHT`, multiples of 16, 655,360–8,294,400 pixels, aspect 1:3–3:1, edges ≤ 3840: 1600 × 1200 fits. `output_format: "jpeg"`, `output_compression` 0–100, default 100 (sent as 100). Whether the image comes back at exactly 1600 × 1200 isn't stated: **measured** in the real-data check.                                                                             | [Image guide](https://developers.openai.com/api/docs/guides/image-generation), [Images generate](https://developers.openai.com/api/reference/resources/images/methods/generate)                                                                                                                                     |
| How images come back                       | GPT Image models always return base64 (`b64_json`), never a URL, so each results line carries its image (roughly 1 MB). Results file sizes aren't documented: **measured**.                                                                                                                                                                                                          | [Images generate](https://developers.openai.com/api/reference/resources/images/methods/generate)                                                                                                                                                                                                                    |
| Batch rules                                | A `.jsonl` input file (purpose `batch`), one model per file, up to 50,000 requests and 200 MB; a unique `custom_id` per line; results in any order; failures in the error file; `completion_window` `24h` only; statuses validating → in_progress → finalizing → completed (or failed, expired, cancelling, cancelled); `metadata` up to 16 pairs; `usage` totals on the batch.      | [Batch guide](https://developers.openai.com/api/docs/guides/batch), [Batches](https://developers.openai.com/api/reference/resources/batches)                                                                                                                                                                        |
| Cancel, expiry                             | Cancelling lets requests under way finish (up to 10 minutes); finished ones are charged. An expired batch charges its finished requests and writes the rest as `batch_expired`. Output and error files expire 30 days after they're created (`output_expires_after`, 1 hour to 30 days).                                                                                             | [Batch guide](https://developers.openai.com/api/docs/guides/batch)                                                                                                                                                                                                                                                  |
| Limits                                     | Batches don't count against the normal per-minute limits. The **queue limit** caps the input tokens queued per model (counted when a batch is created, freed when it completes); it's only on the account's Limits page. If a batch is refused, the app shows OpenAI's message.                                                                                                      | [Rate limits](https://developers.openai.com/api/docs/guides/rate-limits)                                                                                                                                                                                                                                            |
| Content credentials                        | OpenAI images carry signed C2PA credentials and SynthID. A signed manifest covers the file's bytes, so masters are saved **byte-exact**: the recipe ID is only in the file name and `results.csv` (no metadata writer).                                                                                                                                                              | [Content provenance](https://developers.openai.com/api/docs/guides/content-provenance)                                                                                                                                                                                                                              |
| Does a ChatGPT plan's API credit cover it? | It covers "paid API Platform usage billed to the linked organization", including the Images API; Batch isn't named, and only Codex is excluded. Checked on the Billing page after the real-data check.                                                                                                                                                                               | [API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)                                                                                                                                                                                                                                    |
| Network                                    | Everything is on `https://api.openai.com/v1`: `/files`, `/batches`, `/files/{id}/content`. Redirects are never followed (a download that redirects fails).                                                                                                                                                                                                                           | [Files content](https://developers.openai.com/api/reference/resources/files/methods/content)                                                                                                                                                                                                                        |
| WebP copies                                | The pinned ffmpeg build (n9.0.2, October 2026 LGPL) has the `libwebp` encoder.                                                                                                                                                                                                                                                                                                       | local `ffmpeg -encoders`                                                                                                                                                                                                                                                                                            |

## Decisions (approved 2026-12-04)

1. Default model `gpt-image-2.5-sunburst-2026-09-08`; Flare (`gpt-image-2.5-flare-2026-09-08`) selectable per job.
2. Masters byte-exact; the ID is in the file name and `results.csv` only.
3. A job's style, template, model and quality are fixed after its first chunk.
4. `results.csv` gets a line per image, and is rewritten (one row per recipe, in CSV order) after each chunk, a Redo and an import.
5. The batch budget (calendar month, $25) is always on and always a hard stop (only its amount changes); it also counts toward the OpenAI and overall budgets, never the daily cap; no override. The estimate says which budget blocks a chunk.
6. Option B (reference images) was its own commit; dropped from 1.8 after review round 2. Reference images may come later as their own PR.
7. One open chunk per job at a time.
8. Phase 15, built before 12.
9. `output_compression` 100.
10. Four simple rules (2026-12-05, after Codex round 5, instead of finer
    distinctions): **one resend warning** (every resend says "may be paid
    twice"); **one spending rule** (a settled chunk counts OpenAI's reported
    usage, or its whole bound when none is reported; per-image costs are for
    information only); **no credit / card split for batches** (always
    treated as billed to card); **a resolved hold stays resolved**.

## Design

**Folders.** Settings → Batch → main folder. A new job makes `<main>\<job name>\`
(never an existing folder), with `masters\`, `results.csv`, `check-report.csv`,
`replaced\<YYYY-MM-DD>\`, `clashes\` (only if needed), `web\` and `web-large\`
(only if WebP is on), and `.sent.ndjson` (the job's own sent list). The app's
own records are in `%APPDATA%\ImageStudio\batch\`: `jobs.json`, `sent.ndjson`
(every job's sent list) and per job `<jobId>\recipes.ndjson` (the last
import), `log.ndjson` (append-only: every chunk step and every image) and
`tmp\` (the request file made at the estimate and downloaded results files,
removed once used, through the delete rule). A job's log and its folder's
sent list are made with the job, each starting with a header line (the app's
sent list with the first job). Appends never make a missing record file: if
one disappeared while the app was open, the send stops. **Backups never hold batch records**, and a
restore leaves the batch folder exactly as it is: a job's folder carries its
own sent list. Nothing goes into the chat list or the gallery, and nothing to
the phone.

**Folder rule** (like 1.7.2's delete rule). The main folder can't be inside
the app's data folder or the image library (refused in the picker and when a
job is made). Its real path is recorded when it's chosen (a job is made only
while it's the same), and a job's folder's and its main folder's real paths
when the job is made. Every write, move, append, read and folder listing in a
job's folder (the final check and clash recovery included) is checked again
right before it, and the recorded paths once more right before a batch is
created: the job's folder is no link
or junction and both real paths are still the ones recorded (if not, the job
pauses: nothing sent, checked or saved); nothing between the job's folder and
the target is a link or junction, nor the target itself, and its real parent
is inside the job's folder; otherwise it's refused. The Batch page shows a
master only if its bytes match the SHA-256 recorded for it. **Cancel** is
allowed even while a job is paused (it touches no files; it still uses the
job's own key): that's intended.

**Input.** A CSV (UTF-8, with or without a BOM; quotes, `""`, commas and line
breaks inside quotes; CRLF or LF). Columns matched by name, changeable. The
import is refused, with the rows listed, if an ID is empty (a row with any
cell but no ID), a duplicate (ignoring upper/lower case) or not safe as a file
name (letters, digits, `.`, `_`, `-`; starts with a letter or digit; at most
64 characters; no trailing dot; not a Windows reserved name). Completely empty
lines (nothing, or only empty cells) are ignored and counted ("3 empty lines
ignored"). A CSV inside a job's folder is refused. A newer CSV flags a recipe
whose prompt changed since its image ("changed since its image"); nothing is
sent until **Redo selected**. Recipes missing from the newer CSV (sent or not)
are kept, marked "not in the latest CSV", and never sent again. Long loops
(validation, writing, hashing, a chunk's estimate) wait for the event loop
every few thousand rows.

**Prompt.** A template filled from `{title}`, `{visual_description}`,
`{ingredient_names}` and `{style}` (the preset's text, copied into the job).
The exact requests for the first 3 rows are shown before anything can be
sent. Each line: `/v1/images/generations` with `model`, `prompt`,
`size: "1600x1200"`, `quality`, `output_format: "jpeg"`,
`output_compression: 100`, `n: 1`; `custom_id` = the recipe ID.

**Sending a chunk.** The next N unsent rows in CSV order (or the Retry failed,
Redo selected or Send these again rows), at most 50,000 and 200 MB; no master
may already be at `masters\<id>.jpg`; free space ≥ N × 3 MB + 1 GB on the
job's and the data folder's drives. The estimate (batch price) and its maximum
are shown, all of it treated as billed to card (no credit split), with the
budgets. **The OK is
the exact upload:** the request `.jsonl` is made at the estimate in the job's
`tmp\` and its SHA-256 is part of the OK, with the recipe IDs and each
prompt's hash, the maximum and the budgets that warn or
block. Send reads the file once into memory, hashes that buffer and uploads
that same buffer (never reopened by path). Any change to the job's settings or CSV
after the estimate, or anything else different, asks again ("Look at the
estimate again"). The OK is given on the PC. From Send until the batch is
made (or nothing was sent) the job is locked: no import, settings change,
cancel or other send. Then: the chunk is written to the log (synced) and its
maximum held; **every recipe ID is appended (synced) to both sent lists**
(`sent.ndjson` in the data folder, then `.sent.ndjson` in the job's folder);
the file is uploaded (logged); the job's folders are checked again; then,
as the very last step before Create with no other wait in between, the
limits (anything changed: nothing is made, the hold is
released, "Your limits changed; ask again"); the batch is created with
`metadata` `{app, job, chunk}` (logged). After a restart: not uploaded → not sent; uploaded but no
batch id → the app lists batches back to that time and takes the one with the
chunk's metadata; not found 10 minutes after the attempt → **unknown**;
submitted → checked again. Every chunk state change goes through one
serialized writer that checks "forward only" when it writes (a late Cancel
answer never reopens a chunk).

**If in doubt, never send again.** The sent lists are permanent and always
merged as a union (never one overwriting the other): Next chunk never picks a
recipe on either list, and Retry failed takes only recipes OpenAI's error
file reported with an error, in each recipe's latest chunk across both lists
and the journal. "Latest" and every other ordering use the journal's own
sequence number (each sent-list row carries it), never the clock; the next
chunk is numbered past every chunk in the journal and on the lists.
Everything else on a list without a result is **unknown**: a
chunk whose batch can't be found (any reason: the list's page limit, a
timeout), a chunk OpenAI never created (upload refused, limits changed,
failed validation), a completed request with no usable line in the output
file, and results OpenAI no longer has ("paid, results lost"). Unknown
recipes go again only with **Send these again** or Redo selected. **One
resend warning:** every resend (Send these again, Retry failed, Redo
selected) says "These recipes were sent before, so they may be paid twice",
with no other label or variant; "A recipe is never sent twice" is shown only
for Next chunk, where it's true. An unknown recipe's row always says "it may
be paid", whatever its latest chunk was.
If the log or either sent list is missing, empty, can't be read, has no
header line, or has a line that isn't JSON or whose fields aren't exactly the
expected types (flags are booleans, times and sequence numbers are numbers,
states and kinds are known values), the job stops with a clear message
(every recipe unknown, nothing sent or imported) until it's put back and the
app restarts; it's never taken as empty. **While any job is stopped, batch
sending pauses for every job**, with a message naming that job, until its records can be read again or you
set it aside: **Set this job aside…** warns "This job will never send again.
Any of its batches already at OpenAI may still finish and be charged: check
OpenAI's Batches page." After you confirm, the job is permanently read-only
(it never sends, imports or redoes; recorded in `jobs.json`), the pause lifts
for the other jobs, and any holds the app can still read for it stay until
Resolve… (an unreadable journal has nothing to hold: the warning covers
that). Its folder and files are left exactly as they are. A stopped
job is left as it is (nothing checked, saved or freed): its holds come from
the journal (the app's data folder) alone, every open or unknown chunk's
bound held at each start until it's resolved. (A
crash between a chunk's journal entry and its sent-list writes puts its
recipes back with Next chunk: nothing was uploaded, so OpenAI can't have
charged.)

**One job, one key.** A job records the key of its first chunk (its
fingerprint, the start of its SHA-256, never the key) and uses only that key
for every upload, create, search, check, download and cancel, matched by
fingerprint: the same key added again resumes the job. If that key is
removed, the job pauses and says so. A job that sent a chunk with no key
recorded (an earlier build) is paused and refuses to send.

**Ends.** Completed, expired or cancelled: the output and error files are
downloaded (streamed to `tmp\`) and read line by line; every image is saved
as `masters\<id>.jpg` and logged before the next. Failed validation: nothing
ran, nothing charged, its recipes are unknown (on the sent lists). Lines in
the error file (failed, expired or cancelled) are sent again only with
**Retry failed**. A recipe with no usable output line, or whose results file
OpenAI no longer has (404, or past its 30 days), is "paid, results lost"
(unknown), whatever OpenAI's counts say. The same for cancelled and expired
batches (a batch cancelled before anything ran reports usage 0, so it
settles at $0, and its recipes are unknown). Cancel says completed images
are still charged. (Journals from 25f168f may hold a `never_ran` failure: it
reads as unknown, like any other.)

**Money.** The batch budget is its own line (like video), always on and
always a hard stop (no switch, no checkbox: only its amount changes): it
never counts toward or is blocked by the daily cap, and
counts toward the OpenAI and overall budgets. **No credit / card split:**
batch spend is always treated as billed to card in the estimate and the OK
(whatever the key); the Billing page still counts it as OpenAI spend, dated
when OpenAI ended the batch, so a chat never counts on credit a batch may
have used (the chat, image and video rules are unchanged). A chunk's maximum is
held from the log entry before upload until its results are settled.
**One spending rule:** a settled chunk counts OpenAI's reported usage (even
0), priced at the highest rates from the batch as recorded in the log when
it ended (never a second lookup); if none is reported, its whole maximum.
Each image's own cost (`results.csv`, the Batch page) is for information
only and never used for budgets or settlement. At
a start, no hold comes back for a chunk whose spend is already recorded. An
unknown chunk's maximum stays held, in every month, until you resolve it
(**Resolve…** on the chunk, which says to check OpenAI's Batches page first);
**a resolved hold stays resolved:** later reads of the same records (a
restart, the job's records back, the chunk turning unknown) never hold it
again;
in a stopped or set-aside job, Resolve… is offered for a chunk still at
OpenAI too, and it releases only that chunk's hold (recorded in `jobs.json`,
never in the job's own records). A stopped or set-aside job writes nothing to
its folder (no `results.csv` or report rebuild). `jobs.json` is read as
strictly as the journal: there but unreadable or damaged, batch sending
pauses for every job and the file is never written over (only a truly
missing file, on first use, starts empty). A spending record
(`spend.ndjson`) that can't be read pauses batch sending too. Validation
failures and chunks never sent are released at $0. The Billing page shows a
job's spend as "Batch: <job name>".

**Saving.** A master is created only if the name is free. A file there the app
didn't write is never overwritten: the paid image goes to `clashes\<id>.jpg`
and is flagged; Redo is refused for it until that file is moved ("resolve the
clash first"). A crash between writing and logging is found at the next start
(same bytes in `masters\` or `clashes\` → counted once). Redo (done or
unknown rows only) moves the old files into `replaced\<date>\` just before
the new one is written; nothing is ever deleted. The log is the truth:
`results.csv` is written whole from it by one writer at a time, after every
500 images, when a chunk ends and at every start, but only when its contents
change, and always as a whole new file renamed over the old one (never half
a file). If it's busy (open in another program, as Excel locks a CSV, or the
folder doesn't allow changes), nothing fails: the chunk still settles and
the records stay as they are, the Batch page says "results.csv couldn't be
updated: it may be open in another program, or the folder may not allow
changes. It will update once that's fixed.", and it's written again at the
next settle or start. Busy means any failure looking the file up other than
"not there" (ENOENT), or reading it: then nothing is written, renamed,
archived or moved (never taken for your own file). Final check says the same
for `check-report.csv` ("Run Final check again once that's fixed").
Before `results.csv` or
`check-report.csv` is written, a file there that isn't the one the app last
wrote (SHA-256) is moved into `replaced\<date>\` first. The whole final
check, its scan included, runs inside that writer queue. Known limit: these
two files belong to the app; keep your own edits in a copy. The app's own
temporary files in the data folder (downloads, request files) are removed
through the 1.7.2 delete rule; leftover `.part` and `.tmp` files in a job's
folder are reported by the final check and never deleted. Optional WebP copies (ffmpeg, fixed arguments): centre-crop to 4:3
only if needed, 1200 × 900, `libwebp` quality 86; optional 1600 × 1200 in
`web-large\`. A final check writes `check-report.csv` (missing, orphan,
wrong size, mismatched name, duplicates, clashes).

## 1.8.1 follow-ups (approved 2026-12-05)

**Move job to Trash.** Only a job with nothing open goes: no chunk uploaded,
at OpenAI or being saved; no unresolved hold (an unknown chunk is resolved
first); no send, import, estimate or cancel under way; no `results.csv` or
`check-report.csv` being written; never a stopped or set-aside job (it
stays on the Batch page). Otherwise the button is disabled and says why. It's
checked again inside the job's lock, with no wait before the mark. The job is
only marked in `jobs.json` (`trashed: {at, item}`, the Trash item's id) and
shown in the app's Trash as its own kind (`batchJob`): it leaves the Batch
page, counts as inactive (nothing is written to its folder, not even
`results.csv` at a start) and never pauses the other jobs. Nothing in its
folder is moved, renamed or deleted; its records, both sent lists, its
spending and the batch budget stay exactly as they were. Its name stays taken
while it's in the Trash (so a restore can never clash). **Restore** clears the
mark: back as it was. **Empty Trash** deletes no file: it takes the item off
the Trash list and marks the job `removed: {at}`, hidden for good, with every
record kept (its entry, `log.ndjson`, `recipes.ndjson`, both sent lists,
spending); its folder is yours to delete by hand. A removed job's name is free
again (a new job still needs a new folder). Restore and Empty act only on a
job marked with that Trash item; a job marked with no Trash item (the app
closed between the two writes, or a backup brought back an older Trash) is
back on the Batch page at the next start. The job list is read before the
Trash at start, so an Empty Trash the app closed in the middle of (or
automatic emptying) is finished for batch jobs too. The Batch page's
thumbnails (`studio-batch://`) treat a job in the Trash or removed as
unknown. PC only.

**"Changed since its estimate" says what changed.** Only the message
changes: what's compared, and the rule that any change drops the OK, are as
in 1.8.0. A settings change names the setting (style, prompt template, model,
quality, WebP copies, large WebP copies), an import "the CSV"; otherwise the
cause from the OK's parts: other recipes, the prompts, the most it can cost,
the budgets (a warning level or a block), or the request file. An estimate
that isn't the latest (a newer one, or after a restart) says so. A refused
CSV import that dropped an OK says it was refused (nothing in the job
changed), never "the CSV changed".

**Billing.** A "Batch jobs this month" card lists every job with batch spend
this month (most first, never cut short), named, with "(in the Trash)" or
"(removed)". Batch rows are no longer among the chats. No amount changes.

**Unreadable spending record.** If `db\spend.ndjson` is there but can't be
read, every paid send is blocked (chat, images, video, tools, the phone),
whatever the daily cap, with no override; batch sending was already paused.

## Known limits

- A `check-report.csv` that's locked (or can't be changed) during Final check
  isn't written again at startup (only `results.csv` is): run Final check
  again once the file is closed. The check after each chunk tries again too.

### From unreleased builds only

Both come from records written by unreleased development builds of this
branch (the real-data check's jobs); neither affects a released version.

- A chunk that an unreleased older build charged and closed before marking
  it done may show $0 on the Batch page, while Billing keeps the real amount
  (the spending record is what counts).
- Rows saved by an unreleased older build keep their old message text (for
  example "OpenAI never ran this request"); they're read as unknown like any
  other, with the one resend warning.
