# Image Studio

A Windows desktop app for making and editing images with your own OpenAI API key, organized like a chat app: projects that hold chats, every image saved to a searchable gallery, and an optional phone companion over Tailscale. It's billed to your OpenAI API account (your monthly API credit), not your ChatGPT plan.

![A chat with an image](docs/screenshots/chat.png)

## Contents

- [What it is](#what-it-is)
- [Install](#install)
- [First run and your API key](#first-run-and-your-api-key)
- [Google Gemini](#google-gemini)
- [Google video](#google-video)
- [Custom endpoints](#custom-endpoints)
- [New models and hiding models](#new-models-and-hiding-models)
- [Chat, Direct and General mode](#chat-direct-and-general-mode)
- [Image skills and "What was sent"](#image-skills-and-what-was-sent)
- [Prompt helper, image roles and presets with images](#prompt-helper-image-roles-and-presets-with-images)
- [Print sizes, Save for print, templates and keeping outside the mask](#print-sizes-save-for-print-templates-and-keeping-outside-the-mask)
- [Batch from spreadsheet](#batch-from-spreadsheet)
- [Edits, masks and references](#edits-masks-and-references)
- [Gallery and files](#gallery-and-files)
- [Your folders (the Files page)](#your-folders-the-files-page)
- [Projects and style presets](#projects-and-style-presets)
- [Costs, credit, budgets and the price table](#costs-credit-budgets-and-the-price-table)
- [Backup and import](#backup-and-import)
- [Phone companion](#phone-companion)
- [ffmpeg, animation and SVG](#ffmpeg-animation-and-svg)
- [Privacy and network](#privacy-and-network)
- [Data folders and the Trash](#data-folders-and-the-trash)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Developing](#developing)
- [License and notices](#license-and-notices)

## What it is

- **Chats that make images.** Talk to a chat model (GPT-6.2 Sol by default) that writes the prompt, makes the image with GPT-Image 2.6 Sunburst (or another image model you pick) and edits the right image when you say "make the sky darker". Or send your exact prompt with Direct mode.
- **Everything is kept.** Each image is saved to your library folder with its prompt, model, options, cost and version history, and shows in the gallery.
- **Spending you can see.** An estimate before each request and its cost after, worked out from the usage OpenAI reports (marked as an estimate or unknown when it can't be; see [Costs](#costs-credit-budgets-and-the-price-table)), your monthly API credit, budgets with warnings and a hard stop, and a daily cap.
- **A plain chat too.** General mode is a text chat with any chat model you have a key for (GPT or Gemini), with no image or video tool; attach images, text files, code, CSVs and PDFs to discuss them.
- **Video with sound.** Short clips from Google's Gemini Omni 1.2 Flash (from 1.2), each with its price shown and your OK first.
- **Free tools on your PC.** Convert and edit animations, videos and stills with ffmpeg: GIF, WebP, APNG, MP4, WebM, captions, watermarks, crops, joins, sound and more.
- **Your phone too.** Chat and browse the gallery from your phone over your own Tailscale tailnet. Keys never leave the PC.

Two providers from 1.1: **OpenAI** and **Google Gemini** (Gemini chat models and the Nano Banana image models), mixed freely: a Gemini chat can make images with GPT-Image, and a GPT chat with Nano Banana. From 1.2, Google video with Gemini Omni 1.2 Flash; from 1.4, custom OpenAI-compatible endpoints you add yourself; more providers after that; see [CLAUDE.md](CLAUDE.md) for the plan and [CHANGELOG.md](CHANGELOG.md) for what each release added.

## Install

Windows 10 or 11. Download from [Releases](https://github.com/Beaulewis1977/image-studio/releases):

- `ImageStudio-Setup-1.0.0.exe`: the installer (for your Windows user only, no admin needed), or
- `ImageStudio-Portable-1.0.0.exe`: one file that runs without installing.

**Check the download.** The release notes list each file's SHA-256. In PowerShell:

```powershell
Get-FileHash .\ImageStudio-Setup-1.0.0.exe -Algorithm SHA256
```

The result must match the release notes exactly. If it doesn't, don't run the file.

**SmartScreen.** The app isn't code-signed, so Windows may show "Windows protected your PC". Click **More info**, check the publisher line says "Unknown publisher" and the file name is the one you downloaded, then click **Run anyway**.

## First run and your API key

The first start shows a three-step setup:

1. Create an API key on [platform.openai.com](https://platform.openai.com/api-keys) (it uses your API billing, not ChatGPT).
2. Paste it in. The app tests it and reads the models your account has.
3. Start a chat.

The key is encrypted with Windows (Electron `safeStorage`), shown masked and never logged. Manage it in **Settings → Providers & accounts**: each provider can have several named keys (one per project, say), one of them in use, and you switch between them there. An optional OpenAI **Admin key** there lets the app read your real spend from OpenAI's Costs API (read-only).

## Google Gemini

- **Add a key** in **Settings → Providers & accounts → Google Gemini**, from [Google AI Studio](https://aistudio.google.com/api-keys). Use a key from a project with billing (the **paid tier**): on the free tier Google uses your prompts and images to improve its products. The app only ever uses API keys, never your Google sign-in or a Google AI subscription.
- **Chat models:** Gemini 4 (Carbon, Argon, Neon, Hydrogen), Gemini 3.8 and 3.6 Flash, and the Flash-Lite models, with their thinking levels in the Chat picker. Only stable models are offered.
- **Image models (Nano Banana):** Nano Banana 3 (from 1.8.3), 2.1, 2 Lite, 2 and Pro, and the original 2.5 (shut down by Google on March 15, 2027). Aspect ratios, resolution (512 px to 4K, as each model allows; Nano Banana 3 also makes 8K, about 67 MP, labelled "8K (upscaled by Google)" because Google makes it with an upscaling step, from 1.10.0) and thinking come from the model; one request per send (variations too), and if Google sends back more than one image, every one is saved. Edits and references work by describing the change (Google's image models take no painted mask). Nano Banana 3 also makes transparent backgrounds (Background → Transparent, with PNG); the others don't. Every image carries Google's SynthID watermark.
- **Nothing is kept at Google** for later turns (`store: false`): the app sends the conversation from its own copy each time, so you can switch between OpenAI and Gemini in the middle of a chat. A reply cut off when the app closes shows Retry.
- **Your Google AI Pro credit:** Google AI Pro includes $10 a month of Gemini API credit, claimed in AI Studio. Turn it on in **Settings → Billing & budget** and enter the balance AI Studio shows; unused credit carries over (each month's grant lasts 12 months), and past it requests use your Prepay balance (billed to your card). Until you set it up, Gemini spend counts as billed to your card and asks first.

## Google video

- **Gemini Omni 1.2 Flash**, with your Gemini key: text-to-video, or image-to-video from up to 6 images (a start image or references). 3–15 s at **360p or 720p**, and from 1.10.1 **1080p** up to 12 s and **4K** up to 4 s (both labelled "upscaled by Google": Google makes them with an upscaling step; about $0.31 and $0.63 for 3 s), 16:9 or 9:16, always with sound. Set the defaults in **Settings → Video & animation → Google video** (5 s, 720p, 16:9 to start). Google's Veo models are gone from the Gemini API, so Omni is the only video model.
- **Make one** in any chat (the chat model's `create_video` tool uses your length, resolution and aspect ratio) or with Direct mode's **Video** switch. It's made in the background, in its own card, while you keep chatting; one clip at a time.
- **It always asks first**, on the PC, with "about $X, at most $Y" (3 s at 360p is about 7 cents). The phone can start a clip and see its price; you OK it on the PC.
- **The video budget:** its own monthly budget, on by default at **$5 with a hard stop**, on top of the Google and overall budgets. Video isn't part of the daily cap; Billing shows "Video today".
- **Saved** to the library and the gallery with its prompt, model, options and cost; it plays with controls (starting muted). Every clip carries Google's SynthID watermark.
- **Nothing is kept at Google** (`store: false`): a clip is one request while the app runs. **If the app closes while a clip is being made, it's lost and may still be charged** (the app asks before quitting). Stop ends a clip in the app, but Google can't cancel it, so it may still be charged.

## Custom endpoints

From 1.4: any **OpenAI-compatible** server you add yourself, such as an aggregator (OpenRouter, Groq, Together…) or a model server on this PC (LM Studio, Ollama…).

- **Add one** in **Settings → Providers & accounts → Custom endpoints**: a name and its base address with the version (e.g. `https://openrouter.ai/api/v1`). HTTPS only, or `http://localhost` for a server on this PC; a built-in provider's address (OpenAI, Gemini) can't be added. Then its key (none needed for a server on this PC), and its models: read its models list (free) or type a model id.
- **For each model**, say what it can do (chat or image; for chat, whether it can use the app's tools to make images and whether it sees images, and its longest reply) and **enter its prices** ($ per 1M input and output tokens, or $ per image). Prices can't be read from the server. A blank price is unknown: **with the daily cap on, it can't be sent** (the cap can't hold an unknown price); with the cap off, every request asks first (and a chat model with a blank price gets no tools). $0 is a price (a server on this PC), and never asks "billed to your card".
- **Chat** (Chat and General mode): replies stream; a model that can use tools makes images with any image model you picked (GPT-Image, Nano Banana or the endpoint's own). **Images:** one new image per send (no edits or references). Text files work; PDFs don't.
- **If the server doesn't report what a reply used**, the most it could have cost (what was held for it) is counted. Turn off "Ask for usage while streaming" for a server that refuses it.
- **Your prompts and images go to that server**, under its own terms (add its terms link in Settings): the pickers label its models "Third-party · added by you".
- **Remove** an endpoint (it asks first): the app stops talking to it at once and deletes its keys; your chats, images and costs keep its name.

## New models and hiding models

From 1.9, the **Model manager** in **Settings → Providers & accounts** (each provider's models list):

- **New chat models.** A chat model OpenAI's or Google's models list has but the app doesn't know yet shows as **New · Price not set** in the Chat picker and Settings. Neither list says which models are chat models, so the app uses a strict name rule (`gpt-<version>` with at most one word; `gemini-<version>-<word>`), never for image or video models (those still come in their own checked releases). Until you enter its prices, every request asks first, on the PC (the phone can't OK it), and with the daily cap on it can't be sent; its requests aren't counted in your budgets, and Billing says how many there were. Enter its prices ($ per 1M input and output tokens, more than $0) beside it, like a custom endpoint's: then it's estimated, capped and counted like any model. It gets only what every model of that API takes: no reasoning effort, PDFs, OpenAI's built-in image tool or pickup after a restart; images only if you tick **Sees images**, and the app's tools (make images) only if you tick **Can use tools** and both prices are entered.
- **Hide** any model in the list: it isn't offered in any picker (the phone's too), and **Unhide** brings it back. A hidden model, or one that isn't available any more (shut down, gone from its provider's list, or from a custom endpoint you removed), is never swapped for another: every model a message uses (chat, image and its SVG author as you saved it, video) is checked when what it may cost is held, so wherever it's still used (your default, a project's, a preset's, a chat's, a queued message, Retry, Regenerate) the estimate and Send say "X is hidden or not available: pick another model", and nothing is sent until you pick another. Regenerate's dialog then offers a picker.

![First run](docs/screenshots/first-run.png)

## Chat, Direct and General mode

- **Chat mode** (the default): the chat model talks with you and decides when to make or edit an image. Replies stream, image previews show while they're made, and the prompt it actually used is one click away ("Prompt used"). If OpenAI refuses GPT-Image 2.6 in the chat's image tool, the reply says so (not charged): pick 2.5 or use Direct mode; it's never swapped for another model (from 1.9.2).
- **Direct mode**: your exact prompt goes to OpenAI's Images API, with no rewriting. **Write the prompt** (from 1.6) can draft it for you first: see [Prompt helper](#prompt-helper-image-roles-and-presets-with-images).
- **General mode** (from 1.3): a text chat with the chat model and no tools at all, so it makes no images or videos and costs only the chat's tokens. Switch modes for any message; Settings → Generation defaults picks the mode for new chats (a project can have its own).
- **Files to discuss** (Chat and General mode): **Attach a file** takes text files (TXT, Markdown, CSV, JSON, HTML, code…) up to 1 MB and PDFs up to 10 MB, 10 a message (drag and drop takes images only). Text goes to the model as text; a PDF goes as the provider's own PDF input (its text and page images). Files go with every later message in the chat, and the estimate counts them each time. Office files aren't taken yet: save them as PDF or CSV. A request with a PDF shows "at most $X": the model's whole input limit and its longest reply.
- **Two pickers in the composer**: **Chat** (the chat model and its reasoning effort) and **Create** (the image model). Options (size, quality, count, format, background, GIF frames) come from what the model can do; defaults from the chat, then the project, then Settings.
- **Keep working while it works.** Messages you send during a reply wait in a queue you can edit, or use **Stop and send now**. Several chats can work at once; the sidebar shows which.
- **Nothing gets lost.** Replies are saved as they stream. If the app closes mid-reply, the reply is kept as "interrupted" with Retry; queued messages wait for you (never sent by themselves); paid background jobs are picked up after a restart and never paid twice (one OpenAI keeps queued for 2 minutes says so on its card; you can keep waiting or press Stop). Quitting waits until images that have come back are saved and counted (from 1.9.2). A reply that stopped, was interrupted or was copied while it was being made says when it may have been charged, and its Retry asks first. In a chat, a request that fails and may have been charged ends the reply, so the chat model can't ask for it again (from 1.9.2).
- **Message actions** (always shown under each message, from 1.7.1): **Copy**, **Edit & resend** (your message back in the box, in a new chat), **Regenerate** (a reply with one image: its estimate first) and **Branch** (a new chat from there, to try something else without losing the original). Tab reaches each one; hover or focus shows what it does. On the phone: Copy, and Branch unless it's read-only.

![The Create picker](docs/screenshots/model-picker.png)

## Image skills and "What was sent"

- **Skills** (from 1.5): expert know-how for kinds of images (exact text, transparent cutouts, precise edits, print and merch, logos, photoreal and product shots, characters and series, infographics, sketches, photo restoration, several images at once, animated GIFs). Twelve are built in; write your own in **Settings → Skills** (the Agent Skills `SKILL.md` format), turn any off, or duplicate one to change it. Skills are text only: they can't change your models, settings or budgets.
- **How a chat uses them** (Chat and General mode; never Direct mode, which sends your exact words): the ones your settings call for are added by themselves (a masked edit, a transparent background, GIF, SVG, two or more attached images), you can pin more for a chat or a project with the **Skills** chip in the composer (at most 4 in full), and in Chat mode the chat model can read any other one with `load_skill` before it makes the image. Skills cost only the few text tokens they add, and the estimate counts them.
- **What was sent**: for any image (its card's ⋯ menu, or the gallery's details), the exact prompt and where it came from, the settings as sent, the images that went in order, the instructions, the skills (and which step each was read in), the files and the cost. **Reuse in Direct** fills the composer with it in Direct mode (nothing is sent until you press Send). Settings → Chat model → **Preview instructions** shows what a new chat would be sent.
- **File names**: type a name in the composer's **Name** box, or let the chat model name its images (following a naming rule in your instructions or a skill) when the app's image tools make them. A project can have its own name pattern (e.g. just `{title}`) and **Use the app's image tools** (needed for names from the chat model; no partial previews). A taken name still gets a number, never an overwrite.

|                                                            |                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| ![Settings → Skills](docs/screenshots/settings-skills.png) | ![What was sent](docs/screenshots/what-was-sent.png) |

## Prompt helper, image roles and presets with images

- **Write the prompt** (from 1.6, Direct mode): type a rough idea, attach images if you like, and press **Write the prompt**. Your chat model writes one image prompt for your Direct settings, as a General-mode message (its estimate shows on the button first; it goes through your limits like any message). The reply is a **Prompt card**: **Use in Direct** puts the prompt in the composer (your images and settings stay as they are), **Edit** puts your request back, **Try again** asks again. A last "Settings:" line (e.g. Background → Transparent) is shown as a suggestion and never applied. Nothing goes to the image model until you press **Send**, with exactly the words in the box; "What was sent" says the helper wrote the prompt.
- **Image uses and notes**: the tray numbers your images (Image 1 is the one to edit). Give a reference a **Use** (style, subject, an item to copy, layout or pose, colours, background) and any image a **Note** ("copy only the hat") from its ⋯ menu; project images can have them too. Chat mode and the helper tell the chat model; in Direct mode, **Add image notes to prompt** adds them to your text where you can see them (no image API has a field for them).
- **Presets with images and skills**: a style preset can attach reference images (with their uses and notes) and pin skills. **Save current as preset…** takes your images; the preset editor adds, removes and describes them. A preset whose image is in the Trash says so and still works.
- **Starter presets**: Settings → Style presets → **Add starter presets** adds Draft, Final, Text-heavy, Cutout and Small edit, fitted to your models (never over a preset of yours).

![Write the prompt and its Prompt card](docs/screenshots/prompt-helper.png)

## Print sizes, Save for print, templates and keeping outside the mask

- **Print sizes** (from 1.7): a size in mm or inches at a PPI (Settings → Library & files → Print sizes; **Add starter print sizes** adds a few). Pick one in the composer's options and the image is made at the smallest size the model allows that covers it with the same shape (a 69 × 94 mm card at 600 PPI is 1630 × 2220 px; it's made at 1632 × 2224). Nothing is added to your prompt. A project or a style preset can set one.
- **Save for print** (an image's ⋯ menu, or the gallery): a PNG at the print's exact pixels with the PPI written in, named after the image, into a folder you pick. Never stretched (a few pixels trimmed, or scaled evenly with ffmpeg), never over a file ("Keep both" or Cancel), location removed, RGB when nothing is transparent (smaller files). **Open** opens it in your default PNG app (e.g. Photoshop).
- **Print guides** in the viewer show the trim, bleed, safe area and corners (on screen only), and **backgrounds** (checkerboard, white, black, a colour) show transparent images on any colour.
- **Colour to transparent** in Convert / Edit turns one flat colour transparent (free, on this PC).
- **Templates**: a style preset can bring a fixed image (a card frame you cleaned in Photoshop, say) as the image to edit, with a saved mask for the part that changes.
- **Keep outside the mask** (a button on a masked edit's result card, PC only, free): a second image keeps every pixel outside the mask exactly as it was sent, checked pixel by pixel ("Checked: 0 pixels changed outside the mask"). The model's own result is kept too. PNG results only; it runs only when you press it.

## Batch from spreadsheet

The **Batch** page (from 1.8) makes one image per row of a CSV with OpenAI's Batch API: half price, finished within 24 hours, every image the same style and size. Nothing goes into your chats, the gallery or the phone.

- **Jobs:** choose a main folder in **Settings → Batch** (not inside the app's data folder or the image library); each job gets its own folder inside it (never an existing one) with `masters\`, `results.csv` and `check-report.csv`.
- **Import CSV** (UTF-8; quotes, commas and line breaks inside quotes are fine) with `recipe_id`, `title`, `visual_description` and `ingredient_names`, mapped to your column names. An import with an empty, duplicate (any case) or unsafe ID is refused and lists the rows; empty lines are ignored and counted. A newer CSV flags recipes whose prompt changed since their image; nothing is sent for them until **Redo selected**. Recipes it leaves out are kept, marked "not in the latest CSV".
- **Style:** a style preset's text. A prompt template with `{title}`, `{visual_description}`, `{ingredient_names}` and `{style}`; the first 3 exact requests are shown before anything is sent. GPT Image 2.5 Sunburst (2026-09-08) by default, or Flare (2.6 isn't available in batch); Low or Medium; 1600 × 1200 JPEG. Fixed after the first chunk.
- **Chunks** of the size you choose (try 20 first): each shows its estimate at batch price and the most it can cost (batch spend is treated as billed to your card: no credit split), and goes only after your OK on the PC: it covers exactly the file that's uploaded (made when the estimate is shown; any change to the job's settings or CSV since asks again, and says what changed). One chunk at a time per job; a recipe is never sent twice, even after a crash or a restart: every recipe of a chunk goes on two permanent sent lists (the app's and the job folder's) before its upload, and Next chunk never picks one. **Cancel** stops it at OpenAI (images already made are still charged). Recipes OpenAI reported as failed or expired go again only with **Retry failed**. If in doubt (a batch that can't be found, a chunk uploaded but never made, a missing result line, or results OpenAI no longer has), recipes show as **Unknown** and go again only with **Send these again** or Redo selected. Every resend (Send these again, Retry failed, Redo selected) warns that its recipes were sent before and may be paid twice; an unknown chunk's most-it-can-cost stays held until you **Resolve** it (once resolved, never held again). A missing or damaged job record stops the job with a clear message. A job always uses the key it was first sent with (by fingerprint: the same key added again resumes it); if that key is removed, the job pauses. Backups never hold batch records.
- **Batch budget** (Settings → Batch, $25 a month, always on and always a hard stop; only the amount changes): it also counts toward your OpenAI and overall budgets, never the daily cap. A chunk over any hard stop isn't sent, and the estimate says which budget stops it. The limits are checked once more right before the batch is made. A chunk counts OpenAI's reported usage, or its whole most-it-can-cost when none is reported; each image's own cost is for information only. The Billing page lists every job's batch spend this month (in the Trash or removed too).
- **Move job to Trash** (from 1.8.1): only a job with nothing open (no chunk at OpenAI or being saved, no hold, nothing being written); otherwise the button says why. The job leaves the Batch page and shows in the app's Trash; nothing in its folder is moved, renamed or deleted, its spending stays counted and its recipes stay on the sent lists. Restore brings it back as it was. Emptying the Trash only takes it off the list: the app keeps its small records and never touches its folder (yours to delete by hand).
- **Results:** each image is saved exactly as OpenAI made it (its content credentials stay valid) as `masters\<recipe_id>.jpg`; the ID is in the file name and `results.csv` only. Never over a file: a taken name sends the image to `clashes\`, and Redo moves the old file into `replaced\<date>\`. `results.csv` is written from the job's record; a `results.csv` or `check-report.csv` of yours there is moved into `replaced\<date>\` first. Optional WebP copies (1200 × 900, quality 86) with the app's ffmpeg. **Run final check** writes `check-report.csv` (missing, wrong size, wrong name, orphans, files left by an interrupted save). A paged view of the results, and **Open folder**.

## Edits, masks and references

- Attach, paste or drag in reference images, or use any image from the chat or gallery.
- **Edit** any image by asking, or **Mask edit**: paint the area that may change (brush, eraser, rectangle, ellipse, adjustable size, invert, undo).
- **Variations**, transparent backgrounds, and markup (draw on the picture to show what you mean).
- **Versions**: every edit records where it came from. The full-size viewer shows the versions as a tree; Compare puts a version beside the one it came from.

|                                                  |                                                      |
| ------------------------------------------------ | ---------------------------------------------------- |
| ![Mask editor](docs/screenshots/mask-editor.png) | ![Viewer with versions](docs/screenshots/viewer.png) |

![Compare](docs/screenshots/compare.png)

## Gallery and files

- A fast grid of every image (tested with 20,000), with a size slider, filters (project, chat, date, model, favorites, tags, size, edits, animated) and search across prompts, names and tags.
- Favorites, ratings, tags and collections; **Compare** 2–4 images side by side or with a swipe divider.
- **Bulk:** select many to tag, add to a collection, export, compare or move to the Trash.
- **Files:** images are saved to your library folder (default `Pictures\Image Studio`) with a name pattern (default `{project}/{date}_{title}_{n}`). Renaming in the app renames the file. A name clash gets a number, never an overwrite.
- **Export** makes copies, with optional metadata (a sidecar JSON or PNG text) and location data removed by default. **Locate…** finds an image whose file was moved (a file outside the library folder is copied in and the original left alone). **Import from library folder…** adds image files you put in the library folder yourself, where they are: nothing is copied, moved or changed.

|                                          |                                                             |
| ---------------------------------------- | ----------------------------------------------------------- |
| ![Gallery](docs/screenshots/gallery.png) | ![An image's details](docs/screenshots/gallery-details.png) |

## Your folders (the Files page)

From 1.11, the **Files** page browses folders on your PC that you approve, read-only, on the PC only (never on the phone). The AI can't use them yet.

- **Approve a folder** in **Settings → File access** (or on the Files page) with the Windows folder picker. Never a whole drive, a network folder (a mapped drive or `\\server\share`), AppData, Windows, Program Files, ProgramData or the app's own data folder (nor a folder that holds one of them), nor a folder inside or around one you approved. Up to 20. Removing a folder asks first and only removes its approval (there's no Undo: add it again with the folder picker); your files stay where they are.
- **Read-only:** the app never writes, renames, moves or deletes anything in them, and never opens a file in another program. **Show in folder** selects a file in Explorer.
- **Browse** a folder as a list or a grid (thumbnails for PNG, JPEG, WebP and GIF, kept in memory only), sort it, and **search names** in it and below. Links, junctions and shortcuts are listed but never followed; key and credential files (`.env`, `id_rsa`, `*.pem`, `.ssh`, `.git`…) are never listed or read, and a file with more than one name (a hard link) isn't read.
- **Preview** the selected file: an image (over 40 MP, a smaller preview), a text file's text, a PDF's size. A file that's probably online-only (OneDrive) isn't read until you click **Load preview**.
- **Attach** from the preview: an image as the image to edit or a reference, a text file or PDF as a file, into the chat in **Attach to** (or a new chat), through the same checks and limits as Attach images and Attach a file. It attaches exactly what the preview showed (a file changed since is read again). Nothing is sent until you press Send. The composer's **From your folders** button opens Files for that chat.
- **The access log** (Settings → File access) lists every approval and removal, preview, attach, Show in folder and refusal, never a file's content. Kept 90 days, at most 10,000 lines. Approved folders and the log are never backed up or reset.

## Projects and style presets

- **Projects** group chats, with a color, icon, description, instructions (style, brand or character notes added to every request), default options and reference images. Drag chats between projects; pin, archive and reorder.
- **Style presets** are saved prompt snippets with options ("Product photo", "Pixel art"), global or per project, picked from **Style** in the composer. From 1.6 they can also attach images and pin skills ([more](#prompt-helper-image-roles-and-presets-with-images)).

|                                            |                                                      |
| ------------------------------------------ | ---------------------------------------------------- |
| ![A project](docs/screenshots/project.png) | ![Style presets](docs/screenshots/style-presets.png) |

## Costs, credit, budgets and the price table

- **Every request** shows an estimate before it's sent and its cost after, per image, message, chat, project, day and month. Chat tokens and images are counted separately. The cost after is worked out from the usage OpenAI reports and the price table; when OpenAI leaves out an image's usage, the app estimates it and marks it **(estimate)**, and a price it doesn't know shows as **unknown**. These are the app's own sums, not OpenAI's bill: for the actual spend, use the Costs API (with the Admin key) or **Match my balance** below.
- **Monthly API credit:** enter your balance and renewal day in **Settings → Billing & budget**. The Billing page shows what's left, spend this period, burn rate and whether it lasts until renewal. With the optional Admin key it reads OpenAI's Costs API; **Match my balance** corrects it to what OpenAI's billing page says.
- **Budgets:** monthly, per provider and overall, with warnings at 75% and 90% and an optional hard stop (pass it with "Send anyway" on the PC only). A per-request threshold asks before anything expensive, and a **daily cap** can't be passed at all: when it blocks a later step of a chat reply, the reply ends there ("Daily cap reached"; raise the cap or continue in a new message) and nothing more is sent (from 1.9.1). Your limits are checked once more as the very last step before every paid request is sent: if you changed one since your OK, nothing is sent ("Your limits changed"; ask again) (from 1.9.1). An OK counts only for the card you gave it on (from 1.10.2): if the card changed before your OK reached it, nothing is sent and the card showing stays ("This card changed …"); an OK when no card is showing (a Retry you cancelled on the phone, say) does nothing; and a newly shown card's OK ignores presses for about 0.7 s, so a double-click's second click doesn't approve the card that replaced the one you clicked. A waiting message's card, and a Retry's, also binds what it would send: the message (which images and files it has, not their bytes: a file you replace meanwhile, with Locate or another program, can go under the old OK), its models and options (a clip's length and resolution), the prices and the app's version. After an edit, a price change or an update, its OK approves nothing: the request is worked out again and the gate decides (a fresh card, "Changed since your OK …", if it needs an OK; otherwise it goes like any message that needs none). A card shows the estimate: with the daily cap on, the app may hold up to the provider's bound (the most it can cost) until the request settles, and estimates may be approximate. In Chat and General mode the chat's own context (replies that finish while it waits, say) may still raise the amount under your OK, so a queued message isn't asked twice. If the spending record can't be read (open in another program, say), nothing that costs money is sent until it can be: the budgets can't be checked, so there's no "Send anyway" (from 1.8.1).
- **Price table** (Settings → Billing & budget): the bundled prices with their check date and sources. You can set your own price per row, but only a higher one counts, so estimates and limits never count less than the bundled price. A price you change while a message waits for your OK means its OK approves nothing: it's worked out again at the new price, and asks again if it needs an OK (from 1.10.2); a request already under way is counted at the prices in effect when it finishes.
- **Large images** (from 1.10.0): an image over 40 megapixels (an 8K one) is saved and exported exactly as it is. Chat cards, the images a message sent, Versions and the phone's image screen always show a still image's smaller preview, never its full file (a large image says so; animations and videos still play from their file), and Compare shows a large one smaller; the viewer shows it full size on the PC. The mask editor and Copy image (PC and phone) refuse it and point to **Show in folder** for a file in your library folder (never an attachment or a layer; it selects the file in Explorer, from where you can open it in another app), and a chat model gets its text line instead of its pixels.
- **Too large to keep** (from 1.9.2): Google's image replies are read as they arrive (from 1.10.0), up to 400 MB; a reply Google made but that's over that limit can't be saved; it says so and is marked "may have been charged" (its Retry asks first), and what was held for it counts toward that day's daily cap only, not the month's totals.

![Billing](docs/screenshots/billing.png)

## Backup and import

**Settings → Data.**

- **Back up** saves one `.zip`: chats, projects, settings, the Trash list and uploads, plus your library images if you tick them (up to about 3.9 GB). Never included: your keys, phone pairings, logs or caches.
- **Import a backup** checks every file in it, then restarts. Your current records are moved to `ImageStudio-before-import-<date>` beside the data folder (nothing is deleted), the backup's records move in, and library images are added (an existing file is never replaced: a different one gets " (restored)"). Your key, phone pairings and ffmpeg stay as they are, and phone access starts off.

## Phone companion

Use Image Studio from your phone over your own [Tailscale](https://tailscale.com) tailnet: **Settings → Phone & remote** walks you through it (Tailscale on the PC and the phone, then a pairing QR code). Off by default.

- **On the phone:** your chats and projects, streaming replies, the queue, the Chat and Create pickers, attached photos, edits, variations and mask editing by touch, the gallery with search and favorites, an image's details, tags, rename and Save to phone, and optional push alerts when something finishes.
- **On the PC only:** keys, settings, budgets, the Trash, export, backup, conversions, and every OK the phone can't give (a budget's hard stop, anything billed to your card; everything while **Confirm on PC** is on, the default). The daily cap can't be passed from anywhere.
- **How it's kept private:** the PC listens on 127.0.0.1 only and `tailscale serve` publishes it to your tailnet (never Funnel, never a router port). Each phone has its own token (only its hash is kept; revoke any time; forgotten after 30 days unused). The phone never gets a key, a file path or your data folder. Read-only mode lets phones look and download only.

|                                                   |                                                   |                                                       |
| ------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| ![Phone: chats](docs/screenshots/phone-chats.png) | ![Phone: a chat](docs/screenshots/phone-chat.png) | ![Phone: gallery](docs/screenshots/phone-gallery.png) |

## ffmpeg, animation and SVG

- **Animated GIFs** from GPT-Image 2.6 Sunburst and Flare: pick GIF as the format, then frames (2–16) and frame length. It may need OpenAI's GIF preview access on your account. Animations play with a Pause button, and start paused when Windows' animation effects are off.
- **SVG** output from GPT-Image 2.6; every SVG is cleaned (no scripts, no links out) when it's saved and shown only as a picture. **Animate…** has the chat model write an animated SVG.
- **Convert / Edit** (an image's menu, the gallery, the viewer): free, on your PC with ffmpeg; the result is always a new image.
  - GIF, animated WebP, APNG, MP4 (H.264, Windows' own encoder), WebM (VP9 or AV1), and still PNG, JPEG, WebP and AVIF;
  - resize, crop, rotate, flip, letterbox; trim, speed, reverse, boomerang, smoothing, fades; brightness, contrast, saturation, black and white, sharpen, blur;
  - captions and watermarks; animations from 2–60 stills, slideshows, joins, grids; frames and contact sheets out of an animation;
  - "fit under N MB", a quick Preview and presets;
  - **sound** (MP4 and WebM): mute, louder or quieter (−30 to +20 dB), or an **audio file** you add as the sound (where it starts, fades, volume; cut or padded to the video's length). A clip keeps its own sound through trim and fade; speed, reverse, boomerang, smoothing, repeats, joins and grids drop it, and the panel says so.
- **Add audio file…** (Convert / Edit → Sound): MP3, WAV, M4A / AAC, Ogg / Opus or FLAC, up to 100 MB and 10 minutes. It's checked by its bytes and read with ffmpeg, then copied into the app's uploads (your file is only read). Audio files show under the gallery's **Uploaded** filter (not in All) and play in the details panel.
- **ffmpeg** is a one-time download you agree to in **Settings → Video & animation** (FFmpeg-Builds' pinned LGPL build from github.com, its size and SHA-256 checked before it's unpacked, never updated by itself), or point the app at your own `ffmpeg.exe`. It runs as a separate program with a fixed list of arguments (never a command line you or the AI wrote) and no network. On Windows "N" editions MP4 needs the Media Feature Pack (WebM still works). Sound uses ffmpeg's own AAC (MP4) and libopus (WebM); **Settings → Video & animation** shows whether your ffmpeg has them.
- OpenAI has no video: it shut down its video API in September 2026. Video comes from Google (see [Google video](#google-video)).

![Convert / Edit](docs/screenshots/convert.png)

## Privacy and network

The app connects only to these hosts, and every request is checked against an allow-list first:

| Host                                                                                                       | When                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `api.openai.com`                                                                                           | Every OpenAI request (chat, images, models, batches and their files, the optional Costs API).                                |
| `generativelanguage.googleapis.com` (`/v1beta` only)                                                       | Every Gemini request (chat, images, video, models), with a Google key in use. Images and videos come back inline.            |
| The HTTPS address OpenAI returns for your own result                                                       | Downloading a generated result, if OpenAI serves it from storage; never with your key.                                       |
| The custom endpoints you add (their base address only)                                                     | Every request to that endpoint, with its key; an image link only on the endpoint's own host, never with your key.            |
| `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`, `push.services.mozilla.com` | Only with phone push alerts on: an encrypted "something finished" alert (no prompt or image) to the address your phone gave. |
| `github.com` and `release-assets.githubusercontent.com`                                                    | Only while the one-time ffmpeg download you agreed to runs.                                                                  |
| `127.0.0.1` / your Tailscale tailnet                                                                       | Only with the phone companion on.                                                                                            |

- No telemetry, no update checks, no other downloads. Redirects are never followed by themselves, and Chromium doesn't look for a proxy or download spelling dictionaries.
- **Keys** are encrypted with Windows, never logged, never sent to the phone, and only ever sent to their own provider. The Admin key is only used for one read-only request (`GET /v1/organization/costs`).
- Your prompts, images and attached files go only to the provider of the model you picked: OpenAI under its [API terms](https://openai.com/policies/), Google under the [Gemini API terms](https://aistudio.google.com/docs/terms), a custom endpoint under its own.
- **Your folders:** the app reads only folders you approved, only when you browse, preview or attach (never by itself, never from the phone). A file goes to a provider only after you attach it and press Send.
- Tests and fixtures mode (`--fixtures`) use local fake OpenAI, Gemini and OpenAI-compatible servers and never call a real API.

## Data folders and the Trash

| What                                                                  | Where                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The app's records, settings, encrypted keys, uploads, logs and caches | `%APPDATA%\ImageStudio\`                                                                           |
| Your images                                                           | the library folder, default `Pictures\Image Studio\` (change it in **Settings → Library & files**) |
| ffmpeg, if downloaded                                                 | inside the app's data folder                                                                       |
| Your approved folders and the file-access log (never backed up)       | `file-access.json` and `file-access-log.ndjson` in the app's data folder                           |

- **Deleting** a chat, project, image, collection, preset or one of your skills moves it to the **Trash**, where you can restore it.
- **Emptying the Trash** or deleting for good always asks first, and shows what will go. The Trash is never emptied by itself unless you turn on "Empty the Trash automatically" in **Settings → Data**.
- The app never deletes anything outside its own folders. Uninstalling leaves your data and library in place.

## Keyboard shortcuts

Press `?` in the app for the full sheet.

| Keys                       | What                                                                  |
| -------------------------- | --------------------------------------------------------------------- |
| `Ctrl+K`                   | Command palette: jump to any chat, project or image, or run an action |
| `Ctrl+N`                   | New chat                                                              |
| `Ctrl+Enter`               | Send (queued while a reply works)                                     |
| `Ctrl+,`                   | Settings                                                              |
| `Ctrl+B`                   | Show / hide the sidebar                                               |
| `Alt+←` / `Alt+→`          | Back / Forward (the mouse's side buttons too)                         |
| `F2`                       | Rename what's focused (in the gallery, the file too)                  |
| `C` / `F` / `E` / `Delete` | Gallery: compare, favorite, export, move to the Trash                 |
| `B` `E` `R` `O` `[` `]`    | Mask editor: brush, eraser, rectangle, ellipse, smaller, bigger       |

![Keyboard shortcuts](docs/screenshots/shortcuts.png)

## Developing

Requires Node 24 (see `.nvmrc`) on Windows 10/11. No native modules, so `npm install` needs no build tools.

```powershell
npm install
npm run dev                 # the app, with your real data (%APPDATA%\ImageStudio)
npm run dev -- --fixtures   # sample data and a fake OpenAI server: nothing real, nothing charged
```

| Command                | What it does                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`        | typecheck, lint, formatting, all tests, build                                                                                                                                                                                                                                                                                   |
| `npm run check:fast`   | typecheck, lint and unit tests (no browser tests): a quick check while working                                                                                                                                                                                                                                                  |
| `npm test`             | unit tests (Vitest) and browser tests (Playwright + Chromium)                                                                                                                                                                                                                                                                   |
| `npm run screenshots`  | builds, then captures `docs/screenshots/` in fixtures mode. Before each shot it searches the page's text (its HTML and typed field values) for this PC's user name, home and checkout paths and real-looking API keys, and stops if it finds one. It doesn't check pixels (canvas or image content), so look over the shots too |
| `npm run notices`      | builds, then writes every bundled package's license into `THIRD_PARTY_NOTICES` (run it after adding or updating a dependency: the build fails while one is missing)                                                                                                                                                             |
| `npm run dist`         | NSIS installer and portable exe in `release/<version>/`                                                                                                                                                                                                                                                                         |
| `npm run perf:gallery` | builds, then measures the gallery on 5,000 fake images in a temp folder (`-- 20000` for more)                                                                                                                                                                                                                                   |
| `npm run perf:chat`    | builds, then measures a long fake chat in a temp folder (`-- 10000` for more)                                                                                                                                                                                                                                                   |

Stack: Electron, TypeScript, electron-vite, React, Tailwind CSS with shadcn/ui (Radix), Vitest and Playwright, electron-builder. [CLAUDE.md](CLAUDE.md) is the build spec and its hard rules; [AGENTS.md](AGENTS.md) has the PR and CI workflow.

Pull requests into `main` that are ready for review run the same checks on GitHub Actions: types, lint and formatting on Linux, and every unit and browser test on Windows in two halves side by side, plus the build and packaging with the asar check, with one "CI result" status for all of them (see [.github/workflows/ci.yml](.github/workflows/ci.yml)). Drafts run nothing, `main` isn't checked again after a merge, and a manual run checks any branch. The checks use the fake OpenAI server only, so they need no secrets and never call a paid API.

## License and notices

Copyright © 2026 Beau Lewis. No open-source license has been chosen yet, so this repository has no `LICENSE` file.

Parts are adapted from the author's [Claude Session Dashboard](https://github.com/Beaulewis1977/claude-session-dashboard) (MIT). Those parts, Electron and every open-source package bundled into the app (its code, styles and the Inter and JetBrains Mono fonts) are listed with their licenses in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES), which is installed with the app as `THIRD_PARTY_NOTICES.txt`. Electron's and Chromium's own license files (`LICENSE.electron.txt`, `LICENSES.chromium.html`) are installed next to it. ffmpeg isn't bundled: it's downloaded only if you agree (LGPL v3 build, with its own license files) or you use your own.
