# Creative workflow

<purpose>
Read this before leading a film, making a motion video, making or fitting music, animating a character, staging a musical number, making a product demo, cutting footage, recording production assets or renders, or recording feedback or approval.
</purpose>

## Actions

<actions>
Select by the requested action, not the subject noun. A film whose whole shots come from different skills starts at `creative:studio`, which gives each shot to its owner. Story craft belongs to `creative:storytelling`, material capture to `creative:research`, recorded footage to `creative:cutting`, music to `creative:music`, character movement to `creative:animation`, sung or danced numbers to `creative:musical`, and product demos to `creative:demo`; every other action belongs to `creative:motion-design`.

| Action | Additional required instructions |
| --- | --- |
| Lead a film several skills make, join separately made shots into one film, or anything the user asks studio to run | `creative:studio`; read `essential:skills/discover/SKILL.md` for its boards |
| Make a new motion video, reel, music video, greeting, explainer, or animated piece from a blank or partial idea | `motion-design`; read `essential:skills/discover/SKILL.md` for the interview and board |
| Write or punch up a video's story, hook, script, or storyboard beats; diagnose why a piece loses viewers or shares | `creative:storytelling` |
| Cut recorded footage: an interview, talking head, testimonial, screen recording, or long talk into clips; tighten speech, cover joins, caption, or repair a cut that feels slow or jumpy | `creative:cutting` |
| Write, generate, measure, repair, or finish a song, jingle, lyrics, or score, with or without a picture | `creative:music` |
| Build, move, or repair a character that walks, turns, dances, or touches something; use motion capture or body tracking | `creative:animation` |
| Make characters sing or dance to a song: a musical number, duet, or dance piece | `creative:musical`, which loads `creative:animation` and `creative:music` |
| Plan, script, record, rehearse, or repair a demo of a real product: a video with a presenter or a voice, a live or stage demo, or a click-through demo | `creative:demo` |
| Research a production before planning or concepts: capture a brand's real logo, colours, fonts, and product screens, read references, find earlier productions | `creative:research` |
| Register footage, audio, graphics, fonts, LUTs, templates, or generated media; record a render/export; declare provenance, rights, or delivery | `track`; read `essential:references/state.md`, Essential's shared domain README templates, and `creative:skills/motion-design/templates/asset-manifest.md` |
| Review a cut or render; record feedback, approval, or approval validity after a change | `review`; read `essential:references/state.md`, `essential:references/approvals.md`, and `essential:references/reviews.md` |

`track` and `review` write versioned manifests and review records. They never edit media bytes, invent provenance or rights facts, or carry approval across a revision without explicit preserved scope. `motion-design` takes every story decision from `creative:storytelling`, its brand and product material from `creative:research`, its music from `creative:music`, and records every asset and render it produces through `track`.

When establishing a production work stream, declare a `media-project` or `asset-store` anchor per `essential:references/anchors.md`. Essential owns state, decisions, journal, and handover through its state lifecycle contract.
</actions>

## Standards

<standards>
Creative owns no standards. Follow the selected action and the named Essential lifecycle contracts; do not import standards from an undeclared plugin.
</standards>
