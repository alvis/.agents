---
name: cutting
description: Cuts recorded footage into a finished video, from choosing takes and tightening speech to covering joins, framing screen recordings, captions, and loudness. Use when editing a talking head, interview, testimonial, product demo, or screen recording, removing filler words and silences, pulling short clips from a long recording, or fixing a cut that feels slow or jumpy.
requirements:
  model: capable
  effort: deliberate
---

# Cutting

<purpose>
Turn recordings into a cut that sounds like one confident take and shows the right thing at every moment. The words are cut first and the picture second, because viewers forgive a rough picture and leave when they lose the thread. It works with a transcript, a text cut list, and ffmpeg.
</purpose>

## Boundaries

<boundaries>
- Use for: footage that already exists or is being recorded: a presenter, an interview or testimonial, a voice-over, a product demo, a screen recording, a long talk to pull clips from; and for diagnosing a cut that feels slow, jumpy, or confusing.
- Do not use for: the story, hook, or script (`creative:storytelling`); titles, animated graphics, or a video made without footage (`creative:motion-design`); writing or choosing music (`creative:music`); recording provenance or approvals (`creative:motion-design` `track` and `review`).

<IMPORTANT>
- Never change a recording. Every conversion and repair is a new file.
- Keep what the speaker meant. Never build a sentence from pieces of different sentences, put an answer after a question it did not answer, or drop a word that limits a claim ("usually", "in our tests").
- Never generate or clone a person's voice or face to fix a line without that person's agreement. Ask them to record the line again.
- Never make a product look faster or more capable than it was. Cutting a wait is fine; a cut wait under words such as "instantly" or "at once" is not. Where the words claim speed, leave the wait as it was, give its covers a `label` such as "Wait shortened", or ask for another line.
- Get approval before a paid call or before a recording leaves the machine, transcription included.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: the recordings, and what the viewer should come away with.
- **Optional**: script, take sheet such as `creative:demo` writes, target length, where it will be watched, shapes to deliver, brand pictures, music, a video whose pace the user likes, and notes on an earlier cut.
- **Prerequisites**: `ffmpeg` and `ffprobe`, Bun for the scripts, and a transcript with word times, which [prepare](directions/prepare.md#transcribe) explains how to get.
  Drawing captions and converting HDR also need the `subtitles` and `zscale` filters, which `ffmpeg -filters` lists. Homebrew's `ffmpeg` has neither; its `ffmpeg-full` has both, at `$(brew --prefix ffmpeg-full)/bin`.

When the length or the place it will be watched is unknown, choose from the material, say so, and continue; both are cheap to change before the picture is cut.

A take sheet has already chosen: take its times, alternates, and what must be seen into the paper edit, and check them against the transcript instead of choosing again. Where its cells hold two values, the first is the picture's file and the second the voice's.
</inputs>

## Decide what leads

<lead>
One track decides where cuts may fall, and everything else follows it. Choose by the material:

| Material | Leads | Treatment |
| --- | --- | --- |
| One presenter | Speech | Tighten the words, alternate two sizes of the picture by thought, and cover only when there is something to show |
| Presenter and screen | Speech for why, the action on screen for how | Face for the promise, the opinion, and the ask; screen from just before each action until its result is read |
| Voice-over on a screen recording | The action | Cut the waits, then fit the voice; hold a still screen when the voice needs longer |
| Interview or testimonial | The speaker's meaning | Longer shots, real pauses, few covers; stay on the face when the voice changes |
| Several people | The exchange | Show whoever the viewer wants to see, which is often the listener; keep overlaps that carry the mood |
| Long recording into short clips | One complete thought for each clip | Start on the claim, include whatever the claim needs to be understood alone, stop when it lands |
| Montage on music | The music | Take beats from the timing map `creative:music` measures; change the picture on them |
</lead>

## Workflow

<workflow>
Read a step's file when the step begins. When the user brings a cut to repair, begin with [review](directions/review.md), then return to the step that caused each fault. Keep the lines and the order they chose, replace a take only where the one used is broken, and propose any other change of words instead of making it.

Keep the work in one folder: recordings, converted files, transcripts, paper edit, `cut.json`, `preview/` for what is still changing, and `final/` for nothing but what is delivered.

1. **Prepare** the recordings following [prepare](directions/prepare.md): check, convert, sync, transcribe, and look for things that must not be shown.
2. **Choose the words** following [speech](directions/speech.md) and fill in the [paper edit](templates/paper-edit.md). Show it to the user: words and order are cheapest to change here, and the picture work depends on them. When they are away, decide, mark the paper edit unapproved, and go through every step, so that they return to a finished video and a list of what to confirm.
3. **Cut the sound**: write `cut.json` and tighten it until it holds with the picture ignored, following [speech](directions/speech.md#tighten).
4. **Cut the picture** following [picture](directions/picture.md).
5. **Render a preview and review it** following [review](directions/review.md). Repair and render again until its checks pass, then show the user the preview with the open questions and the lines to record again, or finish when they are away.
6. **Finish** following [finish](directions/finish.md): voice, music, captions, loudness, and every shape to deliver.
</workflow>

## Cut list

<cut-list>
`cut.json` is the edit as text: which seconds of which recording are heard, and what covers them. Change it instead of the video, and keep one version for each preview the user saw. The script owns its format, checks it, and renders it with sound and picture in step:

```bash
bun run "<loaded-cutting-root>/scripts/render-cut.ts" --help                                                       # the format
bun run "<loaded-cutting-root>/scripts/render-cut.ts" cut.json                                                     # check, and print the cut as heard
bun run "<loaded-cutting-root>/scripts/render-cut.ts" cut.json --out preview/v1.mp4 --width 640 --strips preview/v1 # preview
```

It lays covers over clips, reframes, moves the frame, and labels a cover. It does not make titles, dissolves, or a presenter in a corner of the screen: pass the rendered cut to `creative:motion-design`, or to the user's own editor, for those.
</cut-list>

## Verification

<verification>
- Every sentence in the cut was said that way, and each speaker would agree that it says what they meant.
- The transcript of the rendered cut matches the paper edit word for word; no word is clipped, doubled, or missing.
- The render script lists nothing, or each finding left has a reason in the report.
- Every change of picture was looked at in the strips, and stills of every screen recording, one a second and one at each sudden change, were checked for private information.
- With the sound off a viewer can follow what happens; with the picture off a listener can follow what is said.
- Loudness, true peak, length, and size were measured on each delivered file, not on the preview.
</verification>

## Completion

<completion>
Report the delivered files with length and shape, the paper edit and `cut.json` they came from, what was left out and why, the findings kept and their reasons, lines worth recording again with where each goes, and what was checked by measurement, by looking at stills, and not at all. Nobody has heard or watched the cut at full speed until a person has: ask the user to watch once with sound and give rough times of anything odd.
</completion>
