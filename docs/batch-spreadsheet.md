# Phase 15: Batch from spreadsheet (1.8.0)

About 100,000 recipe images for the Recipe Slot web app, one per recipe, all
the same style and size, made with OpenAI's **Batch API** (half price,
finished within 24 h). Its own **Batch page** and **Settings → Batch**; it
touches the rest of the app as little as possible. Plan approved 2026-12-04;
built on `feat/batch-spreadsheet` (one PR; option B is its own commit, so it can be dropped alone), before Phase 12 (now 1.9) and
Phase 13 (now 1.10). This reverses the old "no batch runs" line on purpose.

## Docs checked (2026-12-04)

| Question                                  | Answer                                                                                                                                                                                                                                                                                                                                                                               | Source                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which image models work in a batch?       | **GPT Image 2.5 only:** `gpt-image-2.5-sunburst` and `gpt-image-2.5-flare`, including their `2026-09-08` snapshots, on `/v1/images/generations` and `/v1/images/edits`. The 2.6 model pages say Batch **"Not supported"** (the pricing page lists 2.6 batch rates, but the model pages and the Batch guide win). No 2.5 shutdown date. Default: `gpt-image-2.5-sunburst-2026-09-08`. | [Batch guide](https://developers.openai.com/api/docs/guides/batch), [2.5 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.5-sunburst), [2.6 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst), [Deprecations](https://developers.openai.com/api/docs/deprecations) |
| Batch prices (2.5)                        | Per 1M tokens: text input $2.50, image input $4.00, image output $15.00 (half of standard). Cached-input rates apply only to the Responses API's image tool, never to the Images API.                                                                                                                                                                                                | [Pricing](https://developers.openai.com/api/docs/pricing)                                                                                                                                                                                                                                                           |
| Tokens at 1600 × 1200                     | The guide's calculator (same formula as the app's `imageOutputTokens`): **189** output tokens at Low, **424** at Medium. With ~300 prompt tokens: ≈ $0.0036 (Low) or $0.0071 (Medium) per image; 100,000 ≈ $360 or $710. Each reference image adds ~1,536 input tokens (≈ $0.0061).                                                                                                  | [Image guide](https://developers.openai.com/api/docs/guides/image-generation)                                                                                                                                                                                                                                       |
| Size and format                           | Custom `WIDTHxHEIGHT`, multiples of 16, 655,360–8,294,400 pixels, aspect 1:3–3:1, edges ≤ 3840: 1600 × 1200 fits. `output_format: "jpeg"`, `output_compression` 0–100, default 100 (sent as 100). Whether the image comes back at exactly 1600 × 1200 isn't stated: **measured** in the real-data check.                                                                             | [Image guide](https://developers.openai.com/api/docs/guides/image-generation), [Images generate](https://developers.openai.com/api/reference/resources/images/methods/generate)                                                                                                                                     |
| How images come back                      | GPT Image models always return base64 (`b64_json`), never a URL, so each results line carries its image (roughly 1 MB). Results file sizes aren't documented: **measured**.                                                                                                                                                                                                          | [Images generate](https://developers.openai.com/api/reference/resources/images/methods/generate)                                                                                                                                                                                                                    |
| Batch rules                               | A `.jsonl` input file (purpose `batch`), one model per file, up to 50,000 requests and 200 MB; a unique `custom_id` per line; results in any order; failures in the error file; `completion_window` `24h` only; statuses validating → in_progress → finalizing → completed (or failed, expired, cancelling, cancelled); `metadata` up to 16 pairs; `usage` totals on the batch.      | [Batch guide](https://developers.openai.com/api/docs/guides/batch), [Batches](https://developers.openai.com/api/reference/resources/batches)                                                                                                                                                                        |
| Cancel, expiry                            | Cancelling lets requests under way finish (up to 10 minutes); finished ones are charged. An expired batch charges its finished requests and writes the rest as `batch_expired`. Output and error files expire 30 days after they're created (`output_expires_after`, 1 hour to 30 days).                                                                                             | [Batch guide](https://developers.openai.com/api/docs/guides/batch)                                                                                                                                                                                                                                                  |
| Limits                                    | Batches don't count against the normal per-minute limits. The **queue limit** caps the input tokens queued per model (counted when a batch is created, freed when it completes); it's only on the account's Limits page. If a batch is refused, the app shows OpenAI's message.                                                                                                      | [Rate limits](https://developers.openai.com/api/docs/guides/rate-limits)                                                                                                                                                                                                                                            |
| Reference images (option B)               | The Batch guide accepts `/v1/images/edits` with the endpoint's own body; the edits body takes `images: [{ "file_id": … }]` (up to 16); the image guide uploads image inputs with purpose `vision` (kept until deleted, or `expires_after` 1 hour to 30 days). Documented across those pages, not as one batch example: **checked** in the real-data check.                           | [Images edit](https://developers.openai.com/api/reference/resources/images/methods/edit), [Files upload](https://developers.openai.com/api/reference/resources/files/methods/create)                                                                                                                                |
| Content credentials                       | OpenAI images carry signed C2PA credentials and SynthID. A signed manifest covers the file's bytes, so masters are saved **byte-exact**: the recipe ID is only in the file name and `results.csv` (no metadata writer).                                                                                                                                                              | [Content provenance](https://developers.openai.com/api/docs/guides/content-provenance)                                                                                                                                                                                                                              |
| Does the ChatGPT Pro API credit cover it? | It covers "paid API Platform usage billed to the linked organization", including the Images API; Batch isn't named, and only Codex is excluded. Checked on the Billing page after the real-data check.                                                                                                                                                                               | [API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)                                                                                                                                                                                                                                    |
| Network                                   | Everything is on `https://api.openai.com/v1`: `/files`, `/batches`, `/files/{id}/content`. Redirects are never followed (a download that redirects fails).                                                                                                                                                                                                                           | [Files content](https://developers.openai.com/api/reference/resources/files/methods/content)                                                                                                                                                                                                                        |
| WebP copies                               | The pinned ffmpeg build (n9.0.2, October 2026 LGPL) has the `libwebp` encoder.                                                                                                                                                                                                                                                                                                       | local `ffmpeg -encoders`                                                                                                                                                                                                                                                                                            |

## Decisions (approved 2026-12-04)

1. Default model `gpt-image-2.5-sunburst-2026-09-08`; Flare (`gpt-image-2.5-flare-2026-09-08`) selectable per job.
2. Masters byte-exact; the ID is in the file name and `results.csv` only.
3. A job's style, template, model and quality are fixed after its first chunk.
4. `results.csv` gets a line per image, and is rewritten (one row per recipe, in CSV order) after each chunk, a Redo and an import.
5. The batch budget (calendar month, $25, hard stop) also counts toward the OpenAI and overall budgets, never the daily cap; no override. The estimate says which budget blocks a chunk.
6. Option B (reference images) is its own commit, after A works.
7. One open chunk per job at a time.
8. Phase 15, built before 12.
9. `output_compression` 100.

## Design

**Folders.** Settings → Batch → main folder. A new job makes `<main>\<job name>\`
(never an existing folder), with `masters\`, `results.csv`, `check-report.csv`,
`replaced\<YYYY-MM-DD>\`, `clashes\` (only if needed), `web\` and `web-large\`
(only if WebP is on). The app's own records are in
`%APPDATA%\ImageStudio\batch\<jobId>\`: `job.json`, `recipes.ndjson` (the
last import), `log.ndjson` (append-only: every chunk step and every image) and
`tmp\` (the outgoing `.jsonl` and downloaded results files, removed once
used). Nothing goes into the chat list or the gallery, and nothing to the
phone.

**Input.** A CSV (UTF-8, with or without a BOM; quotes, `""`, commas and line
breaks inside quotes; CRLF or LF). Columns matched by name, changeable. The
import is refused, with the rows listed, if an ID is empty, a duplicate
(ignoring upper/lower case) or not safe as a file name (letters, digits,
`.`, `_`, `-`; starts with a letter or digit; at most 64 characters; no
trailing dot; not a Windows reserved name). A newer CSV flags a recipe whose
prompt changed since its image ("changed since its image"); nothing is sent
until **Redo selected**. Recipes missing from the newer CSV are kept, marked
"not in the latest CSV".

**Prompt.** A template filled from `{title}`, `{visual_description}`,
`{ingredient_names}` and `{style}` (the preset's text, copied into the job).
The exact requests for the first 3 rows are shown before anything can be
sent. Each line: `/v1/images/generations` with `model`, `prompt`,
`size: "1600x1200"`, `quality`, `output_format: "jpeg"`,
`output_compression: 100`, `n: 1`; `custom_id` = the recipe ID.

**Sending a chunk.** The next N unsent rows in CSV order (or the Retry failed
or Redo selected rows), at most 50,000 and 200 MB; no master may already be
at `masters\<id>.jpg`; free space ≥ N × 3 MB + 1 GB on the job's and the
data folder's drives. The estimate (batch price) and its maximum are shown,
with the credit / billed-to-card split and the budgets; the OK is given on
the PC. Then: the chunk is written to the log (synced) and its maximum held;
the limits are checked a last time; the `.jsonl` is uploaded (logged); the
batch is created with `metadata` `{app, job, chunk}` (logged). After a
restart: not uploaded → not sent; uploaded but no batch id → the app lists
batches back to that time and takes the one with the chunk's metadata, or
counts it as not sent; submitted → checked again. A recipe in a submitted or
finished chunk is never picked again.

**Ends.** Completed, expired or cancelled: the output and error files are
downloaded (streamed to `tmp\`) and read line by line; every image is saved
as `masters\<id>.jpg` and logged before the next. Failed validation: nothing
ran, nothing charged, the rows go back to unsent with OpenAI's message.
Failed, expired or cancelled lines are sent again only with **Retry failed**.
Cancel says completed images are still charged.

**Money.** The batch budget is its own line (like video): it never counts
toward or is blocked by the daily cap, and counts toward the OpenAI and
overall budgets. Batch spend is OpenAI image spend for the credit. A chunk's
maximum is held from the log entry before upload until its results are
settled: at the larger of the lines' own usage and the batch's usage totals
at the highest rates. Validation failures and chunks never sent are released
at $0.

**Saving.** A master is created only if the name is free. A file there the app
didn't write is never overwritten: the paid image goes to `clashes\<id>.jpg`
and is flagged. A crash between writing and logging is found at the next
start (same bytes → counted once). Redo moves the old files into
`replaced\<date>\` just before the new one is written; nothing is ever
deleted. Optional WebP copies (ffmpeg, fixed arguments): centre-crop to 4:3
only if needed, 1200 × 900, `libwebp` quality 86; optional 1600 × 1200 in
`web-large\`. A final check writes `check-report.csv` (missing, orphan,
wrong size, mismatched name, duplicates, clashes).
