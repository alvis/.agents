# Approval binding and freshness

Read this when recording an approval or authoring durable claims that can age.

## Approval binding

An approval is real only when it names all of: the artifact id; its content hash or immutable revision (commit SHA, spec base-id, render revision and timecode range); the reviewer (`capability_id` or user) and their authority; the scope approved; and any unresolved exceptions. Anything less is an opinion, not an approval. An approval of one revision never carries to a successor revision merely because the successor was derived from it.

Record every approval at once, through `state_update` ([state-tools.md](state-tools.md)), as an approval node in the stream's `approvals.mdcx`, with one journal line per the work-state contract — approvals are state changes and follow the same append-first discipline as every other state change. A request, approval, rejection, or withdrawal is a new node naming the file and checksum it concerns and linking its approver in the state root's `actors.mdcx`; an existing node is never edited. The approved document never records its own approval: a revision, risk acceptance, review area, or record that depends on an approval links the node instead. [The state model](../scripts/state-model.ts) owns each node state's fields.

A node's `subject.uri`, like every `origin.source` uri, is relative to the directory of the document holding it, the same rule as links; both resolve to state-root paths before any comparison. A file is approved when the newest node, in document order, naming that file at its current checksum is `approved` or `legacy`. A `legacy` node also names a migrated file when it names the legacy file and checksum the file's root `origin.source` records, and keeps counting until a newer node names that file. Any edit changes the checksum, so a non-legacy approval lapses with the edit. The state codec's `approvalOf` is the one implementation of this rule.

## Freshness

A file comparison answers "did the file change?"; freshness answers "did the claim go stale while the file stayed identical?" Durable docs and externally sourced claims (research, market facts, platform rules, third-party APIs, licensing) may carry front matter:

```yaml
last_verified: <ISO-8601 date>
revalidate_on:
  - <named trigger, e.g. delivery-date-changed>
```

When a named trigger fires or `last_verified` is older than the claim's risk tolerates, re-verify before relying on it — the same discipline agent memory already applies (`templates/memory.md`).
