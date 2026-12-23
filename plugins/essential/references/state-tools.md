# State tools

Every agent reaches MDCX work state through four MCP tools, `state_find`, `state_read`, `state_update`, and `state_stream`, served by [`scripts/state-mcp.ts`](../scripts/state-mcp.ts); the `state-guard` PreToolUse hook refuses every other route to a state `.mdcx` file. This page owns the tools' contract. [ADR-4](../../../docs/architecture/decisions/state/adr-4-state-tools.md) owns why, [state-model.md](state-model.md) owns the document kinds and node types, and [the compatibility matrix](../../../COMPATIBILITY.md) owns each harness's tool names and enforcement.

Files in the state root that are not MDCX, `artifacts/`, `spec/`, `lease.json`, and checkpoint JSON, stay directly readable and writable.

## Common inputs and replies

The tool definitions an agent loads are rendered from the Zod contracts in [`scripts/state-tools/contracts.ts`](../scripts/state-tools/contracts.ts), which validate every call in full. A definition shows what a field nests as it is typed: `?` marks an optional field, a bare name takes any text, a quoted value is an example, `|` separates the choices, inside the quotes or outside, and a capital letter stands for the shape defined after it.

Discover only the tool needed for the next operation. On resume, use the returned context first. For missing context, batch independent reads in one `state_read`, for example `{"items":[{"view":"brief"},{"view":"runnable","fields":["summary"]}]}`. Narrow further by ref and fields or include a `find` item. Reuse current receipts unless their inputs changed.

- **`stream`**: the Work ID. A stream call that names none uses the stream the session opened, unless it names `agent`.
- **`doc`**: a document kind, or a stream- or state-root-relative path with or without `.mdcx`, such as `decisions/zod-only`; default `stream`. **`slug`** picks one file of a kind that has several; **`agent`** does the same for `memory`.
- **Ref**: a node's document-local identity, such as `task-LFE`; the tools never take a line number or a hash.
- **`where`**: an attribute filter; a value means equal, a list means any of, `{ not: value }` means not.
- **`limit` and `cursor`**: a reply cut at `limit` ends with the cursor of the next hit; send it back to continue.

Every reply is one text item whose first line is the status line, `<code> · <effect>`, then optional parts in this order: `request=<id>`, `items=<codes>`, `reads=<codes>`, `lease=<state>`, the flags `replayed` and `historical`, `original=<code>`, `stale=<work-ids>`, which an overview write carries for each row with no progress for longer than `STALE_DAYS` ([overviews.md](overviews.md)), `warning=<text>`, which a write that lands past the document size limit carries ([output-manifest.md](output-manifest.md)), and last `recovery=<text>`, which runs to the end of the line. Parts are separated by ` · `, lists by commas, and no value holds ` · ` or a newline; `parseStatusLine` in [`scripts/state-tools/status-line.ts`](../scripts/state-tools/status-line.ts) reads it back. Check `code`, `effect` and any `recovery` before retrying. An empty read succeeds. A mixed batch lists item statuses in order in `items`. A committed `read_failed` needs only the read repeated. For `partial` or `unknown`, reconcile the journal and affected documents first. The prose follows the status line and starts with `<status> · <summary>`, except that a leading `<code> · ` the status line already says is dropped; markup, escapes, and hashes are stripped, commit ids are shortened to seven characters, and lists render as positional fields under one header line. A wholly failed call is flagged as a tool error. Each limit below has its reason beside its constant in `scripts/state-tools/`. A batch (`searches`, `items`) takes at most 20 items, gives each a `## <label>` section, and reports its worst item status; items left once the reply reaches 24,000 characters end `truncated`, for a later call.

## `state_find`

Searches nodes across documents and streams.

