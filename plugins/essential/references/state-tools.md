# State tools

Every agent reaches MDCX work state through four MCP tools, `state_find`, `state_read`, `state_update`, and `state_stream`, served by [`scripts/state-mcp.ts`](../scripts/state-mcp.ts); the `state-guard` PreToolUse hook refuses every other route to a state `.mdcx` file. This page owns the tools' contract. [ADR-4](../../../docs/architecture/decisions/state/adr-4-state-tools.md) owns why, [state-model.md](state-model.md) owns the document kinds and node types, and [the compatibility matrix](../../../COMPATIBILITY.md) owns each harness's tool names and enforcement.

Files in the state root that are not MDCX, `artifacts/`, `spec/`, `lease.json`, and checkpoint JSON, stay directly readable and writable.

## Common inputs and replies

The tool definitions, rendered from the Zod contracts in [`scripts/state-tools/contracts.ts`](../scripts/state-tools/contracts.ts), own every input's name, shape, and choices. In them `?` marks an optional field, a bare name takes any text, a quoted value is an example, `|` separates the choices, and a capital letter stands for the shape defined after it. This page owns what they leave out.

Discover only the tool needed for the next operation. On resume, use the returned context first. For missing context, batch independent reads in one `state_read`, for example `{"items":[{"view":"brief"},{"view":"runnable","fields":["summary"]}]}`. Narrow further by ref and fields or include a `find` item. Reuse current receipts unless their inputs changed.

- **`stream`**: a stream call that names none uses the stream the session opened, unless it names `agent`.
- **`doc`**: a path is stream- or state-root-relative, with or without `.mdcx`, such as `decisions/zod-only`.
- **Ref**: a node's document-local identity, such as `task-LFE`; the tools never take a line number or a hash.

Every reply is one text item whose first line is the status line, `<code> · <effect>`, then the parts that apply; [`scripts/state-tools/status-line.ts`](../scripts/state-tools/status-line.ts) owns its format. Check `code`, `effect` and any `recovery` before retrying. `items` and `reads` list a batch's statuses in order, `stale=<work-ids>` names overview rows with no progress for longer than `STALE_DAYS` ([overviews.md](overviews.md)), and `warning` reports a document past its size limit ([output-manifest.md](output-manifest.md)). An empty read succeeds. A wholly failed call is flagged as a tool error. The prose below it strips markup, escapes, and hashes, shortens commit ids to seven characters, and renders lists as positional fields under one header line. A batch gives each item a `## <label>` section and reports its worst item status; items left once the reply reaches [24,000 characters](../scripts/state-tools/batch.ts) end `truncated`, for a later call.

When an answer never came, a lease blocked the write, or a reply says `partial`, `unknown`, `lease_lost`, or `read_failed`, follow [state-recovery.md](state-recovery.md) before sending anything again.

## `state_find`

Searches nodes across documents and streams. An entry of `searches` overrides the call's own fields.

- `semantic` matches through qmd, needs `text`, and cannot trace.
- `archived: true` adds archived streams to `in: '*'`.
- `refersTo` traces attribute refs, links, and inline refs, one hop deep unless `depth` says more; with `in: '*'` and no `phase`, it traces the root documents too.

Statuses: `ok`, `empty`, `not_found`, `legacy_stream`, `refused`, `unsupported`, `truncated`.

## `state_read`

Reads one document, or the nodes a selector picks, as prose. Defaults are narrow fields with capped summaries; `full: true` returns every field uncapped. An entry of `items` overrides the call's own fields, and one that names no `stream` takes the call's.

- `view: 'task'` shows the task of `ref` with its parent, dependencies, and verdict.
- `section` returns a heading and what it owns.
- `doc: 'decision'` without `slug` lists the decisions.

A selector that matches nothing replies `not_found` with the valid refs and headings, and only a `parse_error` cites a line. Statuses add `parse_error` to those of `state_find`.

## `state_update`

Applies `ops` in order, all or none. The call's `doc` and `slug` are the default target of every op. `read` runs after the ops against the written state, the preview under `dryRun`, or the unchanged state when nothing landed. One call carries at most 256 KiB of ops; [output-manifest.md](output-manifest.md) owns the per-call limits and the document size limit, which only warns.

