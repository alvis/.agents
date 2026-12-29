# Review a cut

<purpose>
Read from `SKILL.md` step 5, and first when the user brings a cut that feels wrong. The person who made a cut knows what it means to say and no longer sees what it shows, so check it by measurement, then by looking, then through someone who did not make it.
</purpose>

## Measure

<measure>
1. Run the script on `cut.json` and repair what it lists. It finds words cut in half, edges that fall in sound, steps in level, flashes, jumps at the same size, pictures enlarged too far, and clips without sound. It cannot find a wrong take, a lost meaning, or a dull stretch. Keep a finding only with a reason you can write down.
2. Transcribe the rendered cut and compare its words with the paper edit. A missing first or last sound of a word shows up here as another word. When a new transcript is not possible, read the cut the script prints, where a word between tildes is heard only in part, and say in the report that the rendered words were not checked by listening or transcription.
3. Compare `ffprobe` lengths of picture and sound, and the length with the target.
</measure>

## Look and listen

<look>
| Pass | For | How |
| --- | --- | --- |
| Words alone | A thought that jumps, a "this" that points to nothing, the same point twice, a close that does not close | Read the printed cut aloud as one text |
| Each change of picture | Flash, jump of the head, blink, open mouth, half gesture, cursor that leaps | The strips: three pictures before and three after |
| Picture alone | Whether a viewer without sound follows, screens too small to read, a cover that does not match its words | One still a second beside the words said then: `ffmpeg -i v1.mp4 -vf "fps=1,scale=320:-2,tile=6x5" sheet-%02d.png` |
| Opening | A reason to stay before anything else | Pictures and words of the first five seconds only |
| Private information | Anything named in the preparation notes, at every size the framing reaches | Stills of each screen shot at full size |

An agent cannot hear the melody of a sentence, a breath, or a change of room. List the joins most likely to be heard, with their times, and ask the user to listen to those.
</look>

## Ask someone who did not make it

<reviewer>
Give a fresh reviewer the preview, the stills with the words under them, and the paper edit's message, not the notes, following `essential:directions/delegate.md`:

```text
<goal>
Decide whether this video may be shown to <viewer> on <place>. They should come away with one thing. Say what you think it is before reading on.
</goal>

<method>
Read the words as one text. Look at every strip, then at the stills in order. Note where you would stop watching, where you were lost, and where picture and words disagree.
</method>

<report>
Pass or fail first, then the message as you understood it. Then each fault as: time · what a viewer notices · change to make. Grade each as blocker, major, or minor. Say what you did not check.
</report>
```

When the reviewer's message is not the intended one, return to the words, not to the picture. When no other agent can be started, say in the report that only its maker reviewed it.
</reviewer>

## Read what a viewer says

<gotchas>
A viewer names the place where they noticed, which is often after the cause.

| The viewer says | Likely cause | Change |
| --- | --- | --- |
| "Too slow", "it drags" | A point made twice, or the reason to watch comes late | Remove a whole point; move the claim first. Shorter pauses come last |
| "Too fast", "breathless" | Every pause has the same short length | Give back the pause before each new thought and after the main line |
| "Jumpy" | Joins at the same size, or a size change at every join | Change size by thought; cover where there is something to show |
| "Sounds edited" | Breath cut in half, a tone that rises into nothing, loudness that steps | Move the edge, use another take, match `gain` |
| "Some words are chopped" | Edges set by the transcript's times instead of the sound | Move each to a quiet moment the script names |
| "I missed what you clicked", "what happened there?" | The framing still moved during the click, or the wait after it was cut to nothing | Arrive earlier; leave the response, and hold the result until it is read |
| "Who is this?", "what is this?" | The cut that made it shorter removed the introduction | Put back the one line that says it, or ask `creative:motion-design` for a name title |
| "Out of sync" | Uneven frame rate, or separate sound that was not aligned | [Prepare](prepare.md) again; never nudge single clips |
| Views drop at one moment | The promise was answered, or a new subject began without a reason | Raise the next question before answering the last one |
</gotchas>
