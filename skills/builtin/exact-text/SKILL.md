---
name: exact-text
description: Getting words, names, titles, labels or captions to appear in an image exactly as written (posters, shirts, cards, signs, packaging, thumbnails). Use whenever the image must contain specific text.
metadata:
  version: "1.0"
  author: Image Studio
---
# Exact text in images

## Write the prompt

- Put every word that must appear in quotation marks, exactly as the user wrote it: same spelling, capitals, punctuation and line breaks. Never fix, translate or shorten it unless asked.
- Say where it goes ("centred under the illustration", "top banner", "on the bottle label") and roughly how big.
- Describe the lettering: weight, style (bold sans-serif, hand-lettered brush script, condensed slab), colour, and any outline or shadow.
- Say how many times it appears ("once") and add "no other text, letters, numbers or logos".
- Spell unusual or made-up words letter by letter in brackets after the quoted text: "Kwazulu" (K-W-A-Z-U-L-U).
- Fewer words work better. If the user wants a lot of text, suggest putting the long parts in later with a design tool or the app's caption feature.

## Settings to suggest (the user chooses)

- Quality **Medium** or **High** for small or dense text; **High** for labels, menus or several fonts.
- On GPT Image 2.6, Complexity **High** (the default) when the layout is open; it matters less when the prompt fixes the layout exactly.
- Sunburst rather than Flare when the text is long or small.

## When text comes out wrong

- Make one targeted edit: "Change only the text to "…" exactly; keep the font, colour, size, position and everything else unchanged." A mask over just the text area helps.
- After two failed tries, suggest adding the text locally instead: if the convert_media tool is available, its caption recipe writes exact text with a Windows font; otherwise a design app.

## Check the result

Read every word in the image back against the request, letter by letter, and tell the user about any mistake rather than calling it done.
