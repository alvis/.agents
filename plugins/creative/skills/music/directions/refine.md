# Refine the music

<purpose>
Read from `SKILL.md` steps 5 and 6 when a measured or auditioned take has a fault, or before mixing and mastering the accepted take.

Improve the weak passage without losing what made the take worth keeping. Refinement starts after a take is chosen; generating, comparing, and storing takes belongs to [takes](takes.md).
</purpose>

## Diagnose the layer

<diagnose>
Name the layer before touching anything; the fix lives in that layer.

| Symptom | Layer | Smallest useful fix | Passes when |
| --- | --- | --- | --- |
| Polished but emotionally empty | Intent, composition | Rewrite the central thought or hook | The idea works without production gloss |
| Awkward or mispronounced line | Lyric, performance | Rewrite the line, then regenerate the whole phrase | Correct words, natural stress, same singer |
| Chorus does not arrive | Form, arrangement | Change its approach: harmony, register, or subtraction before it | The contrast survives a level-matched comparison |
| Replacement sounds like another singer | Regional generation | Widen the edited region to a fuller musical unit, or keep the original | No change of voice identity or room |
| Good vocal is masked | Arrangement, mix | Reduce the competing part before replacing the performance | Words are understood without the lyric sheet |
| Music misses a reveal | Timing | Move the event, change the entry, or rebuild the local phrase | The hit lands within the [tolerance](measure.md#lock-the-timing) |
| Clicks or chopped tail | Assembly, export | Repair boundaries and fades, or extend the delivery length | The final encoded file plays continuously |
</diagnose>

## Repair the smallest musical unit

<repair>
1. **Preserve the accepted take.** Keep it as its own revision and write a preservation contract: what must not change (words, melody, singer, groove, surrounding audio, runtime). A seed does not guarantee exact replay, so the saved bytes are the only copy of a take.
2. **Select a complete musical unit.** Include the pickup, breath, and release, and start and end on whole bars. A phrase edits more naturally than an isolated word; never cut through a sustained note or a reverb tail unless the user asks for a hard stop.
3. **Change one cause.** Revise wording, delivery, instrumentation, or transition according to the diagnosis, not all four because they are editable.
4. **Repair in place.** Prefer a regional edit that keeps the accepted audio around the region over regenerating the song: with ElevenLabs, inpainting keeps stored slices of the accepted take and regenerates only the chosen section; the ElevenLabs `music` skill owns the call. Other providers' regional controls are described in [tools](../references/tools.md).
5. **Audition before, through, and after the seam.** Check for doubled breaths, dropped beats, tuning, voice identity, room sound, missing words, and energy jumps.
6. **Compare the whole result** with the preserved take. Accept only when the target improves with no unacceptable regression; cleaner is not always better.
7. **Recheck dependent timing** as listed under Reopen after a change below: a new pickup or a longer syllable moves word cues even when the total duration is unchanged.

Set an attempt budget of three per diagnosis, a project policy rather than a model property: beyond it, retries without a new diagnosis are not progress. Then change method: widen the unit, simplify the line, rebuild from usable parts, have a person perform it, or keep the original.

Fine-tuning a model addresses a sonic identity that many pieces miss repeatedly; it never fixes one line in one take, so return to this loop for that.
</repair>

## Add silences and sounds

<edits>
Music models tend to play through a planned silence, so cut it into the accepted take instead of regenerating. This keeps the length and is fully silent from 35.36 to 36.05 s. The 20 ms ramps that avoid clicks sit just outside it, so write the start minus 0.022 and the end plus 0.022, where the extra 2 ms covers the 64-sample steps:

```bash
ffmpeg -i take.mp3 -af "asetnsamples=n=64:p=0,volume=eval=frame:volume='1-clip(min((t-35.338)/0.02,(36.072-t)/0.02),0,1)'" -c:a pcm_s16le take-gap.wav
```

Lay a sound (a bell, a croak, a squeak) over the take at an exact moment. `adelay` takes milliseconds, and `normalize=0` keeps the music at its own level:

```bash
ffmpeg -i take-gap.wav -i bell.wav -filter_complex "[1]adelay=35620:all=1[c];[0][c]amix=inputs=2:duration=first:normalize=0" -c:a pcm_s16le take-bell.wav
```

Make these edits before the timing lock, and let the user hear the result.
</edits>

## Finish the arrangement before the mix

<arrangement>
- Give every moment one focus. Remove ornamental parts that compete with the key word or the visual hit.
- Assign each part a distinct role: pulse, bass foundation, harmonic support, lead, answer, atmosphere. A part with no distinct role goes.
- A chorus that needs more lift usually needs less material just before it, not more compression on it.
- Keep intentional space around decisive words, reveals, and the ending.
</arrangement>

## Stems

<stems>
- Stems are separated or separately generated audio parts, not original multitracks, MIDI, or notation. Use them only when they give control the stereo master cannot.
- Line every stem up from a common start with matching duration and sample rate. Sum them and compare with the master: separation and master processing can make the sum differ, so matching file names prove nothing.
- Listen to each stem alone and in context: vocal stems carry accompaniment leakage and removal artifacts; MIDI extractions need correction.
- Keep the stereo master as the reference until a stem mix beats it.
</stems>

## Mix and master

<mix-master>
- Mix against the picture or narration when there is one, not alone. For fades, ducking under narration, and the music-bed level, use the [`media-use` mixing reference](https://github.com/heygen-com/hyperframes/blob/main/skills/media-use/references/mixing.md).
- Check on headphones, small speakers, and summed to mono; words must be intelligible, with no clipping, no unintended silence, and an ending that decays with the last frame. Report a supplied track that ends abruptly rather than changing it.
- Measure loudness on the final encoded file, the video when there is one, because encoding changes peaks: `ffmpeg -hide_banner -nostats -i <file> -af ebur128=peak=true:dualmono=true:framelog=quiet -f null -` reports integrated loudness (LUFS) and true peak (dBTP). `dualmono` matters for a mono file, which otherwise reads 3 LU quieter than it plays.
- Reach the target with plain gain, and a limiter only for the peaks that are left. Without `latency=true` the limiter delays the music by 5 ms, and `aresample` lets it see peaks between samples. For a mono source put `pan=stereo|c0=c0|c1=c0,` first, because `-ac 2` makes it 3 dB quieter:

  ```bash
  ffmpeg -i <take>.wav -af "volume=5dB,aresample=192000,alimiter=limit=0.794:level=false:latency=true,aresample=48000" -c:a pcm_s24le <master>.wav  # 0.794 is -2 dBTP
  ```
- Master to about -2 dBTP, because lossy encoding added more than 1 dB to a limited master in a December 2026 test, and re-measure the encoded file. When the target needs more than about 3 dB of limiting, a cautious guess at where drums start to flatten, deliver a quieter master and say so: platforms turn loud music down, so a quieter one keeps its punch.
- Starting targets, which the platform's current delivery specification overrides:

| Delivery | Integrated loudness | True peak | Reason |
| --- | --- | --- | --- |
| Web, social, YouTube, streaming | about -14 LUFS | -1 dBTP or lower | Major platforms normalise playback near -14 LUFS, so a louder master is turned down and only loses dynamics; lossy AAC encoding creates inter-sample peaks above the source's |
| Broadcast | -23 LUFS (EBU R128) or -24 LKFS (ATSC A/85) | -1 dBTP (R128), -2 dBTP (A/85) | Required by those broadcast standards |
| Muted autoplay loop | none | none | No sound plays; ship without an audio track or with silence |
</mix-master>

## Lock timing, then master

<timing-lock>
A timing lock fixes the performance and arrangement on the timeline; only mixing and mastering may follow it. Save the timing master and the final master as separate revisions. When the final master replaces the timing master, verify the start sample, duration, pickups, vocal timing, and tail: "same song" is not proof of interchangeability.
</timing-lock>

## Reopen after a change

<reopen>
| Change | Reopen |
| --- | --- |
| Mix or master only; start sample and duration unchanged | Re-measure loudness; every measured time stands |
| One phrase repaired | [Re-measure](measure.md) that section's beats and words, then update everything timed to it and to the joins on both sides |
| Section regenerated, tempo or duration changed | Re-measure the whole take and refit everything after the change, the ending included |
| New take | Everything downstream of the music |

Every change is a new revision with its own file, hash, and timing map. Tell the caller which revision it replaces, because anything built on the old one is stale.
</reopen>
