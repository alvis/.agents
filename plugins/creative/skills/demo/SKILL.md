---
name: demo
description: Plans, scripts, and rehearses product demos that prove one claim on the real product, as recorded videos with or without a person on camera, live or stage demos, and click-through demos, with suggested presenter lines and a take sheet. Use when making, scripting, recording, or fixing a product demo, or when a demo runs long or fails to convince.
requirements:
  model: capable
  effort: deliberate
---

# Product Demo

<purpose>
Make a viewer believe one useful thing about a product by letting them watch it happen. Own the claim, the path through the product, the words, the product's prepared state, and the recording or live plan. The result is a demo sheet and a rehearsed script that a person can perform and an editor can cut.
</purpose>

## Boundaries

<boundaries>
- Use for: a demo in which the real product is recorded, performed, or clicked through; the lines a presenter reads or a voice speaks over it; the demo account and its data; diagnosing a demo that bores, confuses, or breaks.
- Do not use for: an animated product film with no recording and no presenter (`creative:motion-design`); turning recordings into a finished video (`creative:cutting`); capturing a brand's logo, colours, or stills (`creative:research`); a lesson for people who already use the product, which must show every step and decision this skill cuts.
- A video for people who did not ask to see it, such as a feed post or launch film, also loads `creative:storytelling` for its hook and packaging.

<IMPORTANT>
- Show only what the product really does. Never invent a result, customer, quote, or number, and never fake a screen; [keep it true](directions/claim.md#keep-it-true) says what may be shortened, seeded, or labelled.
- Work in a demo or staging account the user supplied. Never create, send, buy, or change anything in a live account, and never write a credential into a file.
- Never generate a real person's face or voice without that person's consent.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: the product, and who the demo must convince. Ask for a missing one and wait.
- **Optional**: where it plays, length, date, the presenter, access to a demo account, screenshots, an existing demo or script, customer evidence, brand rules.
- **Prerequisites**: Bun for the take-sheet check. Recording needs the presenter's own camera, microphone, and screen recorder.

Without access to the product, plan from the screens and facts supplied, mark each unwalked step `unverified` in the demo sheet, and name what is needed to walk it. When the user cannot answer now, write down the assumption, mark what depends on it, continue, and put the claim and its assumptions first in the report.
</inputs>

## Choose the kind

<kinds>
Choose by who watches and what they already want. A fixed slot or a platform limit beats the starting length.

| Viewer | Kind | Starting length |
| --- | --- | --- |
| Scrolling past, did not ask | Video of one action, understood without sound | 15–60 s |
| On a product, launch, or listing page | Video that opens on a presenter or straight on the result | 60–120 s |
| Comparing products, asked for detail | Video in chapters, one claim each | 2–5 min |
| A buyer whose problem you can ask about | Live demo | The booked call |
| An audience in a room or a stream | Live demo with a recording ready to replace it | The given slot |
| Wants to try it before signing up | Click-through demo | 5–12 steps |

People watch about half of a short product video on average, and attention falls further after five minutes, so a longer story becomes chapters rather than one long video. When two kinds fit, make the video first: its path, data, and words are reused by the other kinds.
</kinds>

## Workflow

<workflow>
Copy [the demo sheet](templates/demo.md) into the reply, or into a file the user names, and fill it as you go. Read a step's file when the step begins.

1. **Settle the claim** with the interview, claim, and moment in [claim](directions/claim.md). Show the user the claim in one sentence before writing any script, since every later step serves it.
2. **Choose the kind and length** from the table above.
3. **Find the path** following [claim](directions/claim.md#find-the-shortest-path): the result first, then the fewest actions that reach it.
4. **Prepare the product** following [environment](directions/environment.md), so the path runs the same way every time.
5. **Write it**:
   - Video: [script](directions/script.md), in a [take sheet](templates/take-sheet.md).
   - Live or stage: [live](directions/live.md), in a [run sheet](templates/run-sheet.md).
   - Click-through: [click-through](directions/click-through.md), in its step table.
6. **Rehearse** with the person who presents. They read every line aloud; rewrite each line they stumble on or would never say.
7. **Record** a video following [record](directions/record.md), and fill in the files, times, and chosen takes. Hand the take sheet to `creative:cutting` for the edit. A live demo is performed instead, and its fallback is recorded the same way.
8. **Verify** with the checks below. Fix the step that fails and check it again.

Steps 6 and 7 need the presenter. When they are not there, or the user asked only for a script or a plan, finish step 5, run the checks that do not need them, and list the rest under Next steps on the demo sheet. Register recordings and renders through `creative:motion-design` `track` when the project keeps an asset manifest.
</workflow>

## Repair an existing demo

<repair>
Watch or read the whole demo once, write down the claim it leaves you with, then work through the rows that apply, from the top.

| Symptom | Likely cause | Go to |
| --- | --- | --- |
| Nobody can say what it was about | Several claims, or a tour of features | [Claim](directions/claim.md#write-the-claim) |
| Viewers leave early | The result comes late, after a logo, an introduction, or set-up | [Script](directions/script.md#shape) |
| It runs long | Steps that do not change the result; one long path instead of chapters | [Path](directions/claim.md#find-the-shortest-path) |
| "Nice, but would it work for us?" | Tidy, unrealistic data; the first doubt was never answered | [Environment](directions/environment.md#data) |
| The presenter sounds stiff | Written for the eye, or read from beside the lens | [Lines](directions/script.md#lines), [camera](directions/record.md#camera) |
| The screen is hard to follow | Too much on it, no hold after a change, text too small | [Record](directions/record.md#screen) |
| It breaks live | An unknown fault, no reset, or no rehearsed fallback | Repeat the failing step in the prepared account until its cause is known or the step is replaced, then [live](directions/live.md#when-something-breaks) |
| The buyer goes quiet | Long stretches of talking, order set by the product instead of their needs | [Live](directions/live.md#a-sales-call) |

Change the failing part, keep what works, and say what was kept.
</repair>

## Verification

<verification>
- **Claim**: someone new to the demo watches or reads it once and says, unprompted, who it is for and what that person can now do. Without such a person, state that this was not tested.
- **Proof**: every spoken or written claim is either visible on screen while it is made or has a source on the demo sheet.
- **Path**: from the reset start state, the path ran twice in a row with the same result, or its steps are marked `unverified`.
- **Time**: the [take-sheet check](directions/script.md#check-the-timing) passes, or each remaining finding has a reason. A live demo was rehearsed aloud inside its slot.
- **Two passes on a video**: muted, the picture and captions still carry the claim; with eyes closed, the words still make sense.
- **Truth**: every shortened wait, unfinished feature, and picked result is labelled as [keep it true](directions/claim.md#keep-it-true) requires.
- **Privacy**: no real customer data, credential, or private notification is visible in any frame or tab.
</verification>

## Completion

<completion>
Report the claim, the kind and length, the demo sheet with its script or run sheet, which checks passed, which steps are unverified, and the open questions with what each one blocks. Tell the presenter in a short list what to do next, in order. Say plainly that only the presenter's own read-through shows whether the lines sound like them.
</completion>
