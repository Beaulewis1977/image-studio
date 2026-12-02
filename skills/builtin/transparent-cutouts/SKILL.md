---
name: transparent-cutouts
description: Images with a real transparent background (stickers, shirt designs, logos, product cutouts, icons, game assets, anything to place over another background). Use when the user wants no background, a cutout or a transparent PNG.
metadata:
  version: "1.0"
  author: Image Studio
---
# Transparent cutouts

## Settings needed (the user chooses)

Transparency only works with **Background → Transparent** and **Format → PNG or WebP** (not JPEG). If they aren't set, tell the user before or with the image: "Set Background to Transparent and Format to PNG for a real cutout." The model can't change them.

## Write the prompt

- Ask for it in words too: "isolated on a transparent background, no backdrop, no floor, no scenery".
- Describe the subject's edges clearly: clean outline, no cast shadow on the ground (or say if a soft shadow is wanted).
- Keep the whole subject in frame with a little space around it, nothing cropped.
- Avoid wispy hair, smoke or glass unless needed; very fine or semi-transparent edges are the hardest to cut out cleanly.
- For shirts and stickers: bold shapes, solid colours and a clear silhouette read best at small sizes.
- Never ask for a "checkerboard": a drawn checkerboard is not transparency.

## Edits of a transparent image

Repeat "keep the transparent background" in every follow-up edit, and keep the same Background and Format settings.

## Check the result

- If you can see a grey-and-white checkerboard pattern in the image itself, the model drew a fake background: say so and suggest regenerating with the settings above. (Real transparency shows as the app's checkerboard only in the app's viewer.)
- Look for a light or dark halo around the edges, leftover background specks, and parts of the subject that turned transparent by mistake (eyes, white areas). Suggest checking it on both a light and a dark background.
