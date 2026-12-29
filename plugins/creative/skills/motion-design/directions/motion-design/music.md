# Score the video

<purpose>
Read from `directions/motion-design.md` step 3 when the sound may change what leads, step 5 to write the music plan, and step 7 to lock the song. Load `creative:music` and follow it for the words, plan, paid calls, takes, measurement, repairs, and mix; this direction owns what the video asks of the music and how the picture follows it.
</purpose>

## Decide what leads

<lead>
`creative:music` names the timing authority for what is fixed first; write it in the storyboard's `lead`. Its route then fits this workflow like this:

- **Storyboard first**: the approved music plan is the song's brief, and the take is measured before any picture is built.
- **Finished cut or final narration first**: a narration that does not exist yet is made and locked with [narration](directions/motion-design/narration.md); then give `creative:music` the cut or narration version, its hits, and the windows that must stay clear.
- **A supplied song first**: HyperFrames' [music film type](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/types/music.md) builds on the recording's measured sections and beats. Direct the picture with [music video recipes](directions/motion-design/recipes/music-video.md).

Never force a plot onto a track whose promise is performance or atmosphere.
</lead>

## Brief the music

<brief>
1. **Lock the grid** while finalizing the storyboard. Take the storyboard's tempo and adjust frame durations, not tempo, so every section boundary falls on a whole bar. When narration leads, scene times stay with the voice, and each section changes on the bar nearest its scene's start. Each section's time window comes from the frames it scores, so approving the storyboard approves the song's timing.
2. **Show the lyric versions** `creative:music` drafts for each sung section on the storyboard, so the user picks or mixes them there. The section whose first downbeat carries the biggest visual hit opens with the hook catchphrase.
3. **Pass on** the approved music plan, the storyboard's sync points as planned hits, and the platform's delivery loudness when it publishes one.
4. **Take back** the approved file and its measured timing map, write them into the timing data object, and replace every sync point's planned `bar.beat` with its measured beat or word time there before the picture is built, so the cut is built once on the take instead of refitted after it. Reshape the storyboard around a take only when the user prefers that take as it is, and approve the changed frames again before building.
</brief>

## Approval locks

<locks>
The direction and timing locks belong to `creative:music`; this action records them through the `review` action. Two more follow:

1. **Animatic approved**: the 1 fps draft page in [render](directions/motion-design/render.md#draft) shows the picture working on the locked take; fix concept or timing before render quality.
2. **Release ready**: master, render, stems and captions as needed, editable sources, asset records, and permissions present. Publishing is a separate authorized step.

A change to the audio reopens what `creative:music` lists, plus the events, transitions, and snapshots timed to it. A recut or new narration timing reopens cue entries, hits, narration windows, captions, and the ending; colour or type leaves the audio alone.
</locks>

## Choose the vocal job

<vocal-job>
A lyric video or stylised typography avoids lip-sync entirely. An animated character who sings follows `creative:musical`. A lifelike singing face needs an **avatar** format from the [format catalogue](references/formats.md). When the typography shows selected words, keep complete captions as a separate track.
</vocal-job>

## Author semantic timing

<semantic-timing>
The event map is authored, not detected. It lives in the timing data object beside the music's timing map, the frame rate, and an event table: the time of each visual action, keyed by its meaning (`secondChairEnters`, `hookTitleSlam`, `holdFinalImage`).

- A section boundary carries a scene or camera change; the hook word carries the biggest hit on its downbeat.
- A vocal entry brings its subject on screen; a phrase end releases or settles it.
- A significant rest is a held frame or a breath of stillness, not dead air to fill.
- The last chord's decay holds the final image until the audio ends.
- A small number of chosen accents get hits; marking every beat makes nothing land.

Audio-reactive detail (amplitude or frequency driving small motion) stays inside an authored scene and never drives scene changes. Precompute any reactive feature from the master into a per-frame table, so every frame stays seek-safe.
</semantic-timing>

## Place events on the timeline

<timeline-events>
- Place the saved local file as the music clip (`data-timeline-role="music"`). A composition never references a provider URL.
- Every event goes on the composition's single paused GSAP timeline at the time read from the timing data object: `tl.to(target, vars, timing.events.hookTitleSlam)`. No `setTimeout`, no reads of the audio element's playback time, no CSS transitions running on their own clock.
- Convert to frames only where a decision is per-frame: `Math.round(seconds * fps)` for the nearest frame of a picture event; choose the rounding for caption boundaries deliberately so a caption never appears before its word. Derive every marker from absolute time, because adding rounded beat lengths accumulates error.
- Keep sample-accurate audio placement separate from frame rounding: the audio clip starts at its exact time even when picture events snap to frames.
- Load fonts and images before a frame is accepted, and test arbitrary seeks and out-of-order snapshots; an animation that only works played from the start hides a state dependency.
</timeline-events>

## Animatic before detail

<animatic>
Build only the recurring visual anchor, the section changes, rough gestures, and lyric placement, then preview with the accepted take. Approve that musical relationship before adding particles, textures, elaborate camera moves, or secondary animation; detail built on a wrong relationship is rebuilt.
</animatic>

## Finish

<finish>
- Render boundary ranges first: lyric entries, section transitions, the strongest refrain, and the ending; then the whole piece, watched with sound.
- Check exact runtime, the audio stream present, captions inside the frame, no stale master hash, and the full tail present.
- Ask the user whether important words are intelligible, type stays long enough to read, motion serves the phrase, and flashes and camera moves are comfortable.
- Trim or extend the tail so the music resolves on the last frame. Fades and narration ducking follow the [`media-use` mixing reference](https://github.com/heygen-com/hyperframes/blob/main/skills/media-use/references/mixing.md).
- Record the track through `track` as a generated asset: provider, model, seed, saved plan, output hash. A regenerated take is a new revision, and every render built on the old one is stale.
</finish>
