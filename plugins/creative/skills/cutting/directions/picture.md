# Cut the picture

<purpose>
Read from `SKILL.md` step 4, once the words hold on their own. Decide what the viewer looks at in every second, and make each change of picture feel like the thought moved on, not like the video was cut.
</purpose>

## When rules disagree

<priority>
Keep the feeling first, then the story, then the rhythm, then where the eye is already looking, and matching positions last. A cut that feels right with a hand in another place beats a matching cut at a dead moment.
</priority>

## Hide or show a join

<joins>
Every join in one camera's speech leaves a jump in the picture. For each one choose, in this order:

1. **Cover** it when there is something to show that the words are about.
2. **Change the size** when there is not: at least 15 % larger or smaller, or it looks like a bump. Use two sizes, wide at 1 and close at 1.15 to 1.25, or more when the recording is larger than the delivery. Keep the eyes at the same height in both: with the eyes at height `e` of the recording, from 0 at the top to 1, the close framing's `y` is `e + (0.5 − e) / scale`, and `x` follows from the face the same way. Eyes at 0.38 and a scale of 1.2 give 0.48.
3. **Leave the jump** in a fast, informal piece where jumps are the style from the first seconds. A single one looks like a mistake.

A morph, dissolve, or generated in-between picture is not a fourth choice: it bends faces and tells the viewer something was removed.

Change size at the start of a thought and hold it until the thought ends. Closer for the point, the doubt, or the personal line; wide for a new subject. A change at every join turns into a tic.

Cut where the face rests: eyes open, no half gesture, mouth about to speak or just closed. Move an edge by a few pictures inside the silence to find it, and do the same for the first and last pictures of the whole piece, which stay on screen as its cover and its end.
</joins>

## Covers

<covers>
- Show what is being said while it is being said. The picture arrives on the word it belongs to or up to 0.4 s before it, never after. A picture that only fills time weakens the words: stay on the face.
- Stay on the face for the promise, an admission, a feeling, an opinion, and the ask. Never cover the moment a voice changes to save a join.
- Let a cover start at least half a second before the join it hides and end as long after it, or exactly on another join: less face than that between two changes is a flash. When the cover would then arrive before its words, let the join show as a change of size instead.
- Two seconds is a usual minimum for a picture with something to read or understand.
- Let sound and picture change at different moments where a scene turns: bring the screen in 0.2–0.4 s before the presenter finishes the sentence, or let their voice run on over it. In slower pieces use 0.5–1 s. A joke or a before-and-after wants both at once.
- With a second camera or a listener on their own recording, a cover from it is the other angle; use the same second once the two are in step.
</covers>

## Screen recordings

<screen>
Each action has four parts: the viewer finds the target, the click or typing, the response, the result. Keep all four and their order, and cut everything else. In the cut list an action is a run of covers over one clip, each starting where the one before it ends: here typing at three times the speed, the click with a short wait, and the result.

```json
{ "source": "screen", "in": 6.0, "over": "how", "start": 1.0, "length": 2.0, "speed": 3 },
{ "source": "screen", "in": 12.0, "over": "how", "start": 3.0, "length": 0.8 },
{ "source": "screen", "in": 17.1, "over": "how", "start": 3.8, "length": 3.2, "moves": [{ "at": 0.4, "scale": 1.8, "x": 0.4, "y": 0.35, "over": 0.6 }] }
```

- **Waits**: cut from the click to the first change on screen and leave about 0.3 s so the click is felt. Cut where nothing on screen moves and the cursor is in the same place on both sides, or change the framing at that cut. The script compares the two pictures and lists the join as a jump when they differ: a cursor that leaps has to be repaired, a spinner that never rests is a reason to keep it.
- **Typing and scrolling**: play at 2 to 4 times the speed with `speed`, or show the start and the finished text. Faster than that, cut.
- **Framing**: open wide enough to show where in the product this is, for 0.5 to 1 s, then move in before the action starts and hold until the result is read. No framing passes the recording's edge, so a target in a corner stays off center. Do not follow the cursor. Two actions near each other share one framing; for one far away go wide first.
- **Size**: shrink a still to 400 px wide, about a phone held upright, and read it. When the word that proves the claim cannot be read, go closer, even where the script then lists the picture as soft: readable beats sharp.
- **Result**: hold it long enough to read its words aloud twice.
- **Voice**: say what to look for just before it happens. When the voice is longer than the action, hold the last screen with a cover at `speed` 0; never replay the action.
</screen>

## Pace

<pace>
- Change the picture when there is a reason: a new thought, a thing named, an action, a reaction. Without one, a long steady shot of a good speaker holds.
- Vary the length of shots with the energy of the words. Quicken toward the main point, then give it room.
- Put the next subject near where the viewer already looks. After a face in the center, a target in a far corner costs half a second: hold longer or move the framing.
- Something new to see should arrive before the viewer has finished with the old one. In a piece for a feed that is every few seconds; in a testimonial it can be half a minute.
</pace>

## Other shapes

<shapes>
Finish the main shape first, then copy its `cut.json` for each other one: set `size`, give each clip and cover a new framing, and leave the words alone. A change of words goes into the main list first. Covers may need new times, because a small region is read faster or needs a move the wide picture did not. An upright version of a wide recording shows about a third of its width: center `x` on the face, and give a screen recording one readable region at a time instead of the whole window. Look at every shot again, because hands, second people, and on-screen text leave the frame. A search field or menu at the edge of the recording cannot be framed lower; add plain background around the recording first, `ffmpeg -i screen.mp4 -vf "pad=iw:ih+600:0:300:color=0xF4F5F8" -c:v libx264 -crf 16 screen-tall.mp4`, and frame that. Keep faces, captions, and proof out of about the top 260, bottom 320, and right 120 pixels of a 1080×1920 video, where the apps lay their own buttons and texts; the apps move these, so preview in the app when it matters.
</shapes>
