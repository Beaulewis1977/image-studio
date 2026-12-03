---
name: print-and-merch
description: Designs for printing (shirts, hoodies, stickers, mugs, posters, cards, holiday cards). Use when the user mentions printing, merch, a print shop, inches, mm, DPI or PPI.
metadata:
  version: "1.1"
  author: Image Studio
---
# Print and merch

## Size

- Print size = pixels ÷ PPI. 300 PPI is the usual print target; 150 is fine for large posters seen from a distance.
- Examples at 300 PPI: a 12×16 in shirt print needs 3600×4800 px; a 3×3 in sticker 900×900 px; a 63×88 mm card 744×1039 px (plus bleed).
- The image models make at most about 8.3 million pixels (longest side 3840), so big prints are made at the largest size and then enlarged. Enlarging adds no new detail; say so honestly. A DPI number alone doesn't make a small image print bigger or sharper.
- Pick the image's shape from the print's shape (12×16 in is 3:4, portrait).
- Suggest picking a print size in the size picker's Print size tab (it sets the right pixels for the inches or mm and PPI), and "Save for print" afterwards for a PNG at the exact pixels with the PPI written in. Don't put sizes or DPI in the prompt.

## Write the prompt

- Shirts and stickers: bold shapes, strong outlines, a clear silhouette, limited colours that contrast with the fabric colour. Avoid hairline strokes and tiny text; they disappear or break up in print.
- Say what's printed and what's not: "isolated design, no shirt, no mockup, no background" (and see transparent-cutouts).
- Keep rough or hand-drawn styles rough (see sketch-and-hand-drawn); don't add a border unless asked.
- Exact words in quotes (see exact-text). For cards and holiday cards, describe the materials and lighting and keep designs original.
- Cards with bleed: keep important things away from the edges; the outer few millimetres get trimmed.

## Settings to suggest (the user chooses)

- PNG, Background **Transparent** for shirts and stickers; Quality **High**; Sunburst for the final version.
- The largest allowed size in the right shape.

## Check the result

Edges clean on both light and dark fabric? Thin lines that might vanish? Text spelled right? Nothing important too close to the edge?
