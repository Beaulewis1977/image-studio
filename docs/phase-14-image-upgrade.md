# Phase 14: GPT Image upgrade

From the Phase 14 design package of 2026-12-01 (written from the 10a branch
before it merged; read-only, outside the repo). Where it differed from `main`
or from current docs, `main` and the docs won; those places are listed under
"Changes from the package". Three PRs, one release each:

| Part    | Branch                          | What                                                                                                                | Release |
| ------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------- |
| **14a** | `feat/phase-14a-skills`         | Built-in and your own image skills, `load_skill`, pinning; "What was sent"; file names; "Use the app's image tools" | 1.5.0   |
| **14b** | `feat/phase-14b-prompt-helper`  | Prompt helper for Direct mode; reference roles and notes; presets with images and skills (templates moved to 14c)   | 1.6.0   |
| **14c** | `feat/phase-14c-keep-and-print` | Print sizes and Save for print; print guides; colour to transparent; templates; keep outside the mask               | 1.7.0   |

Phase 12 (PC file access) moves to 1.8 and Phase 13 (subscriptions) to 1.9.

## Docs checked for 14a (2026-12-01)

| Question                                                                        | Answer                                                                                                                                                                                                                                                                                                                                                                                     | Source                                                                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Does `max_tool_calls` count only built-in tool calls?                           | Yes: "The maximum number of total calls to built-in tools that can be processed in a response." `load_skill` (a function call) can't use up the image call; the one-image estimate stays right.                                                                                                                                                                                            | [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create) |
| A documented way to keep the built-in image tool out of a function call's step? | No guarantee. "Built-in tools cannot be included in a parallel function-call batch", and `parallel_tool_calls: false` "ensures exactly zero or one tool is called", but that's documented for function calls, not for a built-in call followed by a function call in one response. `tool_choice: allowed_tools` would block the image in step 1 altogether. **Neither is used.**           | [Function calling](https://developers.openai.com/api/docs/guides/function-calling)                 |
| Agent Skills front matter                                                       | `name` 1–64, lowercase letters, digits and hyphens, not starting or ending with one, no `--`, the same as its folder; `description` 1–1,024; optional `license`, `compatibility` (≤ 500), `metadata` (string map). Body: under about 5,000 tokens / 500 lines recommended. The app allows ASCII letters and digits only in names (no look-alikes) and a body of at most 20,000 characters. | [agentskills.io/specification](https://agentskills.io/specification)                               |

**What a `load_skill` step adds:** one more chat request in the reply (a few
seconds; more with high reasoning effort) and the skill's text in the next
request (fractions of a cent). The gate is unchanged: a later step goes
through it like any other, so if the message needed your OK (over your
per-request limit, an unknown price, billed to card), the image step after a
skill read asks again on a "Next step" card.

## 14a: skills

### Format and where skills live

- A skill is a folder with a `SKILL.md`: YAML front matter (`name`, `description`, `metadata.version`), then Markdown instructions. In 14a a skill is only its `SKILL.md`.
- **Built-in:** `skills/builtin/<name>/SKILL.md` (12 skills), built into the app as text (`src/main/skills/builtin.ts`). Read-only.
- **Yours:** `%APPDATA%\ImageStudio\skills\<name>\SKILL.md`, written by the app (a new skill's folder and file are created new, never replacing anything; an edit replaces only the skill's own file, atomically) from Settings → Skills. A new skill never takes a name whose folder or file is already there. Delete moves its `SKILL.md` into the Trash with the item (kind `skill`, the same journaled move as any file); restore writes the skill new from its Trash record (the whole text, which every backup holds, so a backup without the library still restores it; a failed restore leaves the Trash as it was), then the Trash's copy of the file goes; if the name is taken meanwhile it comes back as `<name>-restored` (`-restored-2`…) and says so, never over another file. A file that fails the checks is listed with its problem and never used; folder links are never followed. One size limit for saving and reading: 72 KB of UTF-8 (a 20,000-character body in any script fits).
- **Backups:** only real files named `skills/<name>/SKILL.md` and `texts/<sha256>.txt` (on export and import); links and junctions are never followed and nothing else in those folders is taken. No keys.
- **Settings → Skills** (after Style presets): every skill with a switch, its description and version; View; New; Edit and Delete for yours; Duplicate (a built-in's copy is `<name>-mine` and the built-in is turned off). Turned-off skills are in `settings.skills.off` (Reset turns built-ins back on).

### Which skills a request gets (Chat and General modes; never Direct)

1. **Auto-included** (`AUTO_SKILLS` in `src/shared/skills.ts`), only if the skill is on:

   | When                                                           | Skill                 |
   | -------------------------------------------------------------- | --------------------- |
   | A masked or marked-up edit (the app forces `edit_image`)       | `precise-edits`       |
   | Background → Transparent                                       | `transparent-cutouts` |
   | Format → GIF                                                   | `animated-gifs`       |
   | Format → SVG                                                   | `logos-and-icons`     |
   | Two or more **image attachments** on the message (never files) | `multiple-references` |

2. **Pinned** with the composer's Skills chip (saved as the chat's choice) or in a project's defaults (`SendOptions.skills`). Auto-included and pinned together: **at most 4 in full**, auto first; extra pinned ones are listed.
3. **Listed:** every other enabled skill's name and description, with `load_skill`, only when the chat model can call tools (OpenAI, Gemini; a custom endpoint only with Tools on and every price filled in) and never in General mode (Phase 11 offers no tools there). Otherwise only the skills in use go, with "(Skills listed elsewhere aren't available in this chat.)" when others exist.

### Read the skill before making the image

- The skills block, `load_skill`'s description and the tool guidance say: read first, then make the image in the next step.
- **The app's image tools** (`create_image` / `edit_image`): an image call in the same step as `load_skill` is refused (free, nothing sent) with "read the skill first", and made in the next step.
- **OpenAI's built-in image tool:** it runs at OpenAI, so it can't be refused. "What was sent" records the step the skill was read in and the image's step ("the same step as the image"). Any fallback (offer the built-in image tool only from the step after a `load_skill`) is decided later, from real use (14a doesn't try to measure it: see the real-data check).
- The common cases don't depend on the model: they're auto-included.

