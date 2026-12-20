# Image Studio: Future Add-ons (MCP servers, skills, plugins)

Status: **Step 0 approved and built; add-on phases plan only.**
Written 2026-11-19. Re-check every outside fact (formats, APIs, prices) when the work starts; CLAUDE.md hard rule 8 applies.

## Why this exists

Image Studio's main job stays the same: image generation and editing on an OpenAI API key, billed to that API account (and the monthly API credit some ChatGPT plans include). Codex-desktop-style agent features are **not** a goal for 1.0.

After 1.0 is done and working well, I want to add a library of **add-ons** that I can install with one click:

- **MCP servers**, e.g. Photoshop, Illustrator or Blender servers, so a chat can make an image and then work on it in those apps;
- **skills**, in the standard `SKILL.md` folder format that Codex and Claude also use;
- **plugins**, bundles of skills, MCP servers and settings.

Before 1.0, only one small piece gets built: the **tool plug-in system** (Step 0), so the add-ons can drop in later without a rewrite.

## Decisions already made

| Topic                   | Decision                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build now               | Only the tool plug-in system (Step 0), one small PR after Phase 3 merges. No new features.                                                       |
| Library sources         | All three: a **built-in** curated list, **online marketplaces**, and **add your own**.                                                           |
| Skills                  | The open **Agent Skills** standard (`SKILL.md` folders), so existing skills work here too.                                                       |
| Approvals               | A **per add-on** setting: _always ask_, _ask for changes_, or _never ask_. New add-ons start on **ask for changes**.                             |
| Costs                   | Add-ons that cost money outside the OpenAI credit are allowed, labelled **"billed to card"** or **"third-party"**, and ask before each paid use. |
| First add-ons after 1.0 | Photoshop / Illustrator / Blender MCP, web search + Python sandbox, PC file tools (Phase 12), skills.                                            |

---

## Step 0: the tool plug-in system (before 1.0)

### What the code has today (read on `feat/phase-3-edits`, 2026-11-19)

The base is solid:

- **A real tool loop.** `src/main/chat/service.ts` runs up to `MAX_TOOL_ROUNDS = 6`: the model calls a tool, the app runs it, sends the result back and continues.
- **Provider-neutral types.** `ToolDef`, `ToolCall` and the `role: 'tool'` context items in `src/main/providers/types.ts` are already independent of OpenAI, and tool calls and results are saved in the app's own copy of each chat.
- **Tool cards.** `ReplyTool` in `src/shared/chat.ts` has the states a harness needs: waiting, running, done, failed, refused, cancelled, plus estimate and confirm.
- **Safety features that carry over to any tool:**
  - each call is checked against the spending gate;
  - a call that already ran is never run again after a restart (jobs keyed by the call id);
  - the network allow-list denies by default (`src/main/core/net-guard.ts`).

What's still image-only:

