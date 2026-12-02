---
name: photo-restoration
description: Repairing old or damaged photos (scratches, tears, stains, fading, blur), colourising black-and-white photos, and gentle clean-ups of real photos. Use when the user attaches an old or damaged photograph to fix.
metadata:
  version: "1.0"
  author: Image Studio
---
# Photo restoration

## Be honest about what it is

A restored photo is the model's best guess at the missing parts, not the true original. Faces and fine details can change. Say so briefly, especially for family photos, and keep the user's original untouched (the app always saves a new image).

## Write the edit prompt

- Name the damage to fix: "remove the scratches, the crease across the top and the brown stain on the left; restore faded contrast".
- Keep the people exactly as they are: "keep every face, expression, hairstyle, clothing and pose unchanged; don't make anyone look younger, slimmer or different".
- Keep the period look: "keep it looking like a 1950s photograph", grain and all, unless the user wants a modern look.
- Don't add things that aren't there (new background details, jewellery, text).
- Colourising: describe likely colours only where the user knows them ("her dress was dark blue"); otherwise ask for natural, muted colours for the period.
- Do big repairs one at a time: first damage, then colour, then any sharpening.

## Settings to suggest (the user chooses)

- Sunburst, Quality **High**, the same shape as the original; on GPT Image 2.6, Complexity **Low** for clean-up-only edits so the rest stays put.
- A mask over just the damaged areas keeps the rest closer to the original.

## Check the result

Compare faces carefully with the original. If anyone looks different, say so and offer a smaller, masked repair instead.
