# Production storyboard

The storyboard the `motion-design` action presents for approval and then writes as the HyperFrames `STORYBOARD.md`; its story keys carry the `creative:storytelling` story sheet's promise, Stop, Stay, Finish, and Send fields. It is the [HyperFrames storyboard format](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/storyboard-format.md) plus the production keys below, which HyperFrames keeps verbatim. Remove every placeholder before presenting it.

```markdown
---
format: 1080x1920
alt_formats: <1080x1080, 1920x1080, or none; rendered from the same timeline>
duration: 30s
loop: <yes | no>      # yes: the state at t = duration equals the state at t = 0
logline: <the film in one line, and what the viewer should feel at the end>
message: <the sentence the viewer can say when the piece ends>
reward: <what the viewer should learn, feel, recognise, or enjoy>
story_format: <the familiar format and the one prediction it breaks>
hook: <hook code and the question it opens>
orientation: <where · who · vibe · watch; credential and its source>
setups: <each setup → the scene that pays it off>
share: <what the sharer gets to say about themselves>
recipe: <main recipe code; supporting code and which wins on conflict>
lead: <picture | track | lyrics | narration>   # the timing authority
arc: Hook → Build → Turn → Payoff → Sign-off   # the chosen recipe's method on a storytelling arc; a music video or loop may need no plot
audience: <who watches, where>
platform: <social reel | website hero | ...>
fps: 25             # production rate; the draft renders at 1 fps
tempo: 112          # BPM; one bar = 240 / tempo seconds
meter: 4/4
style: <chosen style direction name>
sound: <instrumental | vocals: character, language>
---

## Style sheet

- Palette: <named tokens with hex values>
- Type: <display and text faces, sizes for the canvas>
- Motion grammar: <hold lengths, transition vocabulary, camera language>
- Springs: <the presets from build's springs section, and which element roles use each>
- Banned: <looks this piece bans beyond the critique hunt list, which always applies>
- Props: <recurring objects and how they are drawn>

## Character bible

Only when a character, mascot, or real subject appears.

- Proportions: <height in heads, shapes, silhouette>
- Palette: <hex values sampled from the reference sheet or photos>
- Expressions: <the set the story needs, each with its eyes, brows, and posture>
- Identity lock: <the features that survive every style change and must read in every shot>

## References

| Source | Take (grammar only) | Push past |
| --- | --- | --- |
| <refs/clip.mp4> | <cut rate, transition kinds, type behaviour> | <what this piece does better or differently> |

## Text on screen

- Huge: <which lines go big as kinetic type, such as the hook and catchphrases, and how long each holds>
- Subtitle: <which words sit small as subtitles or captions, and where>
- Room: <the zone each layout keeps free for text, clear of platform UI bands>

## Catchphrases

| Line | Role | Where |
| --- | --- | --- |
| <What are you made of?> | Hook | Scene 1, bar 1 downbeat |
| <Stroke of a Pen> | Tagline | Scene 5, final hold |

## Product

Only for a product, service, or event piece; [directing](directions/motion-design/directing.md#product-pieces) defines each line.

- Tagline: <the line the piece lands on, also in the catchphrases>
- Facts: <true, checkable claims the piece may show>
- Colour tone: <brand palette or tone, if any>
- CTA: <the one next action>

## Music plan

| Section | Bars | Time | Lyrics or cue | Tone and rhythm |
| --- | --- | --- | --- | --- |
| Intro | 1–4 | 0.0–8.6 s | {pad swell} | <mood, groove, instrumentation, tempo> |
| Chorus | 5–12 | 8.6–25.7 s | <hook lines> | <lifted energy, bigger drums, layered vocals> |

## Scene 1 — <beat>

- duration: 8.6s
- bars: 1–4
- render: web          # web | three | blender
- technique: <showreel shelf only: the technique this scene shows>
- transition_in: cut
- scene: <one-line contact-sheet caption>
- beat: <the story beat this scene delivers toward the message; from scene 2, opened with BUT or THEREFORE>
- frame: <camera shot, angle, and move; hero position; props; light>
- motion: <anticipation → action → follow-through>
- sound: <the cue that sells the action, on its beat>
- attention: <what the viewer understands here and what leads the eye>
- sync: 1.1 hook text slams in; 3.1 camera whip
- lyric: <line sung over this frame, if any>

<One action, what moves, and what carries into the next frame.>
```

The music plan is the song's specification: approving the storyboard approves each section's time, tone, rhythm, and the lyric version the user picked or mixed, before the song is generated. `sync` points are `bar.beat` positions until the music lock replaces them with the accepted take's measured times. The scenes are the beat sheet: the hook's image lands inside the opening window storytelling's Stay step sets for the platform (the first 2 s on a feed); something on screen changes at least every 3 s, the point past which HyperFrames' `check` flags a dead stretch; a new visual payoff lands every 3 to 5 s, before the roughly 6 s HyperFrames measured for a single treatment to go stale ([film](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/film.md)); and for a loop the last frame sets up the first. Every scene starts and ends on a whole bar and carries all four of `beat`, `frame`, `motion`, and `sound`, as [directing](directions/motion-design/directing. With `lead: narration`, scenes follow the voice instead, as [narration](directions/motion-design/narration.md#lock-the-words) describes.md#write-every-scene) requires; HyperFrames accepts `Scene` headings and keeps these keys verbatim.
