# Prepare the song

<purpose>
Read from `SKILL.md` steps 2 and 3. Get a song that can be performed, then turn its measured timing into the map that every later step reads.
</purpose>

## Ask for a song that can be staged

<song>
`creative:music` owns lyrics, the plan, paid calls, takes, measurement, repairs, and the timing lock. Give it these extra requirements:

- **A tempo that divides the frame rate**, so beats stay a constant number of pictures apart and every loop repeats exactly. Round each beat's time to its nearest picture; the first beat rarely falls on one. A tempo whose half beat is also a whole number of pictures (at 24 pictures a second: 80, 90, 120, or 144 BPM) suits quick steps better.
- **Sections in whole 8 counts**, each with one purpose on stage: arrival, first verse, second character, build, chorus, dance break, last chorus, final picture. A dance break without words is where performers can turn away and move most.
- **Words that can be acted.** A line naming something visible ("ring the bells", "do the freeze") hands the performers an action. Put the action on the word.
- **A voice for each character**, far apart in pitch, with whole lines alone before they sing together.
- **Comic sounds and freezes** (a croak, a squeak, a sudden stop) laid into the song before the timing lock and listed in the timing map, so the character who makes each sound can be seen making it.
- **An approved ending.** The last chord must last as long as the final pose.
</song>

## Timing map

<timing-map>
`creative:music` returns the locked file and its `timing.json`: tempo, first downbeat, sections, words with their singer, silences, and added sounds, all in seconds. Wrap it once in a file that every scene imports, adding what only a performance needs. `sounds` uses the names in [performance](performance.md#make-the-mouth-sing):

```js
import timing from './music/timing.json' with { type: 'json' };

export const fps = 24;
export const beatAt = (seconds) => ((seconds - timing.firstDownbeat) * timing.bpm) / 60;
export const timeOf = (beat) => timing.firstDownbeat + (beat * 60) / timing.bpm;
export const sections = timing.sections.map((s) => ({ ...s, from: Math.round(beatAt(s.from)), to: Math.round(beatAt(s.to)) })); // beats
const mouths = { bells: ['B', 'EH', 'L', 'Z'] }; // one entry per different word, as it is sung
export const words = (timing.words ?? []).map((w) => {
  // a missing entry would leave a closed mouth on a sung word
  if (!mouths[w.text]) throw new Error(`no mouth shapes for "${w.text}"`);
  return { ...w, sounds: mouths[w.text] };
}); // seconds
export const silences = timing.silences ?? []; // seconds
export const effects = (timing.sounds ?? []).map((s) => ({ ...s, by: { croak: 'frog' }[s.name] })); // who makes each sound
```

- Beat 0 is the first downbeat, so a bar starts at every multiple of its beats and a pickup is negative. Choreography, camera, faces, and jokes are written in beats and call `timeOf`; only words, silences, and sounds are in seconds, because they come from the recording.
- When two characters sing a word together, name both in its `singer`, for example `"a b"`.
- When the map holds a `beats` list because the tempo changes, let `beatAt` and `timeOf` interpolate in that list instead.
</timing-map>
