---
name: animation
description: Builds and repairs animated characters that move like living beings, as solid 3D bodies with a drawn or rendered look, recorded human movement, hand-set jumps and contact, and simulated hair and cloth. Use when animating a character, using motion capture or body tracking, or fixing characters that look stiff, puppet-like, or distorted when they turn.
requirements:
  model: capable
  effort: deliberate
---

# Character Animation

<purpose>
Own how a character is built, moved, drawn, and checked, from a style sheet to finished pictures. It serves any piece whose characters walk, turn, dance, touch, or carry something.
</purpose>

## Boundaries

<boundaries>
- Use for: designing a character's body and drawn look, fitting recorded movement to it, setting key poses, simulating hair and cloth, rendering character shots, and diagnosing movement a viewer calls stiff, strange, or distorted.
- Do not use for: the brief, story, type, brand, or edit of a video (`creative:motion-design`, which calls this skill for character shots); a film whose shots come from several skills (`creative:studio`, whose passed-on approvals count as the user's); a character who sings or dances to a song (`creative:musical`, which loads this skill first); a flat mascot that only blinks, sways, or slides through a video (`creative:motion-design`).

<IMPORTANT>
A real person appears as a clearly stylised character. Never produce lifelike footage of a real person doing something they did not do; say so when the style is chosen, before anything is built, and offer recognisable features (hair, clothes, a signature object) in the chosen style instead.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: what each character does on screen, and a style sheet or reference pictures. Without a sheet, draw one and get it approved first; the look is the cheapest thing to change on paper and the dearest in a finished body.
- **Optional**: shot timing, movement recordings (motion capture files or a body-tracking export), props, sets, output size, and a deadline.
- **Prerequisites**: Blender's Python module `bpy` to build bodies (a simple body can be built in three.js instead), `three` and `playwright` in the project to draw them, `ffmpeg`, and Bun for the measuring script. Ask before installing a missing one.
</inputs>

## Choose the technique

<technique>
Choose by the hardest thing the character does, not by the first shot.

| The character | Build | Reason |
| --- | --- | --- |
| Turns, walks, dances, hugs, or is seen from more than one side | One solid skinned body, drawn with two flat tones and an ink line | A flat drawing has no side or back, so every turn swaps or squashes it; more polish on flat drawings does not repair this |
| Faces the viewer throughout, with small gestures | Flat layered drawings with jointed limbs | Fast and close to the sheet; also right for a storyboard or mock-up of a film whose bodies come later |
| Must look like real skin, hair, and fabric | Blender Cycles on a graphics card | On a 4-core machine without one, a single character took about 3 minutes per Full HD picture, or days for a minute of film; ask for hardware or choose the drawn look before building |
</technique>

## Workflow

<workflow>
Read a step's file when the step begins.

1. **Agree on the look in one still picture**: every character beside the others, in the film's light, next to the style sheet.
2. **Build the bodies** on one shared skeleton contract, following [character](directions/character.md).
3. **Test the hardest movement first.** Render about 20 seconds, or less when the whole piece is short: a slow full turn of every character, then the most difficult movement or contact in the piece. Review it as in step 6 and show it to the user. Every later shot inherits a fault in the method, and this test is where it costs a clip instead of a film.
4. **Animate** the shots following [movement](directions/movement.md): recorded movement for steps and grooves, key poses for jumps, contact, and jokes, simulation for hair and cloth.
5. **Preview small** following [render](directions/render.md): the whole piece at 640 px wide.
6. **Review and repair** following [review](directions/review.md) until a reviewer who built none of it passes the piece.
7. **Render once** at full size, look at the riskiest moments again in the real pictures, and deliver.

When several agents build at once, give every file one owner, agree on the skeleton contract and the time function before anyone starts, and copy an approved version before changing it.
</workflow>

## Verification

<verification>
- The measuring script in [review](directions/review.md#measure) passes for every character, or each remaining finding is listed with the reason it is acceptable.
- The renderer's `--check` returns the same pictures at out-of-order times.
- A 24-angle turn sheet of each character shows one solid body whose details stay where they are fixed, and reads as the style sheet's character from every side.
- Every picture of each turn, jump, landing, crossing, contact, and scene change was looked at in order.
- An independent reviewer passed the preview, and their blockers were re-checked after the repair. When no other agent can be started, say in the report that only its maker reviewed it.
- Movement recordings carry the credit and licence their source asks for, recorded through `creative:motion-design` `track`.
</verification>

## Completion

<completion>
Report the finished files, what was checked by measurement and what by eye, the remaining faults with their times, and that nobody has watched it at full speed when that is so. Ask the user to watch once with sound and give rough times of anything odd: still pictures do not show how movement feels.
</completion>
