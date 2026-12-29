# Narrate the video

<purpose>
Read from `directions/motion-design.md` step 3 when a spoken voice leads, and again before the storyboard is timed. It turns the approved words into one finished recording with a measured time for every word, which then sets every scene, sound effect, and music section. `creative:music` scores around it with its recipe M8.
</purpose>

## Write for the ear

<script>
- One idea per sentence, short enough to say in one breath. Read it aloud before paying for a take; rewrite any line that needs a second try.
- Set the length from the words: `words ÷ rate`, plus the wordless ending. About 200 words a minute suited an excited developer demo; calmer explanation needs fewer, so measure the first take instead of assuming a rate.
- Give each scene its own line, with one delivery note where the voice changes (excited, deadpan, whispered). One turn to deadpan or a whisper makes the excitement around it audible; a voice at full energy throughout reads as flat.
- Write numbers, names, and symbols the way they are said, and keep the written form for the captions.
- Every claim is on the fact list before it is recorded, because a corrected fact costs a new take and a new timing.
</script>

## Cast the voice

<casting>
- Record the whole approved script with three stock voices that differ in pitch and temperament, and let the user choose by ear. A short sample hides how a voice carries a joke or a list.
- A reference video sets the energy and pace, never the person. Never clone or imitate a real person's voice; use one only with that person's recorded consent.
- The provider's own skill owns models, call shapes, and voice names: for ElevenLabs, [`text-to-speech`](https://github.com/elevenlabs/skills/blob/main/text-to-speech/SKILL.md). Without a budget, [`media-use`](https://github.com/heygen-com/hyperframes/blob/main/skills/media-use/SKILL.md) names the free local voice and transcriber; tell the user it may carry less feeling, because this kind of piece leans on the voice. Clear the paid-call checks in `creative:music`'s takes direction first, and record the voice, model, seed, and rights through `track`.
- An agent cannot hear a take. Report its length, words a minute, and transcript, and leave tone, pronunciation, and charm to the user.
</casting>

## Lock the words

<lock>
<IMPORTANT>
Finish the recording before measuring it. Trimming, tempo, and any other change to its length moves every later word, so a time measured on the raw take is wrong on the finished one.
</IMPORTANT>

1. Trim long pauses without removing the breath before a punchline, make any small tempo change, and even out the level.
2. Transcribe the finished file with word times (for ElevenLabs, [`speech-to-text`](https://github.com/elevenlabs/skills/blob/main/speech-to-text/SKILL.md), or the free transcriber above). The approved script stays the text; the transcript supplies only the times.
3. Match the two in order and list every word that did not match. Fix it by hand or record that line again; a silent guess puts a hit in the wrong place.
4. Write the times into the timing data object that [build](directions/motion-design/build.md#ground-rules) imports, one entry per scene with its words. Scenes start just before their first word rather than on a bar, and hits name a word instead of a second. The music keeps whole bars and changes section on the bar nearest a scene's start; choose its tempo or starting point so the reveal lands exactly. Times in a plan written before the recording are estimates, so label them.
5. Get the recording approved, then set `lead: narration` in the storyboard. A new take after this reopens what the [approval locks](directions/motion-design/music.md#approval-locks) list.
</lock>

## Place music and effects

<mix>
- Brief `creative:music` with the finished recording and its hits: the biggest musical arrival on the reveal, a thinner passage under the quietest line, and the return on the line after it.
- Tie each effect to a visible action and put it on the action's frame, not on the word that mentions it. Rebuild the effect list whenever a scene's timing changes, because an old list still plays and nothing reports it.
- Start with the music about 10 dB under the voice, measured only while someone is speaking; a measure over the whole film counts the gaps and hides music that is too loud. It is a starting point for the user's ear.
- Transcribe the finished mix as well. A word lost there but found in the bare recording is being covered: lower what covers it.
- Make the caption file from the approved script and the measured times, one or two short lines per caption.
</mix>

## Verification

<verification>
- Every script word has a measured time taken from the finished recording, or was corrected by hand and is named.
- No scene, hit, or caption holds a typed time where a word could be named.
- The transcript of the final mix carries every word of the script in order, apart from spelling.
- The user listened to the voice alone and to the final mix, and approved each.
</verification>
