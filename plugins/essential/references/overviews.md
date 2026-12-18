# Work overviews

Read this when creating or reconciling the global `<state-root>/overview.mdcx`, or the work-local `proposals.mdcx`, `changes.mdcx`, `decisions.mdcx`, or `design.mdcx`; read and write them through the state tools ([state-tools.md](state-tools.md)).

## Global overview (`<state-root>/overview.mdcx`)

[The overview example](../examples/state/overview.mdcx) shows the document: `updated` and `stateSystems` front matter, then `state:preamble` entities, one `state:stream-row` per stream under `## Streams`, `state:awaiting` entities under `## Awaiting you`, and `state:landed` entities under `## Recently landed`. The `overview` definition in [the state model](../scripts/state-model/project.ts) owns every attribute.

- The goal and requirements preamble is authored, never derived; every upsert and rebuild preserves the `state:preamble` entities byte-for-byte, as it does every unrefreshed row. Environment narrative is not preamble — it belongs in `environment.mdcx` and `traps.mdcx` ([work-memory-topology.md](work-memory-topology.md)).
- `stateSystems` is required on every reconciled overview. `documentation` and `operational` are `configured`; `externalSpecification` is exactly `configured`, `none`, or `pending`. It carries no URL, revision, mirror, or local path; those anchors belong only to each applicable stream's `goal.mdcx`.
- `state:awaiting` entities derive from every stream's `state/unresolved.mdcx`, so a question only the user can answer is not buried one file deep in a stream nobody is reading.
- `phase` is the stream's own field, unchanged ([state-format.md](state-format.md)). `blockedOn` copies the stream root's `blockedOn`: the named blocker, or `unknown` when the stream is stopped and nobody recorded why; omit it only when the stream is not blocked. Absence and `unknown` are different facts — one says nothing is holding the stream, the other says something is and the reason was never written down — and a row that renders the second as the first hides a forgotten stream among the healthy ones.
- `lastProgress` is the date of the stream's last journal `status` event; a renderer adds its age. Never any-write, never file mtime: a reformat or a bulk backfill is not progress, and mtime dies when the state root is restored from a backup. Where the journal is segmented, read the newest segment file, never the `state/journal.mdcx` index — the index changes whenever a segment is added, so reading it dates every segmented stream to its last bookkeeping sweep and reports dead streams as fresh. `state_stream` handover, `submit`, `complete`, `reopen`, and the first `start` of a planned stream date the row as they journal that event. An overview write whose rows include one with no progress for more than `STALE_DAYS` ([ages.ts](../scripts/state-tools/ages.ts)) names those streams in `stale=` on its status line, and the main agent [checks them for forgotten updates](../directions/stale-streams.md); a row without `lastProgress` is never named.
- `nextAction` is one imperative sentence at or under 200 characters — long enough for the next step, too short to append to. Without that budget each handover adds to the value instead of replacing it, and the index becomes the narrative it was meant to point at. Narrative stays in the stream.
- `location` is the absolute path of the checkout the stream's code is worked in plus its tree kind; omit it when the stream records no anchor. Never infer one: an inferred location manufactures a fact that reads exactly like a recorded one. Absolute paths are safe here because the state root is machine-local.
- `documentations` carries durable `docs/` links and capability references. Exact specification links belong in the stream's `goal.mdcx` specification provenance, never in this row. A capability the stream holds accepted-but-unpushed deviations against carries `pendingPublication: true`; resolve a sibling's pending publication before planning new work against that capability.
- Qualify a value in its own attribute. A glyph legend is a second vocabulary a reader must learn before reading the first.
- Order rows by phase, then `lastProgress`. Ordering costs nothing and cannot go stale, which is exactly what a priority attribute cannot claim — do not add one.
- `state:landed` entities are the recent view of [completed-work history](#completed-work-history), not a second authoring destination.

Every stream in `<state-root>/works/` is exactly one row. A completed row leaves the overview on the schedule in [retirement.md](../directions/retirement.md), and every fact in it comes from that stream's completion receipt, so dropping it loses nothing. The overview has a soft size limit ([output-manifest.md](output-manifest.md)): a write past it lands with a warning, and checking stale streams, archiving completed ones, and parking abandoned ones is what shrinks it. The overview never splits into child documents.

## Completed-work history

`<state-root>/journals/<domain>/<YYYY-MM-DD>-<work-id>.mdcx` is the historical retrospective for one stream that left `works/`, completed or parked, using [the retrospective template](../templates/state/journals/retrospective.mdcx). Its `completed` timestamp is the ordering source; its completion date and stable Work ID name the file. [Naming](naming.md#documents) owns the path convention.

`<state-root>/journals.mdcx` is a derived complete index of every stream in `archive/`, shaped as in [the journals example](../examples/state/journals.mdcx): one `## <domain>` heading per domain, sorted alphabetically, each followed by one entry per retrospective in descending `completed` order, with Work ID ascending for equal timestamps:

```markdown
:: state:journal-entry {domain: <domain>, completed: <ISO-8601 timestamp>, outcome: parked, path: journals/<domain>/<YYYY-MM-DD>-<work-id>.mdcx, summary: <summary>} #journal-<YYYY-MM-DD>-<work-id>
```

`outcome` appears only on a parked stream's entry; an entry without it completed. The overview's `Recently landed` links the five newest completed entries globally from this index. Five bounds the landing memory aid without hiding active work: the stream rows and awaiting entries retain their complete live sets. The complete journal index retains older summaries after the recent view rolls over and after work-directory archival.

[Publication](../directions/journals.md) owns authoring, lease-verified writes, retry, and reconciliation. Existing completion history is not backfilled on read or ordinary handover.

## Lazy work overviews

Create each work-local overview with the first child in its corresponding folder; once created, retain it until work closes. The main agent alone creates and reconciles these overviews and children. Subagents return proposed content and reconciliation deltas.

### Proposals vs changes

`proposals/` and `changes/` both document a work stream's tasks and implementation against the active canonical specification — the canonical Notion spec for a Notion-backed contract, the source at its exact path for a reachable `repo:` local contract (the work-local copy is only content-equivalent, never the authority), or the work-local specification for a `local-approved:` or `inline-approved:` contract. They differ by **implementation state**, not by approval and not by being deviations. A `proposals/` child is anything proposed but **not yet implemented**: most often a task to implement the work stream (derived from the canonical spec — for a Notion-backed contract, from the canonical Notion spec), but also a bounded research finding, a decision proposal, or a specification-change proposal awaiting reconciliation. When the work is done, its final implementation documentation shifts to a `changes/` child, together with any last-mile changes made during implementation. A `changes/` child therefore also holds general implementation and explainer records, not only deviations.

Approval is a **status on the proposal, not a folder move**. A proposal is `open` until the user approves it and `accepted` once approved, so downstream planning can tell an approved proposal from an undecided one — but an approved proposal that is not yet implemented stays in `proposals/`; only implementation shifts it to `changes/`. A proposal never approved ends in `proposals/` (`rejected` or `withdrawn`). Separately, the main agent creates or links the corresponding `changes/` child as implementation proceeds — that child may be `pending` before it becomes `applied`. A `changes/` child links back to its originating proposal **when one exists**; a direct change record with no proposal (a review explainer, an implementation-time material departure) is complete without that back-link. `state.mdcx` carries the list of proposals still awaiting user approval and those approved but pending implementation, so a resume sees the outstanding work at a glance.

Each `proposals/` and `changes/` child SHOULD carry a section recording any deviations from the canonical specification, if any — deviations are an optional subsection, not what defines the folder.

### Lazy overview shape and statuses

Each work-local overview is a `record-index` document, shaped as in [the record-index example](../examples/state/record-index.mdcx): `records` naming its folder and `lastReconciled` as an ISO-8601 timestamp in the front matter, then one `state:record-row {path: <folder>/<slug>.mdcx} #<slug>` per child. Status, headline, and counts derive from the children, so a row carries only the link.

Do not copy child detail into an overview. `state.mdcx` links to the overview, not directly to the folder. `state/working.mdcx` links only to the overview or child needed for the current focus.

| Overview | Child statuses |
| --- | --- |
| `proposals.mdcx` | `open`, `accepted`, `rejected`, `withdrawn` |
| `changes.mdcx` | `pending`, `applied`, `reverted`, `superseded` |
| `decisions.mdcx` | `proposed`, `accepted`, `rejected`, `superseded` |
| `design.mdcx` | `draft`, `approved`, `implemented`, `promoted`, `superseded` |

Each child carries `status`, `headline`, `owner`, `created`, and `provenance` in its front matter, as the `proposal`, `change`, `decision`, and `design` definitions in [the state model](../scripts/state-model/records.ts) require. Author `decisions/` children from [the decision template](../templates/state/decisions/decision.mdcx); [their lifecycle](../directions/decisions.md) owns acceptance, supersession, and completion.

When a `proposals/` or `changes/` child's deviation section records a deviation from an externally backed specification, it links to the owning `goal.mdcx` provenance and names the accepted base/receipt used. The transport mirror is not an authored specification. A non-external contract cites its authoritative source instead of inventing Notion provenance: a reachable `repo:` local source keeps its exact source path authoritative and cites that path (the work-local copy is only content-equivalent), while a `local-approved:` or `inline-approved:` source cites its active-work specification.

An overview never splits: every `.mdcx` file inside its folder is a child of the folder's kind, and a row is one link.