| Input | Meaning |
| --- | --- |
| `text` | A term or a list of terms, matched as any of; `regex: true` reads each as a regular expression, `caseSensitive: true` matches case |
| `semantic` | Also match by meaning through qmd; needs `text` and cannot trace |
| `in` | `stream` (default, the named `stream`), `*` for every live stream, `root` for the root documents, or a Work ID; `archived: true` adds archived streams to `*` |
| `kinds`, `type`, `where`, `phase` | Narrow by document kind, node type, attributes, or stream phase (`phase: { not: … }` excludes) |
| `refersTo`, `depth` | Trace the nodes that cite these refs through attribute refs, links, and inline refs, `depth` hops deep (default 1); with `in: '*'` and no `phase`, the root documents are traced too |
| `context` | Nodes shown either side of each hit |
| `count` | Reply with the number of hits only |
| `searches` | Several searches in one call, each overriding these fields and named by `label` |

Statuses: `ok`, `empty`, `not_found`, `legacy_stream`, `refused`, `unsupported`, `truncated`.

## `state_read`

Reads one document, or the nodes a selector picks, as prose. Defaults are narrow fields with capped summaries; `full: true` returns every field uncapped.

| Input | Meaning |
| --- | --- |
| `view` | `brief` (the entry read of a stream), `runnable` (tasks ready to start), `outline` (the heading tree), or `task` (a `ref`'s task with its parent, dependencies, and verdict; `include` adds `plan`, `cites`, `events`, or `all`) |
| `ref`, `span` | One ref, a list, or a `{ from, to }` run of siblings in document order |
| `type`, `where` | Node type and attribute filter |
| `fields` | Fields to show: a list for one node type, or a list per type |
| `section` | A heading and what it owns: a name, a `{ path }`, or a list of either |
| `row` | Table rows by their first cell |
| `around` | Neighbours of the `ref` node: `parent`, `children`, `cites`, `citedBy`, `journal` |
| `since`, `until`, `tail` | Time bounds as an ISO time or a node ref, or the last n nodes |
| `items` | Several reads in one call, each overriding these fields; an item `{ find: … }` runs a `state_find`; `stream` defaults every item that names none |

`doc: 'decision'` without `slug` lists the decisions. A selector that matches nothing replies `not_found` with the valid refs and headings, and only a `parse_error` cites a line. Statuses add `parse_error` to those of `state_find`.

## `state_update`

Applies `ops` in order, all or none. Inputs: `stream`, `doc` and `slug` as the default target of every op, `agent`, `dryRun`, `ops`, and `read`, a list of `state_read` items run after the ops against the written state, the preview under `dryRun`, or the unchanged state when nothing landed. One call carries at most 100 ops and 256 KiB of ops; [output-manifest.md](output-manifest.md) owns those per-call limits and the document size limit, which only warns.

Batch authorized outcomes in order. Check the outcome before citing evidence. The tool checks references and locator syntax but does not verify the outcome. Reuse existing evidence refs. Intents write their own events. A separate `record` adds another event. Never infer approval from a receipt. A finish already returns what can run next. Use [a targeted read](#recipes) in the same call for specific columns or other missing context.

Before a stream write with any intent, `append` or `insert`, name the `stream` and generate a fresh `idempotencyKey` UUID. These writes require a main caller record, or [advisory mode](#callers), which runs an unrecorded call as the main agent's. Dry runs and standalone memory writes need no key. Other stream writes can opt in. Use different keys for deliberate repeats, even with identical operations.

**No response** — Resend identical arguments with the same key from the same workspace and session, even after a server restart. Changed arguments or scope are refused. A fresh successful write returns `ok`. Both an identical resend and a lookup by replay ID return `already_committed · committed` with `original=` (`ok` or `read_failed`), `replayed` and `historical` for a verified commit, even after later writes. It verifies the original outcome only. Read current state separately.

**Unchanged** — After a blocked lease, wait for release and resend the identical keyed request. The server retries only if the staged inputs still match. Never take over another session's lease automatically. For other refusals or changed inputs, reconcile the journal and affected files before issuing a corrected write with a fresh key.

**Retention** — Keep private `~/.agents/state-requests/` receipts indefinitely. They contain hashes, affected paths and outcomes. Age cannot rule out a delayed retry. Stop writers and back up and restore the complete directory together with the matching state, preserving owner-only permissions. Missing or mismatched backups lose duplicate protection. Reconcile outstanding intents against the restored journal and files before any new write. Never delete incomplete receipts or stranded locks to force a retry.

With a returned `request=<id>`, send only `{"stream":"atlas-billing","replay":"<id>"}` to inspect a keyed outcome. For unkeyed calls only, the same process can retry one blocked lease against unchanged inputs. An absent receipt (`invalid_replay`) proves only that the replay wrote nothing. For absent, evicted, interrupted or unreadable evidence, reconcile the original intent against state and journal before another write.

Generic ops, each of which may name its own `doc` and `slug`:

| Op | Effect |
| --- | --- |
| `{ set: '<ref>.<attribute>' \| '@<attribute>', to, expect? }` | Sets a node attribute or a front-matter key; a value differing from `expect` makes the call `stale`. Moving a task out of `blocked` also removes its `unblock` |
| `{ replace: '<ref>' \| '<ref>.body', old, new }` | Replaces text that occurs exactly once in the node |
| `{ insert: node, before? \| after? }` | Inserts a node next to a ref |
| `{ append: node, section? }` | Appends a node at the end of a section, default the document |
| `{ remove: '<ref>' }` | Removes a node |
| `{ create: '<kind>', slug?, attrs, body?, nodes? }` | Creates a file of a many-file kind, such as a change, named by `slug`; or, without `slug`, starts the absent file of a single-file kind in the stream's folder, such as `discovery`, at its declared path, where a record index takes the `slug` of its file. A file that exists is refused, to be edited instead. A document holding neither nodes nor a `body` takes no appended node, so starting a single-file kind that holds nodes without either is refused. The tools write `kind`, `type`, `schema`, and the identity keys the kind declares, such as `workId` |

A node is `{ type, ref, attrs?, body? }`. Evidence is a URI alone, with an optional `revision`, the commit it was observed at; the tools fill in any receipt hash, and a relative URI resolves against the document the op names.

Intents state what happened and leave the derived writes, roll-ups, events, overview, and next action, to the tools; each writes the call's stream:

| Intent | Effect |
| --- | --- |
| `{ finish: '<task>', proof }` | Cites one evidence ref or proof object. Derives `Finished <task>` for the event and any missing proof summary |
| `{ finish: '<task>', evidence, summary, next? }` | Use this full form for meaningful outcome details. Both forms mark a planned or working leaf done with at least one evidence ref the stream holds or `{ uri, summary?, revision? }` |
| `{ start: '<task>' }` | Marks a planned leaf whose dependencies are done as working; the first start of a `planned` stream also moves the stream and its overview row to `working` |
| `{ record: '<eventType>', subject, summary, evidence? }` | Appends one journal event; a wrong type is refused with the valid types |
| `{ decide: '<slug>', headline, decision, rationale, provenance, status?, … }` | Writes `decisions/<slug>.mdcx` in the decision template's fields; `accepted` runs the blast-radius sweep of [decisions.md](../directions/decisions.md), and `supersedes` retires the decision it replaces |
| `{ review: '<area>', findings, round?, reviewer?, tasks? }` | Adds or updates the findings of one review area of [reviews.md](reviews.md); a finding naming a held `ref` updates it, and `reviewer` is required for a new area |

The tool refuses writes to `plan`, `charter`, and `history`, which change only through `essential:plan` and `state_stream`'s `approve-plan`, and an `approved` or `legacy` approval of a plan or charter, whether appended or in the `create` that starts the ledger. `create` also refuses journal and evidence segments, which the tools open, decisions, which `decide` writes, and any file outside the stream's folder. Approvals and actors only grow by appending at the end. The first write to a stream takes its lease, or takes this session's own back after a server restart; a dry run takes none.

Statuses and what to do:

| Status | Meaning and next step |
| --- | --- |
| `ok` | Landed; the reply lists each change and every node that cites a changed or removed node, so check those citers |
| `dry_run` | Validated and described; nothing written and no lease taken |
| `refused` | Nothing written; the reply names the op and why. Fix the op, or stop if the rule forbids it |
| `stale` | Nothing written: an `expect` missed, naming the current value and the event that changed it, or a document changed since the call read it. Read again, then resend |
| `lease_lost` | For unchanged writes follow the lease retry instructions above. For incomplete writes run `state_stream` `check` and reconcile landed changes before any further write |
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
| `park` | `reason`, `retrospective` (text or absolute file path) | Main agent only. Parks a `planned`, `working`, or `reviewing` stream once the newest approval of its `state.mdcx` at its current checksum is the user's `approved` node; findings, blockers, questions, and decisions never stop it. In one transaction it records phase `parked` with a `state:parking` node linking that approval, journals the park, drops the stream's overview row, and files the `outcome: parked` retrospective as `publish` does, listing each file written as a `wrote <path>` line; it then moves `works/<id>/` to `archive/<id>/` and releases the lease. After `lease_lost` the `wrote` lines name the files left behind, and a resend journals the park only once. A resend after the commit finishes the move or the release without rewriting, once the root's parking node links the user's approval of that root and `journals.mdcx` lists the parked retrospective; an occupied `archive/<id>` is refused before anything is written |
| `unpark` | `stream` (the parked Work ID, required) | Main agent only. Brings a parked stream back from `archive/<id>/`, the route `open`, `resume`, and every other action that finds no `works/<id>` name for a parked id, refusing before anything is written a root that is not phase `parked` with its `state:parking` node (a landed stream stays archived: only a parked one unparks) and a `works/<id>` that is already taken. It moves the directory to `works/<id>/` and takes the session's lease, then in one transaction restores the phase the parking node records as `from`, removes the node, journals one `Unparked:` status event, and restores the stream's overview row from the root's blocker and next action; the parked retrospective stays filed in `journals/` and `journals.mdcx` until a later park or completion replaces it. A resend after a crash between the move and the transaction finds the parked root already in `works/<id>/` and finishes the transaction, and after `lease_lost` it journals the unpark only once; the `wrote` lines name the files left behind |
| `check` | `scope?`: `work` (default) or `state` | Runs the doctor's structural check, read-only. `work` checks the stream. `state` checks the whole state root, which the server resolves, and takes no `stream`, open stream, or lease; its finding lines also name each finding's stream. [The doctor skill](../skills/doctor/SKILL.md) owns when to check which scope |
| `archive` | | Archives the stream once its gates pass |

A stream's `phase`, `submission`, `completion`, and `parking` change only through `submit`, `complete`, `reopen`, `park`, and `unpark`, and the first `start` of a `planned` stream, which moves it to `working`; `state_update` refuses every other op on them (SEC-7). Each holds the lease and writes the stream root, its journal `status` event, and its overview row in one write, all or none; a refusal names the gate, such as a required leaf not done or a pull request not merged, or the schema message. `submit` and `complete` take the stream's last changes as `ops`, the ops of `state_update`: they apply first, the gates judge the stream they leave, and a refusal writes none of them. A `next` or `blockedOn` the call passes wins over one its `ops` set. A move to the phase the stream already has is refused when it carries `ops`, so a resend never applies them twice; send later changes through `state_update`.

Every action that writes takes a free lease itself, except `lease` with op `renew` or `release`, and gives it back when it ends having written nothing; after a server restart it takes this session's own back as [lease.md](../directions/lease.md) describes. `takeover: true` takes only an expired lease, and only when the user asked; a live lease held elsewhere is reported, never taken. Statuses: `ok`, `refused`, `stale`, `not_found`, `lease_lost`, `failed`, `legacy_stream`, `needs_repair`, after which `approve-plan` is resent with `repaired`, and `partial`, after which `handover` is resent with `skip` naming the steps the reply says landed.

## Callers

The guard records who makes each call, and the server acts on that record.

- **Main agent**: every tool and action.
- **Subagent**: `state_find`, `state_read`, and `state_stream` `status` and `check`. Its one write is its own memory: `state_update` with `agent: '<own slug>'`, `doc: 'memory'`, no `stream`, in a call of its own, and only when its type is an Essential-installed agent, so `coding:tech-lead:base` writes as `tech-lead`. Any other write is refused; return the result to the main agent.
- **Unidentified** (no record): the server refuses `state_update` and every writing `state_stream` action. Reads require a project. Codex gets it only from the caller record, even if the server starts in a checkout. Advisory mode treats unrecorded calls as main except for `check-plan` and replay, which require a main caller record; its keyed writes share one owner per workspace, so an identical resend recovers a lost reply even after a restart.

If Codex cannot identify the project, enable and trust Essential’s hooks, then retry. A `functions.exec` bridge must deliver the nested tool’s `PreToolUse` event (for example, `mcp__state__state_read`) with the workspace’s absolute `cwd`, `session_id`, and matching `tool_input`. The wrapper event alone cannot identify the call. If the bridge lacks nested events, use a host that delivers them. When identical calls from different directories are pending and the host supplies no tool-use ID, the server discards the conflicting records. Retry those calls one at a time.

A legacy stream, a directory holding `state.md` and no `state.mdcx`, replies `legacy_stream` with its path; edit its `.md` files directly under the state-write lease of [lease.md](../directions/lease.md).

When real work needs state access the tools cannot give, stop that part, tell the user, and suggest a pull request to [alvis/.agents](https://github.com/alvis/.agents). Never work around the guard.

## Recipes

Pick up a stream:

```json
{ "tool": "state_stream", "action": "resume", "stream": "mdcx-tools" }
```

Cite existing evidence, finish a task and start its authorized successor with a read of runnable summaries.

```json
{ "tool": "state_update", "stream": "mdcx-tools", "idempotencyKey": "6a7ea0d6-4015-4abe-a3fc-30bf94cdd0f7", "ops": [{ "finish": "task-REL01", "proof": "ev-tests" }, { "start": "task-REL02" }], "read": [{ "view": "runnable", "fields": ["summary"] }] }
```

Finish the last task and submit the coding stream in one call, then complete it once the pull request merges, recording the merge evidence with it:

```json
{ "tool": "state_stream", "action": "submit", "stream": "mdcx-tools", "ops": [{ "finish": "task-REL02", "proof": "ev-tests" }], "submission": { "delivery": "coding", "pullRequests": [{ "number": 511, "url": "https://github.com/alvis/.agents/pull/511", "repository": "alvis/.agents", "head": "feat/mdcx-tools", "status": "open" }] }, "blockedOn": "the user's review and merge of #511", "summary": "Opened #511." }
{ "tool": "state_stream", "action": "complete", "stream": "mdcx-tools", "ops": [{ "append": { "type": "evidence", "ref": "ev-merge", "attrs": { "locator": { "uri": "https://github.com/alvis/.agents/pull/511" }, "summary": "#511 merged.", "inputs": [{ "uri": "https://github.com/alvis/.agents/pull/511" }] } } }], "pullRequests": [{ "number": 511, "url": "https://github.com/alvis/.agents/pull/511", "repository": "alvis/.agents", "head": "feat/mdcx-tools", "status": "merged", "mergedRevision": "5393cf87" }], "landing": ["state/001-evidence.mdcx#ev-merge"], "promotion": { "mode": "not-required", "evidence": "state/001-evidence.mdcx#ev-merge" }, "summary": "Merged #511." }
```

Check what cites a node before changing it, then change it only if it still holds what was read:

```json
{ "tool": "state_find", "in": "*", "refersTo": "task-SRV", "depth": 2 }
{ "tool": "state_update", "stream": "mdcx-tools", "ops": [{ "set": "task-SRV.owner", "to": "tech-lead", "expect": "generalist-engineer" }] }
```

Start a stream's discovery ledger with its first finding:

```json
{ "tool": "state_update", "stream": "mdcx-tools", "ops": [{ "create": "discovery", "attrs": {}, "body": "# Discovery", "nodes": [{ "type": "observation", "ref": "obs-e1", "attrs": { "observedAt": "2026-12-14T10:00:00Z" }, "body": "The guard refuses raw writes to state." }] }] }
```

Record a lesson in a subagent's own memory:

```json
{ "tool": "state_update", "agent": "tech-lead", "doc": "memory", "ops": [{ "append": { "type": "lesson", "ref": "lesson-batch-reads", "attrs": { "evidence": "state_read items", "lastVerified": "2026-12-14" }, "body": "Batch related reads into one call." } }] }
```