1. **Hard-coded tools.** `src/main/chat/tools.ts` defines exactly `create_image`, `edit_image` and `create_video`. `parseArgs` only knows prompt/count/image ids, and `runTool` in `service.ts` (2,900 lines) is all image logic.
2. **The modes can't be combined.** The chat runs in `'native'` (OpenAI's built-in image tool, with **no** function tools), `'tools'` (the app's tools only) or `'none'`. With the default all-OpenAI setup (an OpenAI chat model and an OpenAI image model), no app tools can be offered.
3. **`max_tool_calls: 1`.** This is sent whenever the built-in image tool is on, so the estimate covers one image. Hosted tools like web search would share that one call.
4. **The capability map is image-only.** `ChatCaps` only has `functionTools` and `imageInput`. There's nothing for hosted tools (web search, code sandbox, hosted shell, MCP).
5. **The cards are image-only.** `MessageView.tsx` has a label and icon for the three image tools only.

### What Step 0 changes

1. **A tool registry.** Each tool is one plug-in object with:
   - `name`, `description` and a JSON Schema for its arguments (strict mode, as today);
   - `source`: `app` (built in), `mcp`, `skill` or `hosted`, plus which add-on it came from;
   - `risk`: `read` (looks only), `change` (changes something), `send` (sends my data somewhere) or `paid` (costs money);
   - its approval setting (see Approvals), taken from the add-on's setting with per-tool overrides;
   - `estimate(args)`, which returns a cost or "unknown";
   - `check(args)` to validate arguments, and `run(args, ctx)` to run it, returning text, images and/or files plus the cost;
   - a card `label` and `icon`, with a generic card for any tool without them.

   The three image tools move into the registry as its first entries, with the same behavior.

2. **Split `service.ts`.** The tool-running code moves out of `service.ts` into the registry and each tool's own file. The spending gate, the "never run twice" rule and restart recovery stay in one shared place that every tool goes through.
3. **Combine the native image tool and the app's tools.** OpenAI's built-in image tool and the app's function tools can be sent in the same request.
   - Check OpenAI's current docs on what `max_tool_calls` counts (built-in tools only, or function calls too).
   - Keep the one-image estimate correct.
4. **Make room for hosted tools in the types only.** Add `hostedTools` entries to `ChatCaps` (web search, code interpreter, hosted shell, remote MCP), all absent for now. The pattern is the same as Phase 2, where the provider interface covered video before video existed.
5. **Make the round limit a setting in code.** Keep `6` as the default for image chats, so agent-style work can raise it later.
6. **Generic tool cards.** The card label and icon come from the registry. A card can show "waiting for your OK" using the existing confirm flow.
7. **Tests.**
   - Every Phase 2 and Phase 3 test passes unchanged.
   - A new **test-only fake tool**, which isn't an image tool, proves that a non-image tool:
     - runs through the loop;
     - shows a card;
     - asks for approval when its setting says so;
     - goes through the spending gate;
     - never runs twice after a restart;
     - works alongside the native image tool.

   This follows the same idea as Phase 2's fake second provider.

Not part of Step 0: no new dependencies, no new screens, no network changes and no add-ons.

Timing: after PR #5 (Phase 3) merges and before Phase 4. That's the cheapest point, while `service.ts` still holds only image code.

---

## After 1.0: the add-on phases

The order is suggested and gets decided after 1.0. These phases may also be interleaved with Phases 9–13. Phase 12's PC file tools become ordinary registry tools.

### Add-ons A: the library and installing

**An Add-ons page** (sidebar entry plus Settings → Add-ons) with tabs:

- **Built-in:** a curated list shipped inside the app as a catalog file. Each entry has a pinned version, its source, a checksum where the source gives one, and a short "what it does".
- **Marketplaces:** online catalogs I add or turn on (see Library sources).
- **Installed:** everything I've added, with on/off, per-add-on approval setting, update, and uninstall (uninstall moves the add-on to the app's Trash).
- **Add your own:** a file (`.mcpb`, `.zip`, a folder), a URL, a GitHub repo, or a manual MCP config.

**One-click install** means one click plus a **trust screen** before anything is downloaded or started. The trust screen shows:

- the name, publisher, source (built-in, which marketplace, or manual), version and size;
- what kind of add-on it is (MCP server, skill, plugin) and, for a plugin, everything inside it;
- what it says it can do: its tools as declared in its manifest. The live tool list is only known after the server first starts, and every tool starts **off** until I turn it on;
- where it connects (hosts), whether it runs as a program on my PC, and whether it needs a key or sign-in;
- cost: covered by the OpenAI API credit, "billed to card" or "third-party", or unknown;
- the approval setting it will start with (**ask for changes**).

**Storage:**

