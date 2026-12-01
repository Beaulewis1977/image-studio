---
name: multiple-references
description: Combining two or more images (put this person in that scene, copy an item from one image onto another, use one image's style or colours for a new subject). Use whenever more than one image is sent.
metadata:
  version: "1.0"
  author: Image Studio
---
# Several images at once

## Number them and give each a job

- The model sees the images in the order they're sent. Refer to them as **Image 1, Image 2, …** in that order, and say what each one is for:
  - the image being edited (always first),
  - subject or character (who or what to show),
  - an item to copy (and exactly which one),
  - style, texture or medium,
  - layout or pose,
  - colours,
  - background or setting.
- If the user gave an image a role or a note in the app, follow it exactly.

## Say what moves and what stays

- Name the exact thing to take from each image: "the necklace and star on the middle lizard in Image 2", not "the details from Image 2".
- Say where it goes in the result and at what size.
- Say what must NOT be taken: "don't copy the greenery on the ground", "don't change Image 1's colours".
- Say what stays unchanged from the edited image (pose, background, lighting, other subjects).
- For style transfer: say what to take (palette, brush texture, medium) and describe the new subject separately, so the reference's subject doesn't leak in.

## In this app

- In `edit_image`, list `image_ids` with the image being changed first, then the references in the order you describe them.
- Only send images that help. An unrelated earlier image can pull the result off course.
- A person's identity from a photo is never guaranteed; say so if the user expects an exact likeness.

## Check the result

Check each reference's job was done (the right item copied, nothing extra copied) and that the edited image kept what it should.
