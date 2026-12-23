# Image Studio

A Windows desktop app for making and editing images (and short videos) with AI, organized like a chat app: projects that hold chats, every image from your chats saved to a searchable gallery, and an optional phone companion over your own Tailscale network. It uses your own API keys for **OpenAI**, **Google Gemini**, **Anthropic (Claude)** and any **OpenAI-compatible** server you add, so you pay the providers directly for what you use, and it shows the cost before it spends anything.

![A chat with an image](docs/screenshots/chat.png)

- **Windows 10 or 11** only. Free and open source ([MIT](LICENSE)).
- **No account, no server, no telemetry.** Everything stays on your PC except what you send to the providers you choose ([privacy](PRIVACY.md)).
- Image Studio is a personal project. It isn't affiliated with or endorsed by OpenAI, Anthropic, Google or Tailscale; their names are trademarks of their owners.

## Why I made this

I'm an OpenAI and Anthropic user, and both now include a monthly API credit with the plans I pay for ($100 a month each: [OpenAI](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) and [Anthropic](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans), checked 2026-12-20). I wanted a way to actually use that credit, so I built Image Studio: one desktop app where I can make and edit every kind of image, chat with the models, make short videos, and even run thousands of images at half price through OpenAI's Batch API from a spreadsheet. It all runs on my own API keys, with budgets and limits so nothing surprises me.

Anyone can use it with their own keys; you don't need a subscription or a credit. It works with OpenAI, Google Gemini, Anthropic (Claude, for chat: Anthropic's API doesn't make images) and OpenAI-compatible servers.

## Contents