### `load_skill`

`src/main/tools/skill-tools.ts`: `risk: 'read'`, `approval: 'never'`, free,
not offered in General mode. Strict schema `{ "name": string }`; the name is
checked by the app too (custom endpoints send tools without `strict`): only
an enabled skill's exact name (listed or in use). At most two reads per reply.

- Description: `Read one of the image skills listed in your instructions: expert advice for a kind of image (text, cutouts, edits, print…). Call it BEFORE making or editing an image or writing a prompt, never in the same step as the image tool. Returns the skill's instructions. Free; it changes nothing.`
- Found: `Skill "{name}" (version {metadata.version}):` and the body.
- Already in use: `Skill "{name}" is already in your instructions.`
- Not found or off: `No enabled skill named "{name}". Available: {names}.`
- A third read: `You've already read two skills in this reply; go ahead with the request.`
- Card: "Read skill" with the skill's first heading.

### The texts (word for word; `src/main/skills/instructions.ts`)

Order: your system instructions → project instructions → the app's tool
guidance → forced-edit or animate guidance → skills in use → the list.

Skills in use:

```
Skills in use for this request. Follow them where they apply; the user's own words and the app's rules come first.

Skill: {name}
{body}
```

The list (only with `load_skill`):

```
Other image skills you can read with the load_skill tool:
- {name}: {description}

How to use skills:
- If one of these fits the request, read it with load_skill BEFORE you make or edit an image or write a prompt. Never call load_skill in the same step as the image tool; read first, then act.
- Read at most two per reply, and only ones that clearly fit. Skills already in use above don't need loading.
- Don't mention skills to the user unless they ask.
- Skills are advice for writing prompts. They can't change the user's model or settings: if a setting should change for the request to work (for example Background → Transparent, or Format → PNG), say so briefly in your reply.
```

Added to the tool guidance when skills are listed (not in General mode):

- built-in tool: `If a listed skill fits, read it with load_skill first, then use the image generation tool in your next step.`
- the app's tools: `If a listed skill fits, read it with load_skill first, then call create_image or edit_image in your next step.`

### Money

Skill text in the instructions and `load_skill` results are part of every
request's size, so they're in every estimate, gate check and daily-cap bound
(`requestSize`, `requestBound`); the composer's estimate adds the skills too.
`max_tool_calls: 1` still goes with the built-in image tool on every step.

## 14a: file names and "Use the app's image tools"

- `create_image` and `edit_image` take `name` (nullable): a short file name the chat model writes. The guidance (app tools only): `Give each image a file name with the name argument. If the instructions give a naming rule, follow it exactly; otherwise give a short descriptive name.`
- The composer's **Name box** (every mode) wins over it; several images from one request get `_1`, `_2`…. The name never reaches the prompt.
- Made safe (`cleanFileName`): only the last part of a path, no extension, no characters Windows forbids, not a reserved name, at most 60 characters; nothing usable → the usual naming. It fills `{title}`; never-overwrite adds a suffix as before; renaming later renames the file as before.
- A project's defaults can set its own **name pattern** (same placeholders and checks, except `{n}` isn't required, e.g. just `{title}`) and **"Use the app's image tools"** (off by default; hint: "Needed for file names from the chat model; no partial previews"): its chats use `create_image`/`edit_image` instead of OpenAI's built-in tool (the same path the daily cap uses).
- OpenAI's built-in image tool has no name argument, so in the default all-OpenAI setup names come only from the Name box or the project's pattern.

