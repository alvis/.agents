# Production plan

The one page `studio` keeps for a film. The shot table is the truth about frames, makers, and progress: a timeline, a render setting, or a note that disagrees with it is the one to correct. Keep the front matter and the column names, because [the checking script](../scripts/check-production.ts) reads them; a dash means nothing yet, and a `|` inside a cell is written `\|`. Replace every placeholder, and delete what a film does not use.

```markdown
---
fps: 24              # one rate for every shot; a broadcast rate is a fraction, 24000/1001
size: 1920x1080      # one size for every shot, in pixels
duration: 18 s
film: out/film.mp4   # the finished film, relative to this page
---

# <Title>

Message: <the sentence a viewer can say when the film ends>
Audience and place: <who watches, where, with or without sound>
Deliver: <formats and sizes; captions; date>
Limits: <money in total and by provider; what may not be spent, shown, or published>
Look: <the one visual direction every maker receives: palette, light, line, lens, type, banned looks, reference files>
Sound: <the approved song or narration, its file and hash; or who makes it and when it locks>
Tools: <each program and version found; what is missing and which shot waits for it>
Rights: <each supplied or licensed material with its source; what is still missing from the user>

## Shots

Frames count from 0 over the whole film and include both ends, so 18 s at 24 fps is 0–431 and the next shot starts one after the last ends.

| Shot | Frames | Made by | File | Status | Checked by |
| --- | --- | --- | --- | --- | --- |
| S01 | 0–95 | creative:animation | — | planned | — |
| S02 | 96–203 | creative:motion-design | — | planned | — |
| S03 | 204–323 | creative:animation | — | planned | — |
| S04 | 324–431 | creative:motion-design | — | planned | — |

- `planned`: not started. `making`: no finished file yet.
- `unchecked`: the file exists and nobody has watched it. It never counts as done.
- `accepted`: the script measured the file and the one named under Checked by watched it and passed it. `helper` is a reviewer that did not make it; `its maker` means nobody else could.

### S01 — <what the viewer learns>

- Event: <the one thing that happens>
- First frame, last frame: <what is where, which way it moves, where the light comes from>
- Object and camera: <what moves in the scene; separately, what the camera does>
- Needs: <materials, approvals, and shots it waits for>
- Accept when: <what a viewer must see, and what would fail it>
- Problems: <frame, seen, expected, and the command that shows it; closed when rechecked>

## Cuts

One row for each pair of neighbours. A shot that changes sets both of its cuts back to `unchecked`. `Frames compared` holds only the path of the picture, relative to this page.

| From | To | Carries across | Result | Frames compared |
| --- | --- | --- | --- | --- |
| S01 | S02 | <what leads the eye over the cut> | unchecked | — |
| S02 | S03 | <…> | unchecked | — |
| S03 | S04 | <…> | unchecked | — |

## Approvals

| Board | Approved | By, when | Files it covers, with their hashes |
| --- | --- | --- | --- |
| 1 Brief and shots | <the shots, the look, the spending limit> | <who, date> | <the pictures and song shown> |

## Final checks

| Check | Expected | Seen | Result | Evidence |
| --- | --- | --- | --- | --- |
| <length> | <432 frames> | <432 frames> | <PASS, FAIL, or UNCHECKED> | <command or file> |
```
