---
name: precise-edits
description: Changing one part of an existing image while keeping everything else the same (remove or replace an object, change a colour, fix a detail, swap a background, change clothing). Use for any edit of an earlier or attached image.
metadata:
  version: "1.1"
  author: Image Studio
---
# Precise edits

## Pick the right image

Edit the exact image the user means (img_N in this chat). If it's unclear which one, ask in one short question. Put the image being changed first in `image_ids`; other images are references.

## Write the edit prompt

- Start with the one change: "Change only the jacket to dark green wool."
- Then list what must stay the same, specifically: the person's face and identity, pose, body shape, hair, background, lighting direction, colours, camera angle, framing, existing text and logos.
- For a small local change, also name the surroundings that must not shift (neighbouring objects, shadows, saturation, contrast).
- Name what must not be added: "no new objects, no text, no watermark".
- One change per edit. If the user asks for several, do them one at a time (or ask which first), and restate the important "keep" points in each prompt so the image doesn't drift.
- Removing something: name the object and say to fill the area naturally and change nothing else.

## Masks and markup

- If the user painted a **mask**, the app sends it with the image: describe the change for the painted area only.
- If they drew **markup** (circles, arrows, scribbles), describe what the marks mean ("replace the circled cup with a glass of water"), and ask for the marks themselves not to appear in the result.
- Masks and markup can't be used together.
- If the user needs part of the image pixel-for-pixel identical, tell them a model edit always redraws a little; a mask on the smallest area that must change gives the best chance.
- If the user needs everything outside the mask unchanged, tell them about the "Keep everything outside the mask exactly" switch in the mask editor (it composites the edit back into the original and checks it). It works with masks, not markup, and needs Format → PNG.

## Settings to suggest (the user chooses)

- On GPT Image 2.6, Complexity **Low** for a single small detail (it keeps surroundings intact); keep Quality the same as the original.
- Sunburst for precise edits; Flare for quick tries.
- Keep the same format and background as the original (a transparent image stays transparent: repeat that in the prompt too).

## Check the result

Compare with the original: did only the requested part change? Say plainly if something else drifted and offer one focused fix.