- add-ons live in `%APPDATA%\ImageStudio\addons\<id>\<version>\`;
- their settings are kept in the app's data store;
- any keys or secrets they need are stored with `safeStorage`, masked, and never written into plain-text config files (hard rule 2).

**Updates:** never automatic. The Installed tab shows "update available" and I click to update. Each update shows the trust screen again if what the add-on can do or where it connects has changed.

### Add-ons B: OpenAI's hosted tools (web search, Python sandbox)

- These are OpenAI's own tools in the Responses API. OpenAI runs them, so there are no new network hosts: everything still goes to `api.openai.com`.
- Turn them on per session or per message in the composer, and per project in its defaults.
- **Cards:** web search shows its citations and links; the code sandbox shows the code, its output and any files it made. Those files are downloaded from the API with the same rules as image results.
- **Costs** (OpenAI pricing page, read 2026-11-19; re-check):
  - web search is $10.00 per 1,000 calls, with search content tokens billed at the model's rates;
  - containers (code interpreter, hosted shell) are billed per container session by memory size, from $0.03 for 1 GB per 20-minute session. The page also mentions per-minute billing with a 5-minute minimum, so confirm how these combine.

  Add both to the price table with their units.

- **Check** whether OpenAI's monthly API credit covers these tools (images are covered; Codex on an API key is not). Anything not covered is labelled "billed to card".
- These work only with OpenAI chat models. Gemini's versions come with Phase 9, through the capability map.

### Add-ons C: MCP servers

**How the app connects:** the app is the MCP client itself, through the official MCP TypeScript SDK. Check that it's pure JavaScript (hard rule 5) and use the latest stable version.

- **Local servers** (stdio) run as separate programs on the PC. Examples: Photoshop, Illustrator, Blender.
- **Remote servers** (Streamable HTTP over HTTPS) each have their host added to the allow-list for that add-on only.
- Their tools join the tool registry, so they work with **every** chat provider (OpenAI, Gemini, custom endpoints), not only OpenAI.
- OpenAI also has a hosted remote MCP tool, where OpenAI's servers call the MCP server. It needs a public URL or OpenAI's Secure MCP Tunnel, so it doesn't fit local servers like Photoshop. Keep it as an option only for remote servers, decided later.

**Install formats:**

- **MCP Bundles (`.mcpb`):** a ZIP with the server and a `manifest.json`, the format made for one-click installs in desktop apps. Node-based bundles could run on Electron's built-in Node; verify this works, and how, in Electron's current docs. Python-based bundles need Python or `uv`: show "needs Python" and leave them out of the first version.
- **Registry entries** (`server.json`): these point to an npm, PyPI, OCI or MCPB package, or to a remote URL. The first version supports remote URLs and `.mcpb`; npm and Python packages come later if needed.
- **Manual config:** command, arguments and environment (secrets masked and stored with `safeStorage`), or a URL.
- **Import from other apps:** a one-click "Import" that reads the MCP server list from Claude desktop's or Codex's config, so servers already set up there show up.
  - Copy only the command, arguments and URL. Show any environment values masked and ask before copying them.
  - Never read those apps' sign-in tokens (hard rule 3).

**Approvals and risk:**

- MCP tools can mark themselves read-only or destructive (hints in the MCP spec). Treat them as **hints**: a tool counts as `read` only when it's from a built-in-list add-on, or I've marked it so. Otherwise it's `change`.
- Every call shows a card with the tool, the arguments and the result.

**Starting, stopping and health:** start a server when a chat first needs it, and stop it when idle. Show a status dot (running, stopped, error), the server's log in Settings → Advanced, and a timeout per call.

### Add-ons D: skills (Agent Skills standard)

- **Format:** a folder with `SKILL.md` (YAML front matter with `name` and `description`, then instructions), plus optional `references/`, `scripts/` and `assets/`. It's the same format Codex, Claude and many other tools read, and OpenAI's API accepts it too.
- **How a chat uses them** (local first, no upload):
  - the chat model sees only each enabled skill's name and description;
  - a read-only app tool, `load_skill`, lets it read a skill's `SKILL.md` and the reference files it points to;
  - turning a skill on costs nothing beyond the tokens it adds.
- **Scripts:** `scripts/` are **shown, not run**, in the first version, since the app has no shell. Later, either hosted shell (OpenAI runs the script in a paid container, and the skill is uploaded to OpenAI with my confirmation) or a local command-running phase.
- Install from a folder, a `.zip`, a GitHub repo, a plugin, or a marketplace. Turn skills on per session, per project or globally.
- Image Studio can also ship its own starter skills, e.g. "Product photo set", "Consistent character sheet", "Prepare for print".

**First slice built in Phase 14a (release 1.5.0):** built-in image skills and my own (text-only `SKILL.md`), the read-only `load_skill` tool, pinning per chat and project, Settings → Skills. Still for this add-on phase: installing from a folder, `.zip`, GitHub, a plugin or a marketplace; `references/` and `assets/` files; scripts (shown, not run).

### Add-ons E: plugins

- **Format:** the portable **Agent Plugins** layout that Codex and ChatGPT use:
  - `plugin.json` (required) at the plugin root;
  - `skills/<name>/SKILL.md`;
  - `mcp.json` for MCP servers, where each server declares a transport `type`;
  - `assets/` for icons.

  Accept the older `.codex-plugin/plugin.json` and Claude-compatible layouts as a fallback.

- **Image Studio extras** (style presets, project templates, default image options) go in a separate `image-studio.json` inside the plugin, so the plugin stays portable.
- **Marketplaces:** a `marketplace.json` catalog (name, plugins with source, policy and category), in the same format Codex and ChatGPT read. I add one by GitHub repo or URL.
- Hooks are not supported: they run code on events, which is too risky for this app.
- Installing a plugin installs its parts. Each MCP server inside still gets its own trust screen entry and approval setting, and uninstalling removes them together (to the Trash).

---

## Library sources (all three)

1. **Built-in list** (safest): shipped with the app and checked by me or the agents, updated with app releases. It's the starting point for Photoshop, Illustrator and Blender (if their makers publish installable servers), the OpenAI hosted tools and the starter skills.
2. **Online marketplaces** (most choice):
   - **MCP:** registries that follow the official MCP Registry API. The MCP docs say host apps should use downstream registries or marketplaces that follow that API, rather than the official registry itself, so check which ones to offer when this phase starts. Every listing is "third-party" until I've checked it.
   - **Plugins:** `marketplace.json` catalogs (GitHub repos), including OpenAI's public plugin directory if it allows apps like this to read it (check the terms).
   - **Skills:** skill catalogs or GitHub repos; check each catalog's terms and how it identifies publishers.
   - Each marketplace I add is a network host, listed in Settings and removable.
3. **Add your own:** a file, folder, URL, GitHub repo or manual config, always labelled "added by you".

## Approvals (per add-on)

- **Settings:** _always ask_, _ask for changes_ (the default for new add-ons), _never ask_. A per-tool override sits under each add-on.
- **Ask for changes** means `read` tools run with a card, while `change`, `send` and `paid` tools wait for my OK on their card.
- **Never ask** can't skip:
  - the spending gate and budget limits (hard rule 4);
  - the "paid use asks first" rule for anything billed to card or third-party;
  - the file-access rules (hard rule 9);
  - the "phone can't approve" rule.
- The phone companion can **see** add-on tool cards but can't approve PC actions (same as Phase 12).
- Every add-on tool call is recorded in an **add-on activity log**, like the Phase 12 file-access log.

## Costs

- Each tool's estimate shows before it runs, the same as images.
- **Labels:**
  - **covered by OpenAI credit:** OpenAI tools, once that's confirmed;
  - **billed to card:** OpenAI tools the credit doesn't cover;
  - **third-party:** an add-on's own service. Its prices are usually unknown, so the app asks before each paid use, the same as custom endpoints in Phase 10.
- Add-on costs count toward the per-provider and overall budgets where the app can know them.

---

## Rule changes these phases would need (proposals only)

None of these are made now. Each needs my OK when its phase is planned.

1. **Hard rule 3, "No runtime downloads":** add an exception for add-ons I install myself, after the trust screen, with version and source shown and the checksum verified where the source provides one. No automatic downloads or updates.
2. **Hard rule 3, network:**
   - each remote MCP server's host and each marketplace I add joins the allow-list for that add-on only, HTTPS only, listed in Settings and removable;
   - **local MCP servers are separate programs** with their own connections. The app can't control what they connect to, so they are labelled, start off, and I turn each one on, just like the official CLIs in Phase 13.
3. **Hard rule 5 (no native modules):** unchanged for the app itself. Add-ons run as separate programs and may contain anything; the trust screen says so.
4. **Hard rule 9 (PC file access):** the app's file guard only covers its **own** file tools. An MCP server that touches files does so outside the guard, so the trust screen warns about it and the app never treats that server's file tools as `read`-safe by default.
5. **Hard rule 1 (deleting):** uninstalling an add-on moves it to the Trash, and its data folder is never deleted without asking.
6. **Hard rule 2 (keys):** add-on keys and secrets are stored with `safeStorage`, never in plain text, never logged and never sent to the phone. They go only to that add-on.

## Open questions for later

- Does OpenAI's monthly API credit cover web search, containers and hosted shell?
- Do Adobe and Blender publish installable MCP servers (`.mcpb` or registry entries), or are servers imported from other apps' configs?
- Which online MCP marketplace(s) to offer, and their terms?
- Can Image Studio read OpenAI's public plugin directory, or only marketplaces I add by repo?
- Local command running (needed for skill scripts and some plugins): build it, embed the Codex SDK, or skip it?

## Sources (read 2026-11-19)

- MCP Registry: <https://modelcontextprotocol.io/registry/about>, <https://modelcontextprotocol.io/registry>, API: <https://modelcontextprotocol.io/registry/registry-aggregators>
- MCP Bundles (`.mcpb`): <https://github.com/modelcontextprotocol/mcpb>
- Agent Skills standard: <https://agentskills.io/specification>
- OpenAI skills in the API: <https://developers.openai.com/api/docs/guides/tools-skills>
- OpenAI remote MCP tool and Secure MCP Tunnel: <https://developers.openai.com/api/docs/guides/tools-connectors-mcp>
- OpenAI tool prices: <https://developers.openai.com/api/docs/pricing>
- Plugins (portable Agent Plugins layout, `marketplace.json`): <https://developers.openai.com/codex/plugins/build/>
- Codex SDK (for the "running commands" question): <https://developers.openai.com/codex/sdk>
