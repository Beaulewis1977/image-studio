---
name: characters-and-series
description: Keeping a character, mascot, product or style consistent across many images (story scenes, comic panels, a set of trading cards, a sticker pack, a brand series). Use when the user wants the same character or look again, or a matching set.
metadata:
  version: "1.0"
  author: Image Studio
---
# Consistent characters and series

## Start with a reference

- Make (or pick) one approved image of the character or the series look first. A plain, full-body, front-facing view on a simple background works best as a reference.
- Write down its defining details as a short list: species or build, colours (name them), markings, clothing, accessories, proportions, art style, line weight. Repeat that list in every later prompt; don't rely on "same as before".
- Send the reference image with each new image (edit_image with the reference, or ask the user to attach it). Earlier images that aren't the reference can pull the look off course.

## Each new image

- Change one thing per image (pose, scene, expression, action) and say what stays: "same character, same colours and markings, same art style; now sitting on a log at night".
- For comic panels: one clear, concrete action per panel.
- For a card or sticker series: keep the layout, border, framing and style words identical in every prompt; change only the subject and its details.
- Real-world facts (an animal's markings, a place's look) must be right: describe them from the user's information, don't invent them.

## Text on a series

Names, numbers and stats on cards come out more reliably when added afterwards with a design tool or the app's caption feature than when generated (see exact-text). Suggest that for a long series.

## Settings to suggest (the user chooses)

Keep model, quality, size and style preset the same across the whole series; a project with the reference set to "always" helps.

## Check the result

Compare with the reference: colours, markings, proportions, accessories. Point out any drift and offer one focused fix.
