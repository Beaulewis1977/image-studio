# Phase 7b (0.7.1): the ffmpeg toolkit and animated SVG

7b grew 7a's conversions into a toolkit without changing the safety rules:
everything is a checked recipe (data) built into a fixed argument list; no
shell; `-protocol_whitelist file,pipe` and a forced demuxer on every input;
inputs only the app's own assets (and files it wrote in the job's folder);
outputs new assets through the never-overwrite path; a timeout, progress,
Stop; no network.

## The pieces

| Where                                                | What                                                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/recipe.ts`                               | The recipe: kinds (convert, frames, join, stack, svg), steps, outputs, `checkRecipe` (allow-list, ranges, which step goes with which kind and output).                |
| `src/shared/recipe-plan.ts`                          | `planOf` (size, length, frames, files; refuses what can't be made), `estimateBytes`, `nextTry` (fit under N MB), `previewRecipe`, `filtersNeeded`.                    |
| `src/main/media/recipe-args.ts`                      | `buildArgs`: `STEP_FILTERS` in `STEP_ORDER`, one case per output; forks (boomerang, watermark, cross-fades) as labelled graph parts.                                  |
| `src/main/media/convert.ts`                          | `ConvertService`: checks, at most two at once, captions' files, the watermark input, fit-under tries, previews (never saved), presets, `close()` on quit.             |
| `src/main/media/svg-render.ts`, `svg-tiles.ts`       | The hidden SVG window: sandboxed, offscreen, no network, CSP without scripts; frames seeked (SMIL and CSS), captured in tiles no bigger than the screen and stitched. |
| `src/shared/convert-panel.ts`                        | The panel's modes, formats and settings ↔ a recipe (presets).                                                                                                         |
| `src/renderer/src/components/media/ConvertPanel.tsx` | Convert / Edit.                                                                                                                                                       |
| `src/main/tools/media-tools.ts`                      | `convert_media` and `animate_svg` (Step 0 registry).                                                                                                                  |

## Things worth knowing

- **LGPL filters only.** The pinned build has no `eq` (GPL): brightness and
  contrast are `lutrgb`, saturation and black and white `hue`. The build's
  filters are read once with `-filters`; a step whose filter is missing is
  refused with why (saved facts from 0.7.0 have no list: everything is tried).
- **Captions** are drawn by the app, not ffmpeg: the SVG window's canvas
  draws the text as a transparent PNG with Windows' fonts (emoji from Windows'
  emoji font), wrapped and made smaller until it fits inside the frame's
  margin (`src/shared/caption-layout.ts`), for each try's frame size. ffmpeg
  only overlays that picture; the text never reaches it (drawtext ran long
  captions off the edges and drew emoji as boxes; real-data check of PR #20).
- **Smoothing** (`interpolate`) holds the last frame first (`tpad`), then sets
  one rate (`fps`) and cuts at the planned length: on a 3-frame GIF,
  minterpolate alone made 250 ms of a 600 ms clip.
- **Videos' facts** (size, length, rate, frames) are read with the app's
  ffmpeg (`-c copy -f null`, nothing decoded or written) when a video is made,
  and for an older video record without them before it's converted
  (`video-info.ts`): plans used to take videos as 1024 × 1024.
- **Positions and sizes** for crop and letterbox are ffmpeg expressions (the
  record's size may be off); overlay and caption sizes use the plan's numbers.
- **The main window is the app** (`app-windows.ts`): when it closes, the
  hidden thumbnail and SVG windows close and the app quits (the SVG window
  used to keep a windowless app running); a quit request while the quit steps
  run waits for them.
- **The SVG window** is one window kept between renders (a second window in
  the same session failed to load in Electron 45). Offscreen windows are
  clamped to the screen's work area, hence the tiles.
- **"Animate SVG"** is a message field (`animate: { sourceId }`), not an
  attachment: the cleaned SVG text goes in the instructions; the estimate
  sets output tokens to `ANIMATE_OUTPUT_TOKENS` (100,000) and the request's
  `max_output_tokens` is at most that.
- **Real-ffmpeg tests:** `tests/ffmpeg-real*.test.ts`, only with
  `STUDIO_FFMPEG` (and `STUDIO_FFPROBE` if ffprobe isn't next to it). They
  compare each output's size and length with `planOf`.

Audio waits for Phase 9.
