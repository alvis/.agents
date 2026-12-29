# Edit, render, and hand over

<purpose>
Read from `SKILL.md` steps 8 and 9. Turn accepted shots into one locked edit, then into files that are proved to be what was approved.
</purpose>

## Edit

<edit>
1. **Join the shots silent, with straight cuts,** every frame of the plan once. The result has exactly the plan's number of frames; if it has not, a shot is wrong, not the edit.
2. **Compare two edits around the main moment**, such as holding a second longer before it or cutting to it sooner. Keep the better one, and show both on board 4.
3. **Change times only in the shot table.** A shot that needs more or fewer frames goes back to its maker with new numbers, and every later shot moves with it. When a locked song or narration would move, ask the user first.
4. **Add the sound.** Write a cue list: time, what is heard, what it belongs to on screen, file, and rights. Use only sound that is original or cleared. `creative:music` owns loudness and mixing.
5. **Write the captions** from the approved words and measured times. They stay inside the platform's safe area, leave before the shot that contradicts them, and never cover what the shot is about.
6. **Watch it twice**, once with sound and once without. It must be understood both ways.

Then present board 4. Its answer locks the order, the lengths, the words, and the sound; a later change returns to this step and to the board.
</edit>

## Render

<render>
1. **Try the hardest seconds first** at the final settings: one cut, the fastest movement, the darkest gradient, and the smallest type. Banding, smeared movement, and broken type show here and not in a preview.
2. **Render the master once**, then make the smaller copies from it, never from another copy. When every accepted shot is already at its final quality, joining them is the render.
3. **Name the master** under `film` in the plan and run the script with `--final`.
4. **Measure every file** with `ffprobe`: size, frames, length, picture format, colour tags, and sound channels, against the plan and the platform. A new format has its own plan page with the same frames, and its own look at every shot, because a layout made for a wide picture can lose its subject in a tall one.
5. **Watch every file from start to end** at normal speed with sound. Compare the words on screen with the approved words, letter by letter.
6. **Fill in the plan's final checks**, one row for each with what was expected, what was seen, and the evidence. `UNCHECKED` stays visible; it is never written as a pass.

A fault goes back to the step that owns it. Render again only what it touches, then repeat the checks on the new file, since the old results belong to the old one.
</render>

## Hand over

<handover>
After board 5, give the user the master, the small copy, the caption file, the plan with its checks, the command that renders the film again with the versions of the programs used, a list of materials with their rights, and what is known to be imperfect. Register the materials and the render through the `track` action of `creative:motion-design`, and record the approval through its `review` action.

Publishing is the user's act, whatever board 5 says.
</handover>
