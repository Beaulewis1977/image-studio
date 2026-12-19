# Privacy

Image Studio runs on your PC. It has no account, no server of its own, no telemetry and no update checks. What you make stays on your PC, except what you send to the AI providers you add, through your own API keys, under their terms. This page says what goes where and what each one keeps. Provider facts were checked on 2026-12-19 on the pages linked; they can change, so check the links for the current terms.

## What leaves your PC, and when

The app connects only to the hosts below. Every request is checked against this allow-list before it's sent, and redirects are never followed by themselves.

| Where                                                                                                      | What goes                                                                                                                                                                                                                                                                 | When                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| OpenAI, `api.openai.com`                                                                                   | Your messages and the chat's context (earlier messages, your system and project instructions, skills in use), the images and files you attach, what you **Send** from a file card, image prompts; for Batch, the job's requests file. Your OpenAI key, only to this host. | When you use an OpenAI model, test a key, load the models list, run a batch, or (with the Admin key) read your spend. |
| Google, `generativelanguage.googleapis.com/v1beta`                                                         | The same, for Gemini chat, Nano Banana images and Gemini Omni video. Your Google key, only to this host.                                                                                                                                                                  | When you use a Gemini model, test a key or load the models list.                                                      |
| A custom endpoint you added (its base address only)                                                        | The same, for its models. Its key, only to its own address.                                                                                                                                                                                                               | When you use one of its models.                                                                                       |
| An HTTPS address a provider returns for your own result                                                    | A plain download request, never with your key.                                                                                                                                                                                                                            | When a result is served from storage instead of in the reply.                                                         |
| `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`, `push.services.mozilla.com` | An alert encrypted for your phone that says something finished. No prompt, image or file.                                                                                                                                                                                 | Only with phone push alerts on.                                                                                       |
| `github.com`, `release-assets.githubusercontent.com`                                                       | A download request for ffmpeg.                                                                                                                                                                                                                                            | Only during the one-time ffmpeg download you agreed to.                                                               |
| `127.0.0.1` and your Tailscale tailnet                                                                     | Your chats, images and replies, to your paired phones. Never a key, a file path, a file's content or the data folder.                                                                                                                                                     | Only with the phone companion on.                                                                                     |

The app sends to a provider only what a request needs, when you send it. Fixtures mode and the tests use local fake servers and send nothing anywhere.

## What each provider keeps

### OpenAI

Sources: [Your data](https://developers.openai.com/api/docs/guides/your-data), [Background mode](https://developers.openai.com/api/docs/guides/background), [Batch](https://developers.openai.com/api/docs/guides/batch) (checked 2026-12-19).

- **Training:** "data sent to the OpenAI API is not used to train or improve OpenAI models" unless you opt in.
- **Abuse monitoring:** OpenAI keeps abuse-monitoring logs "for up to 30 days" for every API feature; they may contain prompts and responses.
- **Chat replies** (the Responses API): with **Settings → Advanced → Keep replies resumable at the provider** on (the default), the app sends replies as background responses with `store: true`, so a reply survives the app closing and follow-ups don't resend the whole chat. OpenAI keeps those responses for "a 30 day Application State retention period by default". Turn the setting off and the app sends `store: false` (nothing kept for later turns; the whole conversation goes with every message). A reply that sends anything from your files always goes with `store: false`, whatever the setting says.
- **Images** (Direct mode and the app's image tools, through the Images API): no application state; only the abuse-monitoring logs (OpenAI keeps some flagged image inputs longer for review, as its page says).
- **Batch** (the Batch page): the job's requests file is uploaded through the Files API, where uploads are kept "until deleted"; the app doesn't delete them. Batch output and error files "expire 30 days after file creation" by default. You can delete files from your OpenAI dashboard.
- **Admin key** (optional): used only for one read-only request, `GET /v1/organization/costs`.

### Google (Gemini API)

Sources: [Gemini API terms](https://aistudio.google.com/docs/terms), [Interactions overview](https://aistudio.google.com/docs/interactions-overview), [Logs policy](https://aistudio.google.com/docs/logs-policy), [Billing](https://aistudio.google.com/docs/billing) (checked 2026-12-19).

- **Stored interactions:** the app sends `store: false` on every Gemini request (chat, images and video), so Google doesn't keep them for later turns; the app sends the conversation from its own copy each time. (Stored interactions would otherwise be kept 55 days on the paid tier and 1 day on the free tier.)
- **Paid tier:** "Google doesn't use your prompts ... or responses to improve our products"; Google logs prompts and responses "for a limited period of time, solely for detecting and preventing violations" of its Prohibited Use Policy. The terms give no number of days.
- **Free tier:** Google uses what you send "to provide, improve, and develop Google products", and "human reviewers may read, annotate, and process your API input and output". Use a key from a project with billing (the paid tier).
- **AI Studio's logs:** separate from abuse monitoring, AI Studio can keep logs of a project's requests (55 days by default; 7, 14, 28 or 55). Google says logging is on by default for Generate Content calls in projects created on or after October 26, 2026. The app uses the Interactions API; check your project's logs settings in AI Studio.
- Every Nano Banana image and Gemini Omni video carries Google's invisible SynthID watermark.

### Custom endpoints

A custom endpoint gets what you send to its models, under its own terms: add its terms link in Settings, and its models are labelled "Third-party · added by you" in the pickers. Aggregators pass your prompts and images on to other companies. A model server on your own PC (`http://localhost`) keeps everything on the PC.

## What stays on your PC

- **The app's data folder**, `%APPDATA%\ImageStudio\`: chats, projects, settings, your keys (encrypted), uploads, the spending record, logs (never your keys), caches, approved folders and the file-access log.
- **Your library folder** (default `Pictures\Image Studio\`): every image and video you make.
- **Batch jobs**: the folder you chose in **Settings → Batch**.
- **Backups** (Settings → Data) hold chats, projects, settings, the Trash list, uploads and, if you tick them, your library images. Never your keys, phone pairings, logs, caches, approved folders, the file-access log or batch records.
- **Your folders** are read only when you browse, preview or attach (or, from 1.12, when the AI asks and you press **Send** on its card). A file's content is never saved by the app: what you send goes in that reply's requests only.

## The phone companion

Off by default. When it's on, the PC listens on `127.0.0.1` only and `tailscale serve` publishes it to your own tailnet (never Funnel, never a router port). Your phone gets your chats, images and replies over Tailscale; it never gets a key, a file path, your folders' contents or the data folder, and all API calls are made by the PC. Push alerts, if you turn them on, go through your phone's push service, encrypted, with no prompt or image in them.

## Deleting your data

- In the app, deleting moves things to the **Trash**; emptying it asks first. Nothing outside the app's folders is ever deleted.
- Uninstalling leaves your data folder and library in place: delete `%APPDATA%\ImageStudio\` and your library folder yourself if you want them gone.
- What a provider already has follows its terms above (OpenAI's stored responses and files can be deleted through OpenAI; abuse-monitoring logs expire on their own).

See also [SECURITY.md](SECURITY.md) for how keys are protected and how to report a problem.
