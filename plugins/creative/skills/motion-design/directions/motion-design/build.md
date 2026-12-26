# Build the picture

<purpose>
Read from `directions/motion-design.md` steps 7, 8, and 10, once `SPEC.md` and `STORYBOARD.md` exist; the rig's timing-free work starts during step 7, and everything from its reference scene on waits for the accepted take's locked timing. HyperFrames owns the composition contract; this direction owns how a storyboard becomes good motion.
</purpose>

## Ground rules

<rules>
- Every frame is a pure function of time. HyperFrames enforces a single paused, seekable timeline; keep it that way: no wall-clock reads, no `Math.random` or other unseeded randomness, no timers, no CSS transitions or animations, no state carried between frames. Seek-safety is what lets snapshots, parallel builders, draft renders, and a later take revision work.
- Time everything from the timing data object locked at the music gate ([music](directions/motion-design/music.md#brief-the-music)), never from hand-typed seconds. It holds the tempo, bar length, and every sync point's measured time, and the scenes import it, so a revised take moves the cut by editing one table.
- Follow the style sheet in the storyboard for palette, type, springs, and banned looks; a scene that needs a new colour or easing adds it to the style sheet first.
- Use only the real assets `creative:research` captured or the user supplied; a product screen is cropped and animated from its capture, never redrawn from imagination.
- Reuse components and functions as much as possible. The hero, recurring props, transitions, and motion functions each live once in shared components or helpers that every scene imports, with per-scene differences passed as parameters; before writing a second copy of anything, extract it into the shared files. Reuse keeps one grammar across scenes and lets one fix land everywhere.
</rules>

## Pacing

<pacing>
These rules come from music videos built this way, where the first cuts were rejected for sitting still:

- One action per shot, and something moves in every shot. A frame that holds fully still for longer than one bar reads as a stall against the pulse; a held reaction or comic pause keeps a breath, blink, or camera drift alive inside the hold. Performance and ambient forms (V1, V7, MUS7) let gestures finish and change little by design; there the light, camera, or environment carries the motion.
- Lay out each shot with [composition](directions/motion-design/composition.md): it says what leads the eye and how attention hands over across a cut.
- Cuts and hits land on beats; big changes land on downbeats or section boundaries.
- Every transition is motivated: an object, colour, or camera move from the outgoing shot carries into the incoming one.
- Keep the camera alive with slow pushes, drifts, or parallax when nothing else moves.
- The words are not the video. Unless the format is a lyric video, on-screen type carries the catchphrases and the story carries the rest.
</pacing>

## Motion from functions

<motion>
Drive continuous motion with functions of time rather than chains of held poses: a function stays smooth at any frame rate and seeks exactly, because its value depends on time alone. Use one wherever a cut between keyed poses would read stiff:

- **Settle**: a [spring](#springs) for every move to a new position, size, or rotation.
- **Blink**: close and reopen the lids over two to four frames at 25 fps, at seeded intervals of roughly two to six seconds, because a faster blink is invisible and a slower or regular one reads as sleepy or mechanical; add an extra blink before a head turn or a change of thought.
- **Idle life**: a sine breath or sway, `A · sin(2πft + φ)`, with its own phase for each part, so a held pose keeps breathing; set `f` to the beat rate (`BPM / 60`) or half of it when the hold sits on the music.
- **Limbs**: rotate each joint (shoulder, elbow, wrist) about its parent with its own slightly delayed function, so arms bend, follow through, and settle; swapping whole-arm drawings between poses reads stiff.
- **Paths**: move along an arc or Bézier curve by eased progress instead of a straight line between keys.
- **Shake and jitter**: seeded value noise of time with a decaying amplitude, never `Math.random`.

With GSAP, pass the function as a tween's `ease`, or drive it from a linear proxy tween spanning the shot whose `onUpdate` sets the SVG attributes from that tween's time; both are recomputed on every seek. Keep these functions in the shared helpers so every scene moves with one grammar.
</motion>

## Springs

<springs>
Cheap motion eases from A to B on a fixed curve; expensive motion has mass: it accelerates, overshoots a hair, and settles. Use a closed-form spring, because its value is a pure function of time and any frame renders without simulating the frames before it. HyperFrames' [motion reference](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/motion.md) owns which properties may bounce; opacity and colour never do.

- **Step response**: for damping ratio ζ < 1 and natural frequency ω, `s(τ) = 1 − e^(−ζωτ) · (cos(ω_d·τ) + ζ/√(1 − ζ²) · sin(ω_d·τ))` with `ω_d = ω·√(1 − ζ²)`, and `s(τ) = 0` for `τ < 0`. It starts at rest, so a move never jerks on its first frame.
- **One spring per target change**: when a value changes target several times (a cursor, a container's width), never restart the spring. Sum one spring per change, each starting at its own time: `x(t) = x₀ + Σᵢ (targetᵢ − targetᵢ₋₁) · s(t − tᵢ)`. Each new spring starts at zero displacement and velocity, so the motion stays continuous, and frame 812 still renders without frames 0 to 811.
- **Edges on different springs**: stretch a tab indicator or a morphing container by driving its leading edge with the snappy preset and its trailing edge with the default one.

Here `target₀ = x₀`. Pick ω from the settle time: the motion stays within 2% of its target after about `4 / (ζω)` seconds, so `ω = 4 / (ζ · settle)`; for the presets below the true settle lands at 75–94% of that estimate, never past it, so a move always finishes inside its beat. Settle times are in beats so a settle finishes before the next change its element makes: snappy, default, and playful elements may change every beat, heavy ones at most every two beats.

| Preset | Use for | ζ | Settles within | Overshoot |
| --- | --- | --- | --- | --- |
| Snappy | Buttons, toggles, cursor, leading edges | 0.85 | Half a beat | Under 1% |
| Default | Cards, containers, camera | 0.8 | One beat | About 1.5%, felt as mass rather than seen as a bounce |
| Heavy | Big type, 3D objects, logo lockups | 0.85 | Two beats, because a slower settle reads as weight | Under 1% |
| Playful | Mascots, stickers | 0.45 | One beat | About 20%, a visible bounce |

Write the presets into the style sheet; a scene that needs another one adds it there first.
</springs>

## Build order

<steps>
Each gate ends with the [critique](directions/motion-design/critique.md) loop on its frames; do not start the next gate before it clears.

1. **Rig.** Fill the [production prompt](templates/production-prompt.md) and save it as `docs/production-prompt.md`. Build the shared components and helpers it names: the hero or character rig from the storyboard's character bible, the spring presets, the motion functions above, and the timing data object. None of these reads a measured time, so build them while the song is generated and picked. Once the music lock clears, build one reference scene end to end on the measured times, usually the hook, and critique it until it sets the bar for the rest.
2. **Stills.** Pose every scene at its beats on the measured times, without motion between them, and run `npx hyperframes snapshot --review`. The stills gate fixes composition, readability, and brand accuracy while they are cheapest to change.
3. **Full pass.** Animate every scene. When several are independent, dispatch each to its own subagent with the production prompt and its storyboard scene in the assignment block; a builder edits only its own scene file and reports bugs in shared files instead of editing them. Send a weak scene back with its problem lines rather than accepting it. Run `npx hyperframes check` and fix every finding before the [animatic](directions/motion-design/render.md#draft).
</steps>

## Polish and sound

<polish>
Run after the user confirms the animatic, so polish spends effort only on approved timing.

- Tune each element to its spring preset.
- Give each transition a short blur, and turn on HyperFrames' render-time motion blur for fast movers where the chosen renderer supports it, as its [motion reference](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/motion.md) describes.
- Place sound effects (clicks, whooshes, hits) on the visible actions and their beats through [`media-use`](https://github.com/heygen-com/hyperframes/blob/main/skills/media-use/SKILL.md), and mix them under the music to the loudness targets of `creative:music`.
- For a looping piece, make the state at `t = duration` equal the state at `t = 0`, so the frame after the last one is the first. A last frame equal to the first shows that image twice at the seam, which reads as a stutter.
- Run `npx hyperframes check`, then the critique loop for the polish gate.
</polish>

## Failure signals

<gotchas>
| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Snapshot differs between runs at the same time | Unseeded randomness or wall-clock use | Derive variation from a seeded hash of the element index |
| Scene looks right in preview but jumps in render | State carried between frames | Recompute every value from time alone |
| Cuts feel late against the music | Times typed in seconds drifted from the measured timing | Re-derive from the timing data object |
| A hero looks frozen between beats | No blink or breath runs through the hold | Add the [blink and idle-life functions](#motion-from-functions) from the shared helpers |
| Limbs or held poses look stiff | Whole poses swap with nothing moving between them | Drive joints and holds with [functions](#motion-from-functions) |
| The same element moves differently between scenes | It was copied into each scene instead of shared | Move it into one shared component or helper and import it |
| Two scenes clash at the cut | Transition not motivated | Carry one element across the boundary |
| A value jumps or kinks when its target changes mid-move | The spring restarted from the new target | [Sum one spring per change](#springs) |
| Motion looks cheap or slides | A linear or default ease with no mass | Use the element's [spring preset](#springs) |
</gotchas>
