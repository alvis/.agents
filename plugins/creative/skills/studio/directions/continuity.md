# Continuity

<purpose>
Read from `SKILL.md` steps 6 and 7. Shots made apart each look right alone, and the fault shows only where they meet. Watch each shot first, then compare every pair of neighbours.
</purpose>

## Watch a shot

<watch>
1. Run the script. A clip of the wrong length, rate, or size goes back before anyone watches it.
2. Give it to a fresh helper that did not make it, following `essential:directions/delegate.md`, with the clip, its row, and what it must show, but not the maker's notes. The helper looks for: the one event being understood; the first and last frames being the ones planned; flicker, sudden jumps, parts cut off or passing through each other; type that is too small or leaves too soon. It looks at full size and at phone size, reports, and changes nothing.
3. Without a helper, watch it yourself and write `its maker` under `Checked by`, which board 3 shows.
4. Record a pass as `accepted`, and a fault under the shot's problems: the frame, what is seen, what was expected, and the command that shows it. The maker repairs it, not the reviewer. The shot is `making` until a new file exists.

When the pictures cannot be opened at all, the shot stays `unchecked`. A successful render command, a file that exists, or a maker's word is not a viewing.
</watch>

## Compare a cut

<cuts>
For each pair of neighbours, put the last frame of the first beside the first frame of the second, and watch about one second either side at normal speed. Extract the frames by number from the finished clips, never from a preview:

```bash
mkdir -p checks
ffmpeg -v error -y -i work/S01/final.mp4 -vf "select=eq(n\,95)" -frames:v 1 checks/S01-last.png
ffmpeg -v error -y -i work/S02/final.mp4 -vf "select=eq(n\,0)" -frames:v 1 checks/S02-first.png
ffmpeg -v error -y -i checks/S01-last.png -i checks/S02-first.png -filter_complex hstack checks/S01-S02.png
```

| Compare | It fails when |
| --- | --- |
| What leads the eye | The thing the plan says carries across is gone, or appears somewhere the eye is not |
| Direction and speed | Something moving right moves left after the cut, or stops dead |
| Place and size | A subject that should stay jumps, or its size changes a little, which looks like a mistake where a large change looks like a choice |
| Light and colour | The light changes side, or white, skin, or a brand colour shifts |
| Look | Line, texture, type, or camera feel belongs to another film |
| The frame itself | Both shots draw the same frame, so the film holds for one picture; or the movement skips one |

A deliberate break, such as a hard change of place, passes when the plan says so. Record `pass` or `fail` with the path of the picture; the script refuses a pass whose picture is missing or older than either shot, so compare again instead of touching the file; leave `unchecked` what could not be looked at.
</cuts>

## Repair

<repair>
Grade each fault: a blocker stops the film, a major one is repaired before board 4, a minor one is repaired if time allows, and a note is only recorded. Send it to the shot that departs from the plan; when both match the plan, the plan is wrong, and studio changes it.

After a repair, watch that shot again and compare both of its cuts again, because a new last frame can break the cut nobody complained about. When the same fault survives two repairs, question the method with the maker instead of trying a third time.
</repair>