Batch authorized outcomes in order. Check the outcome before citing evidence. The tool checks references and locator syntax but does not verify the outcome. Reuse existing evidence refs. Intents write their own events. A separate `record` adds another event. Never infer approval from a receipt. A finish already returns what can run next. Use [a targeted read](#recipes) in the same call for specific columns or other missing context.

A write that needs an `idempotencyKey` also needs a main caller record, or [advisory mode](#callers). Other stream writes can opt in to a key. Use different keys for deliberate repeats, even with identical operations.

What the ops do beyond their names:

- **`set`**: a value differing from `expect` makes the call `stale`. Moving a task out of `blocked` also removes its `unblock`.
- **`replace`**: `old` occurs exactly once in the node.
- **`append`**: goes at the end of `section`, default the document.
- **`create`**: with `slug`, creates a file of a many-file kind, such as a change. Without it, starts the absent file of a single-file kind in the stream's folder, such as `discovery`, at its declared path; a record index takes the `slug` of its file. A file that exists is refused, to be edited instead. A document holding neither nodes nor a `body` takes no appended node, so starting a single-file kind that holds nodes without either is refused. The tools write `kind`, `type`, `schema`, and the identity keys the kind declares, such as `workId`.
- **Evidence**: a URI with an optional `revision`, the commit it was observed at; the tools fill in any receipt hash, and a relative URI resolves against the document the op names.

Intents state what happened and leave the derived writes, roll-ups, events, overview, and next action to the tools; each writes the call's stream:

- **`finish`**: marks a planned or working leaf done, with at least one evidence ref the stream holds or a new proof. The `evidence` form carries meaningful outcome details; the `proof` form derives `Finished <task>` and any missing proof summary.
- **`start`**: marks a planned leaf whose dependencies are done as working; the first start of a `planned` stream also moves the stream and its overview row to `working`.
- **`record`**: appends one journal event.
- **`decide`**: writes `decisions/<slug>.mdcx` in the decision template's fields; `accepted` runs the blast-radius sweep of [decisions.md](../directions/decisions.md), and `supersedes` retires the decision it replaces.
- **`review`**: adds the findings of one review area of [reviews.md](reviews.md), or updates one whose `ref` the area holds.

The tool refuses writes to `plan`, `charter`, and `history`, which change only through `essential:plan` and `state_stream`'s `approve-plan`, and an `approved` or `legacy` approval of a plan or charter, whether appended or in the `create` that starts the ledger. `create` also refuses journal and evidence segments, which the tools open, decisions, which `decide` writes, and any file outside the stream's folder. Approvals and actors only grow by appending at the end. The first write to a stream takes its lease, or takes this session's own back after a server restart; a dry run takes none.

Statuses and what to do:

| Status | Meaning and next step |
| --- | --- |
| `ok` | Landed; the reply lists each change and every node that cites a changed or removed node, so check those citers |
| `dry_run` | Validated and described; nothing written and no lease taken |
| `refused` | Nothing written; the reply names the op and why. Fix the op, or stop if the rule forbids it |
| `stale` | Nothing written: an `expect` missed, naming the current value and the event that changed it, or a document changed since the call read it. Read again, then resend |
| `lease_lost` | Follow [state-recovery.md](state-recovery.md#a-blocked-or-lost-lease) |
| `write_failed` | Nothing written, or a memory write landed outside the agent's `MEMORY.mdcx`, naming where; report it to the user |
| `unverified` | The files landed but differ on disk from what the call wrote; read them again |
| `not_found` | As in `state_read`; for an absent document `create` can start, the reply names that `create` op: send it with the node you meant to add in its `nodes` |
| `parse_error`, `legacy_stream` | As in `state_read` |

## `state_stream`

Runs the lifecycle of a stream; `stream` defaults to the session's open one. The server holds the lease token for the session and never prints it.

| `action` | Inputs | Effect |
| --- | --- | --- |
| `open` | `takeover?` | Selects the stream, bootstrapping it when no stream owns the id, and takes its lease |
| `resume` | `takeover?` | Takes the lease and answers everything the next step needs |
| `status` | | Answers what `resume` would, taking no lease |
| `lease` | `op`: `ensure`, `renew`, `release`; `takeover?` | Manages the lease |
| `check-plan` | `plan` (multiline text or stream-relative `artifacts/plan-approvals/<sha256>.txt` snapshot) | Main agent only. Validates projections without taking a lease or spending approval |
| `approve-plan` | `plan` (text or absolute file path), `source`, `repaired?` | Records the approval, splits the plan exactly as approved, or its format-only `repaired` text, into its three projections, saves them, then journals the approval; a projection problem returns `needs_repair` with findings and keeps the approval, and a projection over the size limit only warns |
| `checkpoint` | `op`: `track`, `dirty` (`reason`, `eventId`), `complete` (`generation?`, `files?`) | Runs the checkpoint protocol of [checkpoint.md](../directions/checkpoint.md) |
| `handover` | `summary`, `next` (at most 200 characters), `skip?` | Writes the journal event, overview row, and checkpoint, then releases the lease, reporting each step |
| `submit` | `submission`, `ops?`, `blockedOn?`, `summary`, `next?` | Moves a `planned` or `working` stream whose required leaves are all done to `reviewing`, recording the `state:submission` attributes as given; a `reviewing` stream submitting again replaces its submission; `blockedOn` names the landing or acceptance wait, and without it a blocker the stream already carries stays |
| `complete` | `landing`, `promotion`, `ops?`, `submission?`, `pullRequests?`, `outlives?`, `decisionDispositions?`, `completedAt?`, `blockedOn?`, `summary`, `next?` | Moves a `reviewing` stream with every required leaf done to `completed`, writing the completion receipt; a `planned` or `working` stream whose work already landed and that records no submission passes it as `submission`, and both are written together; `pullRequests` updates the recorded pull requests matched by `number`, a recorded one left out keeping its status, and every recorded one must then be `merged`; `completedAt` defaults to now and is never in the future; `blockedOn` keeps only a separate unresolved blocker |
| `reopen` | `summary`, `next?` | Moves a `reviewing` stream back to `working` when a verdict sends the work back, keeping its submission and clearing its submission wait |
| `publish` | `retrospective` (text or absolute file path) | Main agent only. Files the retrospective of a `completed` stream, rebuilds `journals.mdcx` and the overview's `Recently landed`, and lists each file it wrote as a `wrote <path>` line, in one transaction under the session's lease, rolled back when a write fails; it writes only documents that differ. After `lease_lost` or `failed` the `wrote` lines name the files left written or unrestored. [journals.md](../directions/journals.md) owns the retrospective and its retry |
| `park` | `reason`, `retrospective` (text or absolute file path) | Main agent only. Parks a `planned`, `working`, or `reviewing` stream once the newest approval of its `state.mdcx` at its current checksum is the user's `approved` node; findings, blockers, questions, and decisions never stop it. In one transaction it records phase `parked` with a `state:parking` node linking that approval, journals the park, drops the stream's overview row, and files the `outcome: parked` retrospective as `publish` does, listing each file written as a `wrote <path>` line; it then moves `works/<id>/` to `archive/<id>/` and releases the lease. An occupied `archive/<id>` is refused before anything is written |
| `unpark` | `stream` (the parked Work ID, required) | Main agent only. Brings a parked stream back from `archive/<id>/`, the route `open`, `resume`, and every other action that finds no `works/<id>` name for a parked id, refusing before anything is written a root that is not phase `parked` with its `state:parking` node (a landed stream stays archived: only a parked one unparks) and a `works/<id>` that is already taken. It moves the directory to `works/<id>/` and takes the session's lease, then in one transaction restores the phase the parking node records as `from`, removes the node, journals one `Unparked:` status event, and restores the stream's overview row from the root's blocker and next action; the parked retrospective stays filed in `journals/` and `journals.mdcx` until a later park or completion replaces it. |
| `check` | `scope?`: `work` (default) or `state` | Runs the doctor's structural check, read-only. `work` checks the stream. `state` checks the whole state root, which the server resolves, and takes no `stream`, open stream, or lease; its finding lines also name each finding's stream. [The doctor skill](../skills/doctor/SKILL.md) owns when to check which scope |
| `archive` | | Archives the stream once its gates pass |

A stream's `phase`, `submission`, `completion`, and `parking` change only through `submit`, `complete`, `reopen`, `park`, and `unpark`, and the first `start` of a `planned` stream, which moves it to `working`; `state_update` refuses every other op on them (SEC-7). Each holds the lease and writes the stream root, its journal `status` event, and its overview row in one write, all or none; a refusal names the gate, such as a required leaf not done or a pull request not merged, or the schema message. `submit` and `complete` take the stream's last changes as `ops`, the ops of `state_update`: they apply first, the gates judge the stream they leave, and a refusal writes none of them. A `next` or `blockedOn` the call passes wins over one its `ops` set. A move to the phase the stream already has is refused when it carries `ops`, so a resend never applies them twice; send later changes through `state_update`.

Every action that writes takes a free lease itself, except `lease` with op `renew` or `release`, and gives it back when it ends having written nothing; after a server restart it takes this session's own back as [lease.md](../directions/lease.md) describes. `takeover: true` takes only an expired lease, and only when the user asked; a live lease held elsewhere is reported, never taken. Statuses: `ok`, `refused`, `stale`, `not_found`, `lease_lost`, `failed`, `legacy_stream`, `needs_repair`, after which `approve-plan` is resent with `repaired`, and `partial`, after which `handover` is resent with `skip` naming the steps the reply says landed.

## Callers

The guard records who makes each call, and the server acts on that record.

- **Main agent**: every tool and action.
- **Subagent**: `state_find`, `state_read`, and `state_stream` `status` and `check`. Its one write is its own memory: `state_update` with `agent: '<own slug>'`, `doc: 'memory'`, no `stream`, in a call of its own, and only when its type is an Essential-installed agent, so `coding:tech-lead:base` writes as `tech-lead`. Any other write is refused; return the result to the main agent.
- **Unidentified** (no record): the server refuses `state_update` and every writing `state_stream` action. Reads require a project, which Codex gets only from the caller record; [state-recovery.md](state-recovery.md#an-unidentified-codex-call) says what to do without one. Advisory mode treats unrecorded calls as main except for `check-plan` and replay, which require a main caller record.

A legacy stream, a directory holding `state.md` and no `state.mdcx`, replies `legacy_stream` with its path; edit its `.md` files directly [under the lease](../directions/lease.md#writing-under-the-lease).

When real work needs state access the tools cannot give, stop that part, tell the user, and suggest a pull request to [alvis/.agents](https://github.com/alvis/.agents). Never work around the guard.

## Recipes

Cite existing evidence, finish a task and start its authorized successor with a read of runnable summaries.

```json
{ "tool": "state_update", "stream": "mdcx-tools", "idempotencyKey": "6a7ea0d6-4015-4abe-a3fc-30bf94cdd0f7", "ops": [{ "finish": "task-REL01", "proof": "ev-tests" }, { "start": "task-REL02" }], "read": [{ "view": "runnable", "fields": ["summary"] }] }
```

Finish the last task and submit the coding stream in one call, then complete it once the pull request merges, recording the merge evidence with it:

```json
{ "tool": "state_stream", "action": "submit", "stream": "mdcx-tools", "ops": [{ "finish": "task-REL02", "proof": "ev-tests" }], "submission": { "delivery": "coding", "pullRequests": [{ "number": 511, "url": "https://github.com/alvis/.agents/pull/511", "repository": "alvis/.agents", "head": "feat/mdcx-tools", "status": "open" }] }, "blockedOn": "the user's review and merge of #511", "summary": "Opened #511." }
{ "tool": "state_stream", "action": "complete", "stream": "mdcx-tools", "ops": [{ "append": { "type": "evidence", "ref": "ev-merge", "attrs": { "locator": { "uri": "https://github.com/alvis/.agents/pull/511" }, "summary": "#511 merged.", "inputs": [{ "uri": "https://github.com/alvis/.agents/pull/511" }] } } }], "pullRequests": [{ "number": 511, "url": "https://github.com/alvis/.agents/pull/511", "repository": "alvis/.agents", "head": "feat/mdcx-tools", "status": "merged", "mergedRevision": "5393cf87" }], "landing": ["state/001-evidence.mdcx#ev-merge"], "promotion": { "mode": "not-required", "evidence": "state/001-evidence.mdcx#ev-merge" }, "summary": "Merged #511." }
```

Start a stream's discovery ledger with its first finding:

```json
{ "tool": "state_update", "stream": "mdcx-tools", "ops": [{ "create": "discovery", "attrs": {}, "body": "# Discovery", "nodes": [{ "type": "observation", "ref": "obs-e1", "attrs": { "observedAt": "2026-12-14T10:00:00Z" }, "body": "The guard refuses raw writes to state." }] }] }
```

Record a lesson in a subagent's own memory:

```json
{ "tool": "state_update", "agent": "tech-lead", "doc": "memory", "ops": [{ "append": { "type": "lesson", "ref": "lesson-batch-reads", "attrs": { "evidence": "state_read items", "lastVerified": "2026-12-14" }, "body": "Batch related reads into one call." } }] }
```
