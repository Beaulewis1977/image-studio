---
name: animated-gifs
description: Short looping animations made as animated GIFs by GPT Image 2.6, and turning them into WebP, MP4 or WebM. Use when the user wants an animation, a loop, a moving sticker or a GIF.
metadata:
  version: "1.0"
  author: Image Studio
---
# Animated GIFs

## What the app can do

- GPT Image 2.6 (Sunburst or Flare) makes GIFs when the user picks **Format → GIF**. The user sets the number of frames (2–16) and how long each frame shows (20–2000 ms) in the options. You can't change them; suggest values if they don't fit the motion.
- GIFs don't stream, have no partial previews and can't use a mask.
- The app can convert a GIF to animated WebP, MP4 or WebM, change its speed, reverse it, make a boomerang and more with its ffmpeg toolkit (the convert_media tool, when it's available). Say these are conversions made on the PC, not new generations.

## Write the prompt

- Describe the motion, not just the picture: what moves, how far, and how fast.
- For a smooth loop: describe a start pose the subject returns to at the end ("the frog blinks once and returns to the starting pose").
- Say whether the camera moves; usually "fixed camera, fixed lighting, same background in every frame".
- Keep the subject fully in frame the whole time.
- Small, simple motions work best (a blink, a wave, a bounce, steam rising, a flag flapping).

## Settings to suggest (the user chooses)

- Fewer frames for simple motions (4–6); more (9–16) for smoother movement.
- Frame times around 100–200 ms feel natural; a 9-frame loop at 200 ms lasts 1.8 s.
- Quality Low or Medium first: every frame costs, roughly like one image each (the app's estimate shows it).

## Check the result

Does it loop without a jump? Does the subject stay the same in every frame? If the loop jumps, a boomerang conversion is a free fix to offer.
