# Changelog

All notable changes to Image Studio. Versions follow the build phases in
CLAUDE.md (each phase is one pull request).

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
