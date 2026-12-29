# Showreel recipes: craft, product, and state films

<purpose>
Read from `directions/motion-design/concept.md` when the chosen recipe is on this shelf.

The showreel shelf holds recipes for pieces whose attraction is visible craft, 10 to 60 seconds long except SR7: SR1–SR4 show a maker's or studio's range, SR5 points that energy at a product, SR6 tells a product's story as one interface that morphs through its real states, and SR7 has a narrator demonstrate a product in a world of its own for 60 to 90 seconds. A showreel still carries one message; "every technique I know" is not one, so each recipe names what the range proves.
</purpose>

## Shelf rules

<shelf>
- Expand the request. A showreel request is usually one line ("make a dynamic x-second motion graphics video that shows what an incredible motion designer you are, go all out"). Write each concept's pitch as the expanded request it will dispatch: duration and aspect, the recipe's structural rule, the sound bar, the guardrails, and the story angle or persona. The [production prompt](templates/production-prompt.md) carries the chosen one to every builder.
- Set a sound bar. Name the score's instruments and character in the music plan, ban the generic default ("no generic synth pads"), and sync every cut to the measured take, because an unnamed score defaults to the blandest bed the model knows.
- Hold the [hunt list](directions/motion-design/critique.md#hunt-list) hardest here: frames, borders, and text in the corners, a centred title on a gradient, and everything fading in are the first things a viewer reads as AI-made, and a showreel exists to prove the opposite.
- Make every graphic from scratch or from the user's real assets. Stock art and placeholder shapes cap the reel at the stock's craft.
- Every shot a different technique (SR1, SR3) still keeps one palette, type pair, and spring family from the style sheet, so variety reads as range rather than as a sampler. Name each scene's technique in its `technique` key.
</shelf>

## SR1 · Technique Reel

<recipe>
- Use when: the maker's range is the message ("shows your real creative limits"). Default 30 s; up to 60 s with an original score.
- Ingredients: one musical idea strong enough to cut to; six to twelve techniques (kinetic type, morphing shapes, 2.5D parallax, particles, liquid or cloth simulation, 3D object, data viz, mask transitions); one motif that travels through them.
- Method: open on the most striking technique, not a title → one technique per bar group, each entered through an object or colour carried from the last shot → escalate density toward the score's peak → resolve on the motif as a signature lockup.
- Timing: for 30 s, 0–2 s hook technique; 2–24 s five to eight techniques on the beat grid; 24–30 s signature and name.
- Variations: a sound-bar version replaces the bed with an original solo-instrument score (piano, strings, percussion) and syncs every cut to it.
- Fix: if it reads as a sampler, carry one motif or colour through every transition and let the score's phrasing, not the technique list, set the cuts.
- Finish test: Can a fresh viewer name three distinct techniques and still say what the reel was about?
</recipe>

## SR2 · Story Reel

<recipe>
- Use when: craft should serve a subject rather than parade itself ("use your showreel energy, but tell a story"). Default 45 s.
- Ingredients: a topic with a clear before and today (the history of X from START to today); four to six eras or stages; one recurring object that changes with each era.
- Method: open on the starting moment as one striking image → move through each era with a technique that suits it (woodcut for the past, vector for the modern) → carry the recurring object across each boundary → land on today, with the object in its present form.
- Timing: for 45 s, 0–3 s hook; 3–40 s eras of 6–8 s each; 40–45 s today and payoff.
- Variations: surprise the user with the storyboard order by opening on today and rewinding, when the start is less striking than the end.
- Fix: if eras feel like slides, make each transition a motivated change of the recurring object.
- Finish test: Can a fresh viewer retell the arc from start to today in one sentence?
</recipe>

## SR3 · Persona Reel

<recipe>
- Use when: the reel should show a studio's point of view for a named audience ("as if you were a niche branding studio for startup founders"). Default 30 s.
- Ingredients: the persona and its audience; one accent colour; four to six invented-client deliverables the persona would make (logos, launch cards, app icons); the persona's one-line stance.
- Method: state the stance in huge kinetic type → show each deliverable being made, one technique per deliverable → reveal the shared system behind them → close on the studio mark and stance.
- Timing: for 30 s, 0–3 s stance; 3–24 s four to six deliverables; 24–30 s system reveal and mark.
- Variations: a real studio uses its real clients and work only with their rights recorded through `track`.
- Fix: if the persona is invisible, give every deliverable the same accent and design principle.
- Finish test: Can a fresh viewer say who this studio is for?
</recipe>

## SR4 · Identity Intro

<recipe>
- Use when: a short piece introduces who the maker is, whether a person, a studio, or an AI model. Default 10 s.
- Ingredients: the name; two or three true traits; one visual metaphor for the maker.
- Method: the metaphor forms from nothing → each trait transforms it once → it resolves into the name.
- Timing: for 10 s, 0–2 s metaphor forms; 2–8 s two or three trait transforms; 8–10 s name.
- Variations: the anti-slop guardrail (no frames or corner text) matters most here, because a 10 s piece has no story to distract from a generated look.
- Fix: if the traits read as captions, express each as a change in the metaphor's motion or material instead of words.
- Finish test: Can a fresh viewer say two things about the maker without rereading the text?
</recipe>

## SR5 · Product Showreel

<recipe>
- Use when: a product, app, or site deserves showreel energy rather than an explainer. Default 20 s, 9:16 first.
- Ingredients: the product and its URL; the real logo, colours, fonts, and screenshots captured by `creative:research`; three features, each a real action; one metric with its source; the CTA. A missing ingredient stays a question for the user; never draw the product UI from imagination.
- Method, one beat each of 2–4 s: hook, the problem in five words of huge kinetic type → the product appears and its real UI assembles piece by piece → three features, each a UI moment with a cursor doing a real action → one number that proves it works → logo lockup and CTA.
- Timing: for 20 s, 0–2 s hook; 2–4 s assembly; 4–16 s three features of two bars each; 16–18 s metric; 18–20 s lockup and CTA.
- Sound: an original track around 120 BPM, so every beat of the film lands on a whole bar (one bar is 2 s at 120 BPM), with UI clicks and whooshes on the beat.
- Variations: crop and animate the real screenshots rather than rebuilding them; rebuild only the piece that moves, as HyperFrames' [launch film type](https://github.com/heygen-com/hyperframes/blob/main/skills/hyperframes/references/types/launch.md) describes. For proof-led pieces with less spectacle, use the promo shelf (R1–R3).
- Fix: if the features blur together, give each one a different cursor action (click, type, drag) and a different camera move.
- Finish test: Can a fresh viewer name the product, one feature, and the next action?
</recipe>

## SR6 · State Film (UI morph)

<recipe>
- Use when: a product's story can be told as one interface changing through 8–12 real states (sign-up to first value). Default 20–30 s, looping. Write the state list, not the vibe.
- Ingredients: the product and URL; 8–12 UI states that tell its story in order; the real data shown in each state; brand colours, fonts, and one accent; the required formats. Ask for each one missing before writing the storyboard.
- Method: write the state list as the storyboard's scenes, each a state on the beat grid, with something happening on every beat (for example: logo → button → handle field → "is this you?" → loader → pin → globe filling with users → matches → tabs → RSVP → search → logo). One persistent shape is never cut: every state is the same element changing size, radius, and colour while its content swaps. A cursor drives the sequence with real clicks, typing, and one drag.
- Motion rules: the [springs](directions/motion-design/build.md#springs) at the snappy and default presets, so overshoot stays tiny, with each edge of a stretching tab or container on its own spring. Content enters after its container starts morphing and leaves before the next morph, so text never overlaps. Move an accent element between states rather than fading the ground into the accent. Zoom the camera so every state fills the frame, and end on the opening state so the film [loops](directions/motion-design/build.md#polish-and-sound) without a seam.
- Build rules: one persistent element per morphing shape, computed from time alone under build's [ground rules](directions/motion-design/build.md#ground-rules), showing real UI and real data.
- Timing: on a 120 BPM grid, one state per bar (2 s), whose four beats carry the container morph, content in, the cursor action, and content out; 8–12 states fill 16–24 s before the loop return.
- Fix: if a state reads as a cut, keep the shape's outline continuous across it and swap only the content inside.
- Finish test: Played twice back to back, is the seam invisible, and can a fresh viewer say what the product does?
</recipe>

## SR7 · Narrated Product Demo

<recipe>
- Use when: a product, often a developer tool, needs its problem, use, and benefits explained by a voice, and has a good story but little to look at. Default 75 s, 16:9, played with sound on a README, landing page, or launch post.
- Ingredients: the product running, with its real commands and output; one painful moment its users know; the workaround they try now; three to five true benefits; the logo or mascot; one next action that works today.
- Truth first: run the product before writing, and try the next action exactly as a viewer would, because an install command that fails ruins the ending. Give every command, output line, name, and number one of three labels: ran here, from the documentation, or illustrative. When something cannot run, say so and show only what its source or documentation supports. Shorten real output by removing lines, never by rewriting them.
- Method: the painful moment, already happening → the workaround, funny because it is worse → the reveal, on the music's biggest arrival → one command and what it does → the first result in the user's hands → each benefit as its own small scene, the quietest one just before the loudest → where to get it → the opening moment again, now harmless → name, tagline, and next action.
- Timing: for 75 s, 0–7 s pain; 7–13 s workaround; 13–19 s reveal; 19–35 s command and first result; 35–62 s benefits; 62–69 s where to get it and the opening again; 69–75 s name and next action, held without speech so it can be read. The [narration](directions/motion-design/narration.md) sets the real times.
- One physical gag per claim: turn each sentence into something that happens to an object. "It sleeps when idle" is the mascot nodding off under a countdown; "it keeps working" is a lid slammed shut while the work rolls on. A claim that only gets a caption is cut or given a gag.
- World: build the hero, the place, and the palette from this product's own logo and idea, and give the product one object that stands for it in every scene. Changing the colours of an earlier film's world is not a new one. The logo as a solid character needs its back and sides designed, so look at it from behind before the full build.
- Pace: something changes on nearly every beat, one bold background colour per scene, and giant words only on punchlines, one to three words each. When every line gets giant words, none is a punchline.
- Sound: narration leads, with an instrumental under it and an effect on each visible hit.
- Variations: [lit 3D toy world](references/styles.md) for abstract or command-line products; SR5's real screens for a product with a strong interface; R1 when the budget is 30 s or less.
- Review page: show the draft with chapter buttons, the other voices, and a "What is real on screen" list carrying the three labels, so the user approves the claims together with the picture.
- Fix: if it feels like a feature list with jokes, make each benefit answer the opening pain or the doubt the last one raised, and cut any benefit that only adds an "and". If the mascot only watches, give it the action.
- Finish test: Can a fresh viewer say what goes wrong without the product, what it does about it, and where to get it? Can the owner stand behind every line on screen?
</recipe>
