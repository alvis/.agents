# Review the movement

<purpose>
Read from `SKILL.md` steps 3 and 6. Find what a viewer will call strange before the viewer does. Movement faults last one to five pictures, so neither a contact sheet of the whole film nor its author's eye is enough.
</purpose>

## Measure

<measure>
Export the sampled movement of each character and run the script from this skill's root:

```bash
bun run "<loaded-animation-root>/scripts/measure-motion.ts" motion.json
```

```json
{
  "fps": 24,
  "height": 1.35,
  "joints": {
    "foot_L": [[0.1, 0.05, 0], [0.1, 0.05, 0]],
    "lowerLeg_L": [[0.1, 0.2, 0], [0.1, 0.2, 0]],
    "hand_L": [[0.3, 0.5, 0.1], [0.32, 0.5, 0.1]]
  },
  "bones": [["lowerLeg_L", "foot_L"]],
  "planted": { "foot_L": [[0, 1]] },
  "hands": ["hand_L"],
  "turns": { "head": [12, 15] },
  "widths": { "hem": [0.55, 0.56] },
  "cuts": []
}
```

Every list holds one entry per picture. Collect them in the film page: for each picture draw that second, then read `bone.getWorldPosition(new THREE.Vector3()).toArray()`, so all layers have run. For `planted`, use the ranges the leg solver held, and the toe instead of the ankle where a foot pivots. `--help` explains each field, and the script owns the limits. Data with a gap, a misspelled key, or a number the solver failed to compute exits 2 and names the place: repair the export, since nothing was measured. Fast steps and camera cuts can exceed them for a good reason: look at each finding, then repair it or note why it stays.

Also list, from your own scene data, every picture in which one character hides another's face and every place where a hand, prop, or partner enters a body; rounded shapes around the bones are exact enough to find them. A number proves a fault, never its absence: faults of shape, likeness, and charm show only to the eye.
</measure>

## Look

<look>
| Look at | For | How |
| --- | --- | --- |
| Turn sheet of each character, 24 angles beside the style sheet | Likeness, swapped or squashed parts, details that change sides | One picture every 15 degrees |
| Whole piece, every 6th picture | Story, staging, repeated poses, empty stretches | `--every 6` |
| Every picture of turns, jumps, landings, crossings, contact, and fast steps | Snaps, tears, detached arms, hidden faces | A strip of each second |
| Every picture one second either side of a scene change | Several things changing at once, hair that whips | A strip across the cut |
| Crops at full size of the places above | Ragged hems, hair through skin, dark specks | Faults disappear at preview size |

Judge the movement in this order, and stop at the first level that fails: the body stays solid in every turn; joints bend like joints; weight shifts and lands; it reads as the style sheet's character; parts stay out of each other.
</look>

## Ask someone who did not build it

<reviewer>
Give a fresh reviewer the renderer and the preview, not the notes, following `essential:directions/delegate.md`. Makers miss their own faults and describe them as small.

```text
<goal>
Decide whether this film may be shown. The user's last complaint was: "<their exact words>".
</goal>

<method>
Render it yourself. Look at every picture of <turns, jumps, contact, crossings, scene changes> and at full-size crops.
</method>

<report>
Pass or fail first. Then each fault as: time · what is visibly wrong · cause if known · exact change · how to tell it is fixed. Grade each as blocker, major, or minor. Say what you did not look at.
</report>
```

A fault in the main action (the turn, the dance, the hug) is a blocker however brief it is. Never write it off as a small remaining flaw.
</reviewer>

## Repair

<repair>
1. Look for one cause behind several faults before treating them one by one; skirt snaps at eight different times have come from a single rule that switched on too fast.
2. Change the cause, then draw only the affected seconds again with the renderer's `--redraw` and look at every picture there.
3. Check two other moments that use the same clip, simulation, or helper, because a repair often moves the fault.
4. When the same complaint survives two repairs, question the method instead of tuning it a third time.
</repair>

## Read what a viewer says

<gotchas>
| The viewer says | Likely cause | Change |
| --- | --- | --- |
| "Distorted when turning" | Flat drawings swapped by angle, or joints that collapse | One solid body; dual quaternion skinning |
| "Like a puppet" | Limbs without shoulders and hips, invented movement, arms too large on fast steps, both arms straight out | Recorded movement, bent elbows, smaller arm swing |
| "They are not moving" | Feet planted, knees straight, small in the frame, new pose without travel | Travel, knee bends, weight shifts, a closer camera |
| "On a string" | A jump without crouch or landing | The five parts of a jump |
| "Looks like plastic" | Smooth shading and shine everywhere | Two flat tones, shine on hair only, paper grain |
| "Lacks detail" about a face | The face is small on screen, or noise removal wiped it | A closer shot; less noise removal |
| "Abrupt" at a scene change | Light, framing, and place change at the same moment | Change one at a time and carry something across |
</gotchas>