- [Why I made this](#why-i-made-this)
- [What it does](#what-it-does)
- [Getting started](#getting-started)
  - [Install](#install)
  - [Add your API keys](#add-your-api-keys)
  - [What it costs](#what-it-costs)
  - [Try it without a key](#try-it-without-a-key)
- [Using Image Studio](#using-image-studio)
  - [Chat, Direct and General mode](#chat-direct-and-general-mode)
  - [Models, providers and the Model manager](#models-providers-and-the-model-manager)
  - [Edits, masks and references](#edits-masks-and-references)
  - [Image skills and "What was sent"](#image-skills-and-what-was-sent)
  - [Prompt helper, image roles and presets with images](#prompt-helper-image-roles-and-presets-with-images)
  - [Print sizes, Save for print, templates and keeping outside the mask](#print-sizes-save-for-print-templates-and-keeping-outside-the-mask)
  - [Google video](#google-video)
  - [Batch from spreadsheet](#batch-from-spreadsheet)
  - [Gallery and files](#gallery-and-files)
  - [Your folders: the Files page and the AI's file tools](#your-folders-the-files-page-and-the-ais-file-tools)
  - [Projects and style presets](#projects-and-style-presets)
  - [Costs, credit, budgets and the price table](#costs-credit-budgets-and-the-price-table)
  - [Backup and import](#backup-and-import)
  - [Phone companion](#phone-companion)
  - [ffmpeg, animation and SVG](#ffmpeg-animation-and-svg)
  - [Data folders and the Trash](#data-folders-and-the-trash)
  - [Keyboard shortcuts](#keyboard-shortcuts)
- [The safety model, in plain words](#the-safety-model-in-plain-words)
- [Developing](#developing)
- [Contributing](#contributing)
- [License and notices](#license-and-notices)
- [Author and support](#author-and-support)

## What it does

- **Chats that make images.** Talk to a chat model (GPT-6.2 Sol by default) that writes the prompt, makes the image with GPT-Image 2.6 Sunburst (or another image model you pick) and edits the right image when you say "make the sky darker". Or send your exact prompt with Direct mode.
- **Mix providers.** A Claude or Gemini chat can make images with GPT-Image, and a GPT chat with Google's Nano Banana models or a model on your own server.
- **Everything is kept.** Each image you make in a chat or Direct mode is saved to your library folder with its prompt, model, options, cost and version history, and shows in a fast, searchable gallery.
- **Spending you can see.** An estimate before each request and its cost after, monthly budgets with warnings and a hard stop, a daily cap, and the API credit that comes with some plans, tracked.
- **A plain chat too.** General mode is a text chat with any chat model you have a key for, with no image or video tool; attach images, text files, code, CSVs and PDFs to discuss them.
- **Video with sound.** Short clips from Google's Gemini Omni 1.2 Flash, each with its price shown and your OK first.
- **Your folders, read-only.** Browse folders you approve, attach from them, and (from 1.12) let a chat model read them: you see exactly what would be sent and press Send first.
- **Batch.** One image per row of a spreadsheet, through OpenAI's Batch API.
- **Free tools on your PC.** Convert and edit animations, videos and stills with ffmpeg: GIF, WebP, APNG, MP4, WebM, captions, watermarks, crops, joins, sound and more.
- **Your phone too.** Chat and browse the gallery from your phone over your own Tailscale tailnet. Keys never leave the PC.

![The home screen](docs/screenshots/home.png)

[CHANGELOG.md](CHANGELOG.md) lists what each release added; [CLAUDE.md](CLAUDE.md) is the build spec, with the plan for what comes next.

## Getting started

### Install

1. Download the latest release from [Releases](https://github.com/Beaulewis1977/image-studio/releases/latest):
   - `ImageStudio-Setup-<version>.exe`: the installer (for your Windows user only, no admin needed), or
   - `ImageStudio-Portable-<version>.exe`: one file that runs without installing.
2. **Check the download.** The release notes list each file's SHA-256. In PowerShell:

   ```powershell
   Get-FileHash .\ImageStudio-Setup-<version>.exe -Algorithm SHA256
   ```

   The result must match the release notes exactly. If it doesn't, don't run the file.

3. **SmartScreen.** The app isn't code-signed, so Windows may show "Windows protected your PC". Click **More info**, check that the publisher says "Unknown publisher" and the file name is the one you downloaded, then click **Run anyway**.

The first start shows a three-step setup: add a key, the app tests it and reads the models your account has, then start a chat.

![First run](docs/screenshots/first-run.png)

### Add your API keys

Keys go in **Settings → Providers & accounts**. Each provider can have several named keys (one per project, say), one of them in use. Keys are encrypted with Windows, shown masked, never logged and only ever sent to their own provider ([how](SECURITY.md#how-keys-and-data-are-handled)).

- **OpenAI:** create a key on [platform.openai.com](https://platform.openai.com/api-keys). It uses your API billing, not a ChatGPT subscription. An optional OpenAI **Admin key** lets the app read your real spend from OpenAI's Costs API (read-only).
- **Google Gemini:** create a key in [Google AI Studio](https://aistudio.google.com/api-keys), from a project with billing (the **paid tier**). On the free tier Google uses what you send to improve its products and people may read it, except in the European Economic Area, Switzerland and the UK, where the paid tier's data rules apply to unpaid use too ([Gemini API terms](https://aistudio.google.com/docs/terms), checked 2026-12-19). The app only ever uses API keys, never your Google sign-in or a Google subscription.
- **Anthropic (Claude):** create a key in the [Claude Console](https://platform.claude.com/keys/api-keys) with its scope set to **one workspace** (a workspace of its own with a spend limit is best). A Claude Max, Ultra or Team plan includes a monthly API credit, which you claim on claude.ai under Settings → Billing and link to one Console organization; you can't change that organization yourself later ([API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers), checked 2026-12-22).
- **Custom endpoints:** any OpenAI-compatible server, such as an aggregator or a model server on this PC (LM Studio, Ollama…): a name, its base address, its key (none needed on this PC) and the prices you enter. See [Models, providers and the Model manager](#models-providers-and-the-model-manager).

![Settings → Providers & accounts](docs/screenshots/settings-account.png)

### What it costs

The app itself is free. Each request is billed by its provider to your account, at that provider's prices. The app shows an estimate before every paid request and its cost after, from the usage the provider reports and the app's bundled price table (dated, with its sources, in **Settings → Billing & budget → Price table**). Prices change: the links below are the place to check. Figures here were checked on 2026-12-19.

**OpenAI** ([pricing](https://developers.openai.com/api/docs/pricing), checked 2026-12-19):

- **Chat:** GPT-6.2 Sol (the default) is $2 per 1M input tokens and $10 per 1M output tokens ($0.10 cached input); GPT-6.2 Astra is $8 and $40. Above 272,000 input tokens in one request, higher "long" rates apply to the whole request.
- **Images:** GPT-Image 2.6 Sunburst and Flare and GPT-Image 2.5 Sunburst are $30 per 1M image output tokens, $8 per 1M image input tokens and $5 per 1M text input tokens. OpenAI doesn't publish a fixed price per image for these models: how many tokens an image takes depends on the model, size and quality ([calculating costs](https://developers.openai.com/api/docs/guides/image-generation#calculating-costs), checked 2026-12-19). The app shows its estimate first.
- **Batch API:** half the standard rates ([pricing](https://developers.openai.com/api/docs/pricing), checked 2026-12-19).
- **API credit with a ChatGPT plan:** an eligible ChatGPT Pro subscription includes $100, $200 or $500 of API credit a month (by Pro tier), and Business plans $20 per paid Standard seat or $100 per paid Premium seat (pooled, at most $500 a month); Plus, Go, Free, Enterprise and Edu don't include it. To be eligible, the subscription must be active, paid and at least seven days old (no free trials or complimentary plans), and you must own both it and the API organization you link it to, signed in with the same email. Unused credit expires at the end of each billing period, and the first one is prorated; Business workspaces that pay a year up front get the year's grant at once, expiring at the end of that year. It covers the Responses API, the Images API and the built-in tools; Codex through API keys isn't covered, and the pages don't mention the Batch API. When it runs out, requests fail unless you have paid API credits ([ChatGPT API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) and [OpenAI Help](https://help.openai.com/en/articles/20001626), checked 2026-12-19).

**Google** ([pricing](https://aistudio.google.com/docs/pricing), checked 2026-12-19):

- **Chat:** Gemini 4 Neon is $3 per 1M input tokens and $15 per 1M output tokens; Gemini 4 Hydrogen $1.50 and $7.50; Gemini 3.8 Flash $0.75 and $3.75 through December 31, 2026, then $1.50 and $7.50 from January 1, 2027.
- **Images:** Nano Banana 3 is $0.0336 per 1K image, $0.0504 per 2K, $0.113 per 4K and $0.3402 per 8K; Nano Banana 2.1 is the same up to 4K ([Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3), checked 2026-12-19).
- **Video:** Gemini Omni 1.2 Flash is $0.023 a second at 360p, about $0.07 a second at 720p, and $0.104 and $0.209 a second at 1080p and 4K (both made with upsampling) ([Gemini Omni Flash](https://aistudio.google.com/docs/models/gemini-omni-flash), checked 2026-12-19). A 5-second 720p clip is about $0.35.
- **Paid tier:** you link a billing account and prepay (usually at least $5); new accounts start on Prepay, and API keys stop working at a $0 balance ([billing](https://aistudio.google.com/docs/billing), checked 2026-12-19).
- **Google AI Pro credit:** Google AI Pro includes $10 a month of Google Developer Program credit for the Gemini API, claimed in AI Studio ("Claim monthly credits"); each month's grant lasts 12 months, it works only with paid API keys, and on Prepay only while your paid balance is above $0 ([Google AI plans](https://aistudio.google.com/docs/google-ai-plans), checked 2026-12-19).

**Anthropic** ([pricing](https://platform.claude.com/docs/en/about-claude/pricing), checked 2026-12-22; chat only):

- **Per 1M input / output tokens:** Claude Fable 5.2 $8 / $40, Opus 5.6 $4 / $20, Sonnet 5.6 $2 / $10, Haiku 5.5 $0.10 / $0.50 (a prompt over 100,000 tokens: $0.50 / $2.50). Claude's thinking is billed as output.
- **Prompt caching** is asked for on every Claude request: a prompt long enough to be cached (at least 512 to 4,096 tokens, depending on the model; a shorter one isn't cached and costs the normal input price) is written at 1.25 times the input price, and a reply's next step or a quick follow-up reads it for 2.5 to 10% of the input price. The cache lasts at least 5 minutes from its last use ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), checked 2026-12-22). Estimates never assume a hit.
- **The monthly API credit** of a Claude plan ($100 on Max, $200 on Ultra, up to $500 pooled on Team) ends with each billing cycle and doesn't roll over. Anthropic has no API for the balance: enter it in **Settings → Billing & budget**.

**Custom endpoints:** prices can't be read from the server, so you enter them. A blank price is unknown: every request asks first, and with the daily cap on it can't be sent.

**Keep it in check:** in **Settings → Billing & budget**, set a monthly budget per provider and overall (warnings at 75% and 90%, an optional hard stop), a daily cap that can't be passed, and the amount above which every request asks first. The daily cap doesn't count video or Batch: they have their own monthly budgets (on by default: $5 for video, $25 for Batch, both hard stops). If your plan includes an API credit, enter its balance and renewal day to see what's left and whether it lasts. See [Costs, credit, budgets and the price table](#costs-credit-budgets-and-the-price-table).

### Try it without a key

Fixtures mode runs the app on sample data with local fake OpenAI, Gemini, Claude and OpenAI-compatible servers: nothing real, nothing charged. From a clone (see [Developing](#developing)):

```powershell
npm install
npm run dev -- --fixtures
```

The screenshots in this README are from fixtures mode.

## Using Image Studio

### Chat, Direct and General mode

- **Chat mode** (the default): the chat model talks with you and decides when to make or edit an image. Replies stream, image previews show while they're made, and the prompt it actually used is one click away ("Prompt used"). If OpenAI refuses GPT-Image 2.6 in the chat's image tool, that request ends without an image and the reply says so: pick 2.5 or use Direct mode; it's never swapped for another model.
- **Direct mode**: your exact prompt goes to the image model, with no rewriting. **Write the prompt** can draft it for you first: see [Prompt helper](#prompt-helper-image-roles-and-presets-with-images).
- **General mode**: a text chat with the chat model and no image or video tools, so it makes no images or videos and costs only the chat's tokens (on the PC, from 1.12, it can also use the file tools in folders where you turned on **The AI may read**). Switch modes for any message; **Settings → Generation defaults** picks the mode for new chats (a project can have its own).
- **Files to discuss** (Chat and General mode): **Attach a file** takes text files (TXT, Markdown, CSV, JSON, HTML, code…) up to 1 MB and PDFs up to 10 MB, 10 a message (drag and drop takes images only). Text goes to the model as text; a PDF goes as the provider's own PDF input. Files go with every later message in the chat, and the estimate counts them each time. Office files aren't taken: save them as PDF or CSV. A request with a PDF shows "at most $X": the model's whole input limit and its longest reply.
- **Two pickers in the composer**: **Chat** (the chat model and its reasoning effort) and **Create** (the image and video models). Options (size, quality, count, format, background, GIF frames) come from what the model can do; defaults from the chat, then the project, then Settings.
- **Keep working while it works.** Messages you send during a reply wait in a queue you can edit, or use **Stop and send now**. Several chats can work at once; the sidebar shows which.
- **Nothing gets lost.** Replies are saved as they stream. If the app closes mid-reply, the reply is kept as "interrupted" with Retry; queued messages wait for you (never sent by themselves); paid background jobs are picked up after a restart and never paid twice. Quitting waits until images that have come back are saved and counted. A reply that stopped, was interrupted or was copied while it was being made says when it may have been charged, and its Retry asks first. In a chat, a request that fails and may have been charged ends the reply, so the chat model can't ask for it again.
- **Message actions** under each message: **Copy**, **Edit & resend** (your message back in the box, in a new chat), **Regenerate** (a reply with one image: its estimate first) and **Branch** (a new chat from there, to try something else without losing the original).

![The Create picker](docs/screenshots/model-picker.png)

### Models, providers and the Model manager

- **OpenAI**: the GPT chat models and GPT-Image (2.6 Sunburst by default; Flare for speed; the 2.5 versions).
- **Google Gemini**: Gemini 4 (Carbon, Argon, Neon, Hydrogen), Gemini 3.8 and 3.6 Flash and the Flash-Lite models, with their thinking levels in the Chat picker; the Nano Banana image models (3, 2.1, 2 Lite, 2, Pro and the original 2.5, which Google shuts down on March 15, 2027); Gemini Omni 1.2 Flash for video. Resolution goes from 512 px to 4K as each model allows; Nano Banana 3 also makes 8K (about 67 MP), labelled "8K (upscaled by Google)". Edits and references work by describing the change (Google's image models take no painted mask); Nano Banana 3 also makes transparent backgrounds. Every Google image and video carries Google's invisible SynthID watermark. Nothing is kept at Google for later turns (`store: false`): the app sends the conversation from its own copy each time, so you can switch providers in the middle of a chat.
- **Anthropic** (from 1.13, chat only): Claude Fable, Opus, Sonnet and Haiku, with their effort levels in the Chat picker. In General mode they chat and read your images, text files and PDFs; in Chat mode they make and edit images and videos with the models you pick, read skills, and use the file tools with their cards. Claude has its own limits for a picture (10 MB as it's sent, about 7.5 MB as a file, and 8,000 pixels a side): an earlier picture in the chat, or one a tool made, goes as a line of text when it's over them; one you attach to the message stops it before anything is sent; and one the AI asks to read from your folders is refused on its card.
- **Custom endpoints**: add one in **Settings → Providers & accounts → Custom endpoints** with a name and its base address with the version (e.g. `https://openrouter.ai/api/v1`). HTTPS only, or `http://localhost` for a server on this PC; a built-in provider's address can't be added. Read its models list (the app asks the server for it and counts no cost) or type a model id, then say what each model can do (chat or image; for chat, whether it can use the app's tools to make images and whether it sees images, and its longest reply) and enter its prices ($ per 1M input and output tokens, or $ per image). Chat replies stream; images are one new image per send (no edits or references); text files work, PDFs don't. If the server doesn't report what a reply used, the most it could have cost is counted. Your prompts and images go to that server under its own terms (add its terms link), and the pickers label its models "Third-party · added by you". Removing an endpoint (it asks first) stops all traffic to it and deletes its keys; your chats, images and costs keep its name.
- **The Model manager** (each provider's models list in Settings): a chat model OpenAI's or Google's list has but the app doesn't know yet shows as **New · Price not set**, found by a strict name rule (never image or video models, which come in their own checked releases). Until you enter its prices, every request asks first, on the PC, and with the daily cap on it can't be sent. **Hide** any model to take it out of every picker (the phone's too). A hidden or unavailable model is never swapped for another: wherever it's still used, the estimate and Send say "X is hidden or not available: pick another model".

|                                                                         |                                                            |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Settings → Custom endpoints](docs/screenshots/settings-endpoints.png) | ![The Model manager](docs/screenshots/settings-models.png) |

### Edits, masks and references

- Attach, paste or drag in reference images, or use any image from the chat or gallery.
- **Edit** any image by asking, or **Mask edit**: paint the area that may change (brush, eraser, rectangle, ellipse, adjustable size, invert, undo).
- **Variations**, transparent backgrounds, and markup (draw on the picture to show what you mean).
- **Versions**: every edit records where it came from. The full-size viewer shows the versions as a tree; Compare puts a version beside the one it came from.

|                                                  |                                                      |
| ------------------------------------------------ | ---------------------------------------------------- |
| ![Mask editor](docs/screenshots/mask-editor.png) | ![Viewer with versions](docs/screenshots/viewer.png) |

![Compare](docs/screenshots/compare.png)

### Image skills and "What was sent"

- **Skills**: expert know-how for kinds of images (exact text, transparent cutouts, precise edits, print and merch, logos, photoreal and product shots, characters and series, infographics, sketches, photo restoration, several images at once, animated GIFs). Twelve are built in; write your own in **Settings → Skills** (the Agent Skills `SKILL.md` format), turn any off, or duplicate one to change it. Skills are text only: they can't change your models, settings or budgets.
- **How a chat uses them** (Chat and General mode; never Direct mode, which sends your exact words): the ones your settings call for are added by themselves (a masked edit, a transparent background, GIF, SVG, two or more attached images), you can pin more for a chat or a project with the **Skills** chip (at most 4 in full), and in Chat mode the chat model can read any other one with `load_skill` before it makes the image. Skills cost only the few text tokens they add, and the estimate counts them.
- **What was sent**: for any image (its card's ⋯ menu, or the gallery's details), the exact prompt and where it came from, the settings as sent, the images that went in order, the instructions, the skills, the files and the cost. **Reuse in Direct** fills the composer with it in Direct mode (nothing is sent until you press Send). **Settings → Chat model → Preview instructions** shows what a new chat would be sent.
- **File names**: type a name in the composer's **Name** box, or let the chat model name its images (following a naming rule in your instructions or a skill) when the app's image tools make them. A project can have its own name pattern and **Use the app's image tools**. A taken name gets a number, never an overwrite.

|                                                            |                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| ![Settings → Skills](docs/screenshots/settings-skills.png) | ![What was sent](docs/screenshots/what-was-sent.png) |

### Prompt helper, image roles and presets with images

- **Write the prompt** (Direct mode): type a rough idea, attach images if you like, and press **Write the prompt**. Your chat model writes one image prompt for your Direct settings, as a General-mode message (its estimate shows on the button first). The reply is a **Prompt card**: **Use in Direct** puts the prompt in the composer, **Edit** puts your request back, **Try again** asks again. A last "Settings:" line is shown as a suggestion and never applied. Nothing goes to the image model until you press **Send**, with exactly the words in the box.
- **Image uses and notes**: the tray numbers your images (Image 1 is the one to edit). Give a reference a **Use** (style, subject, an item to copy, layout or pose, colours, background) and any image a **Note** ("copy only the hat"); project images can have them too. Chat mode and the helper tell the chat model; in Direct mode, **Add image notes to prompt** adds them to your text where you can see them (no image API has a field for them).
- **Presets with images and skills**: a style preset can attach reference images (with their uses and notes) and pin skills. A preset whose image is in the Trash says so and still works.
- **Starter presets**: **Settings → Style presets → Add starter presets** adds Draft, Final, Text-heavy, Cutout and Small edit, fitted to your models (never over a preset of yours).

![Write the prompt and its Prompt card](docs/screenshots/prompt-helper.png)

### Print sizes, Save for print, templates and keeping outside the mask

- **Print sizes**: a size in mm or inches at a PPI (**Settings → Library & files → Print sizes**; **Add starter print sizes** adds a few). Pick one in the composer's options and the image is made at the smallest size the model allows that covers it with the same shape (a 69 × 94 mm card at 600 PPI is 1630 × 2220 px; it's made at 1632 × 2224). Nothing is added to your prompt. A project or a style preset can set one. GPT-Image 2.5 and 2.6 only.
- **Save for print** (an image's ⋯ menu, or the gallery): a PNG at the print's exact pixels with the PPI written in, named after the image, into a folder you pick. Never stretched (a few pixels trimmed, or scaled evenly with ffmpeg), never over a file, location removed, RGB when nothing is transparent.
- **Print guides** in the viewer show the trim, bleed, safe area and corners (on screen only), and **backgrounds** (checkerboard, white, black, a colour) show transparent images on any colour.
- **Colour to transparent** in Convert / Edit turns one flat colour transparent (free, on this PC).
- **Templates**: a style preset can bring a fixed image (a card frame, say) as the image to edit, with a saved mask for the part that changes.
- **Keep outside the mask** (a button on a masked edit's result card, PC only, free): a second image keeps every pixel outside the mask exactly as it was sent, checked pixel by pixel ("Checked: 0 pixels changed outside the mask"). PNG results only; it runs only when you press it.

![Print guides in the viewer](docs/screenshots/print-guides.png)

### Google video

- **Gemini Omni 1.2 Flash**, with your Gemini key: text-to-video, or image-to-video from up to 6 images (a start image or references). 3–15 s at 360p or 720p, 1080p up to 12 s and 4K up to 4 s (both labelled "upscaled by Google"), 16:9 or 9:16, always with sound. Set the defaults in **Settings → Video & animation → Google video** (5 s, 720p, 16:9 to start). Google's Veo models are gone from the Gemini API, so Omni is the only video model. Prices: [What it costs](#what-it-costs).
- **Make one** in any chat (the chat model's `create_video` tool uses your length, resolution and aspect ratio) or with Direct mode's **Video** switch. It's made in the background, in its own card, while you keep chatting; one clip at a time.
- **It always asks first**, on the PC, with "about $X, at most $Y". The phone can start a clip and see its price; you OK it on the PC.
- **The video budget:** its own monthly budget, on by default at $5 with a hard stop, on top of the Google and overall budgets. Video isn't part of the daily cap.
- **Saved** to the library and the gallery with its prompt, model, options and cost.
- **Not stored at Google for later** (`store: false`), though Google's abuse-monitoring logs keep prompts and responses for a limited time ([privacy](PRIVACY.md#google-gemini-api)): a clip is one request while the app runs. If the app closes while a clip is being made, it's lost and may still be charged (the app asks before quitting). Stop ends a clip in the app, but Google can't cancel it, so it may still be charged.

![The Create picker's Video tab](docs/screenshots/video-picker.png)

### Batch from spreadsheet

The **Batch** page makes one image per row of a CSV with OpenAI's [Batch API](https://developers.openai.com/api/docs/guides/batch): half price ([pricing](https://developers.openai.com/api/docs/pricing), checked 2026-12-19), within a 24-hour window (rows not done by then expire), every image the same style and size. Nothing goes into your chats, the gallery or the phone.

- **Jobs:** choose a main folder in **Settings → Batch**; each job gets its own new folder inside it with `masters\`, `results.csv` and `check-report.csv`.
- **Import CSV** (UTF-8) with `recipe_id`, `title`, `visual_description` and `ingredient_names`, mapped to your own column names. An import with an empty, duplicate or unsafe ID is refused and lists the rows. A newer CSV flags rows whose prompt changed since their image; nothing is sent for them until **Redo selected**.
- **Style:** a style preset's text and a prompt template; the first 3 exact requests are shown before anything is sent. GPT-Image 2.5 Sunburst by default, or Flare (2.6 isn't available in batch); Low or Medium; 1600 × 1200 JPEG. Fixed after the first chunk.
- **Chunks** of the size you choose (try 20 first): each shows its estimate at batch price and the most it can cost, and goes only after your OK on the PC, for exactly the file that's uploaded. A row is never sent twice, even after a crash: every row of a chunk goes on two permanent sent lists before its upload. Failed or expired rows go again only with **Retry failed**; rows in doubt show as **Unknown** and go again only when you say so, with a warning that they may be paid twice.
- **Batch budget** (**Settings → Batch**, $25 a month, always on and always a hard stop): it also counts toward your OpenAI and overall budgets, never the daily cap.
- **Results:** each image is saved exactly as OpenAI made it (its content credentials stay valid) as `masters\<id>.jpg`. Never over a file. Optional WebP copies with the app's ffmpeg. **Run final check** writes `check-report.csv`. **Move job to Trash** takes a job off the page without touching its folder.

![The Batch page](docs/screenshots/batch.png)

### Gallery and files

- A fast grid of every image (tested with 20,000), with a size slider, filters (project, chat, date, provider, model, favorites, tags, size, edits, animated) and search across prompts, names and tags.
- Favorites, ratings, tags and collections; **Compare** 2–4 images side by side or with a swipe divider.
- **Bulk:** select many to tag, add to a collection, export, compare or move to the Trash.
- **Files:** images are saved to your library folder (default `Pictures\Image Studio`) with a name pattern (default `{project}/{date}_{title}_{n}`). Renaming in the app renames the file. A name clash gets a number, never an overwrite.
- **Export** makes copies, with optional metadata (a sidecar JSON or PNG text) and location data removed by default. **Locate…** finds an image whose file was moved. **Import from library folder…** adds image files you put there yourself, where they are.
- **Large images** (over 40 megapixels, like an 8K one) are saved and exported exactly as they are; cards, Versions and the phone show a smaller preview, and the viewer shows them full size on the PC.

|                                          |                                                             |
| ---------------------------------------- | ----------------------------------------------------------- |
| ![Gallery](docs/screenshots/gallery.png) | ![An image's details](docs/screenshots/gallery-details.png) |

### Your folders: the Files page and the AI's file tools

From 1.11, the **Files** page browses folders on your PC that you approve, read-only, on the PC only (never on the phone). From 1.12, a chat model can read them too, but only folders you allow and only after you see what would be sent.

- **Approve a folder** in **Settings → File access** (or on the Files page) with the Windows folder picker. Never a whole drive, a network folder, AppData, Windows, Program Files, ProgramData or the app's own data folder (nor a folder that holds one of them), nor a folder inside or around one you approved. Up to 20. Removing a folder only removes its approval; your files stay where they are.
- **Read-only:** the app never writes, renames, moves or deletes anything in them, and never opens a file in another program. Links, junctions and shortcuts are listed but never followed; key and credential files (`.env`, `id_rsa`, `*.pem`, `.ssh`, `.git`…) are never listed or read.
- **Browse, preview and attach:** a list or a grid with thumbnails, sort and search by name; preview an image, a text file or a PDF's size; attach an image as the image to edit or a reference, or a text file or PDF as a file, into the chat in **Attach to**. It attaches exactly what the preview showed. The composer's **From your folders** button opens Files for that chat.
- **The AI may read** (from 1.12, off by default for every folder): in Chat and General mode on the PC, the chat model can list a folder, search names and read a text file (in pieces of 50,000 characters) or, for OpenAI, Gemini and Claude models, a PNG, JPEG or WebP image. **Every read shows a file card** with exactly what would be sent, where it goes and a line on how long that provider keeps it (see [PRIVACY.md](PRIVACY.md)); the app reads the file on the PC to show it. **Send** (on the PC only) sends exactly that, **Cancel** sends nothing from it and stops the file tools for the rest of the reply. While the tools are offered, the chat model's instructions name the folders it may read. Never PDFs or OneDrive folders. A file that looks online-only (over 4 KB with nothing on the disk) is refused, but a small online-only file of another cloud app (Google Drive, Dropbox…) can look like one on the disk, and reading it makes that app download it: keep **The AI may read** off for a folder another cloud app syncs. What a file says is treated as data, never as instructions. What you sent goes in that reply's requests only; later messages get a line naming what was read or cancelled (names and search words), never its content. At most 20 file requests, 200,000 characters and 4 images per reply.
- **The access log** (**Settings → File access**) lists every approval, preview, attach, Show in folder, AI read and refusal, never a file's content. Approved folders and the log are never backed up or sent to the phone.

|                                               |                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------- |
| ![The Files page](docs/screenshots/files.png) | ![Settings → File access](docs/screenshots/settings-file-access.png) |

![A file card waiting for Send](docs/screenshots/file-card.png)

### Projects and style presets

- **Projects** group chats, with a color, icon, description, instructions (style, brand or character notes added to every request), default options and reference images. Drag chats between projects; pin, archive and reorder.
- **Style presets** are saved prompt snippets with options ("Product photo", "Pixel art"), global or per project, picked from **Style** in the composer. They can also attach images and pin skills ([more](#prompt-helper-image-roles-and-presets-with-images)).

|                                            |                                                      |
| ------------------------------------------ | ---------------------------------------------------- |
| ![A project](docs/screenshots/project.png) | ![Style presets](docs/screenshots/style-presets.png) |

### Costs, credit, budgets and the price table

- **Every request** shows an estimate before it's sent and its cost after, per image, message, chat, project, day and month, per provider and in total. Chat tokens, images and video are counted separately. The cost after comes from the usage the provider reports and the price table; when a provider leaves out an image's usage, the app estimates it and marks it **(estimate)**, and a price it doesn't know shows as **unknown**. These are the app's own sums, not the provider's bill.
- **Monthly API credit:** if your plan includes one (see [What it costs](#what-it-costs)), enter its balance and renewal day in **Settings → Billing & budget**. The Billing page shows what's left, spend this period, burn rate and whether it lasts until renewal. With the optional OpenAI Admin key it reads OpenAI's Costs API; **Match my balance** corrects it to what OpenAI's billing page says. The app can't read Google's balance: enter what AI Studio's Billing page shows. **Billed to card** is the app's own reckoning from what you enter there, and it asks first: for Google or a custom endpoint with no credit set up, and for spend past or outside a credit when you've said you have paid credits (OpenAI) or a Prepay balance (Google) to fall back on. With no OpenAI credit set up it doesn't ask for that reason, and with no paid fallback it only shows a note. Turning paid fallback off only changes how the app counts and labels spend: the provider may still charge your card past the credit if your account allows it (purchased API credits or Auto Recharge at OpenAI, a Prepay balance at Google; [OpenAI's credit rules](https://developers.openai.com/api/docs/guides/chatgpt-api-credits#when-your-free-credits-run-out), checked 2026-12-19).
- **Budgets:** monthly, per provider and overall, with warnings at 75% and 90% and an optional hard stop (pass it with "Send anyway" on the PC only). A per-request threshold asks before anything expensive, and a **daily cap** (everything but video and Batch) can't be passed at all. Your limits are checked once more as the very last step before every paid request: if you changed one since your OK, nothing is sent ("Your limits changed"). An OK counts only for the card you gave it on, and a card's OK covers the request it was worked out for: after an edit, a price change or an update, it's worked out again. If the spending record can't be read, nothing that costs money is sent until it can be.
- **Price table** (**Settings → Billing & budget**): the bundled prices with their check date and sources. You can set your own price per row, but only a higher one counts, so estimates and limits never count less than the bundled price.

|                                          |                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------- |
| ![Billing](docs/screenshots/billing.png) | ![Settings → Billing & budget](docs/screenshots/settings-billing.png) |

### Backup and import

**Settings → Data.**

- **Back up** saves one `.zip`: chats, projects, settings, the Trash list and uploads, plus your library images if you tick them (up to about 3.9 GB). Never included: your keys, phone pairings, logs, caches, approved folders, the file-access log or batch records.
- **Import a backup** checks every file in it, then restarts. Your current records are moved aside (nothing is deleted), the backup's records move in, and library images are added (an existing file is never replaced). Your keys, phone pairings and ffmpeg stay as they are, and phone access starts off.

### Phone companion

Use Image Studio from your phone over your own [Tailscale](https://tailscale.com) tailnet: **Settings → Phone & remote** walks you through it (Tailscale on the PC and the phone, then a pairing QR code). Off by default.

- **On the phone:** your chats and projects, streaming replies, the queue, the Chat and Create pickers, attached photos, edits, variations and mask editing by touch, the gallery with search and favorites, an image's details, tags, rename and Save to phone, and optional push alerts when something finishes.
- **On the PC only:** keys, settings, budgets, the Trash, export, backup, conversions, your folders and every OK the phone can't give (a budget's hard stop, anything billed to your card, a video, a file card's Send; everything while **Confirm on PC** is on, the default). The daily cap can't be passed from anywhere.
- **How it's kept private:** the PC listens on 127.0.0.1 only and `tailscale serve` publishes it to your tailnet (never Funnel, never a router port). Each phone has its own token (the PC keeps only its hash, the phone keeps the token in its browser storage; revoke any time; forgotten after 30 days unused). The phone never gets a key, a file path or your data folder. Read-only mode lets phones look and download only.

|                                                   |                                                   |                                                       |
| ------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| ![Phone: chats](docs/screenshots/phone-chats.png) | ![Phone: a chat](docs/screenshots/phone-chat.png) | ![Phone: gallery](docs/screenshots/phone-gallery.png) |

![Settings → Phone & remote](docs/screenshots/settings-phone.png)

### ffmpeg, animation and SVG

- **Animated GIFs** from GPT-Image 2.6 Sunburst and Flare: pick GIF as the format, then frames (2–16) and frame length. It may need OpenAI's GIF preview access on your account. Animations play with a Pause button, and start paused when Windows' animation effects are off.
- **Code art** (from 1.14): in Chat mode, pick **Code drawing (SVG)** at the top of the Create picker's Image tab, and your chat model draws pictures and animations itself, as SVG code. Ask for a change ("make the sun bigger") and only that part changes; every version is kept. It costs the chat model's text tokens only, and the estimate counts the most a drawing can use. **Change this drawing…** on a card picks an earlier one, **View code** shows its code, **Convert…** makes PNG, JPEG, WebP, GIF, MP4 or WebM, and **Save for print…** draws it sharp at the print's size.
- **SVG** output from GPT-Image 2.6; every SVG is cleaned (no scripts, no links out) when it's saved and shown only as a picture. One that's too complex to draw safely is kept, and says **Too complex to preview**. **Animate…** has the chat model write an animated SVG.
- **Convert / Edit** (an image's menu, the gallery, the viewer): free, on your PC with ffmpeg; the result is always a new image.
  - GIF, animated WebP, APNG, MP4 (H.264, Windows' own encoder), WebM (VP9 or AV1), and still PNG, JPEG, WebP and AVIF;
  - resize, crop, rotate, flip, letterbox; trim, speed, reverse, boomerang, smoothing, fades; brightness, contrast, saturation, black and white, sharpen, blur;
  - captions and watermarks; animations from 2–60 stills, slideshows, joins, grids; frames and contact sheets out of an animation;
  - "fit under N MB", a quick Preview and presets;
  - **sound** (MP4 and WebM): mute, louder or quieter, or an **audio file** you add as the sound. A clip keeps its own sound through trim and fade.
- **ffmpeg** is a one-time download you agree to in **Settings → Video & animation** (FFmpeg-Builds' pinned LGPL build from github.com, its size and SHA-256 checked before it's unpacked, never updated by itself), or point the app at your own `ffmpeg.exe`. It runs as a separate program with a fixed list of arguments (never a command line you or the AI wrote) and no network. On Windows "N" editions MP4 needs the Media Feature Pack (WebM still works).
- OpenAI has no video: it shut down its video API in September 2026. Video comes from Google (see [Google video](#google-video)).

![Convert / Edit](docs/screenshots/convert.png)

### Data folders and the Trash

| What                                                                  | Where                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The app's records, settings, encrypted keys, uploads, logs and caches | `%APPDATA%\ImageStudio\`                                                                           |
| Your images and videos                                                | the library folder, default `Pictures\Image Studio\` (change it in **Settings → Library & files**) |
| Batch jobs                                                            | the main folder you choose in **Settings → Batch**                                                 |
| ffmpeg, if downloaded                                                 | inside the app's data folder                                                                       |
| Your approved folders and the file-access log (never backed up)       | `file-access.json` and `file-access-log.ndjson` in the app's data folder                           |

- **Deleting** a chat, project, image, collection, preset or one of your skills moves it to the **Trash**, where you can restore it.
- **Emptying the Trash** or deleting for good always asks first, and shows what will go. The Trash is never emptied by itself unless you turn on "Empty the Trash automatically" in **Settings → Data**.
- The app never deletes anything outside its own folders. Uninstalling leaves your data and library in place.

![The Trash](docs/screenshots/trash.png)

### Keyboard shortcuts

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

![The command palette](docs/screenshots/command-palette.png)

## The safety model, in plain words

- **Your keys stay yours.** They're encrypted with Windows, decrypted only in the app's main process (each saved key once at startup, so the log can hide it, then kept in memory while the app runs), never logged, never shown in full, never put in a backup, never sent to the phone, and only ever sent to their own provider. (Windows protects them from other users on the PC, not from other programs you run: [SECURITY.md](SECURITY.md#known-limits).)
- **Your money needs your OK.** Every paid request has an estimate first; anything over your threshold, every video, anything the app counts as billed to your card (from the credits you set up: [how](#costs-credit-budgets-and-the-price-table)) and every unknown price asks first. Budgets warn and can stop, the daily cap (all but video and Batch) can't be passed, and your limits are checked again as the very last step before anything is sent. A retry never pays twice without asking.
- **The app talks only to a short list of hosts:** your providers, your own endpoints, the phone push services (only with push on), GitHub (only for the ffmpeg download you agreed to) and your own tailnet. Everything else is refused, and redirects aren't followed. No telemetry, no update checks. The list, and what each provider keeps: [PRIVACY.md](PRIVACY.md).
- **Your files are read-only to it.** It reads only folders you approve, never follows links, never writes, renames or deletes there, and its file tools never send a file's content to a provider until you press Send on a card that shows exactly what would go (a file you attach yourself goes with the chat like any attachment).
- **Nothing is deleted without asking.** Deleting moves things to the Trash; emptying it asks first (unless you turn on automatic emptying); nothing outside the app's own folders is ever deleted.
- **The phone is a remote, not a key holder.** It works through the PC, over your own tailnet, with a per-phone token; the PC keeps every key and gives every OK the phone can't.
- **Tests never spend.** The tests and fixtures mode use local fake servers and never call a real provider.

Found a problem? See [SECURITY.md](SECURITY.md) for how to report it privately.

## Developing

Requires Node 24 (see `.nvmrc`) on Windows 10/11. No native modules, so `npm install` needs no build tools.

```powershell
npm install
npm run dev                 # the app, with your real data (%APPDATA%\ImageStudio)
npm run dev -- --fixtures   # sample data and fake servers: nothing real, nothing charged
```

| Command                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`        | typecheck, lint, formatting, all tests, build                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npm run check:fast`   | typecheck, lint and unit tests (no browser tests): a quick check while working                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `npm test`             | unit tests (Vitest) and browser tests (Playwright + Chromium)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npm run screenshots`  | builds, then captures `docs/screenshots/` in fixtures mode, with the app at UTC. Before each shot it searches the page's text (its HTML and typed field values) for this PC's user name, home and checkout paths, its time zone, real-looking API keys, email addresses, real tailnet names and the names in `scripts/private-names.local.txt` (yours, git-ignored, one a line; it warns when there's none), and stops if it finds one. It doesn't check pixels (canvas or image content), so look over the shots too |
| `npm run notices`      | builds, then writes every bundled package's license into `THIRD_PARTY_NOTICES` (run it after adding or updating a dependency: the build fails while one is missing)                                                                                                                                                                                                                                                                                                                                                   |
| `npm run dist`         | NSIS installer and portable exe in `release/<version>/`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm run perf:gallery` | builds, then measures the gallery on 5,000 fake images in a temp folder (`-- 20000` for more)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npm run perf:chat`    | builds, then measures a long fake chat in a temp folder (`-- 10000` for more)                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Stack: Electron, TypeScript, electron-vite, React, Tailwind CSS with shadcn/ui (Radix), Vitest and Playwright, electron-builder. [CLAUDE.md](CLAUDE.md) is the build spec and its hard rules; [AGENTS.md](AGENTS.md) has the PR, CI and test rules for the AI coding agents that build it.

Pull requests into `main` that are ready for review run the same checks on GitHub Actions: types, lint and formatting on Linux, and every unit and browser test on Windows in two halves side by side, plus the build and packaging with the asar check, with one "CI result" status for all of them (see [.github/workflows/ci.yml](.github/workflows/ci.yml)). Drafts run nothing, and a change to documentation only skips the heavy jobs. The checks use the fake servers only, so they need no secrets and never call a paid API.

## Contributing

Bug reports are welcome: open an issue with the app version (**Settings → Advanced → About**), what you did and what happened, and use fixtures mode or fake data in anything you share (never a real key). Pull requests only after an issue: it's a personal project, so please ask first. Security problems go through [SECURITY.md](SECURITY.md) (private reporting), never an issue with the details.

## License and notices

[MIT](LICENSE), copyright © 2026 Beau Lewis. It's installed with the app as `LICENSE.txt`.

Parts are adapted from the author's [Claude Session Dashboard](https://github.com/Beaulewis1977/claude-session-dashboard) (MIT). Those parts, Electron and every open-source package bundled into the app (its code, styles and the Inter and JetBrains Mono fonts) are listed with their licenses in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES), which is installed with the app as `THIRD_PARTY_NOTICES.txt`. Electron's and Chromium's own license files (`LICENSE.electron.txt`, `LICENSES.chromium.html`) are installed next to it. ffmpeg isn't bundled: it's downloaded only if you agree (an LGPL v3 build, with its own license files) or you use your own.

## Author and support

**Designed and built by Beau Lewis**
📧 [BLewisxx@gmail.com](mailto:BLewisxx@gmail.com)

If Image Studio helps you and you'd like to support more projects like this, any
contribution is hugely appreciated and goes directly toward building more tools that help real
people:

<p align="left">
  <a href="https://venmo.com/u/beauintulsa"><img src="https://img.shields.io/badge/Venmo-%40beauintulsa-3D95CE?logo=venmo&logoColor=white&style=for-the-badge" alt="Venmo @beauintulsa" /></a>
  &nbsp;
  <a href="https://ko-fi.com/beaulewis"><img src="https://img.shields.io/badge/Ko--fi-%2Fbeaulewis-FF5E5B?logo=ko-fi&logoColor=white&style=for-the-badge" alt="Ko-fi /beaulewis" /></a>
</p>

- **Venmo:** [@beauintulsa](https://venmo.com/u/beauintulsa)
- **Ko-fi:** [ko-fi.com/beaulewis](https://ko-fi.com/beaulewis)

Thank you for checking out Image Studio. 💚
