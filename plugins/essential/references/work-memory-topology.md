# Work-memory topology

Read this when creating or locating local state. `state-systems.md` owns system selection and access, `state.md` owns the lifecycle and resolver, `state-format.md` owns state semantics, and [`scripts/state-model.ts`](../scripts/state-model.ts) binds each `.mdcx` path to its document kind. Every `.mdcx` file is typed state read through the codec; a legacy `.md` file where an `.mdcx` belongs is a `legacy_stream`, left to hand editing ([state-format.md](state-format.md#read-and-write-through-the-codec)). JSON files and `artifacts/` keep their native formats.

```text
<state-root>/                           # ~/.agents/states/<host>/<path>/ operational work memory, defined in state.md
├── overview.mdcx                       # authored goal, live-stream index, and five recent completion summaries
├── journals.mdcx                       # complete domain-grouped completion index
├── journals/<domain>/                  # historical workstream retrospectives
│   └── <YYYY-MM-DD>-<work-id>.mdcx      # completion date and stable identity
├── environment.mdcx                    # dated, re-measurable trees, refs, and gates; never per-stream
├── traps.mdcx                          # one entity each: symptom, cause, and what to do instead
├── backlogs.mdcx                       # deferred-finding index; ../directions/backlog.md owns it
├── backlogs/backlog-<n>-<slug>.mdcx    # one deferred finding and its history
├── notion/                             # optional transport mirror; never a contract authority
├── memories/<agent-name>/MEMORY.mdcx   # one agent's durable lessons (../templates/memory.md)
├── archive/<work-id>                   # completed or parked stream; never enumerated by the resolver
└── works/<work-id>                     # one live stream, phase planned, working, or reviewing
    ├── goal.mdcx                       # approved charter, exact spec provenance, scope, and success criteria
    ├── state.mdcx                      # complete resumable context and canonical task graph
    ├── plan.mdcx                       # approved remainder; references/state.md owns complete-plan reads
    ├── lease.json                      # main-agent ownership and expiry record
    ├── state                           # focused execution views and append-only history
    │   ├── working.mdcx                # narrow current focus and handback point
    │   ├── checkpoints/*.json          # owned material generations and completed persistence bindings
    │   ├── journal.mdcx                # append-only state transition record
    │   ├── revisions.mdcx              # approved plan and charter revision history
    │   ├── unresolved.mdcx             # unresolved questions and blocking unknowns
    │   ├── plan.mdcx                   # optional non-authoritative task detail
    │   ├── discovery.mdcx              # resumable findings and evidence pointers
    │   └── <slug>.mdcx                 # optional child stream refining one parent task
    ├── spec/                           # optional verified local copy of an external specification
    ├── proposals.mdcx                  # lazy index of proposed choices
    ├── proposals/*.mdcx                # one proposed choice and its disposition
    ├── changes.mdcx                    # lazy index of implemented work and departures
    ├── changes/*.mdcx                  # one implemented change, explainer, or departure
    ├── decisions.mdcx                  # lazy index of durable decisions
    ├── decisions/*.mdcx                # one accepted, rejected, or superseded decision
    ├── design.mdcx                     # lazy index of work-local design
    ├── design/*.mdcx                   # one design candidate or reasoning unit
    ├── review.mdcx                     # review-area roll-up and closure status
    ├── reviews/*.mdcx                  # one area-specific review and its findings
    └── artifacts/                      # evidence, research, and generated receipts
        ├── plan-approvals/             # immutable full text, projections/, findings/ markers, format repairs/, receipts, and events/ publication history
        ├── research/                   # briefs/<plugin>/<scope-slug>.md research briefs (templates/research-brief.md) and deep-research <topic-slug>/ runs
        ├── review/                     # gate records: checkpoint reports and verdicts, and domain gates such as coding staged-delivery direction verdicts (JSON)
        └── spec-sync/                  # immutable external synchronization evidence
            ├── bases/<base-id>/        # exact accepted external bytes
            └── materializations/
                └── <base-id>.json      # source revision and content receipt
```

For an externally backed stream, `goal.mdcx` links the canonical external URL, accepted base, optional `spec/` copy, and matching materialization receipt. The readable copy and receipt are revision-bound partners; a reader never assumes that an unreceipted local file represents the external authority. There is no `spec-derivations/` sibling.

`archive/` is the single sink for every stream that leaves `works/`, whether it completed or was parked. Keep it singular: a sibling `archives/` would leave every future reader guessing which of two near-identical directories holds what. Why a stream left is recorded in its own `state.mdcx`, in its completion receipt or its parking node, never encoded in the directory name, so the reason survives being moved and can say more than one word.

`environment.mdcx` and `traps.mdcx` sit beside `overview.mdcx` rather than inside it because they rot on a different clock: which trees, refs, and gates exist changes when the repository does, not when a stream advances, and a trap is true until the underlying tool changes. Both are re-measurable and dated; a claim in either that no longer reproduces is replaced, not annotated.
