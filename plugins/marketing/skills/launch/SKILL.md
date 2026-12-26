---
name: launch
description: "Plans, writes, runs, and reviews a product or feature launch: its size, positioning, message, channels, dates, copy, go/no-go checks, launch-day order, and results. Use when launching or announcing a product, feature, price change, or beta, preparing a go-to-market plan or Product Hunt launch, or asking why a launch fell flat."
requirements:
  model: capable
  effort: deliberate
---

# Launch

<purpose>
Put something new in front of the people it is for, with a message they understand, a path that works when they arrive, and a result the user can learn from. A release makes the thing available; a launch tells people about it. Keep the two apart: release first, let real users prove it, then announce.
</purpose>

## Boundaries

<boundaries>
- Use for: launching or relaunching a product, feature, integration, price, or beta; positioning and messaging for it; choosing channels and dates; writing the announcement, emails, posts, listings, and team brief; the go/no-go check and launch-day order; follow-up, measurement, and diagnosis.
- Do not use for: making the demo, film, or page itself. [Assets](directions/assets.md#hand-over) names who makes each one and what to give them. Deploying code, release notes for developers only, and starting an application are not launches either.

<IMPORTANT>
- Prepare; never publish. Posting, sending, scheduling, contacting anyone, spending, or changing a live page or price needs the user's approval of the exact text, destination, and time. An approval covers only what it named.
- Never invent a customer, quote, number, comparison, award, deadline, or shortage. A claim without a source stays out of the copy and goes to the user as a question.
- Never ask anyone for upvotes; never buy, trade, or fake votes, reviews, followers, or comments; never post as someone else. Platforms remove launches for it, and fake or undisclosed endorsements break advertising law in many countries. Friends and colleagues can be asked to try it, say what confused them, or pass it to someone it fits.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: what is launching and who it is for, however rough.
- **Optional**: date, price, goal, budget, who can help and for how many hours, channels and list sizes the user owns, earlier launch results, customer conversations, brand voice, competitors.
- Read before asking: the product itself, its site, documentation, changelog, repository, and any earlier launch files. Then ask together, in one message, only for what would change the size, audience, promise, or date, and give your recommended answer to each. State every other gap as an assumption in the plan and continue.
- What the user asked for by name still gets prepared when this skill advises against it: say why, recommend the alternative, and leave the choice to them. The guardrails above are the exception.
</inputs>

## Where to start

<start>
| The user has | Do |
| --- | --- |
| Something to launch, with or without a date | Every step |
| A small improvement to announce | Steps 1 and 2; when the size is Small, follow [the Small path](directions/size.md#small-path) and stop |
| A plan, and needs the copy | Step 1 for the claims, step 3 to check the message, then step 6 |
| A launch within days | Every step at the depth [short notice](directions/size.md#short-notice) allows |
| A launch that happened, or numbers that disappoint | [Diagnose](directions/review.md#diagnose), then its review and decision |

A request with several of these gets one plan file for each. Diagnose a past launch first, because the answer can change what comes next.
</start>

## Workflow

<workflow>
Read a step's file when the step begins. Keep the whole launch in one file made from [the plan](templates/plan.md), at the path the user names, else beside the product's earlier launch plans, else at `launches/<slug>/plan.md` in the folder that holds the product's own files; save each piece of copy next to it.

1. **Collect the facts.** Use the product as a new customer would, or say that you could not. List in the plan's claims table what it does today, for whom, at what price, where it is available, and its limits, each with its source and the date checked. Anything planned but not live is a promise, not a fact. A result from a period that has not ended, or that another source contradicts, is provisional: mark it, name who settles it and when, and keep it out of approved copy until then.
2. **Size it, set one goal, and pick a shape and date** following [size](directions/size.md). This can end in "not yet", with what must be true first.
3. **Position it and write the message** following [position](directions/position.md). Draft the announcement's headline and first paragraph now: when they are dull or need a claim you cannot support, fix the offer, audience, or size before planning anything else.
4. **Set the measures** following [review](directions/review.md#before-the-launch): the baseline, the target, and what would make the user pause the launch.
5. **Choose channels** following [channels](directions/channels.md), then fill the plan's calendar backwards from the date with an owner for every line.
6. **Write or hand over the assets** following [assets](directions/assets.md). Get the message approved first, because every asset repeats it; when the user is away, write the set on your recommendation and mark every piece unapproved.
7. **Check readiness and run the day** following [day](directions/day.md).
8. **Follow up and review** following [review](directions/review.md#after-the-launch).

Show the user the size, goal, message, and date together after step 4. These are the decisions that are expensive to change later. While they are away, continue drafting on your recommendation and mark everything that depends on it unapproved.
</workflow>

## Verification

<verification>
A Small launch owes only the checks in [its path](directions/size.md#small-path), and a diagnosis only those in [review](directions/review.md#review-and-decide). Every other launch owes all of these:

- Every claim in every asset is in the claims table with a source, and none describes something that is not live on the launch date.
- The message passes every check in [position](directions/position.md#check-it), and its test status says who read it, or "untested".
- Every channel in the plan has a reason this audience is there, its current rules read, and a person free to answer on it.
- One goal, one main measure with its baseline and target, and a pause condition are written before launch day.
- Someone who did not build it, or you on a new account, walked from the announcement to the first useful result on the live product. If nobody could, the plan says so and readiness is not claimed.
- Nothing was published, sent, or scheduled beyond what the user approved.
</verification>

## Completion

<completion>
Report the size and why, the goal, the message, the date and shape, where the plan and copy are, what waits for the user's approval, every unproven claim or untested assumption, and the next dated action with its owner. For a launch that happened, report instead the stage that failed with its numbers, the likeliest cause and what is still unproven, the next move, and what should not be done yet.
</completion>
