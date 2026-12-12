---
name: finalize
description: "Finalize the current work by invoking every installed skill, from any plugin, meant to run when work ends that applies to it, so each domain saves its final version and reports the outcome to its trackers; with none, record the work stream's completion. Use when the user asks to finalize, wrap up, ship, land, or close out finished work."
requirements:
  model: capable
  effort: deliberate
---

# Finalize

<purpose>
Close out finished work by dispatching to the skills meant to run when work ends, such as `coding:finalize`, from whichever plugin ships them. Each owns what finishing means in its domain: where the final version lives, which systems hear the result, and what state records it. This skill selects them; the main agent decides how to run them. When none applies, this skill records the work stream's completion itself.
</purpose>

## Boundaries

<boundaries>
- Use for: a request to finalize, wrap up, ship, land, or close out work whose execution is done.
- Do not use for: pausing unfinished work (`essential:handover`), resuming it (`essential:takeover`), or a single step a domain skill owns on its own, such as syncing one tracker (`essential:sync`) or merging one PR (`coding:pr merge`).
- Only the main agent runs this skill, because the skills it invokes merge, write external systems, and write the state root under `essential:references/state-systems.md`.
- Never perform a domain's finalizing steps here; when no selected skill covers part of the work, report that part as unfinalized instead of improvising its steps. Recording the work stream's completion is this skill's own step, not a domain's.
</boundaries>

## Inputs

<inputs>
- **Optional**: the work to finalize — a Work ID, work directory, PR, or description. Default: the work this session delivered, plus any work stream whose lease this session holds.
</inputs>

## Workflow

<workflow>
1. **Find the end-of-work skills.** From the session's skill listing, across every installed plugin and marketplace, collect each skill whose description says it runs when work is finished, to finalize, land, or close it out, other than this one. Judge each by its listing description alone; load a skill's body only when it is invoked.
2. **Select the applicable ones.** Keep those whose domain the work belongs to. Work can span domains; keep every one that applies. Then drop a kept skill that another kept skill already covers as one of its steps, such as `essential:sync` under `coding:finalize`, and invoke the rest.
3. **With none applicable, record the work stream.** Settle the stream under `essential:directions/stream-completion.md`: on its landing evidence it moves to `completed` with its completion receipt, backlog triage, retrospective, and overview row; without that evidence it stays `reviewing`. With no work stream, there is nothing to record.
</workflow>

## Completion

<completion>
Report, per selected skill, its outcome and any pending item with what unblocks it; then name any part of the work no selected skill covered. With none selected, report the work stream's phase and what it still awaits. A skill that stopped for the user's confirmation is reported as awaiting it, never as finalized.
</completion>