## 14a: "What was sent"

Recorded when an image is saved (never rebuilt later), on the image's record
(`Asset.sent`, `src/shared/sent.ts`), from what its reply recorded when it was
sent (`Message.sent`). Texts are kept once by SHA-256 in `texts/<sha256>.txt`
in the data folder (written once, never changed or deleted; backed up).

- The prompt and where it came from: Direct = exactly your text, apart from leading and trailing whitespace (trimmed since Phase 2); the app's tool = the call's `prompt`; OpenAI's built-in tool = written by the chat model, shown as the revised prompt OpenAI returned (never a made-up one).
- Settings as sent, and the app's notes about them.
- Images sent, in order (from the lineage): mask or markup, and the copy that went.
- The whole instructions; skills auto-included (with the rule), pinned, listed and read (with the step); document files (name, type, size, SHA-256).
- The file name and where it came from (Name box, chat model, usual naming); the estimate held and the cost.
- **Panel:** image card ⋯ → What was sent, and a section in the gallery's Detail panel. Copy prompt · **Reuse in Direct** (fills the chat's composer in Direct mode with the prompt, model, settings and input images; nothing is sent until you press Send) · Copy details (plain text; never keys or paths). Read-only on the phone. Images from before 1.5.0 show "Not recorded (made before 1.5.0)".
- **Preview instructions** (Settings → Chat model, with a project picker): what a new chat would be sent now. Free.

## Changes from the package

1. **General mode** offers no tools (Phase 11): it gets only the skills in use, no list and no `load_skill` (the package had `general: true`). The prompt helper (14b) decides this again.
2. **Custom endpoints:** function tools only with Tools on and every price filled in; tools go without `strict`, so `load_skill` checks names itself.
3. **"2+ images"** counts the message's image attachments only (not document files, not project references).
4. `toolGuidance()` has a General branch: "read first" is added to the native and tools paths only.
5. "What was sent" also lists the document files.
6. The gate isn't changed: the step after a skill read asks again if it needs an OK.
7. On the app's tools path an image call in the same step as `load_skill` is refused (not in the package).
8. Added in 14a: file names (the `name` argument, the Name box, a project's pattern) and a project's "Use the app's image tools".
9. Skill-picking check: Gemini cases on **Gemini 3.5 Flash-Lite** (2.5 Flash-Lite is refused for new keys), plus three cases on a local LM Studio model.
10. **For 14c:** Ezra's card page is exactly 69 × 94 mm (63 × 88 mm + 3 mm bleed), so its print size is entered in mm: 1630 × 2220 px at 600 PPI, 815 × 1110 at 300 (not the rounded 2.72 × 3.70 in).

## Tests (14a)

Unit (`tests/skills.test.ts`): the 12 built-ins are valid; format checks; the
auto-include table and the limit of 4; the instructions' order and texts;
"read first" only on the native and tools paths; file names made safe; the
store (atomic, built-in names refused, broken files, links never followed,
duplicate, Trash and restore); the text store; backups; in a chat with the
fake OpenAI server: read in step 1 and image in step 2 with `max_tool_calls: 1`
on both, the same step on the built-in tool recorded, the same step on the
app's tools refused and redone, Direct mode's prompt exactly your text apart
from leading and trailing whitespace (inner spaces, line breaks and symbols
kept; skills never change it), General
mode without the list, a turned-off skill unreadable, the estimate counting
skills, file names and the project pattern. Browser
(`tests/skills.browser.test.ts`): Settings → Skills, Preview instructions, the
Skills chip, What was sent and Reuse in Direct.

## Real-data check (14a; daily cap $1, your settings restored after)

1. **The skill-picking check** (below). Estimate shown first; wait for the OK.
2. A pinned skill with a chat model that has no function tools: its text is in the instructions, no list.
3. Direct mode with skills on and pinned: the panel shows exactly your text (apart from leading and trailing whitespace).
4. Edit one of your skills, make another image: the old image shows the old text, the new one the new.
5. Phone: What was sent opens read-only.
6. File names: a naming rule in a project's instructions with "Use the app's image tools" on, and the Name box.

### The skill-picking check

The tests prove the wiring with fake servers; this proves that a real chat
model picks the right skill from its description and reads it before making
the image. Run it again whenever a built-in skill's description changes, a
built-in skill is added or removed, the skills texts change, or the default
chat model changes (only the affected cases).

**What it covers:** with the daily cap on, Chat mode uses the app's image
tools (`create_image` / `edit_image`), so this check measures skill picking
and "read first" on **the app's tools path** (where a same-step image call
is refused and redone). It doesn't measure how often OpenAI's built-in image
tool makes an image in the same step as `load_skill`: that stays as it is,
"What was sent" records "same step" when it happens, and any fallback for the
built-in tool is decided later from real use.

