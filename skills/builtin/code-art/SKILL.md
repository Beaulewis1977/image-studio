---
name: code-art
description: Pictures and animations drawn as SVG code by the chat model itself. In use whenever Create is Code drawing (SVG).
metadata:
  version: "1.0"
  author: Image Studio
---
# Code art (SVG)

## Plan before you write

- Decide the scene, 4 to 6 colours, and the light's direction first. Then write the code once.
- Pick a `viewBox` that fits the shape asked for: `0 0 800 600` for a scene, `0 0 600 600` for an icon or sticker, `0 0 630 880` for a card. For a print, use the print's own proportions.
- No width or height on the `<svg>`: it's drawn at any size.
- Leave the background empty for a sticker, logo or icon. For a scene, start with a full-size background.

## Build it in layers

- Back to front: background, far shapes, middle, subject, details, highlights.
- One `<g id="…">` for each thing someone may want changed (`sky`, `sun`, `hills`, `cat`, `cat-tail`), with a plain short id. A change is then one small edit.
- Place a part with `transform="translate(x y)"` on its group and draw it around 0,0, so moving or scaling it is one number.
- Draw a repeated thing once in `<defs>` and place it with `<use>` (leaves, stars, windows).

## Make it look good

- Smooth `C` and `Q` curves for anything living; not only circles and boxes.
- Depth from a few soft gradients, a darker shade of the same colour in shadow and a lighter one at the edge that catches the light. Distant things are paler.
- Vary repeated shapes a little (size, angle, spacing).
- Round line ends and joins (`stroke-linecap="round"`) and two or three line widths, not one everywhere.
- A little texture goes a long way: one `feTurbulence` or one blur on a few shapes, never on every shape.
- Faces: eyes, then the mouth, both simple; keep them symmetrical unless the head is turned.

## Text

- Use `<text>` with a common family and a fallback (`font-family="Georgia, serif"`). Outside fonts aren't available, and letters can look different on another device.
- Leave room around it: you can't measure it. Centre with `text-anchor="middle"`.

## Animation

- CSS `@keyframes` for moves, turns, scaling and fades; SMIL `<animate>` for a changing path or number.
- A seamless loop: the last frame is the first. For back and forth, use `alternate` or `0%, 100%`.
- For CSS turns and scaling, set `transform-box: fill-box; transform-origin: center`. A CSS transform replaces the element's own `transform`, so animate a group inside the one that places it.
- One main movement and one or two small ones. 2 to 6 seconds for each loop, with `ease-in-out`. Give parts different delays so they don't move together.
- Loop lengths that divide each other (2 s, 4 s) make a clean GIF or video.

## Changing a drawing

- Change only what was asked, with the fewest replacements. Copy the text to find exactly, with its id, so it matches once.
- Bigger or smaller: change the radius, or add a `scale()` to the group. Check that it still fits the picture and doesn't cover something.

## Before you save

- Is everything inside the `viewBox`? Does every `url(#id)` and `<use>` point to an id that exists? Is every tag closed?
