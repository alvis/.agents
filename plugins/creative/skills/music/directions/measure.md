# Measure the recording

<purpose>
Read from `SKILL.md` step 5, or on its own for a recording the user supplies. Turn one accepted recording into a timing map that any other work can follow.

The recording sets the clock. The plan's durations are targets a model may miss, lyric text holds no performance timing, and a loudness detector finds no meaning, so everything is measured from the one accepted file.
</purpose>

## Settle the recording first

<audio-first>
Finish repairs, silences, and added sounds ([refine](refine.md)) before measuring words, because every edit moves them. Approve by ear before anyone sees a picture with it: a polished visual makes any soundtrack feel convincing.
</audio-first>

## Beats, tempo, and sections

<beats>
```bash
npx hyperframes beats take.wav --json    # beat times and a tempo
npx hyperframes audio take.wav --only downbeats,sections
```

- Fit a straight line through the beat times (beat number against seconds): its slope gives the exact tempo, and it gives an exact time for every beat. Use these rather than the printed tempo, which is rounded. The tool also fills in beats inside silences, and its times can sit about 5 ms after the attack, well inside the [tolerance](#lock-the-timing).
- Predict the beats of the last section from that line and compare them with the measured ones: an error of 0.1 BPM is about 50 ms off after a minute. When they drift, the tempo changes, usually at a join in a repaired take, so fit each stretch on its own.
- Downbeats and sections found from the signal are guesses. To find the first downbeat, start from a bar line you can hear, such as the first stressed sung word or a change of bass or chord, then count whole bars back to the first full bar of the recording. It is often not the first beat found, because many songs begin with a pickup. Take section names from the plan. For a supplied recording, measure sections before cutting silences into it, since a cut misleads the tool; when nothing in the music changes, report one section and its repeating length rather than inventing parts.
- Prefer the planned tempo over its half or double.
- Without `hyperframes`, decode to mono, take the rise in loudness every 10 ms, score every tempo from half to twice the planned one by the rises on its beats, and refine the best with the same line.
</beats>

## Words

<words>
1. Use returned word times when the generation call gives them. Observed with `music_v2_5` in October 2026: it returned none, and `scribe_v1` with word-level timing, run on the take, supplied them. Forced alignment (the recording plus its known lyrics) is the alternative when transcription garbles sung words.
2. Map the transcribed words onto the approved lyric in order. Sung transcription misspells, merges, and drops words; the approved lyric is the text, the transcript supplies only times.
3. Treat every time as editable. Long vowels, repeats, and overlapping voices give wrong boundaries, so have the user confirm the words that something important will be timed to.
4. Keep only what the caller uses: phrases for readable lyrics, words for highlights and hits, single sounds only for a face that sings. Loudness is not a mouth shape.
</words>

## Silences

<silences>
Confirm every planned silence on the audio with `ffmpeg -i take.wav -af silencedetect=n=-50dB:d=0.2 -f null -`. In the same October 2026 run, seven sections landed within about 0.1 s of plan, yet a planned silent break was sung through. When a silence is missing, [cut it in](refine.md#add-silences-and-sounds). Report when the music returns between beats, because anything counted in beats has to restart there.
</silences>

## Timing map

<timing-map>
Save one `timing.json` in the `music` folder. Times are seconds in the file. Sections run back to back from the first downbeat, so an end belongs to the next section; what comes before is lead-in or pickup, and what follows the last one is tail:

```json
{
  "file": "takes/bells_audio-final_v03.wav",
  "sha256": "<hash>",
  "duration": 82.0,
  "bpm": 120.02,
  "firstDownbeat": 0.08,
  "beatsPerBar": 4,
  "sections": [
    { "name": "intro", "from": 0.08, "to": 4.08 },
    { "name": "verse 1", "from": 4.08, "to": 20.08 }
  ],
  "words": [{ "text": "bells", "from": 4.52, "to": 4.96, "singer": "a" }],
  "silences": [{ "from": 35.36, "to": 36.05 }],
  "sounds": [{ "at": 35.62, "name": "croak" }]
}
```

- `silences` are where all the music stops, not the gaps between notes. `sounds` are the ones laid over the music on purpose. Leave out a list that nobody needs.
- `firstDownbeat` is the first beat of the first full bar, on the fitted line. A second of the recording is beat `(seconds − firstDownbeat) × bpm / 60`, counted from 0, so every multiple of `beatsPerBar` starts a bar and pickup beats are negative. Bar 3 beat 1 is beat 8.
- When the tempo changes, replace `bpm` with a `beats` list of every beat time from `firstDownbeat` on.
- When the file's hash no longer matches, the map is stale: measure again before using it. The one exception is a master with the same start and length as the measured file: confirm that, then update `file` and `sha256`.
</timing-map>

## Lock the timing

<lock>
Something is in sync with the music when it lands within one video frame (40 ms at 25 fps) of its measured beat or word, under the roughly 45 ms audio lead viewers start to notice. This is the default tolerance for every caller.

Repair the take through [refine](refine.md) and measure again when a section drifted over half a bar, or the hook, a planned break, or a section is missing. Reshape the work around a take only when the user prefers that take as it is.
</lock>