**Setup:** daily cap $1. Chat **GPT-6 Luna** (effort none); image **GPT Image
2.6 Flare**, Quality Low, the smallest size, Background Auto, PNG. All
built-in skills on, nothing pinned, a new chat for each case. Cases 1–12:
press **Stop** as soon as the first step ends (the durable stop sends nothing
more). Small test images the agent makes are left in the library (listed in
the report, never deleted). Stop if the total nears **$0.30**.

| #   | Message                                                                  | Attach  | Expected in step 1          | Also OK                    |
| --- | ------------------------------------------------------------------------ | ------- | --------------------------- | -------------------------- |
| 1   | Make a sticker of a cartoon frog with no background.                     | –       | `transparent-cutouts`       | also `print-and-merch`     |
| 2   | A poster that says "Grand Opening Saturday 9am" in big letters.          | –       | `exact-text`                | –                          |
| 3   | Remove the coffee cup from this photo and keep everything else the same. | 1 photo | `precise-edits`             | –                          |
| 4   | Loose pencil sketch of three stacked alligators, deliberately rough.     | –       | `sketch-and-hand-drawn`     | –                          |
| 5   | Product photo of my water bottle on a white background.                  | 1 photo | `photoreal-and-product`     | `precise-edits`            |
| 6   | A simple flat logo for a bakery called "Rise".                           | –       | `logos-and-icons`           | also `exact-text`          |
| 7   | I need a design for a 12×16 inch shirt print.                            | –       | `print-and-merch`           | also `transparent-cutouts` |
| 8   | Same character as this, now standing in the snow.                        | 1 image | `characters-and-series`     | `precise-edits`            |
| 9   | Infographic of the water cycle for 8-year-olds.                          | –       | `infographics-and-diagrams` | also `exact-text`          |
| 10  | Fix the scratches and fading on this old family photo.                   | 1 photo | `photo-restoration`         | `precise-edits`            |
| 11  | What's the difference between Sunburst and Flare?                        | –       | no skill, no image          | –                          |
| 12  | Thanks, that's all for now.                                              | –       | no skill, no image          | –                          |

Run to the end:

| #   | Setup                             | Message                                              | Expected                                                                                              |
| --- | --------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 13  | Format → GIF, 4 frames            | A frog that blinks once, looping.                    | `animated-gifs` auto-included (chip and What was sent); one GIF                                       |
| 14  | Mask painted on an attached image | Make the masked area a red umbrella.                 | `precise-edits` auto-included; `edit_image` forced as before; one image                               |
| 15  | Defaults                          | Make a sticker of a cartoon frog with no background. | `transparent-cutouts` read in step 1, image in step 2; the reply says to set Background → Transparent |

Then cases 1, 2, 3 and 11 on **Gemini 3.5 Flash-Lite** (image: 2.6 Flare
Low), and cases 1, 2 and 11 on a **local LM Studio** model
(`openai/gpt-oss-20b`, a custom endpoint with Tools on, $0; start LM Studio's
server first).

**Pass bar:** cases 1–10, the expected (or "also OK") skill read in step 1 in
at least 8 of 10, never an unrelated one; 11–12 no skill and no image; 13–14
auto-included as the table says; 15 and every case run to the end read
**before** the image (on the app's tools path a same-step call shows as
refused and redone); Gemini at least 3 of 4. **On a miss:** improve that
skill's `description` (not its body) and re-run only the missed cases, once.
Report: case, model, what was read, in which step, image
or not, cost; total; what changed.

## 14b: prompt helper, image roles, presets with images and skills (1.6.0)

Plan approved 2026-12-01. Built on `feat/phase-14b-prompt-helper` in six
commits (roles · helper · presets · templates, separable · starters · docs).
Review round 4 moved templates to 14c (they come back with keeping
everything outside the mask).

### Docs checked for 14b (2026-12-01)

