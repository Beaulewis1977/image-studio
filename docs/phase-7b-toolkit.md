# Phase 7b (0.7.1): the ffmpeg toolkit — where it plugs in

7a built conversions so 7b only **adds entries**; nothing is redesigned and
the safety rules stay exactly as they are.

## How a conversion works (7a)

1. **A recipe is data** (`src/shared/recipe.ts`): `inputs` (asset ids), an
   optional `frameMs` (stills), `steps` (operations with fixed, typed values)
   and an `output` (format, plays/repeat, quality).
2. **`checkRecipe`** checks it against the allow-list: known operations only,
   every value in its range, each operation once. Anything else in the object
   is dropped. There is no field that reaches ffmpeg as text.
3. **`buildArgs`** (`src/main/media/recipe-args.ts`) turns the checked recipe
   into a fixed argument list: `STEP_FILTERS` (one entry per operation) and
   `outputArgs` (one case per format). Numbers are the only recipe values in
   the filter graph; paths appear only after `-i` (inputs, the app's own
   assets, each with its own `-protocol_whitelist`) and after `-n` (the
   output, a new file in `convert-tmp\<job>`).
4. **`ConvertService`** (`src/main/media/convert.ts`) runs it with
   `runFfmpeg` (no shell, stdin closed, small env, timeout, Cancel, progress),
   checks the bytes (`looksLike`) and size, and saves a **new** asset through
   `ImageStore.save` (never-overwrite), lineage `convert`. Failures, Cancel and
   crashes leave nothing in the library; `convert-tmp` is swept at start.

## Adding an operation in 7b

- `RecipeStep` gets a variant (e.g. `{ op: 'crop'; aspect: '16:9' | … }`),
  `checkRecipe` its check, `STEP_FILTERS` its filters, and the step order in
  `stepFilters` its place. A golden test for its argument list, and one
  through the fake ffmpeg.
- Operations with a second input (watermark, side-by-side, join, slideshow)
  add their inputs to `inputs` (asset ids only) and a builder case that adds
  one more `-protocol_whitelist file,pipe -i <path>` per input.
- Text captions: the text goes to ffmpeg in a file the app writes in the
  job's own folder (`drawtext=textfile=…`), never inside the filter string.
- New outputs (APNG, still PNG/JPEG/WebP/AVIF, contact sheet, extracted
  frames): an `OUTPUTS` entry (`needs` = the encoder) and an `outputArgs`
  case; several outputs (extract frames) save several new assets.
- "Fit under N MB": run, check the size, and re-run with a lower quality
  (each run a recipe), at most a few times.
- A quick low-res preview: the same recipe with `scale` forced small and a
  short `trim`, written to the job folder and shown, never saved.

## SVG (7b)

- **SVG → PNG/JPEG/WebP at any size:** rendered in the app's hidden,
  sandboxed thumbnail-style window from the _sanitized_ SVG
  (`src/main/media/svg-safe.ts`), then saved as a new asset (lineage
  `convert`).
- **Animated SVG:** a chat model writes CSS/SMIL animation into an SVG (from a
  prompt or a gallery SVG). The result is sanitized (animation elements are
  already allowed; they can't change links, handlers or styles), saved as a
  new asset with lineage `animate`, and its cost is the chat model's text
  tokens only. Rendering it to GIF/WebP/MP4/WebM: frames captured one by one
  in the hidden window at fixed times, then encoded with ffmpeg as frames from
  stills.
- Both are recipe outputs/operations, so the chat's tool can ask for them.

## The chat's `convert_media` tool (7b)

One tool in the registry (Step 0's plug-in system) whose arguments are a
recipe. The app runs `checkRecipe` on it like any other (the chat model never
writes arguments for ffmpeg), shows a card with what it will make, and saves
the result like a conversion from the window. Free (local), so it needs no
cost gate; it can't touch files outside the app's assets.

Audio waits for Phase 9.
