# Creative

Media and creative production lifecycle: giving footage, renders, and campaign deliverables the same truth discipline code enjoys. Depends on `essential`. A production work stream is an ordinary work stream that declares a `media-project` or `asset-store` anchor (`essential:references/anchors.md`); this plugin adds what media work needs beyond that: **motion-video creation from a blank idea**, **asset identity**, and **revision-bound review**.

Why: `Interview-final-final-2.mov` is not a provenance system. A filesystem path is not identity, and "approved" without a revision is not an approval. Media bytes stay outside Git; their identity and lineage do not.

## Skills

| Skill action | Use when |
| --- | --- |
| `creative:motion-design` `motion-design` | Making a motion video from a blank or half-formed idea: a direction interview (goal, platform, references, format, mood, subject), real brand and product material from `creative:research`, five concepts drafted from a recipe library, a style, story, and character board through `essential:discover`, a storyboard approved with its song timing, an ElevenLabs song composed to that timing, a production prompt every builder receives, a gated HyperFrames build with optional Blender shots on the measured song (rig, stills, full pass, a 1 fps animatic the user confirms, polish and sound), each gate cleared by a scored critique, and the final render in every format. |
| `creative:storytelling` | Shaping or diagnosing the story of any video, reel, ad, explainer, or script through five jobs: Stop (a familiar format with one broken prediction), Stay (an open question and fast orientation, never product-first), Feel (picturable words about the viewer's life), Finish (beats chained by "but" and "therefore", every setup paid off), and Send (a one-sentence retelling and a reason the sharer looks good). `motion-design` loads it for every story decision. |
| `creative:research` | Researching a production before planning or concepts: capturing a brand's real logo, colours, fonts, and product screens from its site for the user to confirm, reading references for their grammar, finding earlier productions' assets and reviews, and verifying product facts, returned as an `essential:plan` research brief. |
| `creative:motion-design` `track` | Registering assets (footage, audio, fonts, LUTs, templates, generated media) with content hashes, rights, and consent refs; recording each render with its exact inputs, settings, and output hash; marking entries stale when a decision invalidates them. Manifest shape: `creative:skills/motion-design/templates/asset-manifest.md`. |
| `creative:motion-design` `review` | Capturing stakeholder feedback and approvals bound to an exact render revision and timecode range; deciding which approvals survive a new revision (none carry forward automatically; a decision's `preserves` list may keep named aspects current). |

`track` and `review` maintain versioned text manifests and review records — they never edit media. Reproducing any render is a technical operation: its manifest entry names the timeline revision, asset-manifest hash, render settings, and output hash it was built from. `motion-design` takes its story craft from `storytelling` and links to the HyperFrames and ElevenLabs skills rather than copying them, and needs the HyperFrames CLI, an ElevenLabs API key, and Blender only for 3D shots. Its optional `--cloud <name>` and pre-render question select the final renderer; [render](skills/motion-design/directions/motion-design/render.md) owns supported providers, credentials, and export defaults.

Creative owns the semantic asset-manifest template. Essential owns the shared `docs/production/README.md` and item `README.md` entrypoint shapes.
