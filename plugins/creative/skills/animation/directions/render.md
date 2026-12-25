# Render the pictures

<purpose>
Read from `SKILL.md` steps 5 and 7. Draw the film picture by picture in a browser, small for review and once at full size.
</purpose>

## Every picture is a function of time

<rules>
The same second always gives the same picture, whatever was drawn before it. Parallel workers, resuming a stopped render, redrawing one shot, and exact before-and-after comparison all depend on this. Derive variation from a seeded hash, store simulations before reading them, and never read the clock.
</rules>

## Choose the host

<host>
- **A character film of its own**: a three.js page drawn by the bundled renderer below. A minute and a half with two dancers, sets, and simulated cloth has been finished with this approach on a machine without a graphics card.
- **Character shots inside a `creative:motion-design` piece**: render them with the same renderer on that piece's timing data object and hand it the encoded clip with its first and last second, to be placed like any other video, or mount the scene in the composition when a test shot renders fast enough there.
</host>

## Set up the page

<page>
Copy [render-frames.mjs](../assets/render-frames.mjs) into the project root, where `node_modules` holds `playwright` and `three`. The page exposes one function:

```html
<!doctype html>
<meta charset="utf-8" />
<script type="importmap">
  { "imports": { "three": "./node_modules/three/build/three.module.js", "three/addons/": "./node_modules/three/examples/jsm/" } }
</script>
<script type="module">
  import * as THREE from 'three';
  import { loadFilm } from './film.js';

  const size = new URLSearchParams(location.search);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(Number(size.get('w') ?? 640), Number(size.get('h') ?? 360), false);
  const film = await loadFilm(renderer); // models, fonts, and simulations, before the first picture
  window.renderAt = async (seconds) => {
    film.draw(seconds);
    return renderer.domElement;
  };
</script>
```

Assign `window.renderAt` last: the renderer waits for it, so it doubles as the sign that loading has finished. A 2D canvas works too when `renderAt` resets its whole drawing state first. Values in the page's address, such as `film.html?view=turn`, let one page draw the turn sheet, joint sheet, and film.
</page>

## Commands

<commands>
```bash
# does every second repeat exactly, in any order?
node render-frames.mjs film.html --check 3.2,69,50

# a preview of the whole piece with sound
node render-frames.mjs film.html --to 82 --width 640 --frames out/preview --fresh --out preview.mp4 --audio song.mp3

# every picture of one second as a sheet
node render-frames.mjs film.html --from 35 --to 36 --width 640 --frames out/strip --fresh --sheet strip.jpg

# only the character, larger, from the same pictures
node render-frames.mjs film.html --from 35 --to 36 --width 640 --frames out/strip --sheet close.jpg --crop 240:300:200:40

# seconds 35 to 37.5 drawn again inside the finished preview, which is then joined anew
node render-frames.mjs film.html --to 82 --width 640 --frames out/preview --redraw 35-37.5 --out preview.mp4 --audio song.mp3

# the final render: drawn 1.5 times larger and shrunk for smooth edges
node render-frames.mjs film.html --to 82 --width 1920 --ss 1.5 --frames out/final --fresh --out master.mp4 --audio song.mp3
```

- Without `--fresh`, a stopped render goes on where it stopped, and pictures already drawn stay as they are. After a change to a few shots, repeat the command that made the folder with `--redraw` and their seconds; after a change that every picture shows, such as a body, light, or grade, use `--fresh`. Anything else leaves old and new pictures in one film. Simulated hair and cloth can differ until the next restart, so redraw up to it.
- Pass `--browser <path>` when Playwright's own browser is not installed.
- On a small or shared machine, leave one core free and run one heavy render at a time.
</commands>

## Plan the time

<cost>
Measure before promising. Draw one second at full size, multiply, and tell the user the measured time with a margin. For scale: a film with two characters of 60,000 to 80,000 triangles, sets, and cloth took about 0.2 s a picture at 640 wide and 2.7 s at 1920 wide with `--ss 1.5`, for each of three workers on four cores without a graphics card. Its 82 seconds took 36 minutes in all, where the drawing alone works out at 30, so add at least a fifth to the multiplied time.

When a wait is longer than promised, send the finished part without being asked, with its known faults named.
</cost>

## Deliver

<delivery>
- Check the master with `ffprobe`: length, picture count, size, and sound.
- When sound was supplied, compare it with the original: the offset must be 0 ms.
- Make a lighter copy for phones, then look at faces in it, because compression softens them first: `ffmpeg -i master.mp4 -c:v libx264 -crf 20 -maxrate 9M -bufsize 18M -c:a copy -movflags +faststart share.mp4`.
- A page that shows the film or its pictures must work when its HTML file is opened alone: put every picture and clip inside the file, then open that one file from an empty folder.
</delivery>
