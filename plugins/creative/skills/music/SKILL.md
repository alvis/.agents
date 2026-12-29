---
name: music
description: Writes, generates, measures, repairs, and finishes music, from a jingle or full song to a score fitted to picture or narration, and returns the approved audio with a measured timing map. Use when making a song, jingle, lyrics, or soundtrack, fixing or mixing a take, finding a recording's beats or word times, or when another skill needs music.
requirements:
  model: capable
  effort: deliberate
---

# Music

<purpose>
Get from an idea to one approved recording whose beats, words, and silences are measured, so the user can publish it and any other work can be timed to it.
</purpose>

## Boundaries

<boundaries>
- Use for: songs, jingles, instrumentals, lyrics, and scores; a cue for a film, video, animation, game, or narration; repairing, mixing, or mastering a take; measuring the beats, sections, words, and silences of a recording the user supplies.
- Do not use for: the picture. `creative:motion-design` builds videos and places music and sound effects in them, and other callers stage or cut to the result themselves. Spoken narration and lone sound effects are not music either.
- The [ElevenLabs `music` skill](https://github.com/elevenlabs/skills/blob/main/music/SKILL.md) shares this name but owns only ElevenLabs call shapes, limits, and content rules. Read it at step 4 instead of remembering them.

<IMPORTANT>
- Never submit a paid call the user has not approved.
- Never claim how a recording sounds. Report what was measured and ask the user to listen.
- Once the user approves a take, it is final: work that depends on it adapts to it, and changing it needs their word.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: what the music is for, and what is already fixed: nothing, words, a picture, a narration, or a recording.
- **Optional**: mood, genre, language, voices, length, tempo, instruments, sections, moments the music must hit or leave room for, loudness target, and budget.
- **Prerequisites**: `ffmpeg`; `npx hyperframes` for beats; for generation, an account and key with a provider in [tools](references/tools.md). ElevenLabs is the default because it accepts a plan section by section and can repair one section of a take it stored.

When another skill calls this one, its brief fills these inputs and its requirements win over the defaults here. Ask the user only for what the brief leaves open; approvals `creative:studio` passes on count as the user's.
</inputs>

## Decide what leads

<lead>
The timing authority is the one artifact every later time comes from. Name it at the top of `lyrics.md`, the readable half of the plan, and in the report.

| Fixed first | Timing authority | Route |
| --- | --- | --- |
| Nothing | The plan until a take is accepted, then that take's measured times | Steps 1–6 |
| A storyboard or outline | The same, with sections taken from its moments | Spot with [scoring](directions/scoring.md), then steps 2–6 before the picture is built |
| A finished cut | The cut's bar grid | Spot with [scoring](directions/scoring.md), then steps 2–6; repair the take rather than the cut where they disagree |
| Final narration | That narration version | Spot its windows with [scoring](directions/scoring.md), use M8 in [recipes](directions/recipes.md), then steps 2–6 |
| Exact words or facts to sing | The approved words, then the accepted take | Sing a hook-sized lyric and rewrite words and melody together; never freeze a whole poem unsung |
| A supplied recording | The recording | [Store](directions/takes.md#store-and-name) a copy and [check](directions/takes.md#check-a-take-without-hearing-it) it, then steps 5 and 6. It needs no plan or lyrics file, and the original stays untouched |

With only an emotional idea, test one thought in a few melodic readings before a full track. When music and picture develop together, rough both, test the pair, then lock in order. Never shorten an essential explanation to keep a tidy grid.
</lead>

## Workflow

<workflow>
Read a step's file when the step begins.

Without a key or permission to spend, steps 1–3 still finish: deliver the lyrics, the plan, unsent requests, the estimated cost, and what is needed to continue (approval, a paid account, the key through the environment's secret facility and never in chat, and network access to the provider).

1. **Agree on the idea**: the feeling as a change ("hesitates, then dares"), who sings to whom, the form from [recipes](directions/recipes.md), length, and language.
2. **Write** the words, hook, and musical idea following [songwriting](directions/songwriting.md), fitted to a bar grid.
3. **Plan** sections, tempo, voices, and exclusions following [compose](directions/compose.md), and get the plan approved. Approving it approves the target timing; the take's measured timing is approved in step 5.
4. **Generate takes** following [compose](directions/compose.md#generate) and [takes](directions/takes.md), check them mechanically, and let the user pick by ear.
5. **Measure** the picked take following [measure](directions/measure.md). Repair a fault through [refine](directions/refine.md) and measure again, then lock the take and its timing map.
6. **Finish** following [refine](directions/refine.md#mix-and-master): arrangement, mix, loudness, and an ending that is allowed to decay.
</workflow>

## Approval locks

<locks>
Each lock approves an exact file by its hash before dependent work spends budget. Liking an idea is not a lock.

1. **Direction**, before step 3 without sound or after a first round of takes: the idea, point of view, and performance to develop, with what to keep and one next change. Offer distinct directions rather than variations of one. By default spend on at most three directions of two takes, which keeps the first round affordable, unless the user sets another budget.
2. **Timing**: words, delivery, arrangement, section positions, and ending approved, and the exact take saved. Captions, mouths, dance, and cuts depend on this file, never on the plan or the intended tempo.

When the user is away, continue up to the next paid call or irreversible step on your best choice, mark the file unapproved, and name what is waiting for them.

A change reopens only what depends on it, as the table in [refine](directions/refine.md#reopen-after-a-change) lists.
</locks>

## Verification

<verification>
- The delivered file is the one the user approved, by hash, and the timing map was measured from it.
- Every planned section, sung hook, silence, and singer was checked on the audio, not assumed from the plan.
- Beats predicted from the map's tempo and first downbeat still match the recording in its last section.
- Loudness, true peak, and the ending were measured on the delivered file.
- Every paid call has a receipt, no key is in any file, and the rights to supplied words, voices, and references are recorded.
- The user has listened to the exact delivered file.
</verification>

## Completion

<completion>
Return the approved file with its hash, the timing map, the plan and lyrics, the takes and receipts with their cost, what was measured, what only the user can judge, and every known fault with its time. A calling skill continues from the file and the map alone.
</completion>
