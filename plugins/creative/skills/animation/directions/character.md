# Build the character

<purpose>
Read from `SKILL.md` step 2. Turn a style sheet into one solid body per character that bends, turns, and still looks drawn.
</purpose>

## Agree on the skeleton

<contract>
Write this contract down before anyone models or animates, because bodies, movement, and engine are built against it in parallel:

- **Hierarchy**: `root > hips > spine > chest > neck > head`; `clav`, `upperArm`, `lowerArm`, `hand`, and fingers with `_L` and `_R`; `upperLeg`, `lowerLeg`, `foot`, `toe` with `_L` and `_R`; `prop_*` bones for anything carried; numbered chains for hair, skirt, scarf, ears, and tail.
- **Space**: metres, Y up, facing +Z, so the character's left is +X; soles on y = 0. Give each bone one agreed axis: along +Y from joint to joint when Blender builds the body, or no rest rotation at all when code does.
- **Rest pose**: legs straight, arms about 45 degrees down, palms to the body. Shoulders deform least when the rest pose sits in the middle of their range.
- **Proportions**: each character keeps its own; movement is fitted per character, so export exact rest positions in the GLB.
</contract>

## Model the body

<body>
- Build it with a Blender `bpy` script from named numbers, so a correction to one number rebuilds the whole body. Python is needed here because Blender's scripting has no other language.
- Without Blender, build a simple body in three.js: sweep rounded rings along the spine and limbs into one geometry, weight each point to the two nearest bones with a smooth step across the joint, and place head parts and details as merged shapes weighted to one bone.
- One closed mesh per character, skinned to the skeleton. Clothes that move with the body belong to it; only parts that swing hang on chains.
- Model hair as one closed mass with broad locks on top. Separate thin strands read as tentacles from behind.
- Fasten every detail (brooch, bag, flower) to one bone or surface point. Its side never depends on the camera.
- Big heads and short arms limit staging. Before writing the choreography, measure how close two characters can stand before their hats touch and how far apart their shoulders may be while their hands still meet.
- Compare with the sheet in pictures, not from memory: front, three-quarter, side, and back beside the sheet, until each reads as the same character.
</body>

## Make joints bend

<skinning>
Ordinary skinning averages bone matrices, which caves in a bent elbow and pinches a twisted forearm like a sweet wrapper. three.js skins only that way, so a body that looks right in Blender with Preserve Volume still collapses in the browser.

1. Copy [drawn-look.js](../assets/drawn-look.js) into the project and call `installDualQuaternionSkinning()` before the first render. It patches every skinned material, shadows included. Bones may rotate and move, but neither a bone nor any group above it may be scaled or mirrored once the body is bound: set the character's size in the geometry. The render stops and names the bone when one is.
2. Add helper bones where a joint still loses its shape: a `twist_*` bone halfway along the forearm and upper arm carrying half the twist, and a `fix_*` bone at shoulder, elbow, wrist, hip, and knee turning half of the joint's angle. Drive them from the main bones on every picture; animation never sets them. Dual quaternions bulge slightly on the outside of a sharp bend, which these bones also correct.
3. Render a joint sheet: elbow and knee at 0, 45, 90, and 130 degrees, forearm twisted 0 to 170, arm forward, sideways, and up. Fix the weights here, before any animation hides the fault.
</skinning>

## Paint and outline

<look>
`drawn-look.js` also provides the look:

```js
import { ink, installDualQuaternionSkinning, lamp, paint } from './drawn-look.js';

installDualQuaternionSkinning();
body.material = paint({ map: bodyColors, shade: '#d9a08f' });
ink(body, { width: 0.004, color: '#5a3322' });
lamp.value.set(0.5, 0.8, 0.6).normalize();
```

- `map` must have `colorSpace = THREE.SRGBColorSpace`. The light tone is the painted colour itself, so what was picked from the sheet appears on screen. Pick `shade` as the warm tint that multiplies it in shadow.
- Paint patterns and clothing borders into the texture at a size that stays sharp in close-ups; colours per vertex blur across a triangle.
- Give only hair an extra band of shine; shine on everything reads as plastic.
- The ink needs smooth normals and thins with a vertex attribute `ink` from 0 to 1; use about 0.5 on fingers and faces.
- Check colours in a rendered shot, not on the texture: a warm colour grade can turn a sage green mustard. Correct the grade or the paint until the shot matches the sheet.
- Finish the whole picture, not the character: a soft glow, the scene's colour mood, slightly darker corners, hand-drawn marks, and paper grain, in that order. Change marks and grain 12 times a second, the rhythm of drawings held for two pictures.
</look>

## Draw the face

<face>
- Keep the head round and blank, and lay eyes, brows, nose, mouth, and blush on it as separate drawings. Drawings wrapped onto the head foreshorten by themselves; flat ones must be shifted and narrowed for the angle between head and camera. Correct either kind by hand at three-quarter and side view, and hide what has turned away, so the face stays appealing in three-quarter and side view.
- Prepare the expressions the story needs as blendable sets of the same parts, so any two can mix. Shape keys on the mesh work with `paint` and `ink`, so a face can also be modelled in relief. Render them as one sheet and approve the faces before animating; viewers look there first.
- Blink once in each slot of about 2.7 seconds, at an irregular moment derived from a seed, for about 0.2 seconds. Give each character another seed, or they blink together. Hold a surprised face open.
</face>