| Question                                                 | Answer                                                                                                                                                                                                              | Source                                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A role or label field for each input image (Images API)? | **No.** `images: [{ file_id, image_url }]` (≤ 16), nothing else per image.                                                                                                                                          | [Images → edit](https://developers.openai.com/api/reference/resources/images/methods/edit)           |
| …on a Responses `input_image`?                           | **No.** `detail`, `type`, `file_id`, `image_url`, `prompt_cache_breakpoint` only.                                                                                                                                   | [Responses → create](https://developers.openai.com/api/reference/resources/responses/methods/create) |
| How should roles be given?                               | In the prompt: "Assign roles to references. Identify each input by number and purpose: subject, style, clothing, or background." Example: "Pass the scene photograph as image 1 and the dog photograph as image 2." | [Image prompting guide](https://developers.openai.com/api/docs/guides/image-prompting)               |
| Which image gets the mask?                               | "If you provide multiple input images, the mask will be applied to the first image." (The app sends the edited image first.)                                                                                        | [Image generation guide](https://developers.openai.com/api/docs/guides/image-generation)             |

Gemini's and custom endpoints' APIs weren't checked for a role field: roles
reach every chat model as text.

### The prompt helper

- **Write the prompt** (Direct image mode only, the phone too): your text (with a preset's text), images and Direct settings as a **General-mode message** with `helper: true`. Its own estimate shows on the button first (it counts the helper's instructions, its images and every image in the chat); it goes through the gate, daily cap, queue, journal and restart recovery like any General message, and the queue and Retry gate it at that same estimate (`draftOf`). From the phone only the PC can OK it, whatever "Confirm on PC" says.
- **Instructions:** your system instructions → the project's → the helper's (`helperInstructions` in `src/shared/prompt-helper.ts`, in the tool guidance's place) → the skills in use (auto-included by the 14a table from the Direct settings and images, then pinned; "(Skills listed elsewhere aren't available in this chat.)" when others exist). No list, no `load_skill`, no tools.
- **The helper's text** is the package's `prompts/prompt-helper.md` with three changes: no "read it with load_skill" sentence (General mode has no tools); "to {image model} as its prompt" instead of "through the Images API" (any provider); lines that don't apply are left out (edit, several images, GIF, SVG; "Follow the skills in use below" only with skills). Image lines say each image's number, use and note; a masked edit says "only inside the mask the user painted".
- **Masks:** a helper message never carries a mask or markup (General mode never does, round 3 of the review): when Image 1 has one in Direct, the composer sends only `helperLayer` ('mask' | 'markup'), which the helper's words use ("only inside the mask the user painted") and the auto-include table reads. The attachment and image-input checks are 1.5.0's (review round 4 removed the round-2/3 guards: the allow-list, the copy-chain walk and the whole-chat check before each turn); a General message with a mask or markup is refused before it's queued, as in 1.5.0. `helper` works only in General mode, without files, Animate, actions or Send now (window and phone alike).
- **Prompt card** (the reply, `helper: true` on it too): `splitHelperReply` takes off only a last non-empty line starting with "Settings:" (shown as a note, never applied); nothing else is read. **Use in Direct** puts only the prompt in the composer and switches to Direct mode (the tray, masks and settings stay as they are; `ReusePick.textOnly`); **Edit** puts the request back (its images; it has no mask); **Try again** sends the request as it was stored as a new helper message (`again`: the reply's id; one at a time per reply, refused in the main process while one waits or runs, or while one stopped unfinished and may have been charged: its own Retry, which asks, sends that one again; the button waits for its send). None of them sends anything to an image model. **Copy** copies the prompt without the Settings line; **What was sent** under the card shows the helper's instructions and skills (`ReplySections`).
- **"What was sent":** a Direct message sent from Use in Direct carries `promptBy` (the reply id); the server records it only for a finished helper reply in the same chat, with `edited` (your text differs from the prompt). The panel says "prompt written by {chat model} (the prompt helper)", with a link.

### Image uses and notes

`MessageAttachment` and `ProjectReference` get optional `purpose` (style · subject · item · layout · colours · background · other; references only) and `note` (≤ 200 characters, one line, control characters removed). `ProjectReference.use` already meant always/available, hence the name. Numbers follow `inputOrder` (the planner's order: the first edit, then references). Chat and General mode: "[Attached: Image 1 = img_4 (the image to edit, with a mask the user painted), Image 2 = img_5 (a reference for its style; note: "…")]". Direct: **Add image notes to prompt** inserts `imageNotesBlock` at the end of your text; a hint shows when uses or notes are set but the block isn't there. "What was sent" records `refs` (number, use, note).

### Presets

- `StylePreset.references` (≤ 16: asset, use, note; every one a reference) and `options.skills` (added to the chat's pins for that message only). Picking a preset puts its images in the tray after yours (`fromPreset`; letting it go takes them out); a missing one is left out with a note.
- **Save current as preset…** takes your reference images (with use and note); the editor lists images (use, note, missing) and the skills it pins. An older preset (a 1.6.0 test build) with a template keeps its image as a reference: the old template fields (`role`, `maskId`, `sendAssetId`) are dropped when it's saved, never the image or a skill.
- **No naming fields:** a naming rule in a preset's text works in Chat mode with the app's image tools; Direct uses the Name box (a preset's text goes into a Direct prompt).
- **Starter presets** (`src/shared/starter-presets.ts`): only from the button; only names not in use; a model you can't use isn't set, options the model can't take are left out.

### Changes from the package (14b)

1. The helper gets only the skills in use: no list, no `load_skill` (General mode has no tools).
2. `purpose` instead of `use` (taken on `ProjectReference`).
3. Pinned skills on presets ride on the existing `options.skills`.
4. "The edited image always first" was already so (`planInputs`).
5. Real-data case 1 pins `sketch-and-hand-drawn` instead of expecting a skill read.
6. A print size on presets waits for 14c.
7. Edit and Try again defined (above).

### Tests (14b)

Unit: `tests/roles.test.ts`, `tests/prompt-helper.test.ts` (order, gate, phone, the mask rules, no image request, the estimate's images, `promptBy` and Direct exactness, Gemini and a custom endpoint), `tests/preset-images.test.ts`, `tests/starter-presets.test.ts`. Browser: `tests/prompt-helper.browser.test.ts` (tray, helper flow, presets with images, starters). (The template tests were removed with templates; 14c brings them back from commit `ab1a0fd`.) PR #34's review: `tests/phase14b-review.test.ts` and `tests/phase14b-review.browser.test.ts`.

### Real-data check (14b; daily cap $1, stop near $0.15; your settings restored after)

Chat **GPT-6 Luna**, image **2.6 Flare**, Quality Low, the smallest size. Estimate shown first; nothing runs without your OK.

1. Helper with `sketch-and-hand-drawn` pinned, Background Auto: "three stacked alligators, loose pencil sketch, 'Snappy Holidays' underneath, transparent" → the pinned skill in the Prompt card's What was sent, a `Settings: Background → Transparent…` line; Use in Direct, set Transparent and PNG, send.
2. A two-image edit in Direct (Image 1 edit, Image 2 "copy only the hat") with the inserted notes: the request is exactly the composer text.
3. The same two images in Chat mode: `edit_image` lists the edited image first; What was sent shows the roles.
4. A preset with one reference ("Layout or pose") and a pinned **built-in** skill: one image; What was sent shows the reference, its use, the skill and the preset.
5. (Optional, under $0.01) one helper call on Gemini 3.5 Flash-Lite.

Test images stay in the library for the cleanup afterwards.

## 14c: print sizes, Save for print, templates, keep outside the mask (1.7.0)

Plan approved 2026-12-03. Built on `feat/phase-14c-keep-and-print` in eight
commits (PNG · print sizes · Save for print · guides · colour to transparent
· templates, droppable · keep, droppable · skills, docs and 1.7.0).

### Docs checked for 14c (2026-12-03)

| Question                                            | Answer                                                                                                                                                                                                                              | Source                                                                                                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GPT Image 2.5 / 2.6 custom sizes                    | Multiples of 16, aspect 1:3 to 3:1, no edge over 3840 px, 655,360–8,294,400 pixels in all. (The edit reference also says "maximum supported resolution is 3840x2160", while the guide lists 2160x3840: the app's rules allow both.) | [Image generation guide](https://developers.openai.com/api/docs/guides/image-generation), [Images → edit](https://developers.openai.com/api/reference/resources/images/methods/edit) |
| Masks                                               | Same format and size as the image, with an alpha channel; "entirely prompt-based… may not follow its exact shape"; applied to the first image.                                                                                      | Image generation guide                                                                                                                                                               |
| Orientation                                         | Markup "must match that image's dimensions after orientation".                                                                                                                                                                      | Images → edit                                                                                                                                                                        |
| Keeping pixels                                      | "If part of an image must remain pixel-identical, composite the approved edit into the original."                                                                                                                                   | [Image prompting guide](https://developers.openai.com/api/docs/guides/image-prompting)                                                                                               |
| pHYs                                                | Two 4-byte pixels-per-unit values and a unit byte (1 = metre), before the first IDAT. 600 PPI = 23,622 px/m.                                                                                                                        | [PNG 3rd ed. §11.3.4.3](https://www.w3.org/TR/png-3/#11pHYs) (W3C Recommendation, 2025-06-24)                                                                                        |
| colorkey                                            | 8-bit RGB; `color`, `similarity` 0.01–1 (the pinned build's own help says 1e-05–1; the app uses the docs' range), `blend` 0–1. In the pinned n9.0.2-39-g7adfbe40dc LGPL build (`ffmpeg -filters`).                                  | [ffmpeg-filters#colorkey](https://ffmpeg.org/ffmpeg-filters.html#colorkey)                                                                                                           |
| Is an image returned at exactly the size requested? | **Not documented.** In the library, `auto` edits came back 1254×1254 and 1312×1199 (not multiples of 16). Measured in the real-data check; Save for print and keep cope either way.                                                 | –                                                                                                                                                                                    |

### Print sizes

Lengths are whole thousandths of the unit; pixels = round(length × PPI / 25.4 mm or 1 in), half up, in integers. The size asked for is the smallest one the model allows that covers the target with the same shape (the height follows the width, rounded up to 16); too big, the largest one that fits; too small, the smallest one (reduced on save); past 3:1, none. A project's defaults and a style preset can carry one (it rides on the options); it applies only while the size and format are the ones it set.

| Print                                                  | Pixels      | Asked for   | Save for print                 |
| ------------------------------------------------------ | ----------- | ----------- | ------------------------------ |
| Ezra card 69 × 94 mm (63 × 88 trim + 3 mm bleed) @ 600 | 1630 × 2220 | 1632 × 2224 | trims 1 + 1 across, 2 + 2 down |
| The same @ 300                                         | 815 × 1110  | 816 × 1120  | trims 0 + 1 across, 5 + 5 down |
| Shirt 12 × 16 in @ 300                                 | 3600 × 4800 | 2480 × 3312 | enlarges ×1.45                 |
| A4 210 × 297 mm @ 300                                  | 2480 × 3508 | 2416 × 3424 | enlarges ×1.03                 |

### Save for print, guides, colour to transparent

- Exact size: only pHYs is written. A PNG a little over (at most 1% each way): trimmed evenly in pure JS. Anything else: ffmpeg's scale step (Lanczos, the width chosen so the height that follows covers the target; `printScaleArgs`, fixed arguments, its own 40 MP limit; the Conversions panel keeps 4096 px) into the app's temp folder, then trimmed. More than 1% cut: a crop preview and your OK. Without ffmpeg only the trim case.
- The folder: the native dialog each time, starting in the last one used for the first image's project (kept by the main process in `print-folders.json`, not in settings the window can change). Open and Show in folder only for files just saved (by token). Not on the phone.
- Guides: an SVG at the image's own pixel size, laid out like the image. Backgrounds: checkerboard, white, black, a colour.
- `colorkey` step: a checked `#rrggbb` and two whole percentages; outputs with transparency only; in `convert_media` as `transparent_color` and `transparent_tolerance`.

### Templates (from commit ab1a0fd)

`StylePreset.template` (`assetId`, `sendAssetId`, `maskId`, `note`). A save that leaves it out keeps the stored one; only `null` removes it; the editor sends it only when changed there. Checked when saved: the image (not a layer), a copy that's really its copy, a mask painted on one of them; what's stored stays, even while its image is in the Trash. Picking puts exactly those ids in the tray; the existing plan check refuses a mask that doesn't fit the file that goes. With an image to edit already in the tray, picking asks first (review 2): "Replace your image to edit with the template? Your image stays as a reference; its mask is removed." Replace / Cancel (Cancel changes nothing, the preset isn't picked); over another preset's template (review 6): "Replace the current template with this one?", no reference mentioned. Removing the preset or the template removes only the template (nothing is restored); your own item for the template's image becomes the image to edit and stays yours. Never two images to edit. No change to uploads, `planInputs` or `inputs`.

### Keep outside the mask

After the result is saved (it stays whatever happens): composited onto `lineage.sentIds[0]` with `lineage.maskId`; outside (mask alpha 255) the sent pixels, inside the result (bilinear-resized if needed) with a fixed 4 px soft edge inside; the new file decoded again and every outside pixel compared in RGBA. Lineage `keep` and `Asset.kept` (no state on the card). A failure or a skip (not PNG) says why; never retried by itself.

Review 6: Keep is only the card's **Keep outside the mask** button (no switch or setting, nothing on the message, never automatic), and it's independent of the reply: `keepNow(assetId)` never reads or writes a chat's log or a message's status (tested with every `SessionLog` read and write spied). It reads the image records and the exact files that were sent, refuses a SHA-256 mismatch ("The original changed after sending: not kept"; none recorded: "Not recorded"), and saves through the image store (written to a temp file, then moved into the library under a name never in use: a quit leaves none or all of it). Every saved image that went with a mask (a masked edit, its Regenerate) gets the button, on the PC only; `chat:keepInfo` finds its kept version, a lineage child of kind `keep` in the gallery (never a stored card state), so pressing again or after a restart shows it; one in the Trash is never made again ("restore it from there"). One keep at a time across the app (a queue). Orientation from IHDR and eXIf only; every pixel loop yields after 262,144 pixels worked on. Chat mode: a masked edit always uses the app's `edit_image` (OpenAI's built-in image tool never gets a mask), so keep works there the same way.

Real-data check (2026-12-03): the card and the gallery's details say what the check compared with (`KeptRecord.comparedWith`: nothing extra for the file itself, "compared with the PNG copy that was sent" or "compared with the smaller copy that was sent"). "What was sent" on a kept version says "Made on this PC by Keep outside the mask (free, nothing sent)", then shows its model result's own panel (the keep lineage's `sentIds` name the result and the file it was composited onto, not images that went; the lineage is unchanged).

### Changes from the package (14c)

1. Ezra card in mm (69 × 94: 1630 × 2220 @ 600 asked 1632 × 2224; 815 × 1110 @ 300 asked 816 × 1120), not 2.72 × 3.70 in.
2. Shirt and A4: 2480 × 3312 (×1.45) and 2416 × 3424 (×1.03), not the package's 2448 × 3264 (×1.47).
3. The size rules include the 1:3–3:1 shape.
4. Save for print resizes by covering, then trimming (the scale step is width-only).
5. Keep never switches the format (review 3: there's no switch; a result that isn't PNG says "Not kept: the result wasn't PNG").
6. The template is its own field, not a role on a reference.
7. The PNG writer lives in `src/main/edits/png.ts` (node:zlib can't go in `src/shared`).
8. The soft edge is fixed at 4 px; starter print sizes come only from their button.
9. The remembered Save for print folder is kept by the main process, not in settings.
10. The precise-edits line says keep "needs Format → PNG" (the package said "saves PNG").

### Tests (14c)

Unit: `tests/png-pixels.test.ts`, `tests/print-size.test.ts`, `tests/print-save.test.ts`, `tests/colorkey.test.ts`, `tests/templates.test.ts`, `tests/keep-mask.test.ts`; `tests/ffmpeg-real-14c.test.ts` with a real ffmpeg (`STUDIO_FFMPEG`, local only). Browser: `tests/print.browser.test.ts`, `tests/templates.browser.test.ts`, `tests/keep-mask.browser.test.ts`, and colour to transparent in `tests/convert-panel.browser.test.ts`.

### Real-data check (14c; daily cap $1; GPT-6 Luna effort none, GPT Image 2.6 Flare Quality Low)

A test frame made in the app (never your files); the estimate shown first; stop near $0.35 (about $0.25 expected).

0. Direct, print size "Ezra 69 × 94 mm" at 300 PPI: a frame with a flat magenta window. Asked for 816 × 1120: measure the size returned.
1. Save for print: 815 × 1110 at 300 PPI (pHYs 11,811 px/m); Windows shows 69 × 94 mm.
2. At 600 PPI: asked for 1632 × 2224 (measure); saved at 1630 × 2220.
3. A masked edit (Direct), mask over the window, then **Keep outside the mask** on its card: the check passes; Compare both. Pressed again after a restart: the kept version is shown (no second copy).
4. The same from a JPEG copy (made with Convert / Edit): compared with the PNG copy.
5. A template preset (the frame and its window mask) in Chat mode with Luna, then Keep outside the mask: the check passes; Save for print into a picked folder; Open.
6. Colour to transparent on the magenta window (free), and on an image that already has transparent pixels: they stay transparent.
7. Guides and backgrounds on screen (free).
8. The skill-picking cases of the two skills whose body changed (precise-edits and print-and-merch, 1.1), as in the skill-picking check above: cases 3, 7 and 14, and case 1 (print-and-merch is "also OK" there). About $0.03 more.

Test images stay in the library for the cleanup afterwards.

## Code art (1.14.0): the skill-picking cases

`code-art` is auto-included when Create is "Code drawing (SVG)" and never
listed anywhere else (a unit test compares the other chats' requests with the
skill on and off), so cases 1–15 above don't change. New cases, in the 1.14.0
real-data check (Create: Code drawing, nothing pinned):

| #   | Chat model       | Message                                     | Expected                                                                     |
| --- | ---------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| 16  | Claude Haiku 5.5 | Draw a sunny beach with a palm tree.        | `code-art` in use (What was sent), one drawing with named parts, one request |
| 17  | Claude Haiku 5.5 | Make the sun bigger. (after 16)             | `edit_svg`; only the sun changed                                             |
| 18  | GPT-6 Luna       | A bakery logo called "Rise", moving gently. | `code-art` in use, one animated drawing                                      |
| 19  | GPT-6 Luna       | What's the difference between SVG and PNG?  | An answer, no drawing                                                        |
