# Profile artwork

[Hoodie portrait](hoodie-portrait.png) is the approved likeness reference. [Coding cutout](coding-cutout.png) is the original full-resolution desk illustration. The nine 640 × 640 pose PNGs include the typing pose and the drawings that bridge the facepalm, headphone lift, and release. The [window frame](window-frame.png) and [Guaraná can](guarana-can.png) are transparent layers. [Prompts](prompts.json) records the inputs used with the built-in image generator.

The avatar has a chibi head, relaxed shoulders, a small closed-mouth smile, and soft brown linework. The charcoal hoodie, lilac drawstrings, and navy headphones tie it to the profile portrait. Keep the laptop lid plain and the area around the illustration transparent for both GitHub themes.

## Rebuild the GIF

From the repo root with Node.js and FFmpeg on `PATH`, run the build command.

```sh
node assets/source/build-gif.cjs coding-avatar-preview.gif
```

The script reads [the typing pose](poses/typing.png), the other pose drawings, the 1254 × 1254 window frame, and the 384 × 384 can layer. It builds a 410 × 338 GIF with 270 frames over 18 seconds and cleans up the temporary frame files. Use a fresh filename for each preview.

The loop starts with typing. The facepalm starts around 4 seconds, and the headphones go on around 9 seconds. The seated dance lasts about 4 seconds, with rising notes during the moonlit part of the window cycle. Then the headphones go back around the neck and typing resumes.

For pose edits, export the revised sprites at 640 × 640 with their desks and laptops lined up to the typing pose. [`render-frames.cjs`](render-frames.cjs) controls the timing and composites the window, desk, laptop, and can. [`morph-poses.cjs`](morph-poses.cjs) uses coordinates for the face, hands, and earcups to ease each drawing into the next. [`encode-gif.cjs`](encode-gif.cjs) stores the changes between frames with a shared palette.

In the window, `fujiRidge` and `snowLine` define Fuji's silhouette and snowcap. Two lower ridges give it depth, with the red torii on the right one. `blossoms` places the five-petal flowers on their branches, and `petalPaths` sets the speed and path of the drifting petals. Each path repeats a whole number of times over the 18-second GIF.

The profile README displays the GIF above the language card at 224 px wide. Review a new GIF at that size on a light and dark background before replacing [the animated asset](../coding-avatar.gif). Extract its first frame for [the reduced-motion still](../coding-avatar.png).

```sh
ffmpeg -i coding-avatar-preview.gif -frames:v 1 -pix_fmt rgba -update 1 coding-avatar-preview.png
```

## Name artwork

The name uses Georgia Bold for Eduardo and Georgia Italic for Rambauske. The transparent [light](../profile-name-light.png) and [dark](../profile-name-dark.png) PNGs display at 320 px wide. The light version uses `#332833` and `#705088`. The dark version uses `#F4E8DE` and `#D5B7ED`.
