# Critique

<purpose>
Read from `directions/motion-design.md` at every gate that produces frames: rig, stills, full pass, animatic, polish and sound, and the final render. Look at the frames as a harsh motion director, not a proud author: score the craft, name the worst problems with timestamps, fix them, and repeat until the gate clears. [Quality](directions/motion-design/quality.md) judges whether the film works for a viewer; HyperFrames' [review reference](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/review.md) owns the sheet commands and the note format this loop uses. That reference says never to score a film out of 10, because a bare score finds nothing to fix; this loop scores anyway, as the user's exit floor for each gate, and keeps the score honest by making every score under 8 name its problem.
</purpose>

## Look at the frames

<inspect>
Open every sheet and look at it properly; a passing `check` is not a look.

| Evidence | Source | Catches |
| --- | --- | --- |
| Craft warnings | `npx hyperframes check --json` | Lines too brief to read, dead stretches, text below the size floor, an empty first frame |
| Beat sheet, cut strips, phone sheet | `npx hyperframes snapshot --review` | Each scene at its start and middle, frames from −0.2 s to +0.2 s across every cut, and the beat frames at 360 px wide |
| Fast-action strip | `npx hyperframes snapshot --range <t−0.25>,<t+0.25> --frames 12` around every whip, slam, morph, or content swap | Pops, overlaps, and text crossing during a swap that a contact sheet steps over |
| Contact sheet of a rendered file | `ffmpeg -i <video> -vf "fps=<30 ÷ seconds>,scale=270:-1,tile=6x5" -frames:v 1 out/contact.png` | The whole film's rhythm on one page; 30 tiles keep each frame large enough to read |
| Phone sheet of a rendered file | `ffmpeg -i <video> -vf "fps=<15 ÷ seconds>,scale=360:-1,tile=5x3" -frames:v 1 out/phone.png` | Text that reads at full size but not on a phone held at arm's length; 15 tiles at 360 px span the whole film, CTA included |
| Loop seam | `ffmpeg -stream_loop 1 -i <master> -c copy out/loop_check.mp4`, then watch the join | A stutter, jump, or colour step at the seam of a looping piece |
| Determinism | Snapshot the same times twice into two `--output` folders and compare `shasum -a 256` of each pair | Unseeded randomness or carried state; any differing pair is a [build failure signal](directions/motion-design/build.md#failure-signals) |

The rig, stills, and full-pass gates work from snapshots; the animatic, polish, and final gates add the rendered-file rows. Save sheets you compare across rounds outside HyperFrames' managed snapshot folder, because it prunes old runs.
</inspect>

## Score

<scores>
Score each dimension the gate covers from 1 to 10. Every covered dimension must reach 8, because 8 is where a harsh director ships the shot without a note and 7 still has a fix they could name. Never average the scores: a strong composition cannot buy back an unreadable line. Every score under 8 names the problem that holds it there, so a score always points at something to fix.

| Dimension | 8 or more means | Gates |
| --- | --- | --- |
| Hook | The first 2 s hold the single most striking image of the film, legible without context | stills, full pass, final |
| Phone readability | Every line meant to be read reads on the 360 px sheet, clear of platform UI bands | every gate |
| Composition | One focal point per frame; the eye knows where to go; nothing collides at a seam | every gate |
| Brand and style accuracy | Real logo, screens, colours, and fonts; the palette, type, and banned looks follow the style sheet | every gate |
| Motion quality | Everything springs with mass, nothing slides on a linear or default curve, no dead frames | rig, full pass, animatic, polish, final |
| Variety | The change and payoff cadence the [storyboard template](templates/storyboard.md) sets holds in every scene | full pass, animatic, final |
| Sound sync | Every hit lands within the [music](directions/motion-design/music.md) tolerance of its measured beat; sound effects sit on visible actions | polish, final |
| Polish | Transitions carry a short blur, scaled text stays crisp, edges do not shimmer | polish, final |

The rig gate scores its reference scene; every other gate scores the whole film.
</scores>

## Hunt list

<hunt>
Every piece bans the defaults under "BANNED by default" in HyperFrames' [spec reference](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/spec.md) (voids, glows, gradients, everything centred or fading in, corner labels and borders) and the "Common faults" in its [motion reference](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/motion.md). This list adds the motion tells those miss, and the style sheet's `Banned` line adds only what this piece bans beyond all three. Look for each on every round, because each is a common tell of rushed or generated motion:

- text overlapping during a content swap;
- anything sliding on a linear curve instead of springing;
- blurry text from a raster scaled past 1:1;
- a dead beat where nothing happens;
- a stutter at the loop seam;
- a fade from black straight into the accent colour.
</hunt>

## The loop

<loop>
1. Score the gate's dimensions and write the round to `docs/review_log.md` in the project: the scores, then the three biggest problems ranked, each as `t=4.2s · where · problem → exact change · what stays`.
2. Fix the three problems, text first, then timing, then detail.
3. Re-snapshot only the affected seconds with `--range`, rebuild the sheets, and score again.
4. Repeat until a round scores every covered dimension at 8 or more. A fix clears only in the round after it, because that round also shows whether the fix broke its neighbour.

When the same problem survives two rounds of fixes, take it back to the storyboard or the user instead of a third attempt, because a repeated failed fix spends a round without new information. At the final gate, also give a fresh subagent only `STORYBOARD.md` and the sheets and ask for its three biggest problems, because the author has seen the intent too often to see the frames.
</loop>

## Completion

<completion>
Report the gate, each round's scores, the problems fixed and the ones still open, and the sheet paths of the last round.
</completion>
