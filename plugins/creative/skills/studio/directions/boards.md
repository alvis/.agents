# The five boards

<purpose>
Read from `SKILL.md` before each board. Every board asks for the decisions that are cheapest to change at that moment, shows the work itself instead of describing it, and collects an approval the makers can use.
</purpose>

## What each board shows

<boards>
| Board | Shows | Asks | After it, a change costs |
| --- | --- | --- | --- |
| 1 Brief and shots | The message, audience, formats, and look in one picture; a drawing of each shot's first and last frame in order, with its maker; the sound plan; the spending limit by provider; what is missing from the user | Is this the film? Which look? May this much be spent? Where should it render? | A new drawing |
| 2 The rough film | Every rough shot in order with the sound, playing at its real length; song takes to choose from, when the film has a new song | Is each shot understood? Which take? What is confusing, slow, or missing? | A new rough shot |
| 3 The cuts | For each cut, the last frame beside the next first frame, and a short clip across it; the findings; shots only their own maker has checked | Do neighbours belong to one film? Is an odd cut wanted? | A shot made again, and its two cuts |
| 4 The locked edit | The whole film with sound and captions; the two edits compared around the main moment; the exact words on screen | Are the order, lengths, words, and sound final? | A new edit and a new mix |
| 5 The finished files | Each file, playing, with its measured size, length, and sound; the final checks; everything `unchecked`; what was spent | Is this what you want to receive? | A new render |

Show stills as pictures in the board and clips in a small HTML page. Write each clip into that page as a `data:video/mp4;base64,…` address, because the board builder packs pictures but leaves a linked video outside the board without an error; then play the finished board before sending it. Make the clips small copies and say so. Draw first and last frames as simple shapes on board 1; test that they read at 120 px wide, about the size of a video in a phone's list.
</boards>

## Present a board

<present>
1. Run the script and correct what it names, so the board shows a plan that holds together.
2. Present it through `essential:discover`: `interview` for board 1, `options` for the others. It owns how a board is written, checked, and answered.
3. Begin with what changed since the last board and the small choices settled since then, each easy to undo.
4. Ask only what this board decides. Skip a question the user has already answered; show the answer as settled instead.
5. Record the answer in the plan's approvals with the exact files it covers and their hashes. A comment or a requested change is not an approval: make the change and show the board again.

A board also stops work that would get ahead of it: before board 1 is answered, nothing is spent or built but the recording step 2 asks for; before board 2, no shot is finished; before board 3, nothing is edited; before board 4, the master is not rendered.
</present>

## Pass approvals on

<approvals>
The makers ask the user for approvals of their own when they work alone. In a film studio leads, the board has already asked, so the handover note names the approval and the maker continues. Put on the board whatever a maker would need, in this way:

| The maker would stop for | It is asked on |
| --- | --- |
| Story, storyboard, look, character sheet, music plan, renderer, spending | Board 1 |
| The test of the hardest movement, the rough film (`motion-design` calls it the animatic), the choice of a song take | Board 2 |
| A finished shot | Board 3 |
| Captions, sound, the final timing | Board 4 |
| The final render | Board 5, recorded through the `review` action of `creative:motion-design` |

An approval covers only the files it was given for. When a maker needs a decision no board has asked for, take it to the next board; when the work cannot wait, ask that one question alone. Rights to a likeness, a voice, or licensed material are always the user's to confirm.
</approvals>
