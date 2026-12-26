# Cut the words

<purpose>
Read from `SKILL.md` steps 2 and 3. Choose what is said, in which order, and tighten it until it sounds like one good take. Judge everything here by sound alone.
</purpose>

## Read before choosing

<read>
1. Read the whole transcript once without marking. The best line is often late, in a warm-up, or after "okay, last one".
2. Write the message in one sentence. A story, hook, or structure problem goes to `creative:storytelling`; this step works with what was said.
3. Mark every line that serves the message, then the one line the piece cannot live without. Build toward it or open with it.
</read>

## Choose takes

<takes>
- Compare takes of a whole line, not of words. Start from the last complete take, because speakers stop once they are satisfied, and prefer another when it is clearer, warmer, or fits the lines beside it.
- Neighboring lines must match in loudness, speed, and energy. A perfect line from a tired hour sounds wrong between two lively ones.
- Keep a small stumble that sounds human in the best take. Repair only what makes the viewer notice the speaking instead of the point.
- When every take fails, or the message needs a sentence nobody said, write a line to record again instead of building one from pieces.
</takes>

## Order and length

<order>
- Start on the first word that gives a reason to stay: a claim, a result, a question, a moment of tension. Greetings, thanks, "so today I want to talk about", and logos go; YouTube counts who is still there after 30 seconds, and the opening has to keep what the title promised.
- One idea after another, each needed by the next. When two lines make the same point, keep the more concrete one.
- Moving a line is fine when it still means the same there. Check what "it", "that", and "this" point to after the move, and that the tone ends where a sentence ends: a line that rises into a list cannot close.
- End on the ask or the last strong line. Stop within a second of it.
- The cut is as long as its reasons. When it runs over the target, remove whole points before squeezing every pause.
</order>

## Tighten

<tighten>
Remove in this order and stop when it sounds like the speaker on a good day:

1. False starts, abandoned sentences, "let me do that again", talk to the crew.
2. Repeated points and throat-clearing openings ("so basically", "what I would say is").
3. Hesitations between phrases. An "um" welded into a running sentence stays unless a cover hides the join and the melody still flows.
4. Silences, down to a rhythm. Measure the speaker's own usual gap in their best uninterrupted passage and start there. Working editors leave roughly:

| Piece | Between sentences | After the line that matters |
| --- | --- | --- |
| Fast social clip | 0.1–0.2 s | 0.4 s |
| Product video or demo | 0.2–0.4 s | 0.6–0.8 s |
| Interview, testimonial | 0.4–0.8 s | Whatever the speaker left, up to about 2 s |

The gap a listener hears is the silence kept at the end of one clip and at the start of the next. Reach it by extending both into the silence they were recorded with, mostly after the finished sentence.

Equal gaps everywhere sound mechanical. Vary them: short inside a thought, longer before a new one. Keep a pause in which the speaker thinks, feels, or lets a joke land.
</tighten>

## Place the edges

<edges>
- Start a clip at least 0.05–0.08 s before its first word and end it at least 0.08–0.12 s after its last: word times are inexact, and the ends of words are quiet and longer than they look.
- Silences of 0.4 s or more are safe places to cut. Between 0.15 and 0.4 s keep the edge in the middle. Below that, cut only under a cover and only when no better place exists.
- Keep a breath with the sentence it starts. Cut before the breath, never through it, and never leave two breaths in a row. Turn a loud one down instead of removing it.
- Run the render script on `cut.json` after every change. For an edge that falls in sound it prints the nearest quiet moment on each side: take the one that completes the word you keep, or leaves out the one you drop, not simply the nearer.
- A gap longer than the recording left needs room sound, never digital silence, which sounds like a fault. Add a clip of a silent, still moment from the same setup.
- Where the script reports a step in level between neighbors, move the quieter one with `gain` until they match. It fades every join for you.
</edges>

## Lines to record again

<pickups>
Write each missing or failed line in the paper edit's last table, ready to be read aloud, by a person or from a teleprompter:

- in the speaker's own words, taken from how they talk in the transcript, one thought in each sentence;
- short enough for its place: count the speaker's words a minute from the transcript and divide;
- with the line before it to say first, so that the melody fits;
- with framing: the same as the clip beside it, or clearly closer, never slightly different;
- recorded as whole sentences, three takes, a second of stillness before and after, with the same microphone, room, and clothes.

Leave the cut working without them, so that the user can choose whether to record.
</pickups>
