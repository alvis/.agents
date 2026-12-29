---
name: studio
description: Leads a film several creative skills make, from brief to finished files. It plans the shots, gives each to one skill, checks every cut, and stops at five approval boards. Use when whole shots mix characters, graphics, music, or 3D, when separately made shots must become one film, or when asked to produce a whole film or run a studio.
requirements:
  model: capable
  effort: deliberate
---

# Studio

<purpose>
Be the producer of a film several skills make. Settle what the film is, give every shot to one skill, check that the shots join, and deliver files that match what was approved. Each skill knows how to make its own part; what fails between them is the frame both drew, the light that flips at a cut, the approval nobody passed on, and the shot called done that nobody watched. Studio owns those.
</purpose>

## Boundaries

<boundaries>
- Use for: a film whose whole shots come from different skills, joining shots made separately into one film, and any film for which the user names studio.
- Do not use for: a film one skill makes from start to finish, which goes straight to it: `creative:motion-design` for a motion video built as one composition, including its song, its 3D shots, and a character placed in a scene, `creative:musical` for a number sung or danced throughout, `creative:animation` for a character shot. Do not use for a launch plan, a web page, or an app.
- How to write, draw, animate, compose, and render belongs to the skills in [step 2](#workflow). When one of them lacks something, say so instead of teaching it here.

<IMPORTANT>
- Stop at the five boards, and never go past one without the user's answer.
- Spend only inside the limit approved on board 1. Anything beyond it, or with a provider not named there, needs its own yes before the call.
- A shot or a cut is done only when [the script](scripts/check-production.ts) and a viewer both say so. What nobody could watch or measure stays `unchecked`, which is never a pass.
- Never publish, post, or send the film. Hand it over.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: what the film is for. Settle the rest with the user on board 1.
- **Optional**: length, formats, date, spending limit, script, song or narration, style sheet, footage, and shots that already exist.
- **Prerequisites**: `ffmpeg` with `ffprobe`, Bun for the script, and whatever each chosen maker lists. Ask before installing anything.
</inputs>

## Workflow

<workflow>
Read a step's file when the step begins. Between boards, settle small choices yourself (a shot's exact frame, a helper's task, a file's place), and tell the user which ones on the next board.

1. **Take stock.** Look for an earlier plan and continue it; never start over a project that exists. List the programs, their versions, the media, and the material at hand, and what is missing. Give the film one folder, and establish its work stream as `creative:directions/WORKFLOW.md` describes.
2. **Plan the shots** in one page from the [production template](templates/production.md). Shape the story with `creative:storytelling`, and gather brand material and facts with `creative:research`. One thing happens in each shot, and each cut tells the viewer something new; the film reads without its narration, and the last message holds long enough to read twice. Give each shot to one maker:

   | The shot or sound is | Made by |
   | --- | --- |
   | Type, graphics, product screens, charts, objects or places in 3D | `creative:motion-design` |
   | A character who walks, turns, or touches something | `creative:animation` |
   | Characters who sing or dance | `creative:musical` |
   | A song, a score, or the timing of a recording | `creative:music` |
   | Any other kind of shot | An installed skill that makes it; otherwise leave the maker as a dash and ask on board 1 |

   When the picture follows a song or a narration, that recording is finished and approved before the frames are fixed; ask for the spending it needs by itself.
3. **Board 1: the brief and the shots.** Run the script, then present the board as [boards](directions/boards.md) describes. It owns what every board shows and which approvals pass on to the makers.
4. **Prove the way of working** before any shot is built: one simple second from each maker, at the plan's rate and size, joined into one file that plays. A program that fails here costs a minute; in the last week it costs the film.
5. **Make a rough version of every shot** through its maker with the [handover note](#handover-note). Low resolution and simple shapes will do, but the length, the framing, and the first and last frames are the real ones. Put the versions in order with the sound, then present **board 2: the rough film**.
6. **Make the shots.** Each maker finishes its shot at the plan's size and exact frames, with its own checks. Record the file as `unchecked`, have it watched as [continuity](directions/continuity.md#watch-a-shot) describes, and record the result.
7. **Check every cut** following [continuity](directions/continuity.md#compare-a-cut), then present **board 3: the cuts**.
8. **Edit** following [delivery](directions/delivery.md#edit): the order, lengths, sound, and captions, then present **board 4: the locked edit**.
9. **Render and check the film** following [delivery](directions/delivery.md#render), then present **board 5: the finished files**, and hand over what it approves.

Run the script after every change to the plan, and with `--final` before board 5:

```bash
bun run "<loaded-studio-root>/scripts/check-production.ts" production.md [--final]
```

It reads the shot and cut tables and measures the files; `--help` explains the exit codes. Correct what it names, and never edit the plan just to make a finding go away: a clip one frame short is remade or its range is changed on purpose, with both cuts checked again.
</workflow>

## Handover note

<handover>
Give a maker this note, filled in from the plan. Work on one shot at a time yourself, or give shots to helpers under `essential:directions/delegate.md`; either way a file has one owner, and only studio writes the plan.

```text
<goal>
Make shot <S02> of <film>: <the one thing that happens>. The viewer must end it knowing <…>.
</goal>

<fixed>
Frames <96–203> of the film, so <108> frames, numbered from 0 in your file; <24> fps; <1920x1080>.
First frame: <…>. Last frame: <…>. Across the cuts: <what carries in, what carries out>.
Look: <the plan's look, with its reference files>. Sound under it: <file and time>.
</fixed>

<approved>
<What the user approved, on which board, and when. Do not ask for it again.>
Spending left for this shot: <amount and provider, or none>.
</approved>

<return>
The file at <work/S02/final.mp4>, silent unless <…>; the project it was rendered from; the exact command; what you checked and what nobody could check. Report a needed change to the frames or the look instead of making it.
</return>
```
</handover>

## Verification

<verification>
- `check-production.ts --final` exits 0 on the plan that is handed over.
- Each board was answered before the next step began, and the plan names what each approval covered.
- Every shot has one maker, a file, and a viewer; a shot checked only by its own maker is named as such on the board.
- Every pair of neighbours has a picture of the frames compared, made after both shots last changed.
- What was spent is inside the approved limit, by provider.
- The finished film was watched from start to end at normal speed with its sound, and once small and silent.
</verification>

## Completion

<completion>
Report the finished files with their sizes and lengths, the plan, what each skill made, what was spent, the choices studio settled itself, everything still `unchecked` and why, and the next action for the user. When stopping early, report the last answered board, the state of each shot, and what is waited for.
</completion>
